import { resolve } from "node:path";
import { ownerName } from "./protocol.ts";
import type { Store } from "./store.ts";
import type { T3Instance, T3Limit } from "./t3/types.ts";
import type { UsageMeter } from "./usage.ts";

export type Role = "agent" | "sub";

export const ACCOUNT_LIMITS_SETTING = "accountLimits";
export const UNKNOWN_LIMIT_MS = 30 * 60_000;
export const LONGEST_WINDOW_MS = 7 * 24 * 60 * 60_000;
export const INSTANCES_TTL_MS = 10_000;
const CLAUDE_DRIVER = "claudeAgent";
const MODEL_FAMILIES = new Set(["opus", "fable", "sonnet", "haiku"]);

export function supportsModel(instance: T3Instance | undefined, model: string | null): boolean {
  return instance?.driver === CLAUDE_DRIVER && instance.enabled !== false && !(model && instance.hiddenModels?.includes(model));
}

export type Account = { key: string; home: string; own: boolean; name: string };

export type Room = { ok: true } | { ok: false; until: string | null; why: "limit" | "meter" | "missing" };

export type AccountHit = { key: string; scope: string | null; until: string; at: string; instance: string };

type Away = { from: Account; to: Account; until: string | null };

export type Moved = { agentId: string | null; role: Role; from: string; to: string; until: string | null; back: boolean };

export function modelFamily(model: string | null | undefined): string | null {
  const match = /(?:^|[^a-z])(opus|fable|sonnet|haiku)(?:[^a-z]|$)/i.exec(model ?? "");
  return match ? match[1]!.toLowerCase() : null;
}

export function limitScope(text: string | null | undefined): string | null {
  const match = /\b(?:hit|reached) your ([A-Za-z]+) limit\b/i.exec(text ?? "");
  const word = match?.[1]?.toLowerCase() ?? "";
  return MODEL_FAMILIES.has(word) ? word : null;
}

export function accountTitle(account: Account): string {
  return account.own ? account.name : `${ownerName()}'s Claude subscription`;
}

export function ownProfileNote(): string {
  return "That profile does not load ~/.claude/CLAUDE.md: read it now; it stays binding.";
}

export function limitSwitchText(from: string, to: string, ownProfile = false): string {
  const text = `[Crew] Your previous turn stopped on the usage limit of ${from}. Crew moved this thread to ${to}: continue where you left off.`;
  return ownProfile ? `${text} ${ownProfileNote()}` : text;
}

export type LimitMove = { from: string; to: string; outcome: "resumed" | "held" };

export type MoveWhy = "limit" | "back" | "chosen";

export function moveLine(input: { why: MoveWhy; what: string; from: Account; to: Account; toLabel: string; until: string | null; stamp: (iso: string) => string }): string {
  if (input.from.key === input.to.key || input.why === "chosen") return `${input.what} now runs on ${input.toLabel}.`;
  if (input.why === "back") return `${accountTitle(input.to)} has room again, so ${input.what} runs on ${input.toLabel} again.`;
  return `The usage limit of ${accountTitle(input.from)} is reached${input.until ? ` until ${input.stamp(input.until)}` : ""}, so ${input.what} now runs on ${input.toLabel}.`;
}

export function movedResumeText(input: { from: Account; toLabel: string; until: string | null; stamp: (iso: string) => string }): string {
  const reset = input.until ? `, which resets ${input.stamp(input.until)}` : "";
  return `Your previous turn stopped on the usage limit of ${accountTitle(input.from)}${reset}. Crew moved you to ${input.toLabel}: continue that turn, it is described above.`;
}

export type FallbackDeps = {
  store: Pick<Store, "setting" | "setSetting" | "addEvent">;
  clock: () => Date;
  chains: Record<Role, string[]>;
  own?(agentId: string, role: Role): string[];
  agents?(): { id: string; name: string }[];
  leftPercent: number;
  claudeHome: string;
  instances(): T3Instance[] | null;
  ownerMeter(): UsageMeter | null;
  accountMeter(home: string): UsageMeter | null;
  banner?(text: string | null): void;
  label?(iso: string): string;
};

function isHit(value: unknown): value is AccountHit {
  const hit = value as AccountHit;
  return typeof hit === "object" && hit !== null && typeof hit.key === "string" && typeof hit.until === "string" && (hit.scope === null || typeof hit.scope === "string");
}

export class Fallback {
  private readonly deps: FallbackDeps;
  private cache: { at: number; list: T3Instance[] | null } | null = null;
  private readonly picked = new Map<string, string | null>();
  private bannerText: string | null = null;

  constructor(deps: FallbackDeps) {
    this.deps = deps;
  }

  own(role: Role, agentId: string | null): string[] | null {
    const list = agentId === null ? [] : (this.deps.own?.(agentId, role) ?? []);
    return list.length > 0 ? list : null;
  }

  chain(role: Role, agentId: string | null): string[] {
    return this.own(role, agentId) ?? this.deps.chains[role];
  }

  enabled(role: Role, agentId: string | null): boolean {
    return this.chain(role, agentId).length > 1;
  }

  inChain(role: Role, agentId: string | null, id: string): boolean {
    return this.chain(role, agentId).includes(id);
  }

  chainText(role: Role, agentId: string | null, model: string | null, stamp: (iso: string) => string, list = this.list()): string {
    const marks = this.chain(role, agentId).map((id) => {
      const room = this.room(id, model, list);
      if (room.ok) return id;
      return `${id} (${room.why === "missing" ? "unavailable for this model" : `limit reached${room.until ? ` until ${stamp(room.until)}` : ""}`})`;
    });
    return marks.join(" → ");
  }

  private now(): number {
    return this.deps.clock().getTime();
  }

  private list(): T3Instance[] | null {
    const now = this.now();
    if (this.cache && now - this.cache.at < INSTANCES_TTL_MS && now >= this.cache.at) return this.cache.list;
    let list: T3Instance[] | null;
    try {
      list = this.deps.instances();
    } catch {
      list = null;
    }
    this.cache = { at: now, list };
    return list;
  }

  account(instanceId: string, list = this.list()): Account {
    const owner = resolve(this.deps.claudeHome);
    const found = list?.find((item) => item.id === instanceId) ?? null;
    const home = found?.home ? resolve(found.home) : owner;
    if (home === owner) return { key: owner, home: owner, own: false, name: "Claude" };
    const names = (list ?? []).filter((item) => item.driver === CLAUDE_DRIVER && item.home && resolve(item.home) === home).map((item) => item.name);
    const name = names.sort((a, b) => a.length - b.length || a.localeCompare(b))[0] ?? found?.name ?? instanceId;
    return { key: home, home, own: true, name };
  }

  label(instanceId: string): string {
    const found = this.list()?.find((item) => item.id === instanceId) ?? null;
    return found && found.name !== found.id ? `${found.id} (${found.name})` : instanceId;
  }

  private hits(): AccountHit[] {
    const raw = this.deps.store.setting(ACCOUNT_LIMITS_SETTING);
    return Array.isArray(raw) ? raw.filter(isHit) : [];
  }

  private meter(account: Account): UsageMeter | null {
    try {
      return account.own ? this.deps.accountMeter(account.home) : this.deps.ownerMeter();
    } catch {
      return null;
    }
  }

  room(instanceId: string, model: string | null, list = this.list()): Room {
    if (list !== null) {
      const found = list.find((item) => item.id === instanceId);
      if (!supportsModel(found, model)) return { ok: false, until: null, why: "missing" };
    }
    const account = this.account(instanceId, list);
    const now = this.now();
    const family = modelFamily(model);
    let why: "limit" | "meter" | null = null;
    let until: string | null = null;
    const later = (iso: string | null) => {
      if (iso === null) return;
      if (until === null || iso > until) until = iso;
    };
    for (const hit of this.hits()) {
      if (hit.key !== account.key || Date.parse(hit.until) <= now) continue;
      if (hit.scope !== null && hit.scope !== family) continue;
      why = "limit";
      later(hit.until);
    }
    const meter = this.meter(account);
    const threshold = 100 - this.deps.leftPercent;
    for (const limit of meter?.limits ?? []) {
      if (limit.scope && limit.scope !== family) continue;
      if (limit.usedPercent < threshold) continue;
      const ends = limit.resetsAt ? Date.parse(limit.resetsAt) : Date.parse(meter!.checkedAt) + LONGEST_WINDOW_MS;
      if (ends <= now) continue;
      why ??= "meter";
      later(limit.resetsAt);
    }
    return why === null ? { ok: true } : { ok: false, until, why };
  }

  pick(role: Role, model: string | null, agentId: string | null, list = this.list()): string | null {
    for (const id of this.chain(role, agentId)) if (this.room(id, model, list).ok) return id;
    return null;
  }

  firstWithRoom(candidates: string[], model: string | null, except: string | null = null, list = this.list()): string | null {
    const skip = except === null ? null : this.account(except, list).key;
    for (const id of candidates) {
      if (skip !== null && this.account(id, list).key === skip) continue;
      if (this.room(id, model, list).ok) return id;
    }
    return null;
  }

  until(instanceId: string, model: string | null): string | null {
    const room = this.room(instanceId, model);
    return room.ok ? null : room.until;
  }

  record(instanceId: string, model: string | null, hit: T3Limit, text: string | null = null): AccountHit {
    const account = this.account(instanceId);
    const now = this.now();
    const scope = limitScope(text) ?? limitScope(hit.message);
    const given = hit.resetAt && Date.parse(hit.resetAt) > now ? new Date(Date.parse(hit.resetAt)).toISOString() : null;
    const until = given ?? this.meterReset(account, model) ?? new Date(now + UNKNOWN_LIMIT_MS).toISOString();
    const entry: AccountHit = { key: account.key, scope, until, at: new Date(now).toISOString(), instance: instanceId };
    const kept = this.hits().filter((other) => Date.parse(other.until) > now && !(other.key === entry.key && other.scope === entry.scope));
    this.deps.store.setSetting(ACCOUNT_LIMITS_SETTING, [...kept, entry]);
    this.deps.store.addEvent("account-limit", null, { instance: instanceId, account: account.own ? account.name : "owner", scope, until, model });
    return entry;
  }

  private meterReset(account: Account, model: string | null): string | null {
    const family = modelFamily(model);
    let latest: string | null = null;
    for (const limit of this.meter(account)?.limits ?? []) {
      if (limit.scope && limit.scope !== family) continue;
      if (limit.usedPercent < 100 || !limit.resetsAt || Date.parse(limit.resetsAt) <= this.now()) continue;
      if (latest === null || limit.resetsAt > latest) latest = limit.resetsAt;
    }
    return latest;
  }

  private scopes(role: Role): (string | null)[] {
    return [null, ...(this.deps.agents?.() ?? []).filter((agent) => this.own(role, agent.id) !== null).map((agent) => agent.id)];
  }

  refresh(model: string | null): Moved[] {
    const moves: Moved[] = [];
    for (const role of ["agent", "sub"] as Role[]) {
      for (const agentId of this.scopes(role)) {
        if (!this.enabled(role, agentId)) continue;
        const chain = this.chain(role, agentId);
        const primary = chain[0]!;
        const now = this.pick(role, model, agentId);
        const key = `${role}:${agentId ?? ""}`;
        const before = this.picked.get(key);
        this.picked.set(key, now);
        if (before === undefined || before === now) continue;
        const to = now ?? primary;
        const from = before ?? primary;
        if (to === from) continue;
        const move: Moved = { agentId, role, from, to, until: this.until(from, model), back: chain.indexOf(to) < chain.indexOf(from) };
        moves.push(move);
        const { agentId: _agentId, ...detail } = move;
        this.deps.store.addEvent("fallback-switch", agentId, { ...detail, none: now === null });
      }
    }
    this.refreshBanner(model);
    return moves;
  }

  private away(role: Role, agentId: string | null, model: string | null): Away | null {
    if (!this.enabled(role, agentId)) return null;
    const primary = this.chain(role, agentId)[0]!;
    const room = this.room(primary, model);
    if (room.ok || room.why === "missing") return null;
    const picked = this.pick(role, model, agentId);
    return picked === null || picked === primary ? null : { from: this.account(primary), to: this.account(picked), until: room.until };
  }

  private awayLine(away: Away, who: string): string {
    const when = away.until ? (this.deps.label?.(away.until) ?? away.until) : null;
    const head = away.from.own ? `The usage limit of ${away.from.name} is reached` : "Claude’s usage limit is reached";
    return `${head}${when ? ` until ${when}` : ""}: ${who} on ${away.to.own ? away.to.name : "Claude"} meanwhile.`;
  }

  bannerFor(model: string | null): string | null {
    const shared = this.away("agent", null, model) ?? this.away("sub", null, model);
    const lines = shared ? [this.awayLine(shared, "agents work")] : [];
    for (const { id, name } of this.deps.agents?.() ?? []) {
      const self = this.own("agent", id) ? this.away("agent", id, model) : null;
      const subs = this.own("sub", id) ? this.away("sub", id, model) : null;
      if (self) lines.push(this.awayLine(self, `${name} works`));
      else if (subs) lines.push(this.awayLine(subs, `the sub-agents of ${name} work`));
    }
    return lines.length > 0 ? lines.join(" ") : null;
  }

  refreshBanner(model: string | null): void {
    if (!this.deps.banner) return;
    const text = this.bannerFor(model);
    if (text === this.bannerText) return;
    this.bannerText = text;
    this.deps.banner(text);
  }
}
