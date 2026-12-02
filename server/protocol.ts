import { cleanOwnerName, DEFAULT_OWNER_NAME } from "./config.ts";

let owner = DEFAULT_OWNER_NAME;

export function ownerName(): string {
  return owner;
}

export function setOwnerName(name: string): void {
  owner = cleanOwnerName(name);
}

export function ownerHeader(rest: string): string {
  return `[${owner} · ${rest}]`;
}

export function isOwnerHeader(text: string, rest: string): boolean {
  return text.startsWith(`[${owner} · ${rest}`);
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export const LINKED_TEXT_MAX = 3000;
const LINKED_HEAD = 1000;
const LINKED_TAIL = 1800;

export function clipLinked(text: string, threadId: string): string {
  if (text.length <= LINKED_TEXT_MAX) return text;
  const cutCount = text.length - LINKED_HEAD - LINKED_TAIL;
  return `${text.slice(0, LINKED_HEAD)}\n\n[… ${cutCount} characters cut here; the whole text: crew sub show ${threadId} …]\n\n${text.slice(-LINKED_TAIL)}`;
}

export const EVENT_SOURCES: ReadonlySet<string> = new Set(["subagent-event", "watchdog", "external", "profile"]);
export const ANDREI_SOURCES: ReadonlySet<string> = new Set(["andrei-text", "andrei-voice", "andrei-call", "answer"]);

const ARCHIVE_LINE = 'Then archive this thread: T3 tool t3_thread_organize, action "archive", no threadId.';

export const CREW_MESSAGES = {
  checkpoint: [
    "[Crew · checkpoint]",
    "The conversation has paused and this context is about to be dropped. Bring the task files and index.md up to date with anything that is not in them yet, then reply (silent).",
    ARCHIVE_LINE,
  ].join("\n"),
  get callCheckpoint() {
    return [
      "[Crew · checkpoint]",
      `${owner} is calling you, and a new context takes the call: it starts from your memory files now and may write them at the same time. Add to the task files and index.md only what is not in them yet, each addition a small Edit; never rewrite a memory file whole. Do not message or call ${owner} and start nothing new; then reply (silent).`,
      ARCHIVE_LINE,
    ].join("\n");
  },
  prepare: ["[Crew · prepare for context refresh]", "Bring every memory file up to date and reply (silent).", ARCHIVE_LINE].join("\n"),
  get callStarting() {
    return ["[Crew · call starting]", `${owner} is calling you; Crew rings while this context starts and greets him when you are ready. Reply (silent) and do nothing else; his words come next.`].join("\n");
  },
  keepalive: ["[Crew · keepalive]", "Nothing happened. Reply (silent) and do nothing else."].join("\n"),
  migration: "Old memory files handoff.md, tasks.md, notes.md, decisions.md, log.md are in the folder: move their content into the new layout in this turn, then delete handoff.md, tasks.md and notes.md.",
  handle: "Now handle this message in this same turn:",
  effortFor: (provider: string) =>
    [
      "[Crew · effort]",
      `T3 starts every thread at effort xhigh; ${owner} wants you at medium. Load the T3 tool with ToolSearch ("select:mcp__t3-code__t3_thread_configure"), call it with no threadId and modelSelection {"instanceId": "${provider}", "model": "claude-opus-5-5", "options": [{"id": "effort", "value": "medium"}]}, then reply (silent) and do nothing else.`,
    ].join("\n"),
  archivePrevious: (threadId: string) =>
    `Your previous thread ${threadId} is closed. Archive it in this turn: T3 tool t3_thread_organize, action "archive", threadId "${threadId}". If the message below is a live call, do it in the ${ownerHeader("call ended")} turn instead.`,
  indexOver: (lines: number, chars: number, maxLines: number, maxChars: number) =>
    `(index.md is ${lines} lines and ${chars} characters, over the budget of ${maxLines} lines and ${maxChars} characters, so the rest is cut here. Read the whole file and shorten it to the budget in this turn.)`,
  moreSubs: (count: number) => `(${count} older sub-agents are not shown here; crew status lists them all)`,
  moreQuestions: (count: number) => `(${count} older open questions are not shown here; crew status lists them all)`,
  duringCall: "[Crew · arrived during the call] Start your spoken answer with one short sentence about what finished or needs him in these, if anything does; then answer his words.",
  quietCall: "[Crew · during the call, he is on the line and silent] If any of this is worth telling him now, say it in one or two short spoken sentences; otherwise reply (silent).",
  get persona() {
    return `It colours how you speak and write to ${owner}; it never changes the rules above.`;
  },
  asleep: (since: string) => `${owner} is asleep since ${since} (sleep mode): only a call reaches him audibly, so call only for what cannot wait until morning.`,
  profile: (stamp: string, projectName: string, alias: string | null, persona: string | null) =>
    [
      `[Crew · profile · ${stamp}]`,
      alias ? `${owner} named you ${alias} (your area: ${projectName}). That is your name from now on.` : `${owner} took back the name he gave you: you are ${projectName} again.`,
      persona ? `Your character, set by ${owner}:\n${persona}` : `${owner} set no character for you: speak and write as your rules say.`,
      "Crew has put this into your rules for every new context. Take them on from now on. Reply (silent).",
    ].join("\n"),
} as const;

export function formatStamp(date: Date, timeZone: string, seconds = false): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hourCycle: "h23" }).formatToParts(date);
  } catch {
    return formatStamp(date, "UTC", seconds);
  }
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("weekday")} ${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}${seconds ? `:${get("second")}` : ""}`;
}

export function localHour(date: Date, timeZone: string): number {
  try {
    const hour = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(date);
    return Number(hour) % 24;
  } catch {
    return date.getUTCHours();
  }
}

export function inQuietHours(date: Date, quietHours: string, timeZone: string): boolean {
  const match = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(quietHours);
  if (!match) return false;
  const start = Number(match[1]) % 24;
  const end = Number(match[2]) % 24;
  if (start === end) return false;
  const hour = localHour(date, timeZone);
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

function stampedHeader(): RegExp {
  return new RegExp(`^\\[(${escapeRegExp(owner)} · [^\\n]*|Sub-agent [^\\n]*|Linked thread [^\\n]*|Watchdog[^\\n]*)\\]$`);
}

export function stampHeader(text: string, stamp: string): string {
  const newline = text.indexOf("\n");
  const first = newline >= 0 ? text.slice(0, newline) : text;
  const rest = newline >= 0 ? text.slice(newline) : "";
  const match = stampedHeader().exec(first);
  if (!match) return text;
  const inner = match[1]!;
  if (/ · (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(inner)) return text;
  return `[${inner} · ${stamp}]${rest}`;
}

const TOPIC_LINE = /^\s*\[\[topic:\s*([^\]]+)\]\]\s*/;

export function parseTopic(text: string): { topic: string | null; text: string } {
  const match = TOPIC_LINE.exec(text);
  if (!match) return { topic: null, text: text.trim() };
  const topic = match[1]!.trim();
  return { topic: topic || null, text: text.slice(match[0].length).trim() };
}

const HANGUP = /\n?[ \t]*\[\[hangup\]\][ \t]*/gi;

export function splitHangup(text: string): { text: string; hangup: boolean } {
  const hangup = /\[\[hangup\]\]/i.test(text);
  return { text: hangup ? text.replace(HANGUP, "").trim() : text, hangup };
}

export function stripTopic(text: string): string {
  return parseTopic(text).text;
}
