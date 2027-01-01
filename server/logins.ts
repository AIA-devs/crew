import { resolve } from "node:path";
import type { Store } from "./store.ts";
import type { T3, T3Run } from "./t3/types.ts";

export type SignIn = "ok" | "missing" | "refused" | "expired" | "unsure";
export type LostWhy = "missing" | "refused" | "repeated" | "trial";
export type LoginAccount = { home: string; name: string; own: boolean };
export type LoginRing = { callId: string | null; count: number; nextAt: string | null };
export type LoginAlarm = { agentId: string; messageId: number; ring: LoginRing; waiting: string[] };

export type LoginEntry = LoginAccount & {
  state: "checking" | "lost" | "released";
  since: string;
  why: LostWhy | null;
  rounds: number;
  waited: boolean;
  refused: boolean;
  releasedAt: string | null;
  checkAt: string | null;
  trialAt: string | null;
  trial: { threadId: string; at: string } | null;
  openedAt: string | null;
  trials: number;
  alarm: LoginAlarm | null;
};

export const LOGINS_SETTING = "lostLogins";
export const CHECK_MS = 60_000;
export const REFUSED_CHECK_MS = 5 * 60_000;
export const REFUSED_AGAIN_MS = 15_000;
export const FIRST_TRIAL_MS = 30_000;
export const SECOND_ROUND_MS = 60_000;
export const ODD_ROUNDS = 3;
export const TRIAL_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];
export const TRIAL_STUCK_MS = 10 * 60_000;
export const FORGET_MS = 60 * 60_000;

const LOGIN_TEXT = /^(?:Failed to authenticate\b|OAuth (?:session|token)\b[^\n]*\b(?:expired|revoked)\b|Not logged in\b|Invalid API key\b)|\bPlease run \/login\b/i;

export function isLoginText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= 600 && LOGIN_TEXT.test(trimmed);
}

export function loginLost(t3: T3, run: T3Run): boolean {
  if (run.status !== "failed") return false;
  if (t3.loginFailure?.(run.runId)) return true;
  return isLoginText(t3.finalAssistantText(run.runId) ?? "");
}

export const LOGIN_RESUME_HEAD = "[Crew · after a lost login]";
export const LOGIN_RESUME_LINE = "Claude's login was lost, which stopped your previous turn: continue where you left off, and answer what has no answer yet.";
export const LOGIN_WAITING_LINE = "Without an answer, oldest first (it may also stand above):";

export function loginResumeText(kind: "agent" | "sub", waiting: string[]): string {
  const head = kind === "agent" ? `${LOGIN_RESUME_HEAD}\n${LOGIN_RESUME_LINE}` : `[Crew] ${LOGIN_RESUME_LINE}`;
  return waiting.length > 0 ? `${head}\n${LOGIN_WAITING_LINE}\n\n${waiting.join("\n\n")}` : head;
}

export function loginSwitchText(from: string, to: string): string {
  return `[Crew] The Claude login of ${from} is lost, which stopped your previous turn. Crew moved this thread to ${to}: continue where you left off, and answer what has no answer yet.`;
}

export type LoginsDeps = {
  store: Pick<Store, "setting" | "setSetting" | "addEvent">;
  clock(): Date;
  account(instanceId: string): LoginAccount;
  used(home: string): boolean;
  signIn(home: string): Promise<SignIn>;
  mark(home: string): string | null;
  paused(home: string): string[];
  ready(home: string, threadId: string | null): void;
  working(threadId: string, since: string, home: string): boolean;
  changed?(): void;
};

function isEntry(value: unknown): value is LoginEntry {
  const entry = value as LoginEntry;
  return typeof entry === "object" && entry !== null && typeof entry.home === "string" && typeof entry.name === "string" && typeof entry.since === "string" && (entry.state === "checking" || entry.state === "lost" || entry.state === "released");
}

export class Logins {
  private readonly deps: LoginsDeps;
  private readonly checks = new Map<string, Promise<void>>();
  private readonly marks = new Map<string, string | null>();

  constructor(deps: LoginsDeps) {
    this.deps = deps;
  }

  private read(): Record<string, LoginEntry> {
    const raw = this.deps.store.setting(LOGINS_SETTING);
    const out: Record<string, LoginEntry> = {};
    if (raw && typeof raw === "object") for (const value of Object.values(raw as Record<string, unknown>)) if (isEntry(value)) out[value.home] = value;
    return out;
  }

  private write(entry: LoginEntry): LoginEntry {
    this.deps.store.setSetting(LOGINS_SETTING, { ...this.read(), [entry.home]: entry });
    return entry;
  }

  private drop(home: string): void {
    const { [home]: _gone, ...rest } = this.read();
    this.deps.store.setSetting(LOGINS_SETTING, rest);
    this.marks.delete(home);
  }

  private now(): number {
    return this.deps.clock().getTime();
  }

  private at(ms = 0): string {
    return new Date(this.now() + ms).toISOString();
  }

  private log(kind: string, entry: LoginEntry, detail: Record<string, unknown> = {}): void {
    this.deps.store.addEvent(kind, null, { account: entry.own ? entry.name : "owner", ...detail });
  }

  list(): LoginEntry[] {
    return Object.values(this.read());
  }

  lost(): LoginEntry[] {
    return this.list().filter((entry) => entry.state === "lost");
  }

  get(home: string): LoginEntry | null {
    return this.read()[resolve(home)] ?? null;
  }

  watching(): boolean {
    return this.list().length > 0;
  }

  home(instanceId: string): string {
    return this.deps.account(instanceId).home;
  }

  private gated(entry: LoginEntry | null): entry is LoginEntry {
    return entry !== null && entry.state !== "released" && entry.openedAt === null;
  }

  heldHome(home: string, threadId: string | null = null): boolean {
    const entry = this.get(home);
    return this.gated(entry) && (threadId === null || entry.trial?.threadId !== threadId);
  }

  holds(instanceId: string, threadId: string | null = null): boolean {
    return this.watching() && this.heldHome(this.home(instanceId), threadId);
  }

  lostOn(instanceId: string): LoginEntry | null {
    const entry = this.watching() ? this.get(this.home(instanceId)) : null;
    return entry?.state === "lost" ? entry : null;
  }

  setAlarm(home: string, alarm: LoginAlarm | null): void {
    const entry = this.get(home);
    if (entry) this.write({ ...entry, alarm });
  }

  failed(instanceId: string, threadId: string, run: T3Run): string {
    const account = this.deps.account(instanceId);
    const entry = this.get(account.home);
    this.deps.store.addEvent("login-failure", null, { threadId, runId: run.runId, instance: instanceId, state: entry?.state ?? null });
    if (entry === null || entry.state === "released") {
      if (entry?.releasedAt && run.requestedAt <= entry.releasedAt) return account.home;
      this.write({
        ...account,
        state: "checking",
        since: run.completedAt ?? this.at(),
        why: null,
        rounds: (entry?.rounds ?? 0) + 1,
        waited: false,
        refused: false,
        releasedAt: null,
        checkAt: this.at(),
        trialAt: null,
        trial: null,
        openedAt: null,
        trials: 0,
        alarm: null,
      });
      return account.home;
    }
    if (entry.trial?.threadId === threadId && run.requestedAt >= entry.trial.at) this.trialFailed(entry);
    else if (entry.openedAt !== null && run.requestedAt >= entry.openedAt) this.trialFailed(entry);
    return account.home;
  }

  worked(instanceId: string, threadId: string, run: T3Run): void {
    const entry = this.watching() ? this.get(this.home(instanceId)) : null;
    if (!entry) return;
    if (entry.state === "released") return;
    if (entry.trial?.threadId === threadId && run.requestedAt >= entry.trial.at) this.release(entry, "a turn went through");
    else if (entry.openedAt !== null && run.requestedAt >= entry.openedAt) this.release(entry, "a turn went through");
  }

  private trialFailed(entry: LoginEntry): void {
    const trials = entry.trials + 1;
    const next = { ...entry, trial: null, openedAt: null, trials, trialAt: this.at(TRIAL_BACKOFF_MS[Math.min(trials, TRIAL_BACKOFF_MS.length) - 1]!) };
    this.log("login-trial-failed", entry, { trials });
    if (entry.state === "lost") this.write(next);
    else this.lose(next, "trial");
  }

  private lose(entry: LoginEntry, why: LostWhy): void {
    this.write({ ...entry, state: "lost", why, checkAt: this.at(why === "refused" ? REFUSED_CHECK_MS : CHECK_MS) });
    this.log("login-lost", entry, { why, since: entry.since, rounds: entry.rounds });
    this.deps.changed?.();
  }

  private release(entry: LoginEntry, how: string): void {
    const lost = entry.state === "lost";
    this.write({ ...entry, state: "released", rounds: lost ? 0 : entry.rounds, releasedAt: this.at(), checkAt: null, trialAt: null, trial: null, openedAt: null });
    if (lost) this.deps.ready(entry.home, null);
    this.log(lost ? "login-back" : "login-odd-failure", entry, { how, rounds: entry.rounds });
    this.deps.changed?.();
  }

  private moved(home: string): boolean {
    const mark = this.deps.mark(home);
    const known = this.marks.has(home);
    const before = this.marks.get(home) ?? null;
    this.marks.set(home, mark);
    return known && before !== mark;
  }

  tick(): void {
    for (const entry of this.list()) {
      if (entry.state === "released") {
        if (this.now() - Date.parse(entry.releasedAt ?? entry.since) > FORGET_MS) this.drop(entry.home);
        continue;
      }
      if (!this.deps.used(entry.home)) {
        this.log("login-unused", entry);
        this.drop(entry.home);
        this.deps.changed?.();
        continue;
      }
      if (this.checks.has(entry.home)) continue;
      const first = !this.marks.has(entry.home);
      const moved = this.moved(entry.home);
      if (moved || first || entry.checkAt === null || Date.parse(entry.checkAt) <= this.now()) this.check(entry.home, moved);
      else this.tryTurn(entry);
    }
  }

  private tryTurn(entry: LoginEntry): void {
    if (entry.trial) {
      if (this.deps.working(entry.trial.threadId, entry.trial.at, entry.home)) this.release(entry, "a turn is running");
      else if (this.now() - Date.parse(entry.trial.at) > TRIAL_STUCK_MS) this.write({ ...entry, trial: null, trialAt: this.at(TRIAL_BACKOFF_MS[0]) });
      return;
    }
    if (entry.openedAt !== null || entry.trialAt === null || Date.parse(entry.trialAt) > this.now()) return;
    const threadId = this.deps.paused(entry.home)[0] ?? null;
    this.write({ ...entry, trialAt: null, ...(threadId === null ? { openedAt: this.at() } : { trial: { threadId, at: this.at() } }) });
    if (threadId !== null) this.deps.ready(entry.home, threadId);
    this.log("login-trial", entry, { threadId, trials: entry.trials });
  }

  private check(home: string, moved: boolean): void {
    const work = this.deps
      .signIn(home)
      .catch((): SignIn => "unsure")
      .then((signIn) => {
        const entry = this.get(home);
        if (entry && entry.state !== "released") this.checked(entry, signIn, moved);
      })
      .catch((error: Error) => this.deps.store.addEvent("login-check-failed", null, { error: error.message }))
      .finally(() => {
        this.checks.delete(home);
      });
    this.checks.set(home, work);
  }

  private checked(entry: LoginEntry, signIn: SignIn, moved: boolean): void {
    this.log("login-check", entry, { signIn, state: entry.state, moved });
    const soon = { ...entry, checkAt: this.at(CHECK_MS), refused: signIn === "refused" };
    if (signIn === "ok") {
      if (entry.state === "lost") {
        if (moved || (entry.why !== "repeated" && entry.why !== "trial")) this.release(entry, "the sign-in is accepted");
        else this.write({ ...soon, trialAt: entry.trial || entry.openedAt ? entry.trialAt : (entry.trialAt ?? this.nextTrial(entry)) });
        return;
      }
      if (entry.rounds >= ODD_ROUNDS) this.lose(soon, "repeated");
      else if (entry.rounds > 1 && !entry.waited) this.write({ ...soon, waited: true, checkAt: this.at(SECOND_ROUND_MS) });
      else this.release(entry, "the sign-in is accepted");
      return;
    }
    if (signIn === "missing" || signIn === "refused") {
      const closed = { ...soon, trialAt: null, trial: null, openedAt: null, checkAt: this.at(signIn === "refused" ? REFUSED_CHECK_MS : CHECK_MS) };
      if (entry.state === "lost") this.write(closed);
      else if (signIn === "refused" && !entry.refused) this.write({ ...closed, checkAt: this.at(REFUSED_AGAIN_MS) });
      else this.lose(closed, signIn);
      return;
    }
    if (entry.trial || entry.openedAt) this.write(soon);
    else this.write({ ...soon, trialAt: moved && entry.state === "lost" ? this.at() : (entry.trialAt ?? this.nextTrial(entry)) });
  }

  private nextTrial(entry: LoginEntry): string {
    if (entry.trials === 0) return this.at(FIRST_TRIAL_MS);
    return this.at(TRIAL_BACKOFF_MS[Math.min(entry.trials, TRIAL_BACKOFF_MS.length) - 1]);
  }

  async settled(): Promise<void> {
    while (this.checks.size > 0) await Promise.all(this.checks.values());
  }
}
