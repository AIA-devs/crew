import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { errorText, UserError } from "./errors.ts";
import { ownerName } from "./protocol.ts";
import type { ScheduleRow, Store } from "./store.ts";
import { DAY, durationText, firstAt, MINUTE, nextAfter, parseAt, parseDuration, parseEvery, repeatText, type Rule } from "./when.ts";

export const SCHEDULE_TEXT_MAX = 200;
export const CHECK_MAX = 2000;
export const OPEN_MAX = 50;
export const REMINDER_EVERY_MIN_MS = 15 * MINUTE;
export const WATCH_EVERY_DEFAULT_MS = 5 * MINUTE;
export const WATCH_EVERY_MIN_MS = MINUTE;
export const WATCH_EVERY_MAX_MS = DAY;
export const WATCH_FOR_DEFAULT_MS = 7 * DAY;
export const WATCH_FOR_MAX_MS = 30 * DAY;
export const CHECK_TIMEOUT_MS = 60_000;
export const CHECK_CONCURRENCY = 3;
export const FAIL_STREAK = 3;
export const LATE_MS = 5 * MINUTE;
export const TICK_MS = 15_000;
export const OUTPUT_KEEP = 4000;
export const OUTPUT_LINES = 15;
export const OUTPUT_CHARS = 1500;

export type ScheduleItem = {
  id: string;
  kind: "reminder" | "watch";
  text: string;
  task: string | null;
  createdAt: string;
  nextAt: string | null;
  repeat: string | null;
  every: number | null;
  until: string | null;
  check: string | null;
  lastCheckAt: string | null;
  failing: boolean;
};

export type CheckResult = { exit: number | null; timedOut: boolean; output: string; error?: string };

export type CheckRunner = (command: string, cwd: string, timeoutMs: number, signal?: AbortSignal) => Promise<CheckResult>;

export type SchedulerAgents = {
  readonly list: { id: string; projectRoot: string }[];
  config(agentId: string): { id: string; projectRoot: string };
  queue(agentId: string, text: string, source: "schedule" | "schedule-removed", opts?: { summary?: string }): number;
  kick(agentId: string): Promise<void>;
  usable(agentId: string): boolean;
  stamp(date?: Date): string;
};

export type SchedulerDeps = {
  store: Store;
  agents: SchedulerAgents;
  clock: () => Date;
  timezone: string;
  onChange(agentId: string): void;
  runCheck?: CheckRunner;
  checkTimeoutMs?: number;
  tickMs?: number;
};

export type ReminderInput = { at?: string | null; every?: string | null; until?: string | null; task?: string | null; text: string };
export type WatchInput = { check: string; every?: string | null; for?: string | null; task?: string | null; text: string };

export function itemId(row: Pick<ScheduleRow, "id" | "kind">): string {
  return `${row.kind === "watch" ? "w" : "r"}${row.id}`;
}

function ruleOf(row: ScheduleRow): Rule | null {
  const rule = row.rule as Rule | null;
  if (!rule || typeof rule !== "object") return null;
  if (rule.type === "once" && typeof rule.at === "string") return rule;
  if (rule.type === "weekly" && Array.isArray(rule.days) && typeof rule.time === "string") return rule;
  if (rule.type === "interval" && typeof rule.everyMs === "number" && rule.everyMs > 0) return rule;
  return null;
}

export function scheduleView(row: ScheduleRow): ScheduleItem {
  const rule = ruleOf(row);
  const watch = row.kind === "watch";
  return {
    id: itemId(row),
    kind: row.kind,
    text: row.text,
    task: row.task,
    createdAt: row.createdAt,
    nextAt: row.nextAt,
    repeat: watch || !rule ? null : repeatText(rule),
    every: watch ? row.everyMs : null,
    until: row.untilAt,
    check: watch ? row.check : null,
    lastCheckAt: watch ? row.lastAt : null,
    failing: watch && row.failStreak >= FAIL_STREAK,
  };
}

export function orderSchedules(rows: ScheduleRow[]): ScheduleRow[] {
  const reminders = rows.filter((row) => row.kind === "reminder").sort((a, b) => (a.nextAt ?? "").localeCompare(b.nextAt ?? "") || a.id - b.id);
  const watches = rows.filter((row) => row.kind === "watch").sort((a, b) => a.id - b.id);
  return [...reminders, ...watches];
}

export function scheduleViews(store: Store, agentId: string): ScheduleItem[] {
  return orderSchedules(store.schedules(agentId)).map(scheduleView);
}

function oneLine(text: string): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

function outputTail(output: string): string {
  const lines = output.replace(/\r/g, "").split("\n");
  while (lines.length > 0 && !lines.at(-1)!.trim()) lines.pop();
  let tail = lines.slice(-OUTPUT_LINES).join("\n");
  if (tail.length > OUTPUT_CHARS) tail = `…${tail.slice(-(OUTPUT_CHARS - 1))}`;
  return tail;
}

function quoted(output: string): string[] {
  const tail = outputTail(output);
  return tail ? ["Output, last lines:", ...tail.split("\n").map((line) => `> ${line}`)] : ["(no output)"];
}

function outcome(row: Pick<ScheduleRow, "lastExit" | "lastOutput">, timedOut = false): string {
  if (timedOut) return "timed out";
  if (row.lastExit === null) return "could not run";
  return `exited ${row.lastExit}`;
}

function checkEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELEVENLABS_API_KEY;
  delete env.T3CODE_THREAD_ID;
  const home = homedir();
  const extra = [join(home, ".local", "bin"), join(home, ".local", "share", "mise", "shims"), dirname(process.execPath)].filter((dir) => existsSync(dir));
  env.PATH = [...extra, ...(env.PATH ?? "/usr/local/bin:/usr/bin:/bin").split(":")].filter((dir, index, all) => dir && all.indexOf(dir) === index).join(":");
  return env;
}

export const runShellCheck: CheckRunner = (command, cwd, timeoutMs, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ exit: null, timedOut: false, output: "", error: "Crew is stopping" });
      return;
    }
    let output = "";
    let timedOut = false;
    let settled = false;
    const finish = (result: CheckResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
      resolve(result);
    };
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("bash", ["-c", command], { cwd, env: checkEnv(), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ exit: null, timedOut: false, output: "", error: errorText(error) });
      return;
    }
    const take = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.length > OUTPUT_KEEP * 2) output = output.slice(-OUTPUT_KEEP);
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener("abort", kill, { once: true });
    child.on("error", (error) => finish({ exit: null, timedOut, output: output.slice(-OUTPUT_KEEP), error: errorText(error) }));
    child.on("close", (code) => finish({ exit: timedOut ? null : code, timedOut, output: output.slice(-OUTPUT_KEEP) }));
  });

export class Scheduler {
  private readonly deps: SchedulerDeps;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly running = new Map<number, Promise<void>>();
  private ticking: Promise<void> | null = null;
  private readonly abort = new AbortController();

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
  }

  private get zone(): string {
    return this.deps.timezone;
  }

  private now(): Date {
    return this.deps.clock();
  }

  private stamp(iso: string | Date): string {
    return this.deps.agents.stamp(typeof iso === "string" ? new Date(iso) : iso);
  }

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.deps.tickMs ?? TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.abort.abort();
  }

  async idle(): Promise<void> {
    while (this.ticking || this.running.size > 0) {
      await this.ticking;
      await Promise.all([...this.running.values()]);
    }
  }

  private cleanText(text: string, usage: string): string {
    const clean = oneLine(text);
    if (!clean) throw new UserError(`the text is empty: ${usage}`);
    if (clean.length > SCHEDULE_TEXT_MAX) throw new UserError(`the text is ${clean.length} characters; keep it to one line of at most ${SCHEDULE_TEXT_MAX}`);
    return clean;
  }

  private roomFor(agentId: string): void {
    if (this.deps.store.schedules(agentId).length >= OPEN_MAX) throw new UserError(`you already have ${OPEN_MAX} open reminders and watchers; cancel some first (crew later list, crew watch list)`);
  }

  private same(agentId: string, kind: "reminder" | "watch", text: string, rule: Rule | null, check: string | null): ScheduleRow | null {
    const ruleJson = rule ? JSON.stringify(rule) : null;
    return this.deps.store.schedules(agentId).find((row) => row.kind === kind && row.text === text && (row.rule ? JSON.stringify(row.rule) : null) === ruleJson && row.check === check) ?? null;
  }

  addReminder(agentId: string, input: ReminderInput): { row: ScheduleRow; existed: boolean; text: string } {
    this.deps.agents.config(agentId);
    const usage = 'crew later --at <when> | --every <rule> [--until <when>] [--task <slug>] "<what>"';
    const at = (input.at ?? "").trim();
    const every = (input.every ?? "").trim();
    if (!!at === !!every) throw new UserError(`give exactly one of --at and --every: ${usage}`);
    if (at && input.until) throw new UserError("--until goes with --every only");
    const text = this.cleanText(input.text, usage);
    const now = this.now();
    let rule: Rule;
    if (at) {
      const parsed = parseAt(at, now, this.zone);
      if (!parsed.ok) throw new UserError(parsed.error);
      rule = { type: "once", at: parsed.value.toISOString() };
    } else {
      const parsed = parseEvery(every);
      if (!parsed.ok) throw new UserError(parsed.error);
      rule = parsed.value;
      if (rule.type === "interval" && rule.everyMs < REMINDER_EVERY_MIN_MS) throw new UserError(`a repeating reminder runs at most every ${durationText(REMINDER_EVERY_MIN_MS)}; to wait for something, use crew watch`);
    }
    let untilAt: string | null = null;
    if (input.until) {
      const parsed = parseAt(input.until, now, this.zone);
      if (!parsed.ok) throw new UserError(`--until: ${parsed.error}`);
      untilAt = parsed.value.toISOString();
    }
    const next = firstAt(rule, now, this.zone);
    if (untilAt && next.toISOString() > untilAt) throw new UserError(`--until ${this.stamp(untilAt)} comes before the first time, ${this.stamp(next)}`);
    const task = oneLine(input.task ?? "") || null;
    const existing = this.same(agentId, "reminder", text, rule, null);
    if (existing) return { row: existing, existed: true, text: `${itemId(existing)} already set: ${this.whenLine(existing)}` };
    this.roomFor(agentId);
    const row = this.deps.store.addSchedule({ agentId, kind: "reminder", text, task, rule, check: null, everyMs: null, untilAt, nextAt: next.toISOString() });
    this.deps.store.addEvent("schedule-add", agentId, { id: itemId(row), task, text, rule, until: untilAt, next: row.nextAt });
    this.deps.onChange(agentId);
    const repeat = repeatText(rule);
    return { row, existed: false, text: repeat ? `${itemId(row)} set: ${repeat}${untilAt ? ` until ${this.stamp(untilAt)}` : ""}, first ${this.stamp(next)}` : `${itemId(row)} set for ${this.stamp(next)}` };
  }

  addWatch(agentId: string, input: WatchInput): { row: ScheduleRow; existed: boolean; text: string } {
    this.deps.agents.config(agentId);
    const usage = `crew watch --check '<command: exit 0 = it happened, 1 = not yet>' [--every 5m] [--for 7d] [--task <slug>] "<what>"`;
    const check = (input.check ?? "").trim();
    if (!check) throw new UserError(`--check is required: ${usage}`);
    if (check.length > CHECK_MAX) throw new UserError(`the check is ${check.length} characters; keep it under ${CHECK_MAX} (put a longer one in a script)`);
    const text = this.cleanText(input.text, usage);
    let everyMs = WATCH_EVERY_DEFAULT_MS;
    if (input.every) {
      const parsed = parseDuration(input.every.replace(/^every\s+/i, ""));
      if (parsed === null) throw new UserError(`cannot read --every "${input.every}": use 1m, 5m, 30m, 2h`);
      everyMs = parsed;
    }
    if (everyMs < WATCH_EVERY_MIN_MS || everyMs > WATCH_EVERY_MAX_MS) throw new UserError(`--every must be between ${durationText(WATCH_EVERY_MIN_MS)} and ${durationText(WATCH_EVERY_MAX_MS)}`);
    let forMs = WATCH_FOR_DEFAULT_MS;
    if (input.for) {
      const parsed = parseDuration(input.for);
      if (parsed === null) throw new UserError(`cannot read --for "${input.for}": use 90m, 12h, 3d`);
      forMs = parsed;
    }
    if (forMs > WATCH_FOR_MAX_MS) throw new UserError(`--for is at most ${durationText(WATCH_FOR_MAX_MS)}`);
    if (forMs < everyMs) throw new UserError("--for is shorter than --every: it would never check");
    const task = oneLine(input.task ?? "") || null;
    const existing = this.same(agentId, "watch", text, null, check);
    if (existing) return { row: existing, existed: true, text: `${itemId(existing)} already watching: ${this.whenLine(existing)}` };
    this.roomFor(agentId);
    const now = this.now();
    const untilAt = new Date(now.getTime() + forMs).toISOString();
    const row = this.deps.store.addSchedule({ agentId, kind: "watch", text, task, rule: null, check, everyMs, untilAt, nextAt: now.toISOString() });
    this.deps.store.addEvent("schedule-add", agentId, { id: itemId(row), task, text, check, everyMs, until: untilAt });
    this.deps.onChange(agentId);
    void this.tick();
    return { row, existed: false, text: `${itemId(row)} watching: every ${durationText(everyMs)} until ${this.stamp(untilAt)}, first check now` };
  }

  cancel(agentId: string, id: string, by: "agent" | "andrei"): "done" | "already" | "unknown" {
    this.deps.agents.config(agentId);
    const match = /^([rw])(\d+)$/.exec((id ?? "").trim());
    if (!match) return "unknown";
    const row = this.deps.store.schedule(Number(match[2]));
    if (!row || row.agentId !== agentId || itemId(row) !== `${match[1]}${match[2]}`) return "unknown";
    if (row.doneAt) return "already";
    if (!this.deps.store.closeSchedule(row.id, by)) return "already";
    this.deps.store.addEvent("schedule-cancel", agentId, { id: itemId(row), by });
    this.deps.onChange(agentId);
    if (by === "andrei" && this.deps.agents.usable(agentId)) {
      const kind = row.kind === "watch" ? "watch" : "reminder";
      const text = [
        `[Crew · ${kind} ${itemId(row)} · removed by ${ownerName()} · ${this.stamp(this.now())}]`,
        row.text,
        `(${ownerName()} removed it from your list in Crew, so it will not ${row.kind === "watch" ? "be checked any more" : "fire"}. Update your memory if it counts on it; otherwise reply (silent).)`,
      ].join("\n");
      this.deps.agents.queue(agentId, text, "schedule-removed", { summary: `${ownerName()} removed ${kind} ${itemId(row)}: ${row.text}` });
      void this.deps.agents.kick(agentId).catch(() => {});
    }
    return "done";
  }

  whenLine(row: ScheduleRow): string {
    if (row.kind === "watch") {
      const parts = [`every ${durationText(row.everyMs ?? WATCH_EVERY_DEFAULT_MS)} until ${row.untilAt ? this.stamp(row.untilAt) : "-"}`];
      if (row.lastAt) parts.push(`last check ${this.stamp(row.lastAt)}: ${row.failStreak >= FAIL_STREAK ? `failing (${row.failStreak} in a row, ${outcome(row)})` : row.lastExit === 1 ? "not yet" : outcome(row)}`);
      else parts.push("not checked yet");
      return parts.join(", ");
    }
    const rule = ruleOf(row);
    const repeat = rule ? repeatText(rule) : null;
    const next = row.nextAt ? this.stamp(row.nextAt) : "-";
    if (!repeat) return next;
    return `${repeat}${row.untilAt ? ` until ${this.stamp(row.untilAt)}` : ""}, next ${next}`;
  }

  line(row: ScheduleRow): string {
    return `${itemId(row)} · ${row.task ?? "-"} · ${this.whenLine(row)} · ${row.text}`;
  }

  lines(agentId: string, kind?: "reminder" | "watch"): string[] {
    return orderSchedules(this.deps.store.schedules(agentId))
      .filter((row) => !kind || row.kind === kind)
      .map((row) => this.line(row));
  }

  tick(): Promise<void> {
    if (this.ticking) return this.ticking;
    this.ticking = this.run().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  private async run(): Promise<void> {
    const now = this.now();
    let due: ScheduleRow[];
    try {
      due = this.deps.store.dueSchedules(now.toISOString());
    } catch (error) {
      this.log("schedule-tick-failed", null, { error: errorText(error) });
      return;
    }
    const known = new Set(this.deps.agents.list.map((agent) => agent.id));
    for (const row of due) {
      if (!known.has(row.agentId)) continue;
      try {
        if (row.kind === "reminder") this.fire(row, now);
        else this.watch(row, now);
      } catch (error) {
        this.log("schedule-failed", row.agentId, { id: itemId(row), error: errorText(error) });
      }
    }
  }

  private log(kind: string, agentId: string | null, detail: unknown): void {
    try {
      this.deps.store.addEvent(kind, agentId, detail);
    } catch {}
  }

  private wake(agentId: string, text: string, summary: string): void {
    this.deps.agents.queue(agentId, text, "schedule", { summary });
    void this.deps.agents.kick(agentId).catch(() => {});
  }

  private header(row: ScheduleRow, what: string, now: Date): string {
    return `[Crew · ${what} · ${row.task ? `task «${row.task}» · ` : ""}${this.stamp(now)}]`;
  }

  private fire(row: ScheduleRow, now: Date): void {
    const store = this.deps.store;
    const rule = ruleOf(row);
    const due = new Date(row.nextAt ?? now.toISOString());
    let next = rule ? nextAfter(rule, due, now, this.zone) : null;
    let ended = false;
    if (next && row.untilAt && next.toISOString() > row.untilAt) {
      next = null;
      ended = true;
    }
    const fired = store.tx(() => {
      const fresh = store.schedule(row.id);
      if (!fresh || fresh.doneAt || fresh.nextAt !== row.nextAt) return false;
      store.updateSchedule(row.id, { runs: fresh.runs + 1, lastAt: now.toISOString(), nextAt: next ? next.toISOString() : null });
      if (!next) store.closeSchedule(row.id, rule?.type === "once" ? "fired" : "ended", now.toISOString());
      return true;
    });
    if (!fired) return;
    const late = now.getTime() - due.getTime() > LATE_MS;
    const repeat = rule ? repeatText(rule) : null;
    const notes: string[] = [];
    if (late) notes.push(`It was due ${this.stamp(due)}; Crew was not running then, so it comes late.`);
    notes.push(`You set it ${this.stamp(row.createdAt)}.`);
    if (!repeat) notes.push("It was a one-time reminder and is now off your list.");
    else if (next) notes.push(`It repeats ${repeat}; next ${this.stamp(next)}. crew later cancel ${itemId(row)} stops it.`);
    else notes.push(`It repeated ${repeat}${ended && row.untilAt ? ` until ${this.stamp(row.untilAt)}` : ""}; this was the last time, and it is now off your list.`);
    const text = [this.header(row, `reminder ${itemId(row)}`, now), row.text, `(${notes.join(" ")})`].join("\n");
    this.log("schedule-fired", row.agentId, { id: itemId(row), due: row.nextAt, next: next?.toISOString() ?? null, late });
    this.wake(row.agentId, text, `reminder ${itemId(row)}: ${row.text}`);
    this.deps.onChange(row.agentId);
  }

  private watch(row: ScheduleRow, now: Date): void {
    if (this.running.has(row.id) || this.abort.signal.aborted) return;
    if (row.untilAt && row.untilAt <= now.toISOString()) {
      this.expire(row, now);
      return;
    }
    if (this.running.size >= CHECK_CONCURRENCY) return;
    const run = this.check(row).finally(() => {
      this.running.delete(row.id);
    });
    this.running.set(row.id, run);
  }

  private expire(row: ScheduleRow, now: Date): void {
    if (!this.deps.store.closeSchedule(row.id, "expired", now.toISOString())) return;
    const last = row.lastAt ? `The last check ${outcome(row)}${row.lastExit === 1 ? " (not yet)" : ""}.` : "It was never checked.";
    const text = [
      this.header(row, `watch ${itemId(row)} · expired`, now),
      row.text,
      `(The condition never held: Crew checked ${row.runs} time${row.runs === 1 ? "" : "s"} from ${this.stamp(row.createdAt)}, every ${durationText(row.everyMs ?? WATCH_EVERY_DEFAULT_MS)}. ${last} The watcher is now off your list; set a new one with crew watch if it still matters.)`,
      ...(row.lastAt && row.lastOutput ? quoted(row.lastOutput) : []),
    ].join("\n");
    this.log("schedule-expired", row.agentId, { id: itemId(row), checks: row.runs });
    this.wake(row.agentId, text, `watch ${itemId(row)} expired: ${row.text}`);
    this.deps.onChange(row.agentId);
  }

  private cwd(agentId: string): string {
    try {
      const root = this.deps.agents.config(agentId).projectRoot;
      if (existsSync(root)) return root;
    } catch {}
    return homedir();
  }

  private async check(row: ScheduleRow): Promise<void> {
    const runner = this.deps.runCheck ?? runShellCheck;
    const timeout = this.deps.checkTimeoutMs ?? CHECK_TIMEOUT_MS;
    let result: CheckResult;
    try {
      result = await runner(row.check ?? "false", this.cwd(row.agentId), timeout, this.abort.signal);
    } catch (error) {
      result = { exit: null, timedOut: false, output: "", error: errorText(error) };
    }
    if (this.abort.signal.aborted) return;
    const store = this.deps.store;
    const fresh = store.schedule(row.id);
    if (!fresh || fresh.doneAt) return;
    const now = this.now();
    const output = result.error && !result.output ? result.error : result.output;
    const met = result.exit === 0;
    const failed = !met && result.exit !== 1;
    const failStreak = failed ? fresh.failStreak + 1 : 0;
    const runs = fresh.runs + 1;
    let next = new Date(now.getTime() + (fresh.everyMs ?? WATCH_EVERY_DEFAULT_MS));
    if (fresh.untilAt && next.toISOString() > fresh.untilAt) next = new Date(fresh.untilAt);
    store.updateSchedule(row.id, { runs, lastAt: now.toISOString(), lastExit: result.exit, lastOutput: output.slice(-OUTPUT_KEEP), failStreak, nextAt: met ? null : next.toISOString() });
    const after = { ...fresh, runs, lastExit: result.exit, lastOutput: output, failStreak, lastAt: now.toISOString() };
    if (met) {
      if (!store.closeSchedule(row.id, "met", now.toISOString())) return;
      const text = [
        this.header(after, `watch ${itemId(after)} · condition met`, now),
        after.text,
        `(Crew checked every ${durationText(after.everyMs ?? WATCH_EVERY_DEFAULT_MS)} since ${this.stamp(after.createdAt)}; check ${runs} exited 0. The watcher is now off your list.)`,
        ...quoted(output),
      ].join("\n");
      this.log("schedule-met", row.agentId, { id: itemId(after), checks: runs });
      this.wake(row.agentId, text, `watch ${itemId(after)} condition met: ${after.text}`);
    } else if (failStreak === FAIL_STREAK) {
      const how = result.timedOut ? `timed out after ${Math.round(timeout / 1000)} s` : result.exit === null ? `could not run${result.error ? ` (${oneLine(result.error).slice(0, 200)})` : ""}` : `exited ${result.exit}`;
      const text = [
        this.header(after, `watch ${itemId(after)} · check failing`, now),
        after.text,
        `(The last ${FAIL_STREAK} checks failed; the latest ${how}. Exit 0 means it happened, 1 not yet; anything else counts as a failed check. Crew keeps checking every ${durationText(after.everyMs ?? WATCH_EVERY_DEFAULT_MS)} until ${after.untilAt ? this.stamp(after.untilAt) : "-"}. To fix it: crew watch cancel ${itemId(after)}, then a new crew watch. The check: ${after.check})`,
        ...quoted(output),
      ].join("\n");
      this.log("schedule-failing", row.agentId, { id: itemId(after), exit: result.exit, timedOut: result.timedOut });
      this.wake(row.agentId, text, `watch ${itemId(after)} check failing: ${after.text}`);
    }
    this.deps.onChange(row.agentId);
  }
}

