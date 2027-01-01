import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { SignIn } from "./logins.ts";
import type { Store } from "./store.ts";

export type UsageSeverity = "normal" | "warning" | "critical";

export type UsageLimit = {
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  severity: UsageSeverity;
  scope?: string;
};

export type UsageMeterId = "claude" | "elevenlabs";

export type UsageMeter = {
  id: UsageMeterId;
  name: string;
  leftPercent: number;
  severity: UsageSeverity;
  resetsAt: string | null;
  spent24h: number | null;
  spentSince: string | null;
  pace: boolean;
  limits: UsageLimit[];
  detail: string | null;
  checkedAt: string;
  error: string | null;
};

export type MainLimit = { usedPercent: number; resetsAt: string | null; windowStart: string | null };

export type UsageReading = { limits: UsageLimit[]; main: MainLimit | null; detail: string | null };

export type ElevenLabsReading = UsageReading & { characterLimit: number };

export type UsagePoint = { at: string; used: number; resetsAt: string | null };

export type Spent = { spent24h: number | null; spentSince: string | null };

export type ClaudeSignIn = { token: string; expiresAt: number | null };

export const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
export const ELEVENLABS_SUBSCRIPTION_URL = "https://api.elevenlabs.io/v1/user/subscription";
export const ELEVENLABS_STATS_URL = "https://api.elevenlabs.io/v1/usage/character-stats";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const RENEWAL_MS = 5 * 60_000;
export const USAGE_TIMEOUT_MS = 15_000;
export const USAGE_REFRESH_MIN_MS = 60_000;
export const USAGE_WAIT_MS = 15 * MINUTE;
export const USAGE_KEEP_MS = 8 * DAY;
export const USAGE_BASELINE_SLACK_MS = HOUR;
export const CLAUDE_READINGS_SETTING = "claudeReadings";

export const USAGE_ERRORS = {
  claudeSignInMissing: "Claude's sign-in was not found.",
  claudeExpired: "Claude's sign-in has expired; Claude Code renews it on its next run.",
  claudeWait: "Claude's usage endpoint asked to wait.",
  claudeHttp: (status: number) => `Claude's usage did not load (HTTP ${status}).`,
  claudeAnswer: "Claude's usage did not load (unexpected answer).",
  claudeNoAnswer: "No answer from Claude's usage endpoint.",
  elevenLabsKey: "ElevenLabs refused the key.",
  elevenLabsHttp: (status: number) => `ElevenLabs usage did not load (HTTP ${status}).`,
  elevenLabsAnswer: "ElevenLabs usage did not load (unexpected answer).",
  elevenLabsNoAnswer: "No answer from ElevenLabs.",
};

type Json = Record<string, unknown>;

function obj(value: unknown): Json | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isoTime(value: unknown): string | null {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? new Date(Math.round(ms / MINUTE) * MINUTE).toISOString() : null;
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function percent(value: number): number {
  return round1(Math.min(100, Math.max(0, value)));
}

export function severityOf(usedPercent: number): UsageSeverity {
  if (usedPercent >= 90) return "critical";
  if (usedPercent >= 75) return "warning";
  return "normal";
}

const SEVERITY_RANK: Record<UsageSeverity, number> = { normal: 0, warning: 1, critical: 2 };

function severityText(value: unknown): UsageSeverity | null {
  return value === "normal" || value === "warning" || value === "critical" ? value : null;
}

function readable(value: string): string {
  const words = value.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : "";
}

function scopeName(scope: Json | null): string | null {
  const model = str(obj(scope?.model)?.display_name);
  if (model) return model;
  const surface = scope?.surface;
  const named = str(obj(surface)?.display_name);
  if (named) return named;
  const plain = str(surface);
  return plain ? readable(plain) : null;
}

export function claudeLimitScope(kind: string, scope: Json | null): string | null {
  if (kind !== "weekly_scoped") return null;
  const model = str(obj(scope?.model)?.display_name) ?? str(obj(scope?.model)?.id);
  if (model) return model.trim().split(/[\s-]+/)[0]!.toLowerCase() || "scoped";
  const surface = scope?.surface;
  return `surface:${str(obj(surface)?.display_name) ?? str(surface) ?? "unknown"}`;
}

export function claudeLimitLabel(kind: string, group: string, scope: Json | null): string {
  if (kind === "session") return "Session (5 h)";
  if (kind === "weekly_all") return "Week, all models";
  if (kind === "weekly_scoped") {
    const name = scopeName(scope);
    return name ? `Week, ${name} only` : "Week, scoped";
  }
  return readable(kind) || readable(group) || "Limit";
}

const CLAUDE_FALLBACK: [key: string, label: string, scope: string | null][] = [
  ["five_hour", "Session (5 h)", null],
  ["seven_day", "Week, all models", null],
  ["seven_day_opus", "Week, Opus only", "opus"],
  ["seven_day_sonnet", "Week, Sonnet only", "sonnet"],
];

function claudeLimits(data: Json): UsageLimit[] {
  const limits: UsageLimit[] = [];
  for (const raw of Array.isArray(data.limits) ? data.limits : []) {
    const row = obj(raw);
    if (!row || row.is_active === false) continue;
    const used = num(row.percent_precise) ?? num(row.percent);
    if (used === null) continue;
    const usedPercent = percent(used);
    const scope = claudeLimitScope(str(row.kind) ?? "", obj(row.scope));
    limits.push({
      label: claudeLimitLabel(str(row.kind) ?? "", str(row.group) ?? "", obj(row.scope)),
      usedPercent,
      resetsAt: isoTime(row.resets_at),
      severity: severityText(row.severity) ?? severityOf(usedPercent),
      ...(scope ? { scope } : {}),
    });
  }
  return limits;
}

function claudeFallback(data: Json): UsageLimit[] {
  const limits: UsageLimit[] = [];
  for (const [key, label, scope] of CLAUDE_FALLBACK) {
    const window = obj(data[key]);
    const used = num(window?.utilization_precise) ?? num(window?.utilization);
    if (!window || used === null) continue;
    const usedPercent = percent(used);
    limits.push({ label, usedPercent, resetsAt: isoTime(window.resets_at), severity: severityOf(usedPercent), ...(scope ? { scope } : {}) });
  }
  return limits;
}

function claudeMain(data: Json): { usedPercent: number; resetsAt: string | null } | null {
  for (const raw of Array.isArray(data.limits) ? data.limits : []) {
    const row = obj(raw);
    const used = num(row?.percent_precise) ?? num(row?.percent);
    if (row && row.kind === "weekly_all" && row.is_active !== false && used !== null) return { usedPercent: percent(used), resetsAt: isoTime(row.resets_at) };
  }
  const week = obj(data.seven_day);
  const used = num(week?.utilization_precise) ?? num(week?.utilization);
  return week && used !== null ? { usedPercent: percent(used), resetsAt: isoTime(week.resets_at) } : null;
}

export function parseClaudeUsage(json: unknown): UsageReading {
  const data = obj(json);
  if (!data) throw new Error("unexpected answer");
  const active = claudeLimits(data);
  const limits = active.length > 0 ? active : claudeFallback(data);
  if (limits.length === 0) throw new Error("unexpected answer");
  const main = claudeMain(data);
  if (!main) return { limits, main: null, detail: null };
  const resets = main.resetsAt === null ? NaN : Date.parse(main.resetsAt);
  const windowStart = isoTime(obj(data.seven_day_breakdown)?.window_started_at) ?? (Number.isFinite(resets) ? new Date(resets - 7 * DAY).toISOString() : null);
  return { limits, main: { ...main, windowStart }, detail: null };
}

function periodLabel(period: unknown): string {
  const text = str(period)?.toLowerCase() ?? "";
  if (text.includes("annual") || text.includes("year")) return "Year";
  if (text.includes("week")) return "Week";
  if (text.includes("day") || text.includes("daily")) return "Day";
  return "Month";
}

function credits(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

export function parseElevenLabsSubscription(json: unknown): ElevenLabsReading {
  const data = obj(json);
  const count = num(data?.character_count);
  const limit = num(data?.character_limit);
  if (!data || count === null || limit === null || limit <= 0) throw new Error("unexpected answer");
  const reset = num(data.next_character_count_reset_unix);
  const resetsAt = reset === null ? null : new Date(reset * 1000).toISOString();
  const usedPercent = percent((count / limit) * 100);
  return {
    limits: [{ label: periodLabel(data.character_refresh_period), usedPercent, resetsAt, severity: severityOf(usedPercent) }],
    main: { usedPercent, resetsAt, windowStart: null },
    detail: `${credits(count)} of ${credits(limit)} credits used`,
    characterLimit: limit,
  };
}

export function sumCharacterStats(json: unknown, since: number): number {
  const data = obj(json);
  const times = data?.time;
  const all = obj(data?.usage)?.All;
  if (!Array.isArray(times) || !Array.isArray(all)) throw new Error("unexpected answer");
  let total = 0;
  times.forEach((time, index) => {
    const at = num(time);
    const value = num(all[index]);
    if (at !== null && value !== null && at >= since) total += value;
  });
  return total;
}

function newWindow(a: UsagePoint, b: UsagePoint): boolean {
  if (b.used < a.used) return true;
  if (a.resetsAt === null || b.resetsAt === null) return false;
  return Math.abs(Date.parse(b.resetsAt) - Date.parse(a.resetsAt)) > HOUR;
}

export function spentFromSamples(samples: readonly UsagePoint[], current: MainLimit, now: number): Spent {
  const since = now - DAY;
  const known = samples.filter((sample) => Date.parse(sample.at) <= now).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const before = known.filter((sample) => Date.parse(sample.at) <= since).at(-1);
  const baseline = before && Date.parse(before.at) >= since - USAGE_BASELINE_SLACK_MS ? before : null;
  const points: UsagePoint[] = [...known.filter((sample) => Date.parse(sample.at) > since), { at: new Date(now).toISOString(), used: current.usedPercent, resetsAt: current.resetsAt }];
  if (baseline) points.unshift(baseline);
  else {
    const start = current.windowStart === null ? NaN : Date.parse(current.windowStart);
    if (start > since && start <= now) {
      points.push({ at: new Date(start).toISOString(), used: 0, resetsAt: current.resetsAt });
      points.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    }
  }
  if (points.length < 2) return { spent24h: null, spentSince: null };
  let spent = 0;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!;
    const b = points[index]!;
    spent += newWindow(a, b) ? b.used : Math.max(0, b.used - a.used);
  }
  const first = points[0]!;
  const spentSince = !baseline && Date.parse(first.at) > since + 10 * MINUTE ? first.at : null;
  return { spent24h: round1(spent), spentSince };
}

export function paceOf(spent: Spent, main: MainLimit | null, now: number): boolean {
  if (!main || main.resetsAt === null || spent.spent24h === null || spent.spent24h <= 0) return false;
  const covered = spent.spentSince === null ? 24 : (now - Date.parse(spent.spentSince)) / HOUR;
  if (!(covered >= 1)) return false;
  const hoursLeft = (Date.parse(main.resetsAt) - now) / HOUR;
  if (!(hoursLeft > 0)) return false;
  return (spent.spent24h / covered) * hoursLeft > 100 - main.usedPercent;
}

export function usageMeter(input: { id: UsageMeterId; name: string; reading: UsageReading; spent: Spent; now: number }): UsageMeter {
  const { limits, main, detail } = input.reading;
  let top: UsageLimit | null = null;
  let severity: UsageSeverity = "normal";
  for (const limit of limits) {
    if (!top || limit.usedPercent > top.usedPercent) top = limit;
    if (SEVERITY_RANK[limit.severity] > SEVERITY_RANK[severity]) severity = limit.severity;
  }
  return {
    id: input.id,
    name: input.name,
    leftPercent: round1(100 - (top?.usedPercent ?? 0)),
    severity,
    resetsAt: top?.resetsAt ?? null,
    spent24h: input.spent.spent24h,
    spentSince: input.spent.spentSince,
    pace: paceOf(input.spent, main, input.now),
    limits,
    detail,
    checkedAt: new Date(input.now).toISOString(),
    error: null,
  };
}

function accountUsage(home: string, reading: UsageReading, now: number): UsageMeter {
  return usageMeter({ id: "claude", name: home, reading, spent: { spent24h: null, spentSince: null }, now });
}

export function claudeSignIn(text: string | null): ClaudeSignIn | null {
  if (!text) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const oauth = obj(obj(json)?.claudeAiOauth);
  const token = str(oauth?.accessToken);
  return token ? { token, expiresAt: num(oauth?.expiresAt) } : null;
}

export function retryAfterMs(value: string | null, now: number): number {
  const text = (value ?? "").trim();
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  return text && Number.isFinite(at) && at > now ? at - now : USAGE_WAIT_MS;
}

export type Fetcher = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

export type UsageStore = Pick<Store, "addUsageSample" | "usageSamples" | "pruneUsageSamples" | "setting" | "setSetting">;

export type UsageDeps = {
  enabled: boolean;
  pollMs: number;
  claudeCredentials: string;
  accounts?(): string[];
  elevenLabsKey(): string | null;
  store: UsageStore;
  onChange(): void;
  log(kind: string, detail: unknown): void;
  fetch?: Fetcher;
  readCredentials?(path: string): string | null;
  now?(): number;
};

export const USAGE_METERS: readonly UsageMeterId[] = ["claude", "elevenlabs"];

function fakeAnswer(body: unknown): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
}

export function fakeUsageFetch(clock: () => number): Fetcher {
  return (url) => fakeUsageAnswer(url, clock());
}

function fakeUsageAnswer(url: string, now: number): Promise<Response> {
  if (url === CLAUDE_USAGE_URL) {
    const resetsAt = new Date(now + 6 * DAY + 8 * HOUR).toISOString();
    return fakeAnswer({
      five_hour: null,
      seven_day: { utilization: 19, utilization_precise: 18.6, resets_at: resetsAt },
      limits: [{ kind: "weekly_all", group: "weekly", percent: 19, percent_precise: 18.6, severity: "normal", resets_at: resetsAt, scope: null, is_active: true }],
    });
  }
  if (url === ELEVENLABS_SUBSCRIPTION_URL) {
    return fakeAnswer({ character_count: 62061, character_limit: 131840, next_character_count_reset_unix: Math.round((now + 19 * DAY) / 1000), character_refresh_period: "monthly_period" });
  }
  const hour = Math.floor(now / HOUR) * HOUR;
  return fakeAnswer({ time: [hour - 20 * HOUR, hour - 6 * HOUR, hour], usage: { All: [4200, 2100, 1600] } });
}

export const FAKE_CLAUDE_CREDENTIALS = JSON.stringify({ claudeAiOauth: { accessToken: "fake", expiresAt: null } });


type SavedReading = { at: string; reading: UsageReading };

function isSavedReading(value: unknown): value is SavedReading {
  const saved = obj(value);
  const reading = obj(saved?.reading);
  const limits = reading?.limits;
  return Number.isFinite(Date.parse(String(saved?.at))) && Array.isArray(limits) && limits.every((limit) => num(obj(limit)?.usedPercent) !== null);
}

type Outcome = { ok: true; meter: UsageMeter } | { ok: false; error: string } | null;

type MeterState = { meter: UsageMeter | null; running: Promise<void> | null; lastAt: number; lastError: string | null };

type AccountState = MeterState & { waitUntil: number };

type ClaudeOutcome = { ok: true; reading: UsageReading } | { ok: false; error: string };

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function failed(error: string): Outcome {
  return { ok: false, error };
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {}
}

export class Usage {
  private readonly deps: UsageDeps;
  private readonly states: Record<UsageMeterId, MeterState> = {
    claude: { meter: null, running: null, lastAt: Number.NEGATIVE_INFINITY, lastError: null },
    elevenlabs: { meter: null, running: null, lastAt: Number.NEGATIVE_INFINITY, lastError: null },
  };
  private readonly accountStates = new Map<string, AccountState>();
  private json = "[]";
  private readonly claudeWait = { waitUntil: Number.NEGATIVE_INFINITY };
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: UsageDeps) {
    this.deps = deps;
    if (this.enabled) this.restore();
  }

  get enabled(): boolean {
    return this.deps.enabled;
  }

  meters(): UsageMeter[] {
    return USAGE_METERS.map((id) => this.states[id].meter).filter((meter): meter is UsageMeter => meter !== null);
  }

  accountMeter(home: string): UsageMeter | null {
    return this.accountStates.get(resolve(home))?.meter ?? null;
  }

  claudeProfile(home: string | null): { key: string; meter: UsageMeter | null } {
    const key = home ? resolve(home) : this.ownerHome();
    return { key, meter: key === this.ownerHome() ? this.states.claude.meter : this.accountMeter(key) };
  }

  private ownerHome(): string {
    return dirname(resolve(this.deps.claudeCredentials));
  }

  private savedReadings(): Record<string, SavedReading> {
    try {
      return Object.fromEntries(Object.entries(obj(this.deps.store.setting(CLAUDE_READINGS_SETTING)) ?? {}).filter((entry): entry is [string, SavedReading] => isSavedReading(entry[1])));
    } catch {
      return {};
    }
  }

  private saveReading(home: string, reading: UsageReading, now: number): void {
    try {
      this.deps.store.setSetting(CLAUDE_READINGS_SETTING, { ...this.savedReadings(), [home]: { at: new Date(now).toISOString(), reading } });
    } catch {}
  }

  private sampledReading(): SavedReading | null {
    const last = this.samplesOf("claude", this.now()).at(-1);
    if (!last) return null;
    const main = { usedPercent: last.used, resetsAt: last.resetsAt };
    return { at: last.at, reading: { limits: [{ label: claudeLimitLabel("weekly_all", "", null), ...main, severity: severityOf(last.used) }], main: { ...main, windowStart: null }, detail: null } };
  }

  private restore(): void {
    const { [this.ownerHome()]: saved, ...others } = this.savedReadings();
    const owner = saved ?? this.sampledReading();
    if (owner) {
      const now = Date.parse(owner.at);
      const { main } = owner.reading;
      const spent = main ? spentFromSamples(this.samplesOf("claude", now), main, now) : { spent24h: null, spentSince: null };
      this.states.claude.meter = usageMeter({ id: "claude", name: "Claude", reading: owner.reading, spent, now });
    }
    for (const [home, { at, reading }] of Object.entries(others)) this.accountState(home).meter = accountUsage(home, reading, Date.parse(at));
  }

  private accountState(home: string): AccountState {
    let state = this.accountStates.get(home);
    if (!state) {
      state = { meter: null, running: null, lastAt: Number.NEGATIVE_INFINITY, lastError: null, waitUntil: Number.NEGATIVE_INFINITY };
      this.accountStates.set(home, state);
    }
    return state;
  }

  private accountHomes(): string[] {
    try {
      return [...new Set((this.deps.accounts?.() ?? []).map((home) => resolve(home)))];
    } catch {
      return [];
    }
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), this.deps.pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  refresh(options: { claudeOnly?: boolean } = {}): Promise<void> | null {
    if (!this.enabled) return null;
    const now = this.now();
    const runs: Promise<void>[] = [];
    for (const id of USAGE_METERS) {
      if (options.claudeOnly && id !== "claude") continue;
      const state = this.states[id];
      if (state.running) runs.push(state.running);
      else if (now - state.lastAt > USAGE_REFRESH_MIN_MS) runs.push(this.checkMeter(id));
    }
    for (const home of this.accountHomes()) {
      const state = this.accountStates.get(home);
      if (state?.running) runs.push(state.running);
      else if (!state || now - state.lastAt > USAGE_REFRESH_MIN_MS) runs.push(this.checkAccount(home));
    }
    return runs.length > 0 ? Promise.all(runs).then(() => undefined) : null;
  }

  check(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    return Promise.all([...USAGE_METERS.map((id) => this.checkMeter(id)), ...this.accountHomes().map((home) => this.checkAccount(home))]).then(() => undefined);
  }

  checkAccount(home: string): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    const key = resolve(home);
    const account = this.accountState(key);
    if (account.running) return account.running;
    account.lastAt = this.now();
    account.running = this.runAccount(key, account).finally(() => {
      account.running = null;
    });
    return account.running;
  }

  private async runAccount(home: string, state: AccountState): Promise<void> {
    let outcome: ClaudeOutcome;
    try {
      outcome = await this.claudeReading(join(home, ".credentials.json"), state);
    } catch {
      outcome = { ok: false, error: USAGE_ERRORS.claudeAnswer };
    }
    if (outcome.ok) {
      if (state.lastError !== null) this.deps.log("usage-ok", { meter: "claude", home });
      state.lastError = null;
      const now = this.now();
      state.meter = accountUsage(home, outcome.reading, now);
      this.saveReading(home, outcome.reading, now);
      return;
    }
    if (outcome.error !== state.lastError) this.deps.log("usage-error", { meter: "claude", home, error: outcome.error });
    state.lastError = outcome.error;
    if (state.meter) state.meter = { ...state.meter, error: outcome.error };
  }

  private credentialsOf(home: string): string {
    return home === this.ownerHome() ? this.deps.claudeCredentials : join(home, ".credentials.json");
  }

  private readSignIn(home: string): string | null {
    return (this.deps.readCredentials ?? readText)(this.credentialsOf(home));
  }

  signInMark(home: string): string | null {
    const text = this.readSignIn(resolve(home));
    return text === null ? null : createHash("sha256").update(text).digest("hex");
  }

  async signIn(home: string): Promise<SignIn> {
    const key = resolve(home);
    const text = this.readSignIn(key);
    if (text === null) return this.savedReadings()[key] ? "missing" : "unsure";
    let oauth: Json | null;
    try {
      oauth = obj(obj(JSON.parse(text))?.claudeAiOauth);
    } catch {
      return "unsure";
    }
    if (oauth === null) return this.savedReadings()[key] ? "missing" : "unsure";
    const token = str(oauth.accessToken);
    if (token === null) return "missing";
    const expiresAt = num(oauth.expiresAt);
    if (expiresAt !== null && expiresAt <= this.now() + RENEWAL_MS) return oauth.refreshToken === "" ? "missing" : "expired";
    const wait = key === this.ownerHome() ? this.claudeWait : this.accountState(key);
    if (!this.enabled || this.now() < wait.waitUntil) return "unsure";
    const response = await this.askClaude(token);
    await discard(response);
    if (response.status === 429) wait.waitUntil = this.now() + retryAfterMs(response.headers.get("retry-after"), this.now());
    return response.ok ? "ok" : response.status === 401 ? "refused" : "unsure";
  }

  private askClaude(token: string): Promise<Response> {
    return this.fetcher()(CLAUDE_USAGE_URL, {
      headers: { authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20", "user-agent": "crew" },
      signal: AbortSignal.timeout(USAGE_TIMEOUT_MS),
    });
  }

  checkMeter(id: UsageMeterId): Promise<void> {
    const state = this.states[id];
    if (!this.enabled) return Promise.resolve();
    if (state.running) return state.running;
    state.lastAt = this.now();
    state.running = this.run(id).finally(() => {
      state.running = null;
    });
    return state.running;
  }

  now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private fetcher(): Fetcher {
    return this.deps.fetch ?? fetch;
  }

  private async run(id: UsageMeterId): Promise<void> {
    let outcome: Outcome;
    try {
      outcome = id === "claude" ? await this.checkClaude() : await this.checkElevenLabs();
    } catch {
      outcome = failed(id === "claude" ? USAGE_ERRORS.claudeAnswer : USAGE_ERRORS.elevenLabsAnswer);
    }
    this.apply(id, outcome);
  }

  private apply(id: UsageMeterId, outcome: Outcome): void {
    const state = this.states[id];
    if (outcome === null) {
      state.meter = null;
      state.lastError = null;
    } else if (outcome.ok) {
      if (state.lastError !== null) this.deps.log("usage-ok", { meter: id });
      state.lastError = null;
      state.meter = outcome.meter;
    } else {
      if (outcome.error !== state.lastError) this.deps.log("usage-error", { meter: id, error: outcome.error });
      state.lastError = outcome.error;
      if (state.meter) state.meter = { ...state.meter, error: outcome.error };
    }
    const json = JSON.stringify(this.meters());
    if (json === this.json) return;
    this.json = json;
    this.deps.onChange();
  }

  private async checkClaude(): Promise<Outcome> {
    const outcome = await this.claudeReading(this.deps.claudeCredentials, this.claudeWait);
    if (!outcome.ok) return failed(outcome.error);
    const now = this.now();
    this.saveReading(this.ownerHome(), outcome.reading, now);
    return { ok: true, meter: this.finish("claude", "Claude", outcome.reading, null, now) };
  }

  private async claudeReading(credentials: string, wait: { waitUntil: number }): Promise<ClaudeOutcome> {
    const started = this.now();
    if (started < wait.waitUntil) return { ok: false, error: USAGE_ERRORS.claudeWait };
    const signIn = claudeSignIn((this.deps.readCredentials ?? readText)(credentials));
    if (!signIn) return { ok: false, error: USAGE_ERRORS.claudeSignInMissing };
    if (signIn.expiresAt !== null && signIn.expiresAt <= started) return { ok: false, error: USAGE_ERRORS.claudeExpired };
    let response: Response;
    try {
      response = await this.askClaude(signIn.token);
    } catch {
      return { ok: false, error: USAGE_ERRORS.claudeNoAnswer };
    }
    if (!response.ok) {
      await discard(response);
      if (response.status === 401 || response.status === 403) return { ok: false, error: USAGE_ERRORS.claudeExpired };
      if (response.status === 429) {
        const now = this.now();
        wait.waitUntil = now + retryAfterMs(response.headers.get("retry-after"), now);
        return { ok: false, error: USAGE_ERRORS.claudeWait };
      }
      return { ok: false, error: USAGE_ERRORS.claudeHttp(response.status) };
    }
    try {
      return { ok: true, reading: parseClaudeUsage(await response.json()) };
    } catch {
      return { ok: false, error: USAGE_ERRORS.claudeAnswer };
    }
  }

  private async checkElevenLabs(): Promise<Outcome> {
    const key = this.deps.elevenLabsKey();
    if (!key) return null;
    const headers = { "xi-api-key": key };
    let response: Response;
    try {
      response = await this.fetcher()(ELEVENLABS_SUBSCRIPTION_URL, { headers, signal: AbortSignal.timeout(USAGE_TIMEOUT_MS) });
    } catch {
      return failed(USAGE_ERRORS.elevenLabsNoAnswer);
    }
    if (!response.ok) {
      await discard(response);
      if (response.status === 401 || response.status === 403) return failed(USAGE_ERRORS.elevenLabsKey);
      return failed(USAGE_ERRORS.elevenLabsHttp(response.status));
    }
    let reading: ElevenLabsReading;
    try {
      reading = parseElevenLabsSubscription(await response.json());
    } catch {
      return failed(USAGE_ERRORS.elevenLabsAnswer);
    }
    const now = this.now();
    const spent = await this.elevenLabsSpent(headers, reading.characterLimit, now);
    return { ok: true, meter: this.finish("elevenlabs", "ElevenLabs", reading, spent, now) };
  }

  private async elevenLabsSpent(headers: Record<string, string>, characterLimit: number, now: number): Promise<Spent | null> {
    const url = `${ELEVENLABS_STATS_URL}?start_unix=${now - DAY - HOUR}&end_unix=${now}&aggregation_interval=hour`;
    try {
      const response = await this.fetcher()(url, { headers, signal: AbortSignal.timeout(USAGE_TIMEOUT_MS) });
      if (!response.ok) {
        await discard(response);
        return null;
      }
      return { spent24h: round1((sumCharacterStats(await response.json(), now - DAY) / characterLimit) * 100), spentSince: null };
    } catch {
      return null;
    }
  }

  private finish(id: UsageMeterId, name: string, reading: UsageReading, spent: Spent | null, now: number): UsageMeter {
    const main = reading.main;
    let result: Spent = spent ?? { spent24h: null, spentSince: null };
    if (main) {
      if (!spent) result = spentFromSamples(this.samplesOf(id, now), main, now);
      this.record(id, main, now);
    }
    return usageMeter({ id, name, reading, spent: result, now });
  }

  private samplesOf(id: UsageMeterId, now: number): UsagePoint[] {
    try {
      return this.deps.store.usageSamples(id, new Date(now - DAY).toISOString());
    } catch {
      return [];
    }
  }

  private record(id: UsageMeterId, main: MainLimit, now: number): void {
    try {
      this.deps.store.addUsageSample(id, new Date(now).toISOString(), main.usedPercent, main.resetsAt);
      this.deps.store.pruneUsageSamples(new Date(now - USAGE_KEEP_MS).toISOString());
    } catch {}
  }
}
