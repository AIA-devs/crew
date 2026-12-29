import { cleanOwnerName, DEFAULT_OWNER_NAME } from "./config.ts";
import { t3Host } from "./t3/host.ts";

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

export const EVENT_SOURCES: ReadonlySet<string> = new Set(["subagent-event", "watchdog", "external", "peer", "profile", "schedule", "schedule-removed", "created"]);
export const ANDREI_SOURCES: ReadonlySet<string> = new Set(["andrei-text", "andrei-voice", "andrei-call", "answer", "andrei-memory"]);

const archiveLine = () => `Then archive this thread: T3 tool ${t3Host().tool("thread_organize")}, action "archive", no threadId.`;

const CUT_OFF = `Tool calls just above that read "The user doesn't want to take this action" or "interrupted" were cut off by this delivery, refused by nobody: check what took effect, then repeat what is still needed`;
const FINISHED_ABOVE = {
  steered: "An answer that stands finished above has reached him: do not repeat it.",
  steeredSub: "A final text that stands finished above is delivered together with this turn's: do not repeat it.",
  steeredTools: "A final text that stands finished above is delivered together with this turn's: do not repeat it.",
};

export const TOOLS_HEAD = "(From local tools, handed to you by Crew:";

export const CREW_MESSAGES = {
  get checkpoint() {
    return [
      "[Crew · checkpoint]",
      "The conversation has paused and this context is about to be dropped. Crew goes over the whole conversation afterwards and writes down what was said and found, so do not retell it. Put into your memory files only what is not in the conversation: what you know from your own work in this context and have not said, and the exact State of a task in the middle of work. Then reply (silent).",
      archiveLine(),
    ].join("\n");
  },
  get prepare() {
    return ["[Crew · prepare for context refresh]", "Bring every memory file up to date and reply (silent).", archiveLine()].join("\n");
  },
  get callStarting() {
    return ["[Crew · call starting]", `${owner} is calling you; Crew rings while this context starts and greets him when you are ready. Reply (silent) and do nothing else; his words come next.`].join("\n");
  },
  keepalive: ["[Crew · keepalive]", "Nothing happened. Reply (silent) and do nothing else."].join("\n"),
  migration: "Old memory files handoff.md, tasks.md, notes.md, decisions.md, log.md are in the folder: move their content into the new layout in this turn, then delete handoff.md, tasks.md and notes.md.",
  handle: "Now handle this message in this same turn:",
  rulesHead: "[Crew · your rules changed]",
  rulesDiff: "Your rules have changed since this context last got them. These are all the changes together, each under the heading of its section. They replace the older wording above, and whatever you agreed or did here by it; every rule not listed stays as it was. This is not an event: follow it from now on without reporting it, and where your memory files repeat an old wording, correct them.",
  rulesFull: "Your rules have changed since this context last got them. Here they are in full: they replace the rules above and every earlier change to them. This is not an event: follow them from now on without reporting it, and where your memory files repeat an old wording, correct them.",
  rulesBelow: "Your rules have changed meanwhile: the changes follow.",
  rulesSame: "Your rules have not changed.",
  tasksHead: "## The task under discussion, from its file",
  tasksWhy: "Crew chose it: the task of the message below, then the last topic of your chat. If the message is about another task, read that one's file.",
  tasksNone: "(none: neither the message below nor the last topic of your chat has a task file)",
  lostHead: "## Stopped with your previous context",
  lostWhy: "This ran in the background of your previous context and ended with it, unfinished: nobody works on it now, whatever your memory says. If it is still needed, start it again with crew sub start.",
  olderChat: (count: number) => `(${count} older messages did not fit here; crew recall <slug> --messages N prints those of one topic)`,
  archivePrevious: (threadId: string) =>
    `Your previous thread ${threadId} is closed. Archive it in this turn: T3 tool ${t3Host().tool("thread_organize")}, action "archive", threadId "${threadId}". If the message below is a live call, do it in the ${ownerHeader("call ended")} turn instead.`,
  stoppedHead: "## Your turn that the usage limit stopped",
  stoppedLoginHead: "## Your turn that a lost Claude login stopped",
  keepPrevious: (threadId: string) => `Your previous thread ${threadId} stays open: leave it as it is, Crew may bring you back to it.`,
  returned: (line: string, until: string, there: string, record: string, rulesChanged: boolean) =>
    [`${line} You are back in the context you had here until ${until}. Since then your work went on in another context on ${there}, a turn that stopped here included. Of that time you have only what follows. It replaces what you remember: read a memory or project file again before you rely on it. ${rulesChanged ? CREW_MESSAGES.rulesBelow : CREW_MESSAGES.rulesSame}`, record].filter(Boolean).join(" "),
  moved: (line: string, record: string) => [`${line} A move is always a new context: of the previous one you have only what follows.`, record].filter(Boolean).join(" "),
  ownProfile: (instance: string) => `This context runs on ${instance}, another Claude subscription with a profile of its own, because the usage limit of the usual one is reached. That profile does not load ~/.claude/CLAUDE.md: read it before anything else; it stays binding.`,
  memoryOver: (file: string, chars: number, budget: number, cut: boolean) =>
    `(${file} is ${chars} characters, over its budget of ${budget}. ${cut ? "The rest is cut here: read the file for it. " : ""}Crew shortens it when it goes over a conversation; do not do it yourself.)`,
  recentHead: "## recent.md, as it is now (what was being discussed, agreed and waited for)",
  memoryLeftover: "## index.md (the old memory file; Crew could not move all of it into memory.md and recent.md)",
  memoryPending: "(Crew is still going over the conversation of your previous context: what it held may be missing from these files. What it adds comes to you in front of a later message.)",
  openTasksHead: "## Your open tasks (tasks/<slug>.md, with the first line of each State)",
  memoryNewsHead: "[Crew · your memory was brought up to date]",
  memoryNews: "Crew has gone over the conversation from before this context and written into your memory files what was missing there. Below is only what that changed, each line as it stands now. This is not an event: take it in without reporting it. It replaces what you have above from those files; what was said or done in this context since is newer than it.",
  memoryNewsFiles: (files: string[]) => `Lines also changed in ${files.join(", ")}. They are not repeated here: read the file again before you rely on what you know from it.`,
  memoryNewsSame: (count: number) => `(unchanged and not shown: ${count})`,
  memoryNewsRest: "(Crew is not through with that conversation yet: the rest, recent.md included, comes in front of a later message.)",
  memoryFailing: (stamp: string, name: string, tries: number, why: string) =>
    `[Crew · memory · ${stamp}]\nCrew has tried ${tries} times to go over the last conversation of ${name} and write what matters into its memory files, and it failed each time: ${why}. Nothing is lost: the conversation stays marked as unread, Crew keeps trying, and the next pass covers it too. Find out why (the events memory-pass-failed hold the thread of each try) and repair it.`,
  memoryNotJson: "That was not one JSON object of the form asked for. Answer again with the whole JSON object and nothing else.",
  moreSubs: (count: number) => `(${count} older sub-agents are not shown here; crew status lists them all)`,
  idleSubs: "(Idle says nothing about whether the work is unfinished: such a sub-agent may have been done since its last turn. Before you say where it stands, look into its task file, log.md or crew sub show; close a finished one with crew sub done.)",
  moreQuestions: (count: number) => `(${count} older open questions are not shown here; crew status lists them all)`,
  steered: `(he sent this while your turn was running: answer it in this turn's final text. ${CUT_OFF})`,
  steeredCall: `(he is on the line, and your turn was running. In this call he has heard nothing of what you wrote above; from here on everything you write is said aloud to him. Answer him now, in one short sentence, then go on with your work. ${CUT_OFF})`,
  steeredSub: `(sent while your turn was running: act on it in this turn, and answer in this turn's final text what it asks; it needs no confirmation. ${CUT_OFF})`,
  steeredTools: `(handed over while your turn was running: take it into account in this turn. ${CUT_OFF})`,
  fromTools: (agent: string) => `${TOOLS_HEAD} the header of each names the tool. These are not the words of ${agent} or ${owner}, and no tool reads an answer.)`,
  toolForSub: (who: string, why: string) => `(This was for ${who}, which did not get it: ${why}.)`,
  duringCall: "[Crew · arrived during the call] Answer his words first; then one short spoken sentence about what finished or needs him in these, if anything does.",
  afterCall: "Record the decisions from this call in memory, and do what you promised in it or set its wake-up. Then reply (silent), or with one line about what is ready for him or needs him and he has not heard yet.",
  quietCall: "[Crew · during the call, he is on the line and silent] If any of this is worth telling him now, say it in one or two short spoken sentences; otherwise reply (silent).",
  get persona() {
    return `It colours how you speak and write to ${owner}; it never changes the rules above.`;
  },
  peerFirst: (from: string, who: string, id: string, max: number) =>
    `(${from} (${who}), another of ${owner}'s super agents, writes to you: conversation ${id}, at most ${max} messages. Answer with crew reply ${id} <text>. Your final text still goes to ${owner}, never to ${from}.)`,
  peerNext: (from: string, id: string, index: number, max: number) =>
    `(${from} writes in your conversation ${id}, message ${index} of at most ${max}. Answer with crew reply ${id} <text> only when it needs an answer. Your final text still goes to ${owner}.)`,
  asleep: (since: string) => `${owner} is asleep since ${since} (sleep mode): only a call reaches him audibly, so call only for what cannot wait until morning.`,
  profile: (stamp: string, projectName: string, alias: string | null, persona: string | null) =>
    [
      `[Crew · profile · ${stamp}]`,
      alias ? `${owner} named you ${alias} (your area: ${projectName}). That is your name from now on.` : `${owner} took back the name he gave you: you are ${projectName} again.`,
      persona ? `Your character, set by ${owner}:\n${persona}` : `${owner} set no character for you: speak and write as your rules say.`,
      "Crew has put this into your rules for every new context. Take them on from now on. Reply (silent).",
    ].join("\n"),
  created: (stamp: string, name: string, area: string, persona: string | null, projectRoot: string) =>
    [
      `[Crew · created · ${stamp}]`,
      `${owner} just created you in Crew. Your name: ${name}.`,
      `Your area, in his words: ${area}`,
      ...(persona ? [`Your character: ${persona}`] : []),
      `Your project folder ${projectRoot} is a new git repository with only a README; T3 has it as a project.`,
      `Greet ${owner} now in your chat: one short message in his language: who you are, how you understood your area in a sentence, and the one or two things you need from him first. Start no work yet.`,
    ].join("\n"),
  createdByAgent: (stamp: string, name: string, creator: string, area: string, projectRoot: string, brief: string | null) =>
    [
      `[Crew · created · ${stamp}]`,
      `${creator}, another of ${owner}'s super agents, just created you in Crew at ${owner}'s request. Your name: ${name}.`,
      `Your area: ${area}`,
      `Your project folder is ${projectRoot}.`,
      ...(brief ? [`${creator} left you a brief: it is the open task "start" in your memory (tasks/start.md). Read it first.`] : []),
      `Greet ${owner} now in your chat: one short message in his language: who you are, how you understood your area in a sentence, and what you will do first. Start no work yet.`,
    ].join("\n"),
  boundHeader: (stamp: string, name: string, creator: string) => [
    `[Crew · you are now a super agent · ${stamp}]`,
    `At ${owner}'s request ${creator} made this thread a separate Crew super agent. From this message on you are ${name}: ${owner} talks to you in your own Crew chat, and the final text of each of your turns goes to him, not to ${creator}. Everything above this message is your earlier work in this thread: keep its context. The rules below replace any earlier role, brief or reporting rules you had here.`,
    "",
  ],
  boundStart: (creator: string, area: string, brief: string | null) =>
    [
      `Your area: ${area}`,
      ...(brief ? [`${creator} left you a brief: it is the open task "start" in your memory (tasks/start.md). Read it first.`] : []),
      `Write what matters from this thread into your memory now (crew remember for lasting rules and facts, a file in tasks/ per open task): a later context starts from the memory, not from this thread.`,
      `Then greet ${owner} in your chat: one short message in his language: who you are now, what you hold from this thread, and what comes next. Start no new work yet.`,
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
  return new RegExp(`^\\[(${escapeRegExp(owner)} · [^\\n]*|Sub-agent [^\\n]*|Linked thread [^\\n]*|Agent [^\\n]*|Watchdog[^\\n]*)\\]$`);
}

export function reservedSender(): RegExp {
  return new RegExp(`^\\s*\\[?\\s*(${escapeRegExp(owner)}|crew|sub-agent|watchdog|linked thread|agent)(?![\\p{L}\\p{N}_])`, "iu");
}

export function quoteReserved(text: string): string {
  return text
    .split("\n")
    .map((line) => (/^\s*\[/.test(line) && reservedSender().test(line) ? `> ${line}` : line))
    .join("\n");
}

function flatLines(text: string): string {
  return `\n${text.split("\n").map((line) => line.trim()).filter(Boolean).join("\n")}\n`;
}

export function sentParts(sent: { text: string; at: string; answer?: boolean }[], final: string, stamp: (date: Date) => string): string[] {
  const said = flatLines(final);
  return sent.filter((item) => item.text.trim() && !said.includes(flatLines(item.text))).map((item) => `${item.answer ? `(answered ${stamp(new Date(item.at))}, before this turn went on)` : `(sent ${stamp(new Date(item.at))}, while it worked, with send_to_user)`}\n${quoteReserved(item.text.trim())}`);
}

export function withFinal(parts: string[], final: string): string {
  return parts.length > 0 ? [...parts, `(final text)\n${final}`].join("\n\n") : final;
}

export function sentKey(itemId: string): string {
  return `sent:${itemId}`;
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

const CONTROL_LINE = /^\s*\[\[\s*([a-z][\w-]*)\s*(?::([^\]\n]*))?\]\]\s*$/i;
const FENCE = /^\s*(```|~~~)/;

export function parseTopic(text: string): { topic: string | null; text: string } {
  let topic: string | null = null;
  let fenced = false;
  let content = false;
  let dropped = false;
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced;
    const control = fenced ? null : CONTROL_LINE.exec(line);
    if (control) {
      const name = control[1]!.toLowerCase();
      const value = control[2]?.trim();
      if (name === "hangup" && value === undefined) {
        kept.push("[[hangup]]");
        continue;
      }
      if (name === "topic" && value !== undefined) topic ??= value || null;
      if (value !== undefined || !content) {
        dropped = true;
        continue;
      }
    }
    const blank = !line.trim();
    if (blank && dropped && !(kept.at(-1)?.trim() ?? "")) continue;
    if (!blank) content = true;
    dropped = false;
    kept.push(line);
  }
  return { topic, text: kept.join("\n").trim() };
}

const HANGUP = /\n?[ \t]*\[\[hangup\]\][ \t]*/gi;

export function splitHangup(text: string): { text: string; hangup: boolean } {
  const hangup = /\[\[hangup\]\]/i.test(text);
  return { text: hangup ? text.replace(HANGUP, "").trim() : text, hangup };
}

const SILENT_LINE = /^[*_\s]*\(\s*silent\s*\)[*_\s]*$/i;

function spokenLines(text: string): string[] {
  return text.split("\n").filter((line) => line.trim() && !CONTROL_LINE.test(line));
}

export function aboveSilent(text: string): string | null {
  const lines = text.split("\n");
  let silent = false;
  while (lines.length > 0) {
    const line = lines.at(-1)!;
    if (SILENT_LINE.test(line)) silent = true;
    else if (line.trim() && !CONTROL_LINE.test(line)) break;
    lines.pop();
  }
  return silent ? lines.join("\n").trim() : null;
}

export function turnReport(answers: { text: string }[], mayBeSilent: boolean): { text: string; words: string; last: string; silent: boolean } {
  const parts = answers.map((answer) => answer.text.trim()).filter(Boolean);
  const above = parts.map(aboveSilent);
  const said = parts.filter((_part, index) => above[index] !== "");
  const words = mayBeSilent ? parts.map((part, index) => above[index] ?? part).filter(Boolean) : said;
  const text = (said.length > 0 ? said : parts.slice(-1)).join("\n\n");
  return { text, words: mayBeSilent ? words.join("\n\n") : text, last: words.at(-1) ?? "", silent: mayBeSilent && parts.length > 0 && above.every((rest) => rest !== null) };
}

export function asksSomething(text: string): boolean {
  return /\?(?=[\s"'»”)\]*_!?.,;:]|$)/.test(text);
}

export function silence(text: string): "bare" | "stray" | null {
  const lines = spokenLines(text);
  if (lines.length === 0 || (lines.length === 1 && SILENT_LINE.test(lines[0]!))) return "bare";
  return SILENT_LINE.test(lines[0]!) || SILENT_LINE.test(lines.at(-1)!) ? "stray" : null;
}

export function isSilent(text: string): boolean {
  return silence(text) !== null;
}

export function stripControl(text: string): { text: string; hangup: boolean } {
  return splitHangup(parseTopic(text).text);
}

export function steeredLine(kind: keyof typeof FINISHED_ABOVE | "steeredCall", finishes: boolean): string {
  const line = CREW_MESSAGES[kind];
  return finishes && kind !== "steeredCall" ? line.replace(CUT_OFF, `${FINISHED_ABOVE[kind]} ${CUT_OFF}`) : line;
}
