import type { Store } from "./store.ts";
import type { T3, T3Limit, T3Run } from "./t3/types.ts";
import { TEXT } from "./texts.ts";
import type { UsageMeter } from "./usage.ts";

export type PauseKind = "agent" | "sub";

export type LimitPause = {
  threadId: string;
  agentId: string;
  kind: PauseKind;
  runId: string;
  ordinal: number;
  failedAt: string;
  resetAt: string | null;
  resumeAt: string;
  pausedAt: string;
  tries: number;
  resumedAt: string | null;
  quiet: boolean;
  told?: boolean;
  provider?: string | null;
  driver?: "codex";
  account?: string | null;
  home?: string | null;
  moved?: string | null;
  login?: string | null;
  from?: number;
};

export type LimitAccount = { provider: string; name: string; home: string };

export const LIMIT_SETTING = "limitPauses";
export const RESUME_AFTER_RESET_MS = 60_000;
export const UNKNOWN_RESET_MS = 30 * 60_000;
export const RESUME_RETRY_MS = 60_000;
export const RESUME_STUCK_MS = 10 * 60_000;
export const RESUME_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000];
export const LIMIT_RESUME_TEXT = "[Crew] Claude's usage limit stopped your previous turn. It has reset now: continue where you left off.";
export const limitCallText = (when: string): string => `Лимит Claude закончился, продолжу после ${when}.`;
export const LIMIT_MOVED_CALL_TEXT = "Лимит этой подписки Claude закончился, перехожу на другую. Повтори, пожалуйста.";
export const LIMIT_RESUME_AGENT_TEXT = ["[Crew · usage limit reset]", "Claude's usage limit stopped your previous turn. It has reset now: continue where you left off."].join("\n");
export const CODEX_RESUME_LINE = "The Codex usage limit stopped your previous turn. Continue where you left off.";

export function isLimitText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= 600 && LIMIT_TEXT.test(trimmed);
}

const LIMIT_TEXT = /\b(?:hit|reached) your (?:[\w-]+ )*limit\b|\busage limit (?:reached|exceeded)\b/i;

export function limitHit(t3: T3, run: T3Run): T3Limit | null {
  if (run.status !== "failed") return null;
  const hit = t3.usageLimit(run.runId);
  if (hit) return hit;
  const text = (t3.finalAssistantText(run.runId) ?? "").trim();
  return isLimitText(text) ? { resetAt: null, message: text } : null;
}

export function untilLabel(iso: string, now: Date, timeZone: string): string {
  const at = new Date(iso);
  const parts = (date: Date, zone: string) => {
    const format = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const list = format.formatToParts(date);
    const get = (type: string) => list.find((part) => part.type === type)?.value ?? "";
    return { weekday: get("weekday"), year: get("year"), month: get("month"), day: get("day"), time: `${get("hour")}:${get("minute")}` };
  };
  let zone = timeZone;
  try {
    parts(at, zone);
  } catch {
    zone = "UTC";
  }
  const when = parts(at, zone);
  const today = parts(now, zone);
  if (when.year === today.year && when.month === today.month && when.day === today.day) return when.time;
  if (at.getTime() - now.getTime() < 6 * 24 * 60 * 60_000) return `${when.weekday} ${when.time}`;
  return `${when.day} ${when.month} ${when.time}`;
}

export type LimitsDeps = {
  store: Store;
  clock: () => Date;
  timeZone: string;
  meters?: () => UsageMeter[];
  accountMeter?: (home: string) => UsageMeter | null;
  notice(agentId: string, text: string): void;
  banner(text: string | null): void;
};

export type PauseInput = { agentId: string; threadId: string; kind: PauseKind; run: T3Run; hit: T3Limit; quiet?: boolean; provider?: string | null; driver?: "codex"; account?: LimitAccount | null; moved?: string | null };

function sameAccount(a: LimitPause, b: LimitPause): boolean {
  if (a.driver === "codex" || b.driver === "codex") return a.driver === b.driver && a.provider === b.provider;
  return (a.home ?? null) === (b.home ?? null);
}

function isPause(value: unknown): value is LimitPause {
  const p = value as LimitPause;
  return typeof p === "object" && p !== null && typeof p.threadId === "string" && typeof p.agentId === "string" && (p.kind === "agent" || p.kind === "sub") && typeof p.runId === "string" && typeof p.resumeAt === "string";
}

export class Limits {
  private readonly deps: LimitsDeps;

  constructor(deps: LimitsDeps) {
    this.deps = deps;
  }

  private read(): Record<string, LimitPause> {
    const raw = this.deps.store.setting(LIMIT_SETTING);
    const out: Record<string, LimitPause> = {};
    if (raw && typeof raw === "object") for (const value of Object.values(raw as Record<string, unknown>)) if (isPause(value)) out[value.threadId] = { ...value, ordinal: Number(value.ordinal) || 0, tries: Number(value.tries) || 0, resumedAt: value.resumedAt ?? null, resetAt: value.resetAt ?? null, quiet: value.quiet === true, told: value.told === true, moved: typeof value.moved === "string" && value.moved ? value.moved : null, login: typeof value.login === "string" && value.login ? value.login : null };
    return out;
  }

  private write(all: Record<string, LimitPause>): void {
    this.deps.store.setSetting(LIMIT_SETTING, all);
    this.refreshBanner(all);
  }

  list(): LimitPause[] {
    return Object.values(this.read());
  }

  get(threadId: string): LimitPause | null {
    return this.read()[threadId] ?? null;
  }

  paused(threadId: string): boolean {
    return this.get(threadId) !== null;
  }

  held(threadId: string): boolean {
    const pause = this.get(threadId);
    return pause !== null && pause.resumedAt === null;
  }

  label(iso: string): string {
    return untilLabel(iso, this.deps.clock(), this.deps.timeZone);
  }

  shownAt(pause: LimitPause): string {
    if (pause.resetAt && Date.parse(pause.resumeAt) - Date.parse(pause.resetAt) <= RESUME_AFTER_RESET_MS) return pause.resetAt;
    return pause.resumeAt;
  }

  private meterReset(home: string | null): string | null {
    let latest: string | null = null;
    try {
      const claude = home !== null ? this.deps.accountMeter?.(home) : this.deps.meters?.().find((meter) => meter.id === "claude");
      for (const limit of claude?.limits ?? []) {
        if (limit.usedPercent < 100 || !limit.resetsAt) continue;
        if (!(Date.parse(limit.resetsAt) > this.deps.clock().getTime())) continue;
        if (latest === null || limit.resetsAt > latest) latest = limit.resetsAt;
      }
    } catch {}
    return latest;
  }

  pause(input: PauseInput): { pause: LimitPause; noticed: boolean; first: boolean } {
    const all = this.read();
    const previous = all[input.threadId];
    const before = previous && !previous.login && previous.driver === input.driver &&
      (previous.provider ?? null) === (input.provider ?? null) && (previous.home ?? null) === (input.account?.home ?? null)
      ? previous : null;
    const now = this.deps.clock();
    const tries = before && before.resumedAt !== null ? before.tries + 1 : (before?.tries ?? 0);
    const account = input.account ?? null;
    const codex = input.driver === "codex";
    const resetAt = input.hit.resetAt ?? (codex ? null : this.meterReset(account?.home ?? null));
    const resetMs = resetAt ? Date.parse(resetAt) : Number.NaN;
    const base = Number.isFinite(resetMs) ? resetMs + RESUME_AFTER_RESET_MS : now.getTime() + UNKNOWN_RESET_MS;
    const backoff = RESUME_BACKOFF_MS[Math.min(tries, RESUME_BACKOFF_MS.length - 1)]!;
    const moved = input.moved || null;
    const resumeAt = moved ? now.toISOString() : new Date(Math.max(base, now.getTime() + backoff)).toISOString();
    const pause: LimitPause = {
      threadId: input.threadId,
      agentId: input.agentId,
      kind: input.kind,
      runId: input.run.runId,
      ordinal: input.run.ordinal,
      failedAt: input.run.completedAt ?? input.run.requestedAt,
      resetAt: Number.isFinite(resetMs) ? new Date(resetMs).toISOString() : null,
      resumeAt,
      pausedAt: before?.pausedAt ?? now.toISOString(),
      tries,
      resumedAt: null,
      quiet: input.quiet === true,
      ...(input.provider ? { provider: input.provider } : {}),
      ...(codex ? { driver: input.driver, account: "Codex" } : account ? { account: account.name, home: account.home } : {}),
      ...(moved ? { moved } : {}),
    };
    const shown = this.shownAt(pause);
    const others = Object.values(all).filter((p) => p.agentId === input.agentId && p.threadId !== input.threadId && p.resumedAt === null && !p.quiet && !p.moved && !p.login && sameAccount(p, pause));
    const known = before !== null && !before.quiet && !before.moved && !before.told && !before.login && sameAccount(before, pause);
    const noticed = !pause.quiet && !moved && !known && !others.some((p) => Math.abs(Date.parse(this.shownAt(p)) - Date.parse(shown)) < 5 * 60_000);
    all[input.threadId] = pause;
    this.write(all);
    this.deps.store.addEvent("limit-paused", input.agentId, { threadId: input.threadId, kind: input.kind, runId: input.run.runId, resetAt: pause.resetAt, resumeAt, tries, quiet: pause.quiet, ...(pause.provider ? { provider: pause.provider } : {}), ...(moved ? { moved } : {}) });
    if (noticed) this.deps.notice(input.agentId, codex ? TEXT.codexLimit(this.label(shown), pause.resetAt !== null) : TEXT.limitPaused(this.label(shown), pause.account));
    return { pause, noticed, first: before === null };
  }

  pauseLogin(input: { agentId: string; threadId: string; kind: PauseKind; run: T3Run; login: string; quiet?: boolean; provider?: string | null }): { pause: LimitPause; first: boolean } {
    const all = this.read();
    const before = all[input.threadId] ?? null;
    const again = before?.login === input.login && (before.provider ?? null) === (input.provider ?? null) ? before : null;
    const now = this.deps.clock().toISOString();
    const tries = again ? again.tries + (again.resumedAt === null ? 0 : 1) : 0;
    const wait = tries === 0 ? 0 : RESUME_BACKOFF_MS[Math.min(tries, RESUME_BACKOFF_MS.length) - 1]!;
    const pause: LimitPause = {
      threadId: input.threadId,
      agentId: input.agentId,
      kind: input.kind,
      runId: input.run.runId,
      ordinal: input.run.ordinal,
      failedAt: input.run.completedAt ?? input.run.requestedAt,
      resetAt: null,
      resumeAt: new Date(Date.parse(now) + wait).toISOString(),
      pausedAt: again?.pausedAt ?? now,
      tries,
      resumedAt: null,
      quiet: input.quiet === true && (again === null || again.quiet),
      told: again?.told === true,
      login: input.login,
      from: again?.from ?? input.run.ordinal,
      ...(input.provider ? { provider: input.provider } : {}),
    };
    all[input.threadId] = pause;
    this.write(all);
    this.deps.store.addEvent("login-paused", input.agentId, { threadId: input.threadId, kind: input.kind, runId: input.run.runId, tries: pause.tries, quiet: pause.quiet, ...(pause.provider ? { provider: pause.provider } : {}) });
    return { pause, first: again === null };
  }

  loginReady(home: string, threadId: string | null = null): void {
    const all = this.read();
    const now = this.deps.clock().toISOString();
    const ready = Object.values(all).filter((pause) => pause.login === home && pause.resumedAt === null && pause.resumeAt > now && (threadId === null || pause.threadId === threadId));
    if (ready.length === 0) return;
    for (const pause of ready) all[pause.threadId] = { ...pause, resumeAt: now };
    this.write(all);
  }

  markTold(threadId: string): void {
    const all = this.read();
    const pause = all[threadId];
    if (!pause) return;
    all[threadId] = { ...pause, told: true };
    this.write(all);
  }

  loginPaused(home: string): LimitPause[] {
    return this.list().filter((pause) => pause.login === home && pause.resumedAt === null);
  }

  clear(threadId: string, reason: string, passed = false): LimitPause | null {
    const all = this.read();
    const pause = all[threadId];
    if (!pause) return null;
    delete all[threadId];
    const tell = passed && pause.resumedAt !== null && !pause.told && !pause.quiet && !pause.moved && !pause.login;
    if (tell) for (const other of Object.values(all)) if (other.agentId === pause.agentId && other.resumedAt !== null && !other.login && sameAccount(other, pause)) all[other.threadId] = { ...other, told: true };
    this.write(all);
    this.deps.store.addEvent("limit-cleared", pause.agentId, { threadId, kind: pause.kind, reason, resumed: pause.resumedAt !== null });
    if (tell) this.deps.notice(pause.agentId, pause.account ? TEXT.limitResumedOn(pause.account) : TEXT.limitResumed);
    return pause;
  }

  due(): LimitPause[] {
    const now = this.deps.clock().getTime();
    return this.list().filter((pause) => pause.resumedAt === null && Date.parse(pause.resumeAt) <= now);
  }

  markResumed(threadId: string): void {
    const all = this.read();
    const pause = all[threadId];
    if (!pause) return;
    all[threadId] = { ...pause, resumedAt: this.deps.clock().toISOString() };
    this.write(all);
  }

  markMoved(threadId: string, from: string, to: string): void {
    const all = this.read();
    const pause = all[threadId];
    if (!pause) return;
    all[threadId] = { ...pause, provider: from, moved: to, resumedAt: null, resumeAt: this.deps.clock().toISOString() };
    this.write(all);
  }

  retryLater(threadId: string): void {
    const all = this.read();
    const pause = all[threadId];
    if (!pause) return;
    all[threadId] = { ...pause, resumedAt: null, resumeAt: new Date(this.deps.clock().getTime() + RESUME_RETRY_MS).toISOString() };
    this.write(all);
  }

  refreshBanner(all: Record<string, LimitPause> = this.read()): void {
    const held = Object.values(all).filter((pause) => pause.resumedAt === null && !pause.quiet && !pause.moved && !pause.login);
    if (held.length === 0) {
      this.deps.banner(null);
      return;
    }
    const sorted = [...held].sort((a, b) => this.shownAt(a).localeCompare(this.shownAt(b)));
    const firsts = sorted.filter((pause, index) => sorted.findIndex((other) => sameAccount(other, pause)) === index);
    if (firsts.length > 1) {
      this.deps.banner(TEXT.limitBannerMany(firsts.map((pause) => `${this.label(this.shownAt(pause))} (${pause.account ?? "Claude"})`).join(", ")));
      return;
    }
    const first = sorted[0]!;
    const when = this.label(this.shownAt(first));
    this.deps.banner(first.driver === "codex" ? TEXT.codexLimit(when, first.resetAt !== null) : TEXT.limitBanner(when, first.account));
  }
}
