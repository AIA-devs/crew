import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { limitHit } from "./limits.ts";
import { isLoginText, LOGIN_RESUME_HEAD, loginLost } from "./logins.ts";
import { CREW_MESSAGES, TOOLS_HEAD, turnReport } from "./protocol.ts";
import type { T3, T3Message, T3Run, T3Step } from "./t3/types.ts";
import { COMPACT_TEXT, emptyRun, HARNESS_TAG, isTerminal } from "./t3/types.ts";

export const HANDOVER_HEAD = "## After the move: what you need to continue";
export const REMINDER_HEAD = "## After the compaction: what the summary does not keep";
export const BRIEF_HEAD = "## Your brief";
export const HANDLE_LINE = CREW_MESSAGES.handle;
export const INPUT_CHARS = 6000;
export const STEP_CHARS = 700;
export const STEPS_CHARS = 9000;
export const SENT_CHARS = 5000;
export const SENT_TOTAL_CHARS = 30_000;
export const REPORT_CHARS = 4000;
export const REPORTS = 3;
export const BEFORE_CHARS = 12_000;

const STEERED_LINE = /^(\[[^\n]*\]\n)?\((?:he sent this|sent|handed over) while your turn was running: [^\n]*\)(?:\n|$)/;

const STEP_NAMES: Record<string, string> = { assistant_message: "you wrote", command_execution: "command", file_change: "changed", dynamic_tool: "tool", subagent: "sub-agent", web_search: "search" };

export function clip(text: string, max: number): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  const head = Math.floor(max * 0.6);
  return `${clean.slice(0, head)}\n[… ${clean.length - max} characters cut …]\n${clean.slice(-(max - head))}`;
}

export function sessionFile(home: string, nativeId: string): string | null {
  const root = join(home, "projects");
  let folders: string[];
  try {
    folders = readdirSync(root);
  } catch {
    return null;
  }
  for (const folder of folders) {
    const path = join(root, folder, `${nativeId}.jsonl`);
    if (existsSync(path)) return path;
  }
  return null;
}

export function recordLine(path: string | null): string {
  return path ? `Everything before the move is recorded in ${path} (JSON lines, large): search it when you miss something, do not read it whole.` : "";
}

function stepLines(steps: T3Step[]): string[] {
  const lines = steps.filter((step) => step.text.trim()).map((step) => `- ${STEP_NAMES[step.type] ?? step.type}${isTerminal(step.status) ? (step.status === "completed" ? "" : ` (${step.status})`) : " (not finished)"}: ${clip(step.text, STEP_CHARS)}`);
  const kept: string[] = [];
  let chars = 0;
  for (const line of lines.reverse()) {
    if (chars + line.length > STEPS_CHARS) break;
    kept.unshift(line);
    chars += line.length;
  }
  return lines.length > kept.length ? [`(${lines.length - kept.length} earlier steps are not shown)`, ...kept] : kept;
}

export function lastRan(t3: T3, threadId: string): T3Run | null {
  return t3.runs(threadId, 0).findLast((run) => run.status !== "queued" && run.status !== "cancelled") ?? null;
}

export type Stopped = { runId: string; text: string; login: boolean };

type About = (runId: string) => { given: string | null; before: string | null; repeated: boolean } | null;

function failedLogins(t3: T3, threadId: string): T3Run[] {
  const ran = t3.runs(threadId, 0).filter((run) => run.status !== "queued" && run.status !== "cancelled" && !emptyRun(t3, run));
  const last = ran.findLastIndex((run) => !loginLost(t3, run));
  return ran.slice(last + 1);
}

export function stoppedHeading(stopped: Stopped): string {
  return stopped.login ? CREW_MESSAGES.stoppedLoginHead : CREW_MESSAGES.stoppedHead;
}

export function stoppedTurn(t3: T3, threadId: string, about: About): Stopped | null {
  const last = t3.runs(threadId, 0).findLast((run) => run.status !== "queued" && run.status !== "cancelled" && !emptyRun(t3, run));
  if (!last) return null;
  const login = loginLost(t3, last);
  if (!login && limitHit(t3, last) === null) return null;
  const [main, ...later] = (login ? failedLogins(t3, threadId) : [last]).map((run) => ({ run, known: about(run.runId) })).filter(({ known }) => known !== null);
  if (!main?.known) return null;
  const { run, known } = main;
  const inputs = (runId: string) => (t3.userInputs?.(threadId, runId) ?? []).map((message) => message.text);
  const messages = inputs(run.runId);
  const first = known.given ?? ownWords(messages[0] ?? "");
  const added = messages.slice(1).map(ownWords).filter(Boolean);
  const failed = later.flatMap((item) => {
    const texts = inputs(item.run.runId);
    return [item.known?.repeated ? "" : ownWords(item.known?.given ?? texts[0] ?? ""), ...texts.slice(1).map(ownWords)];
  });
  const queued = t3
    .runs(threadId, run.ordinal)
    .filter((behind) => (behind.status === "queued" && behind.ordinal > last.ordinal) || emptyRun(t3, behind))
    .map((behind) => ownWords(t3.runUserMessage(behind.runId)?.text ?? ""));
  const waiting = [...failed, ...queued].filter(Boolean);
  const steps = stepLines((t3.runSteps?.(run.runId) ?? []).filter((step) => step.type !== "assistant_message" || !(isLimitStep(step.text) || isLoginText(step.text))));
  const text = [
    "It did not finish. Continue it from where it stopped; do not repeat what is done, and check how the last step ended.",
    ...(known.before ? ["", login ? "It was itself continuing an earlier turn that had been stopped:" : "It was itself continuing an earlier turn the limit had stopped:", clip(known.before, BEFORE_CHARS)] : []),
    ...(first && !known.repeated ? ["", "It was working on:", clip(first, INPUT_CHARS)] : []),
    ...(added.length > 0 ? ["", "Sent to you while it ran:", ...added.map((words) => clip(words, SENT_CHARS))] : []),
    "",
    ...(steps.length > 0 ? ["What it had done, oldest first:", ...steps] : ["It had done nothing yet."]),
    ...(waiting.length > 0 ? ["", "Waiting behind it, not handled yet:", ...waiting.map((words) => clip(words, SENT_CHARS))] : []),
  ].join("\n");
  return { runId: last.runId, text, login };
}

function isLimitStep(text: string): boolean {
  return /\b(?:hit|reached) your (?:[\w-]+ )*limit\b/i.test(text) && text.trim().length <= 600;
}

export function unanswered(t3: T3, threadId: string, from: number, given: (runId: string) => string | null, provider?: string | null): string[] {
  const runs = t3.runs(threadId, from - 1);
  const boundary = provider ? runs.findLastIndex(run => run.status !== "queued" && run.status !== "cancelled" &&
    t3.ranOn?.(threadId, run.runId) !== provider) : -1;
  const texts = runs.slice(boundary + 1)
    .filter((run) => loginLost(t3, run))
    .flatMap((run) => {
      const inputs = (t3.userInputs?.(threadId, run.runId) ?? []).map((message) => message.text);
      return [given(run.runId) ?? inputs[0] ?? "", ...inputs.slice(1)].map(ownWords);
    })
    .filter(Boolean)
    .map((words) => clip(words, INPUT_CHARS));
  const kept: string[] = [];
  let chars = 0;
  for (const words of texts) {
    if (chars + words.length > SENT_TOTAL_CHARS) break;
    kept.push(words);
    chars += words.length;
  }
  return texts.length > kept.length ? [...kept, `(${texts.length - kept.length} more stand above)`] : kept;
}

export function ownWords(text: string): string {
  let words = text.trim();
  for (const head of [HANDOVER_HEAD, REMINDER_HEAD]) {
    const block = words.startsWith(head) ? 0 : words.indexOf(`\n${head}`);
    if (block >= 0) words = words.slice(0, block).trim();
  }
  words = words.replace(STEERED_LINE, "$1").trim();
  if (words === COMPACT_TEXT || HARNESS_TAG.test(words) || words.startsWith("[Crew]") || words.startsWith(LOGIN_RESUME_HEAD)) return "";
  return words;
}

export function wordsBeforeTools(text: string): string {
  const words = ownWords(text);
  const tools = `\n${words}`.lastIndexOf(`\n${TOOLS_HEAD}`);
  return tools < 0 ? words : words.slice(0, tools);
}

export function briefOf(message: string): string {
  const at = message.indexOf(`\n${BRIEF_HEAD}\n`);
  return (at < 0 ? message : message.slice(at + BRIEF_HEAD.length + 2)).trim();
}

export type Said = { at: string; text: string; unsigned?: boolean };
export type SaidElsewhere = Said & { from: string };

export function saidTo(messages: T3Message[], ownThread: (threadId: string) => boolean): { said: Said[]; others: SaidElsewhere[] } {
  const said: Said[] = [];
  const others: SaidElsewhere[] = [];
  for (const message of messages) {
    const text = wordsBeforeTools(message.text).trim();
    const sender = message.senderThreadId ?? null;
    const at = message.createdAt;
    if (!text || (message.createdBy === "agent" && message.creationSource !== "mcp")) continue;
    if (message.createdBy !== "agent" || (sender !== null && ownThread(sender))) said.push({ at, text });
    else if (sender === null) said.push({ at, text, unsigned: true });
    else others.push({ at, text, from: sender });
  }
  return { said, others };
}

export function saidHead(said: Said, stamp: (iso: string) => string): string {
  return `[${stamp(said.at)}${said.unsigned ? " · T3 did not record who sent it" : ""}]`;
}

export function sentLines(said: Said[], stamp: (iso: string) => string): string[] {
  const lines = said.map((item) => `${saidHead(item, stamp)}\n${clip(item.text, SENT_CHARS)}`);
  const kept: string[] = [];
  let chars = 0;
  for (const line of [...lines].reverse()) {
    if (kept.length > 0 && chars + line.length > SENT_TOTAL_CHARS) break;
    kept.unshift(line);
    chars += line.length;
  }
  return lines.length > kept.length ? [`(${lines.length - kept.length} earlier messages are not shown here)`, ...kept] : kept;
}

export function reports(t3: T3, threadId: string, after: number, stamp: (iso: string) => string): string[] {
  const out: string[] = [];
  for (const run of t3.runs(threadId, after).reverse()) {
    if (out.length >= REPORTS) break;
    if (!isTerminal(run.status) || limitHit(t3, run) !== null || loginLost(t3, run)) continue;
    const { words, silent } = turnReport(t3.finalAnswers(run.runId), true);
    if (words && !silent) out.unshift(`[${stamp(run.completedAt ?? run.requestedAt)}]\n${clip(words, REPORT_CHARS)}`);
  }
  return out;
}

export function subHandover(input: { line: string; returned: boolean; sender: string; brief: string; sent: string[]; elsewhere: number; reports: string[]; stopped: Stopped | null; worktree: string | null; record: string | null }): string {
  return [
    HANDOVER_HEAD,
    "",
    input.returned
      ? `${input.line} You go on in the session you had there, so you know what was in it. Of what happened in this thread since, T3 passes on a short excerpt at most. So here again are your rules and your brief, and what came since.`
      : `${input.line} A move does not carry your context over: T3 passes on a short excerpt of this thread at most. So here again are your rules, your brief and where your work stands.`,
    "",
    input.brief.trim(),
    ...(input.sent.length > 0 ? ["", `## What ${input.sender} sent you ${input.returned ? "since" : "after the brief"}, oldest first`, "", input.sent.join("\n\n")] : []),
    ...(input.elsewhere > 0 ? ["", `(Other threads sent you ${input.elsewhere === 1 ? "1 message" : `${input.elsewhere} messages`} ${input.returned ? "since" : "too"}, not shown here${input.record ? ": search the record named below when you need them" : ""}.)`] : []),
    ...(input.reports.length > 0 ? ["", input.returned ? "## How your turns ended since, oldest first" : "## How your last finished turns ended, oldest first", "", input.reports.join("\n\n")] : []),
    ...(input.stopped ? ["", stoppedHeading(input.stopped), "", input.stopped.text] : []),
    "",
    "## Before you go on",
    "",
    [recordLine(input.record), `Look at the state of your work first (git status, git log, the files you changed${input.worktree ? `; your worktree is ${input.worktree}` : ""}), then act on the message at the top.`].filter(Boolean).join(" "),
  ].join("\n");
}
