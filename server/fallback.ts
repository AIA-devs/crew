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

export type Account = { key: string; home: string; own: boolean; name: string };

export type Room = { ok: true } | { ok: false; until: string | null; why: "limit" | "meter" | "missing" };

export type AccountHit = { key: string; scope: string | null; until: string; at: string; instance: string };

export type Moved = { role: Role; from: string; to: string; until: string | null; back: boolean };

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

export function movedNote(input: { from: Account; to: Account; toLabel: string; until: string | null; back: boolean; stamp: (iso: string) => string }): string {
  const head = input.back
    ? `[Crew · moved] ${accountTitle(input.to)} has room again, so this thread runs on ${input.toLabel} again, with its context.`
    : `[Crew · moved] The usage limit of ${accountTitle(input.from)} is reached${input.until ? ` until ${input.stamp(input.until)}` : ""}, so this thread now runs on ${input.toLabel}, with its context.`;
  return input.to.own ? `${head} ${ownProfileNote()}` : head;
}

export function movedResumeText(input: { from: Account; to: Account; toLabel: string; until: string | null; stamp: (iso: string) => string }): string {
  const reset = input.until ? `, which resets ${input.stamp(input.until)}` : "";
  const text = `Your previous turn stopped on the usage limit of ${accountTitle(input.from)}${reset}. Crew moved this thread to ${input.toLabel} with its context: continue where you left off.`;
  return input.to.own ? `${text} ${ownProfileNote()}` : text;
}

export type FallbackDeps = {
  store: Pick<Store, "setting" | "setSetting" | "addEvent">;
  clock: () => Date;
  chains: Record<Role, string[]>;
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
  private picked: Partial<Record<Role, string | null>> = {};
  private bannerText: string | null = null;

  constructor(deps: FallbackDeps) {
    this.deps = deps;
  }

  chain(role: Role): string[] {
    return this.deps.chains[role];
  }

  enabled(role: Role): boolean {
    return this.chain(role).length > 1;
  }

  inChain(role: Role, id: string | null | undefined): boolean {
    return id !== null && id !== undefined && this.chain(role).includes(id);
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

  account(instanceId: string): Account {
    const list = this.list();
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

  room(instanceId: string, model: string | null): Room {
    const list = this.list();
    if (list !== null) {
      const found = list.find((item) => item.id === instanceId);
      if (!found || found.driver !== CLAUDE_DRIVER) return { ok: false, until: null, why: "missing" };
    }
    const account = this.account(instanceId);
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

  pick(role: Role, model: string | null): string | null {
    for (const id of this.chain(role)) if (this.room(id, model).ok) return id;
    return null;
  }

  firstWithRoom(candidates: string[], model: string | null, except: string | null = null): string | null {
    const skip = except === null ? null : this.account(except).key;
    for (const id of candidates) {
      if (skip !== null && this.account(id).key === skip) continue;
      if (this.room(id, model).ok) return id;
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

  refresh(model: string | null): Moved[] {
    const moves: Moved[] = [];
    const roles: Role[] = ["agent", "sub"];
    for (const role of roles) {
      if (!this.enabled(role)) continue;
      const primary = this.chain(role)[0]!;
      const now = this.pick(role, model);
      const before = this.picked[role];
      this.picked[role] = now;
      if (before === undefined || before === now) continue;
      const to = now ?? primary;
      const from = before ?? primary;
      if (to === from) continue;
      const move: Moved = { role, from, to, until: this.until(from, model), back: this.chain(role).indexOf(to) < this.chain(role).indexOf(from) };
      moves.push(move);
      this.deps.store.addEvent("fallback-switch", null, { ...move, none: now === null });
    }
    this.refreshBanner(model);
    return moves;
  }

  bannerFor(model: string | null): string | null {
    for (const role of ["agent", "sub"] as Role[]) {
      if (!this.enabled(role)) continue;
      const primary = this.chain(role)[0]!;
      const room = this.room(primary, model);
      if (room.ok || room.why === "missing") continue;
      const picked = this.pick(role, model);
      if (picked === null || picked === primary) continue;
      const from = this.account(primary);
      const to = this.account(picked);
      const when = room.until ? (this.deps.label?.(room.until) ?? room.until) : null;
      const head = from.own ? `The usage limit of ${from.name} is reached` : "Claude’s usage limit is reached";
      return `${head}${when ? ` until ${when}` : ""}: agents work on ${to.own ? to.name : "Claude"} meanwhile.`;
    }
    return null;
  }

  refreshBanner(model: string | null): void {
    if (!this.deps.banner) return;
    const text = this.bannerFor(model);
    if (text === this.bannerText) return;
    this.bannerText = text;
    this.deps.banner(text);
  }
}
