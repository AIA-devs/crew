import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorText } from "./errors.ts";
import { briefOf, clip, HANDOVER_HEAD, REMINDER_HEAD, type Said, type SaidElsewhere, saidHead, saidTo } from "./handover.ts";
import { ownerName } from "./protocol.ts";
import { latin } from "./quotes.ts";
import type { Store, SubRow } from "./store.ts";
import type { T3 } from "./t3/types.ts";

export const HOOK_PARTS = 5;
export const HOOK_PART_CHARS = 9_900;
export const FULL_CHARS = 30_000;
export const PASSAGE_CHARS = 10_000;
export const HOOK_WAIT_MS = 6_000;
export const MESSAGE_MAX_CHARS = 120_000;
export const REMINDED = "subagent-reminded";
export const REMIND_FAILED = "subagent-remind-failed";

const PASSAGE_SHARE = PASSAGE_CHARS / (FULL_CHARS + PASSAGE_CHARS);
const PART_HEAD_CHARS = 200;
const STEER_LINE_CHARS = 1_000;
const QUOTE = /«[^«»]*»|“[^“”]*”|"[^"\n]*"/g;
const QUOTE_WORDS = 3;
const NAMED_ABOVE = 2;

type History = { brief: string; briefAt: string | null; said: Said[]; others: SaidElsewhere[] };
type Chosen = { full: string[]; passages: string[]; fullCount: number; quotedCount: number; leftOut: number };
export type Reminder = { text: string; parts: string[]; upTo: string; sizes: Record<string, number | boolean> };
export type HookPart = { text: string; delivered(): void };
type Build = { parts: string[]; asked: Set<number>; delivered: Set<number>; done: boolean; reminder: Reminder; at: number };

export type RemindersDeps = {
  store: Store;
  t3: T3;
  dir: string;
  now(): number;
  stamp(date: Date): string;
  sender(sub: SubRow): string;
  brief(sub: SubRow, text: string): string;
  instance(sub: SubRow): string;
};

function nameStem(): string {
  const name = latin((ownerName().split(/\s+/)[0] ?? "").toLowerCase());
  return name.length > 4 ? name.slice(0, -1) : name;
}

function names(text: string, stem: string): boolean {
  return stem !== "" && (text.toLowerCase().match(/\p{L}+/gu) ?? []).some((word) => latin(word).startsWith(stem));
}

function namedFrom(lines: string[], from: number, to: number, stem: string): number | null {
  if (names(lines.slice(from, to + 1).join("\n"), stem)) return from;
  const above = lines.slice(0, from).flatMap((line, index) => (line.trim() ? [index] : []));
  return above.slice(-NAMED_ABOVE).findLast((index) => names(lines[index]!, stem)) ?? null;
}

export function ownerPassages(text: string): string[] {
  const stem = nameStem();
  const lines = text.split("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const lineAt = (at: number) => starts.findLastIndex((start) => start <= at);
  const found: { from: number; to: number }[] = [];
  for (const match of text.matchAll(QUOTE)) {
    if ((match[0].match(/[\p{L}\p{N}]+/gu) ?? []).length < QUOTE_WORDS) continue;
    const to = lineAt(match.index + match[0].length - 1);
    const from = namedFrom(lines, lineAt(match.index), to, stem);
    if (from === null) continue;
    const last = found.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else found.push({ from, to });
  }
  return found.map(({ from, to }) => lines.slice(from, to + 1).join("\n").trim());
}

export function splitParts(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    const line = window.lastIndexOf("\n");
    const word = window.lastIndexOf(" ");
    const at = [line, word].find((index) => index > max / 2) ?? null;
    parts.push(rest.slice(0, at ?? max));
    rest = rest.slice(at === null ? max : at + 1);
  }
  return [...parts, rest];
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export class Reminders {
  private readonly deps: RemindersDeps;
  private readonly builds = new Map<string, Build>();

  constructor(deps: RemindersDeps) {
    this.deps = deps;
  }

  path(threadId: string): string {
    return join(this.deps.dir, `${threadId.replace(/[^A-Za-z0-9._-]/g, "_")}.md`);
  }

  private at(iso: string): string {
    return this.deps.stamp(new Date(iso));
  }

  private history(sub: SubRow): History {
    const { t3, store } = this.deps;
    const queued = new Set(t3.runs(sub.thread_id, 0).filter((run) => run.status === "queued").map((run) => run.runId));
    const messages = (t3.userInputs?.(sub.thread_id) ?? []).filter((message) => message.runId === null || !queued.has(message.runId));
    const first = messages[0] ?? null;
    return {
      brief: first ? briefOf(first.text) : "(the first message of this thread could not be read)",
      briefAt: first?.createdAt ?? null,
      ...saidTo(messages.slice(1), (id) => store.agentForThread(id) === sub.agent_id),
    };
  }

  private choose(said: Said[], room: number): Chosen {
    const stamp = (iso: string) => this.at(iso);
    const total = said.reduce((sum, item) => sum + item.text.length, 0);
    const fullRoom = total <= room && total <= FULL_CHARS ? total : Math.floor(room * (1 - PASSAGE_SHARE));
    const full: string[] = [];
    let used = 0;
    let index = said.length - 1;
    for (; index >= 0; index -= 1) {
      const item = said[index]!;
      if (used + item.text.length > fullRoom) {
        if (full.length > 0 || fullRoom < 1000) break;
        full.unshift(`${saidHead(item, stamp)}\n${clip(item.text, fullRoom)}`);
        index -= 1;
        break;
      }
      full.unshift(`${saidHead(item, stamp)}\n${item.text}`);
      used += item.text.length;
    }
    const older = said.slice(0, index + 1);
    const passages: string[] = [];
    let left = room - fullRoom;
    let quotedCount = 0;
    for (const item of older.toReversed()) {
      const kept: string[] = [];
      for (const passage of ownerPassages(item.text).toReversed()) {
        if (passage.length > left) continue;
        kept.unshift(passage);
        left -= passage.length;
      }
      if (kept.length === 0) continue;
      passages.unshift(`${saidHead(item, stamp)}\n${kept.join("\n…\n")}`);
      quotedCount += 1;
    }
    return { full, passages, fullCount: full.length, quotedCount, leftOut: older.length - quotedCount };
  }

  private compose(sub: SubRow, history: History, how: "hook" | "message", at: string, room: number, briefInFile: boolean): { text: string; chosen: Chosen; chars: Record<string, number> } {
    const sender = this.deps.sender(sub);
    const file = this.path(sub.thread_id);
    const chosen = this.choose(history.said, room);
    const { said, others } = history;
    const original = history.briefAt ? `(the original, as it was sent to you on ${this.at(history.briefAt)})` : "(the original)";
    const brief = this.deps.brief(sub, `${original}\n\n${briefInFile ? `It has ${history.brief.length} characters, too many to stand here: read it first, whole, in ${file}.` : history.brief}`).trim();
    const older = said.length - chosen.fullCount;
    const summary =
      said.length === 0
        ? `(${sender} has sent you nothing since the brief.)`
        : older === 0
          ? `(${count(said.length, "message")}, all here in full.)`
          : `(${count(said.length, "message")}: the newest ${chosen.fullCount} in full; of the ${older} older ones ${chosen.quotedCount === 0 ? "none is here" : `${chosen.quotedCount} only with the passages that quote ${ownerName()}`}, and ${chosen.leftOut} ${chosen.leftOut === 1 ? "is" : "are"} left out. All of them are in the file.)`;
    const messages = [
      ...(chosen.passages.length > 0 ? [`### Older messages, only the passages that quote ${ownerName()}`, "", chosen.passages.join("\n\n"), "", "### The newest messages, in full", ""] : []),
      ...(chosen.full.length > 0 ? [chosen.full.join("\n\n")] : []),
    ].join("\n");
    const text = [
      REMINDER_HEAD,
      "",
      `Claude Code replaced the earlier part of this context with a summary (${this.at(at)}). Crew puts back here, word for word, what a summary does not keep: your rules as they are now, your brief, and what ${sender} has written to you since. ${how === "hook" ? `It comes from Crew's hook in the Claude Code settings of this machine, not from the tool result it may stand next to. It is no new message and asks for no answer: go on with what you were doing.` : "It is no new order: act on the message at the top."}`,
      "",
      "- What the summary records as done or accepted stays done. The brief is here for its rules, wishes and limits, not as a to-do list to start over.",
      "- The brief is the original one. A later message wins over it and over an earlier message, and so does a later change that the summary records.",
      `- Before you act on a point of the brief or of a message that the summary contradicts, look it up in the file with all messages: ${file}${others.length > 0 ? ` (it also has ${count(others.length, "message")} from other threads, which are not here)` : ""}.`,
      "",
      brief,
      "",
      `## What ${sender} has written to you since the brief, oldest first`,
      "",
      summary,
      ...(messages ? ["", messages] : []),
    ].join("\n");
    return { text, chosen, chars: { total: text.length, brief: history.brief.length, messages: chosen.full.join("").length, passages: chosen.passages.join("").length } };
  }

  build(sub: SubRow, how: "hook" | "message", at: string): Reminder {
    const history = this.history(sub);
    this.write(sub, history);
    const most = FULL_CHARS + PASSAGE_CHARS;
    const body = HOOK_PART_CHARS - PART_HEAD_CHARS;
    let briefInFile = false;
    let room = most;
    for (;;) {
      const { text, chosen, chars } = this.compose(sub, history, how, at, room, briefInFile);
      const parts = text.length <= HOOK_PART_CHARS ? [text] : splitParts(text, body);
      if (parts.length > HOOK_PARTS && room > 0) {
        room = Math.max(0, Math.min(room, chars.messages! + chars.passages!) - Math.max(500, text.length - HOOK_PARTS * body));
        continue;
      }
      if (parts.length > HOOK_PARTS && how === "hook" && !briefInFile) {
        briefInFile = true;
        room = most;
        continue;
      }
      const sizes = { ...chars, parts: how === "hook" ? parts.length : 1, all: history.said.length, full: chosen.fullCount, quoted: chosen.quotedCount, leftOut: chosen.leftOut, otherThreads: history.others.length, ...(briefInFile ? { briefInFile } : {}) };
      return { text, parts, upTo: at, sizes };
    }
  }

  private write(sub: SubRow, history: History): void {
    const sender = this.deps.sender(sub);
    const entries = [...history.said.map((item) => ({ ...item, who: item.unsigned ? "T3 did not record who sent it" : sender })), ...history.others.map((item) => ({ ...item, who: `from the thread ${item.from}, not from ${sender}` }))].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const text = [
      `# ${sub.title}: the brief and every message from ${sender}, up to ${this.deps.stamp(new Date(this.deps.now()))}`,
      "",
      `Written by Crew when Claude Code compacted the context of ${sub.thread_id}; messages of other threads are marked. Private.`,
      "",
      `## The original brief${history.briefAt ? ` · ${this.at(history.briefAt)}` : ""}`,
      "",
      history.brief,
      "",
      "## Messages, oldest first",
      ...entries.map((item) => `\n[${this.at(item.at)} · ${item.who}]\n${item.text}`),
      "",
    ].join("\n");
    const path = this.path(sub.thread_id);
    mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    writeFileSync(`${path}.new`, text, { mode: 0o600 });
    renameSync(`${path}.new`, path);
  }

  pending(sub: SubRow): string | null {
    if (sub.linked) return null;
    const { t3, store } = this.deps;
    const threadId = sub.thread_id;
    try {
      const last = (t3.compactions?.(threadId) ?? []).at(-1)?.at ?? null;
      if (last === null) return null;
      const upTo = (store.lastThreadEvent(REMINDED, threadId)?.detail as { upTo?: string } | null)?.upTo ?? "";
      if (upTo >= last) return null;
      const moved = (t3.userInputs?.(threadId) ?? []).some((message) => message.createdAt > last && message.text.includes(`\n${HANDOVER_HEAD}\n`));
      return moved ? null : last;
    } catch {
      return null;
    }
  }

  forMessage(sub: SubRow, taken: number): Reminder | null {
    const at = this.pending(sub);
    if (at === null) return null;
    try {
      const reminder = this.build(sub, "message", at);
      const total = taken + reminder.text.length + STEER_LINE_CHARS;
      if (total <= MESSAGE_MAX_CHARS) return reminder;
      this.failed(sub, "message", { error: `no room: with the message it would be ${total} characters, T3 takes ${MESSAGE_MAX_CHARS}; the next message carries it` });
      return null;
    } catch (error) {
      this.failed(sub, "message", { error: errorText(error) });
      return null;
    }
  }

  given(sub: SubRow, how: "hook" | "message", reminder: Reminder): void {
    this.deps.store.addEvent(REMINDED, sub.agent_id, { threadId: sub.thread_id, how, instance: this.deps.instance(sub), upTo: reminder.upTo, ...reminder.sizes });
  }

  private failed(sub: SubRow, how: "hook" | "message", detail: Record<string, unknown>): void {
    try {
      this.deps.store.addEvent(REMIND_FAILED, sub.agent_id, { threadId: sub.thread_id, how, instance: this.deps.instance(sub), ...detail });
    } catch {}
  }

  hookPart(input: Record<string, unknown>, threadId: string, part: number): HookPart | null {
    if (input.hook_event_name !== "SessionStart" || input.source !== "compact" || input.agent_id || !Number.isInteger(part) || part < 1 || part > HOOK_PARTS) return null;
    const sub = this.deps.store.sub(threadId);
    if (!sub || sub.linked || sub.state !== "active") return null;
    const now = this.deps.now();
    const known = this.builds.get(threadId);
    const build = known && !known.asked.has(part) && now - known.at < HOOK_WAIT_MS ? known : this.open(sub, now);
    build.asked.add(part);
    const text = build.parts[part - 1];
    if (text === undefined) return null;
    return {
      text,
      delivered: () => {
        if (build.done) return;
        build.delivered.add(part);
        if (build.delivered.size < build.parts.length) return;
        build.done = true;
        this.given(sub, "hook", build.reminder);
      },
    };
  }

  private open(sub: SubRow, now: number): Build {
    const threadId = sub.thread_id;
    const reminder = this.build(sub, "hook", new Date(now).toISOString());
    const total = reminder.parts.length;
    const parts = total === 1 ? reminder.parts : reminder.parts.map((text, index) => `[Crew · after the compaction · part ${index + 1} of ${total}. The parts belong together, in the order of their numbers, in whatever order they stand here.]\n${text}`);
    const build: Build = { parts, asked: new Set(), delivered: new Set(), done: false, reminder, at: now };
    this.builds.set(threadId, build);
    setTimeout(() => {
      if (this.builds.get(threadId) === build) this.builds.delete(threadId);
      if (build.done) return;
      build.done = true;
      this.failed(sub, "hook", { parts: total, delivered: [...build.delivered].sort() });
    }, HOOK_WAIT_MS).unref();
    return build;
  }

  forget(threadId: string): void {
    this.builds.delete(threadId);
    rmSync(this.path(threadId), { force: true });
  }

  sweep(): number {
    let files: string[];
    try {
      files = readdirSync(this.deps.dir);
    } catch {
      return 0;
    }
    const kept = new Set(this.deps.store.activeSubs().map((sub) => this.path(sub.thread_id)));
    const gone = files.map((file) => join(this.deps.dir, file)).filter((path) => !kept.has(path));
    for (const path of gone) rmSync(path, { force: true });
    return gone.length;
  }
}
