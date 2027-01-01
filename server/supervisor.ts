import { type AgentActivity, classifyActivity } from "./activity.ts";
import type { Agents, AgentSteer } from "./agents.ts";
import { DEFAULT_MODEL, isReadError, MISSING_GRACE_MS } from "./agents.ts";
import type { Chat } from "./chat.ts";
import type { Config } from "./config.ts";
import { BACKGROUND_CAP_MS } from "./context.ts";
import { promptDetails, type Prompts, type WaitingKind } from "./prompts.ts";
import { errorText } from "./errors.ts";
import { OncePer } from "./oncePer.ts";
import { accountTitle, type Fallback, limitSwitchText, type LimitMove, movedResumeText } from "./fallback.ts";
import { wordsBeforeTools } from "./handover.ts";
import { buildInbox, type InboxItem, type InboxPrompt } from "./inbox.ts";
import { CODEX_RESUME_LINE, isLimitText, type LimitAccount, type LimitPause, type Limits, limitCallText, limitHit, LIMIT_MOVED_CALL_TEXT, LIMIT_RESUME_AGENT_TEXT, LIMIT_RESUME_TEXT, RESUME_STUCK_MS } from "./limits.ts";
import { isLoginText, LOGIN_RESUME_LINE, type LoginEntry, loginLost, type Logins } from "./logins.ts";
import type { OwnedPullRequest } from "./prs.ts";
import { type ScheduleItem, scheduleViews } from "./schedules.ts";
import { homeDisplay } from "./serverFiles.ts";
import type { OutboxRow, Store, SubRow } from "./store.ts";
import type { ModelSelection, T3, T3Answer, T3Limit, T3Message, T3Run, T3SentText } from "./t3/types.ts";
import { aboveSilent, asksSomething, clipLinked, EVENT_SOURCES, isSilent, ownerName, parseTopic, quoteReserved, sentKey, sentParts, silence, splitHangup, stripControl, turnReport, withFinal } from "./protocol.ts";
import { CLAUDE_DRIVER, COMPACT_TEXT, currentRun, emptyRun, HARNESS_TAG, isTerminal, T3ReadError, threadGone, waitsOnPrompt } from "./t3/types.ts";
import { TEXT } from "./texts.ts";
import type { CallView, RunTimes } from "./voice/call.ts";
import { finishedSentences } from "./voice/provider.ts";
import { type Look, lookFromKey } from "../web/src/brand/bird.ts";

const CREW_HEADER = /^\[[^\]\n]+ · [^\]\n]*\]/;

function runStarted(status: string): boolean {
  return status === "running" || status === "waiting" || isTerminal(status);
}

export type SubView = { id: string; title: string; state: "active" | "queued" | "done" | "stopped"; runStatus: string | null; activity: string | null; activityAt: string | null; link: string; branch: string | null; task: string | null; linked?: boolean; waiting?: WaitingKind; callable: boolean };
export type AgentStatus = "idle" | "working" | "waiting-for-you" | "refreshing" | "error";
export type AgendaItem = { id: string; text: string; task: string | null; createdAt: string; updatedAt: string };
export type AgentView = {
  id: string;
  name: string;
  status: AgentStatus;
  unread: number;
  readMessageId: number;
  openQuestions: number;
  attention: number;
  contextTokens: number | null;
  model: string;
  voiceId: string | null;
  link: string | null;
  subagents: SubView[];
  projectName: string;
  projectDir: string;
  alias: string | null;
  persona: string | null;
  activity: AgentActivity | null;
  agenda: AgendaItem[];
  schedules: ScheduleItem[];
  pinnedAt: string | null;
  lastMessageAt: string | null;
  deliveredUpTo: number | null;
  readUpTo: number | null;
  look: Look | null;
  baseLook: Look | null;
};

export function sortViews(views: AgentView[]): AgentView[] {
  const order = new Map(views.map((view, index) => [view.id, index]));
  return [...views].sort((a, b) => {
    if (a.pinnedAt || b.pinnedAt) {
      if (!a.pinnedAt) return 1;
      if (!b.pinnedAt) return -1;
      if (a.pinnedAt !== b.pinnedAt) return a.pinnedAt < b.pinnedAt ? 1 : -1;
    } else if (a.lastMessageAt !== b.lastMessageAt) {
      if (!a.lastMessageAt) return 1;
      if (!b.lastMessageAt) return -1;
      return a.lastMessageAt < b.lastMessageAt ? 1 : -1;
    }
    return order.get(a.id)! - order.get(b.id)!;
  });
}

export type CallHooks = {
  floorVersion?(callId: string): number | undefined;
  agentReply(callId: string, text: string, run?: RunTimes | null, key?: string | null): Promise<void>;
  activeCall(agentId: string): CallView | null;
  agentInterim?(callId: string, text: string, runId?: string | null, key?: string | null): void;
  agentSays?(callId: string, text: string, key?: string | null, runId?: string | null): void;
  agentMerged?(callId: string, run: RunTimes, into: string): Promise<void>;
  agentTook?(callId: string, runId: string, resentFrom: string | null, busy: boolean, version?: number): void;
  quiet?(agentId: string): boolean;
  waitingSince?(agentId: string): number | null;
};

type CallPart = { callId: string; words: boolean; stale: boolean };

export type SupervisorDeps = {
  cfg: Config;
  store: Store;
  t3: T3;
  agents: Agents;
  chat: Chat;
  clock: () => Date;
  calls: () => CallHooks;
  broadcast(msg: object): void;
  banner(key: string, level: "info" | "error", text: string | null): void;
  wake?(how: string, at: string): void;
  subs?: { pump(agentId: string): Promise<void>; finishBackground?(threadId: string): Promise<void>; adoptLaunched?(): Promise<void>; limitAccount?(sub: SubRow): LimitAccount | null; otherAccounts?(sub: SubRow): boolean; moveOnLimit?(sub: SubRow, waiting?: boolean): Promise<LimitMove | null>; movesLater?(sub: SubRow): string | null; settleInstance?(sub: SubRow): Promise<boolean>; withHandover?(sub: SubRow, message: string): string; instanceOf?(sub: SubRow): string; loginResumeText?(sub: SubRow, from: number): string };
  settler?: { kick(): Promise<void> };
  held?: { release(threadId: string, agentId: string): Promise<void> };
  prompts?: Prompts;
  pullRequests?: { list(): OwnedPullRequest[] };
  limits?: Limits;
  fallback?: Fallback;
  logins?: Logins;
  loginAlarm?: { tick(): void };
  taskReady?(agentId: string, taskId?: string): boolean;
  callable?(threadId: string): boolean;
};

const dueKey = (runId: string) => `due:${runId}`;

function resends(payload: Record<string, unknown>): number {
  return payload.resent === true ? 1 : Number(payload.resent) || 0;
}

function yieldToIo(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export const RESUME_TEXT = "[Crew] Your previous run was interrupted (probably a restart). Continue where you left off.";
export const MAX_RESUMES = 3;
export const RESENDS_AFTER_RESTART = 3;
export const ASLEEP_MS = 2 * 60_000;
const PROMPT_ITEM_WAIT_MS = 5000;
export const NUDGE_HEAD = "[Crew] Your last turn ended (silent),";

export function nudgeText(why: "gone" | "none" | "long"): string {
  if (why === "none") return `${NUDGE_HEAD} but nothing of yours is running in the background, so nothing will wake you. Go on with your work. If you wait for something else, end this turn with a line that says for what.`;
  const what = why === "gone" ? "and the background command or watcher it waited for is gone without waking you." : "and what it waits for has not woken you for 4 hours; T3 stops background work after that time.";
  return `${NUDGE_HEAD} ${what} Check what became of it, start it again if you still need it, and go on with your work.`;
}

const ANDREI_SOURCES = new Set(["andrei-text", "andrei-voice", "answer", "andrei-call", "andrei-memory"]);
const CONTROL_SOURCES: ReadonlySet<string> = new Set(["keepalive", "checkpoint", "prepare"]);
const SILENT = "(silent)";
const WHOLE = -1;
const FRAGMENT_MS = 2500;
const FRAGMENT_WORDS = 3;
const MARKERS = /\[\[[^\]\n]*\]\]/gu;
const LEADING_MARKERS = /^\s*(?:\[\[[^\]\n]*\]\]\s*)*/u;
const FINISHED_END = /[.!?…:;][»"”')\]]*$/u;
export const WAIT_POLL_MS = 50;
export const WAIT_POLL_MAX_MS = 20_000;
export const CALL_POLL_LOG_MS = 60_000;

function unfinished(text: string): boolean {
  const plain = text.replace(MARKERS, "").trim();
  return plain.length > 0 && !FINISHED_END.test(plain);
}

function readAnswer(answer: T3Answer | undefined): { topic: string | null; said: string; text: string; quiet: "bare" | "stray" | null } {
  const parsed = parseTopic(answer?.text ?? "");
  const { text } = splitHangup(parsed.text);
  return { topic: parsed.topic, said: parsed.text, text, quiet: silence(text) };
}

function words(text: string): string[] {
  return text.replace(MARKERS, " ").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function retold(fragment: string, from: number, next: T3Message | undefined, final: boolean): boolean | null {
  if (!next) return null;
  const head = words(fragment).slice(0, FRAGMENT_WORDS);
  const start = words(next.text);
  const open = next.streaming && !final;
  if (start.length < head.length) return open ? null : false;
  if (!head.every((word, index) => word === start[index])) return false;
  return open && start.length < words(fragment.slice(0, from)).length ? null : true;
}

function saidAgain(fragment: string, from: number, next: string): number {
  const said = fragment.slice(0, from).replace(MARKERS, "").trim();
  if (!said) return 0;
  const start = LEADING_MARKERS.exec(next)![0].length;
  return next.startsWith(said, start) ? start + said.length : 0;
}

export type Finding = { at: string; count: number };
export type Silent = { run: string; tasks: number; nudged?: boolean; told?: boolean };
export type Watch = { resumes?: number; resumedRun?: string; found?: Record<string, Finding | string>; silent?: Silent };

export function readWatch(sub: SubRow): Watch {
  try {
    return sub.watchdog_json ? (JSON.parse(sub.watchdog_json) as Watch) : {};
  } catch {
    return {};
  }
}

export type Park = { at: string; run: string | null; reason: string | null };

export function readPark(sub: SubRow): Park | null {
  try {
    return sub.parked_json ? (JSON.parse(sub.parked_json) as Park) : null;
  } catch {
    return null;
  }
}

export function parkEndedText(threadId: string): string {
  return `(Its park ended with this turn: crew sub park ${threadId} again if it now waits for events.)`;
}

export function activityLine(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const plain = line.replace(/[*_`#>]+/g, "").trim();
  return plain.length > 140 ? `${plain.slice(0, 139)}…` : plain;
}

export function subHeader(sub: SubRow): string {
  return `${sub.linked ? "Linked thread" : "Sub-agent"} ${sub.thread_id} «${sub.title}»`;
}

function kindOf(sub: SubRow): string {
  return sub.linked ? "linked thread" : "sub-agent";
}

export function summaryText(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 260 ? `${flat.slice(0, 259)}…` : flat;
}

const GONE_WORDS: Record<string, string> = { "thread archived": "archived", "thread deleted": "deleted", "thread missing": "missing from T3" };

export class Supervisor {
  private readonly deps: SupervisorDeps;
  private readonly lastOrdinal = new Map<string, number>();
  private readonly agentActive = new Map<string, boolean>();
  private readonly tokens = new Map<string, number | null>();
  private readonly startRecorded = new Map<string, string>();
  private readonly sentViews = new Map<string, string>();
  private readonly resuming = new Set<string>();
  private readonly asleepSince = new Map<string, number>();
  private readonly blocked = new Map<string, InboxPrompt[]>();
  private inboxJson: string | null = null;
  private inboxScheduled = false;
  private stopped = false;
  private readonly direct = new Map<string, number>();
  private readonly spokenEarly = new Map<string, Map<string, number>>();
  private readonly fragments = new Map<string, { id: string; since: number }>();
  private readonly goodbyes = new Map<string, string>();
  private readonly unansweredCalls = new Map<string, { callId: string; run: T3Run }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private callTimer: ReturnType<typeof setInterval> | null = null;
  private callTicks = 0;
  private readonly callPollLog = new OncePer<object>(CALL_POLL_LOG_MS, () => this.deps.clock().getTime());
  private polling: Promise<void> | null = null;
  private again: Promise<void> | null = null;
  private scanned = false;
  private readonly startedAfter: string | null;
  private readonly processStartedAt: string;
  dbOk = true;

  constructor(deps: SupervisorDeps) {
    this.deps = deps;
    this.startedAfter = deps.store.lastHeartbeat();
    this.processStartedAt = deps.clock().toISOString();
  }

  start(): void {
    this.deps.store.heartbeat();
    this.heartbeatTimer = setInterval(() => {
      try {
        this.deps.store.heartbeat();
      } catch {}
    }, 60_000);
    this.heartbeatTimer.unref?.();
    this.timer = setInterval(() => void this.poll(), this.deps.cfg.pollMs);
    this.timer.unref?.();
    const callPollMs = this.deps.cfg.callPollMs;
    if (callPollMs > 0 && callPollMs < this.deps.cfg.pollMs) {
      this.callTimer = setInterval(() => void this.callTick(Math.max(1, Math.round(callPollMs / WAIT_POLL_MS))), Math.min(WAIT_POLL_MS, callPollMs));
      this.callTimer.unref?.();
    }
    void this.poll();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.callTimer) clearInterval(this.callTimer);
    this.callTimer = null;
    this.timer = null;
    this.heartbeatTimer = null;
    this.stopped = true;
  }

  async idle(): Promise<void> {
    while (this.polling || this.again) await (this.again ?? this.polling);
  }

  trackedThreads(): string[] {
    const threads: string[] = [];
    for (const agent of this.deps.agents.list) {
      const row = this.deps.store.agent(agent.id);
      if (row?.current_thread_id) threads.push(row.current_thread_id);
    }
    for (const sub of this.ownSubs()) threads.push(sub.thread_id);
    return threads;
  }

  ownSubs(): SubRow[] {
    return this.deps.store.activeSubs().filter((sub) => this.deps.agents.has(sub.agent_id));
  }

  scan(): void {
    const store = this.deps.store;
    let skipped = 0;
    let kept = 0;
    for (const threadId of this.trackedThreads()) {
      for (const run of this.deps.t3.runs(threadId, 0)) {
        if (!isTerminal(run.status) || store.isProcessed(run.runId)) continue;
        const afterLastRun = this.startedAfter !== null && run.completedAt !== null && run.completedAt >= this.startedAfter;
        const afterStart = run.completedAt !== null && run.completedAt >= this.processStartedAt;
        if (afterLastRun || afterStart || store.isProcessed(dueKey(run.runId))) {
          kept += 1;
          continue;
        }
        store.markProcessed(run.runId, threadId);
        skipped += 1;
      }
    }
    store.addEvent("startup", null, { lastHeartbeat: this.startedAfter, skipped, kept });
    this.scanned = true;
  }

  poll(): Promise<void> {
    if (this.polling) {
      if (!this.again) {
        this.again = this.polling.then(() => {
          this.again = null;
          return this.poll();
        });
      }
      return this.again;
    }
    this.polling = this.pollOnce().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private callTick(every: number): Promise<void> {
    this.callTicks = (this.callTicks + 1) % every;
    return this.pollCalls(this.callTicks !== 0);
  }

  private waiting(calls: CallHooks, agentId: string, now: number): boolean {
    const since = calls.waitingSince?.(agentId) ?? null;
    return since !== null && now - since < WAIT_POLL_MAX_MS;
  }

  pollCalls(waitingOnly = false): Promise<void> {
    if (this.polling || !this.scanned) return Promise.resolve();
    const calls = this.deps.calls();
    const now = Date.now();
    const inCall = this.deps.agents.list.filter((agent) => calls.activeCall(agent.id)?.status === "active" && (!waitingOnly || this.waiting(calls, agent.id, now))).map((agent) => agent.id);
    if (inCall.length === 0) return Promise.resolve();
    this.polling = (async () => {
      for (const agentId of inCall) {
        try {
          await this.pollCallAgent(agentId);
        } catch (error) {
          this.callPollFailed(agentId, error);
        }
      }
    })().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private callPollFailed(agentId: string, error: unknown): void {
    if (this.callPollLog.ok(this)) this.deps.store.addEvent("call-poll-failed", agentId, { error: errorText(error) });
  }

  private async pollCallAgent(agentId: string): Promise<void> {
    const threadId = this.deps.store.agent(agentId)?.current_thread_id ?? null;
    if (!threadId) return;
    this.noticeDirect(agentId, threadId);
    await this.processRuns(threadId, (run) => this.handleAgentRun(agentId, threadId, run), true, (runs) => this.noteRead(agentId, runs));
    this.speakEarly(agentId, threadId);
    this.deps.agents.syncWarm(agentId);
    if (this.deps.agents.hasOutbox(agentId)) await this.deps.agents.kick(agentId);
  }

  flushEarly(agentId: string): void {
    const threadId = this.deps.store.agent(agentId)?.current_thread_id ?? null;
    if (threadId) this.speakEarly(agentId, threadId, true);
  }

  private speakEarly(agentId: string, threadId: string, whole = false): void {
    const calls = this.deps.calls();
    const call = calls.activeCall(agentId);
    if (!call || call.status !== "active" || !calls.agentInterim) return;
    const latest = currentRun(this.deps.t3, threadId);
    if (!latest || isTerminal(latest.status)) return;
    const messages = this.deps.t3.messages(threadId, { runId: latest.runId });
    const parts = this.callParts(latest, messages);
    if (parts.size === 0) return;
    const spoken = this.spokenEarly.get(latest.runId) ?? new Map<string, number>();
    const steered = messages.filter((message) => message.role === "user").length > 1;
    const marked = steered ? this.markedAnswers(latest.runId) : new Set<string>();
    const replies = messages.filter((message) => message.role === "assistant");
    for (const [index, message] of replies.entries()) {
      const part = parts.get(message.id);
      if (part?.callId !== call.id || part.stale) continue;
      const from = spoken.get(message.id) ?? 0;
      if (from === WHOLE || isSilent(message.text) || (!message.streaming && (isLimitText(message.text) || isLoginText(message.text)))) continue;
      if (steered && !message.streaming && !marked.has(message.id) && unfinished(message.text)) {
        const fate = this.fragmentFate(latest.runId, message, from, replies[index + 1]);
        if (fate === "wait") {
          spoken.set(message.id, from);
          this.spokenEarly.set(latest.runId, spoken);
          break;
        }
        if (fate === "retold") {
          this.dropFragment(spoken, message, from, replies[index + 1]!);
          this.spokenEarly.set(latest.runId, spoken);
          continue;
        }
      }
      const upTo = !message.streaming || whole ? message.text.length : part.words ? finishedSentences(message.text, from) : from;
      if (upTo <= from) continue;
      spoken.set(message.id, message.streaming ? upTo : WHOLE);
      this.spokenEarly.set(latest.runId, spoken);
      const piece = steered ? this.withoutGoodbye(latest.runId, message.id, message.text.slice(from, upTo)) : message.text.slice(from, upTo);
      if (!piece.trim()) continue;
      if (part.words) calls.agentInterim(call.id, piece, latest.runId, message.id);
      else calls.agentSays?.(call.id, piece, message.id, latest.runId);
    }
  }

  overtaken(callId: string, runId: string, messageId: string): boolean {
    const steers = this.deps.agents.steers(runId).filter((steer) => steer.body.source === "andrei-call" && steer.body.callId === callId);
    const threadId = steers[0]?.threadId;
    if (threadId === undefined) return false;
    const { t3 } = this.deps;
    const replies = t3.messages(threadId, { runId }).filter((message) => message.role === "assistant");
    const message = replies.find((reply) => reply.id === messageId);
    if (!message) return false;
    const run = t3.runs(threadId, 0).find((item) => item.runId === runId);
    const over = !run || isTerminal(run.status);
    return steers.some((steer) => {
      const read = t3.readAt(steer.threadId, steer.messageId);
      if (read !== null) return read > message.createdAt && !(over && message === replies.at(-1));
      return !over || run?.status !== "completed" || this.deps.agents.steerFate(steer) === "own";
    });
  }

  private callPart(callId: string, words: boolean, version: unknown): CallPart {
    const now = this.deps.calls().floorVersion?.(callId);
    return { callId, words, stale: typeof version === "number" && now !== undefined && now !== version };
  }

  private steeredCall(messageId: string): CallPart | null {
    const body = this.deps.agents.steer(messageId)?.body;
    return body?.source === "andrei-call" && body.callId ? this.callPart(body.callId, true, body.payload.floorVersion) : null;
  }

  private callStart(runId: string, messages: T3Message[]): CallPart | null {
    const send = this.deps.store.send(runId);
    const carried = typeof send?.payload.continues === "string" ? this.deps.agents.steers(runId).findLast((steer) => steer.body.source === "andrei-call" && !messages.some((message) => message.id === steer.messageId)) : undefined;
    if (carried?.body.callId) return this.callPart(carried.body.callId, true, carried.body.payload.floorVersion);
    return this.inCall(send) ? this.callPart(send!.call_id!, send!.source === "andrei-call", send!.payload.floorVersion) : null;
  }

  private callParts(run: T3Run, messages: T3Message[]): Map<string, CallPart> {
    const start = this.callStart(run.runId, messages);
    const read: { at: string; part: CallPart }[] = [];
    const parts = new Map<string, CallPart>();
    for (const message of messages) {
      if (message.role === "user") {
        const part = this.steeredCall(message.id);
        const at = !part ? null : (this.deps.t3.readAt(message.threadId, message.id) ?? (isTerminal(run.status) ? message.createdAt : null));
        if (part && at !== null) read.push({ at, part });
      } else {
        const part = read.findLast((words) => words.at <= message.createdAt)?.part ?? start;
        if (part) parts.set(message.id, part);
      }
    }
    return parts;
  }

  private callsIn(runId: string, messages: T3Message[]): string[] {
    const start = this.callStart(runId, messages);
    const landed = messages.filter((message) => message.role === "user").map((message) => this.steeredCall(message.id));
    return [...new Set([start, ...landed].flatMap((part) => part?.words && !part.stale ? [part.callId] : []))];
  }

  private markedAnswers(runId: string): Set<string> {
    return new Set(this.deps.t3.finalAnswers(runId).filter((answer) => answer.marked).map((answer) => answer.id));
  }

  private withoutGoodbye(runId: string, messageId: string, piece: string): string {
    const { text, hangup } = splitHangup(piece);
    if (hangup) this.goodbyes.set(runId, messageId);
    return text;
  }

  private saidGoodbye(threadId: string, runId: string): boolean {
    const id = this.goodbyes.get(runId);
    this.goodbyes.delete(runId);
    return id !== undefined && this.deps.t3.messages(threadId, { runId }).filter((message) => message.role === "assistant" && !isSilent(message.text)).at(-1)?.id === id;
  }

  private finishEarly(run: T3Run, messages: T3Message[], parts: Map<string, CallPart>): void {
    const { runId } = run;
    const marked = this.markedAnswers(runId);
    const spoken = this.spokenEarly.get(runId) ?? new Map<string, number>();
    if (spoken.size === 0 && marked.size === 0) return;
    const completed = run.status === "completed";
    this.fragments.delete(runId);
    const calls = this.deps.calls();
    const steered = messages.filter((message) => message.role === "user").length > 1;
    const replies = messages.filter((message) => message.role === "assistant");
    for (const [index, message] of (completed ? replies.slice(0, -1) : replies).entries()) {
      const part = parts.get(message.id);
      if (!part || part.stale) continue;
      const final = marked.has(message.id);
      const from = spoken.get(message.id) ?? (final ? 0 : undefined);
      if (from === undefined || from === WHOLE || isSilent(message.text) || (!completed && !final)) continue;
      if (!final && steered && unfinished(message.text) && retold(message.text, from, replies[index + 1], true) === true) {
        this.dropFragment(spoken, message, from, replies[index + 1]!);
        continue;
      }
      spoken.set(message.id, WHOLE);
      const piece = this.withoutGoodbye(runId, message.id, message.text.slice(from));
      if (!piece.trim()) continue;
      if (part.words) calls.agentInterim?.(part.callId, piece, runId, message.id);
      else calls.agentSays?.(part.callId, piece, message.id, runId);
    }
  }

  private spokenRest(threadId: string, runId: string): { key: string; rest: string } | null {
    const spoken = this.spokenEarly.get(runId);
    this.spokenEarly.delete(runId);
    this.fragments.delete(runId);
    if (!spoken) return null;
    const last = this.deps.t3.messages(threadId, { runId }).filter((message) => message.role === "assistant").at(-1);
    const from = last ? spoken.get(last.id) : undefined;
    if (!last || from === undefined || from === 0) return null;
    return { key: last.id, rest: from === WHOLE ? "" : last.text.slice(from) };
  }

  private fragmentFate(runId: string, message: T3Message, from: number, next: T3Message | undefined): "wait" | "retold" | "speak" {
    const now = this.deps.clock().getTime();
    const held = this.fragments.get(runId);
    const since = held?.id === message.id ? held.since : now;
    const late = now - since >= FRAGMENT_MS;
    const verdict = retold(message.text, from, next, late);
    if (verdict === null && !late) {
      this.fragments.set(runId, { id: message.id, since });
      return "wait";
    }
    this.fragments.delete(runId);
    return verdict === true ? "retold" : "speak";
  }

  private dropFragment(spoken: Map<string, number>, message: T3Message, from: number, next: T3Message): void {
    spoken.set(message.id, WHOLE);
    if (!spoken.has(next.id)) spoken.set(next.id, saidAgain(message.text, from, next.text));
  }

  private setDb(ok: boolean, error: string | null): void {
    if (ok === this.dbOk) return;
    this.dbOk = ok;
    this.deps.store.addEvent(ok ? "t3-db-ok" : "t3-db-error", null, { error });
    this.deps.banner("t3db", "error", ok ? null : TEXT.t3Unreadable);
  }

  private async pollOnce(): Promise<void> {
    let readError: string | null = null;
    const note = (error: unknown, agentId: string | null, threadId: string | null) => {
      if (isReadError(error)) readError ??= errorText(error);
      else this.deps.store.addEvent("poll-error", agentId, { threadId, error: errorText(error) });
    };
    let scanned = this.scanned;
    if (!scanned) {
      try {
        this.scan();
        scanned = true;
      } catch (error) {
        note(error, null, null);
      }
    }
    if (scanned) {
      for (const agent of this.deps.agents.list) {
        try {
          await this.pollAgent(agent.id);
        } catch (error) {
          note(error, agent.id, null);
        }
        await yieldToIo();
      }
      if (this.deps.subs?.adoptLaunched) {
        try {
          await this.deps.subs.adoptLaunched();
        } catch (error) {
          note(error, null, null);
        }
      }
      for (const sub of this.ownSubs()) {
        await yieldToIo();
        try {
          await this.pollSub(sub);
        } catch (error) {
          note(error, sub.agent_id, sub.thread_id);
        }
      }
      try {
        this.deps.fallback?.refresh(DEFAULT_MODEL);
      } catch (error) {
        note(error, null, null);
      }
      try {
        this.deps.logins?.tick();
        this.deps.loginAlarm?.tick();
        await this.tellSubsPaused();
      } catch (error) {
        note(error, null, null);
      }
      try {
        await this.resumeLimited();
      } catch (error) {
        note(error, null, null);
      }
      if (this.deps.fallback) {
        for (const sub of this.ownSubs()) {
          try {
            await this.deps.subs?.settleInstance?.(sub);
          } catch (error) {
            note(error, sub.agent_id, sub.thread_id);
          }
        }
      }
      if (this.deps.prompts) {
        try {
          this.deps.prompts.poll();
        } catch (error) {
          note(error, null, null);
        }
      }
    }
    this.setDb(readError === null, readError);
    if (scanned && readError === null && this.deps.held) {
      try {
        for (const agent of this.deps.agents.list) {
          const threadId = this.deps.store.agent(agent.id)?.current_thread_id;
          if (threadId) await this.deps.held.release(threadId, agent.id);
        }
        for (const sub of this.ownSubs()) if (!sub.linked) await this.deps.held.release(sub.thread_id, sub.agent_id);
      } catch (error) {
        note(error, null, null);
      }
    }
    if (scanned && readError === null && this.deps.settler) {
      this.deps.settler.kick().catch((error) => note(error, null, null));
    }
    for (const agent of this.deps.agents.list) {
      try {
        this.pushAgent(agent.id);
      } catch {}
    }
  }

  isCompact(run: T3Run): boolean {
    if ((this.deps.t3.runUserMessage(run.runId)?.text ?? "").trim() === COMPACT_TEXT) return true;
    return run.status === "interrupted" && (this.deps.t3.interruptReason(run.runId) ?? "").startsWith("Skipped compaction");
  }

  private async processRuns(threadId: string, handler: (run: T3Run) => Promise<void>, deferUnknown: boolean, seen?: (runs: T3Run[]) => void): Promise<void> {
    const store = this.deps.store;
    const after = this.lastOrdinal.get(threadId) ?? 0;
    const runs = this.deps.t3.runs(threadId, after);
    seen?.(runs);
    let contiguous = true;
    for (const run of runs) {
      if (!isTerminal(run.status)) {
        contiguous = false;
        continue;
      }
      if (!store.isProcessed(run.runId)) {
        if (deferUnknown && !store.send(run.runId) && this.deps.agents.deliveryPending(threadId)) {
          contiguous = false;
          continue;
        }
        if (this.undecided(threadId, run)) {
          contiguous = false;
          continue;
        }
        if (this.isCompact(run)) {
          store.addEvent("compact-ignored", null, { threadId, runId: run.runId, status: run.status });
        } else {
          try {
            await handler(run);
          } catch (error) {
            if (isReadError(error)) throw error;
            store.addEvent("handler-error", null, { runId: run.runId, error: errorText(error) });
          }
        }
        store.markProcessed(run.runId, threadId);
      }
      if (contiguous) this.lastOrdinal.set(threadId, run.ordinal);
    }
  }

  private undecided(threadId: string, run: T3Run): boolean {
    if (run.status === "completed" || this.deps.t3.continuation?.(run)?.state !== "due") return false;
    const key = dueKey(run.runId);
    if (!this.deps.store.isProcessed(key)) {
      this.deps.store.markProcessed(key, threadId);
      this.deps.store.addEvent("t3-continuation-due", null, { threadId, runId: run.runId, status: run.status });
    }
    return true;
  }

  private async pollAgent(agentId: string): Promise<void> {
    const row = this.deps.store.agent(agentId);
    const threadId = row?.current_thread_id ?? null;
    if (threadId) {
      this.noticeDirect(agentId, threadId);
      for (const run of this.deps.t3.runs(threadId, this.lastOrdinal.get(threadId) ?? 0)) {
        if (run.status === "queued" || this.deps.store.isProcessed(run.runId)) continue;
        this.postSent(agentId, threadId, run.runId);
        if (!isTerminal(run.status)) this.postAnswers(agentId, threadId, run, this.direct.get(run.runId), this.deps.agents.steeredNow(run.runId));
      }
      await this.processRuns(threadId, (run) => this.handleAgentRun(agentId, threadId, run), true, (runs) => this.noteRead(agentId, runs));
      this.speakEarly(agentId, threadId);
      const latest = this.deps.t3.latestRun(threadId);
      this.agentActive.set(agentId, (latest !== null && !isTerminal(latest.status)) || this.deps.agents.inflightFor(threadId) > 0);
      this.tokens.set(agentId, this.deps.t3.contextTokens(threadId)?.used ?? null);
      this.recordStart(agentId, threadId);
      this.noticeAgentRequests(agentId, threadId);
    } else {
      this.agentActive.set(agentId, false);
      this.tokens.set(agentId, null);
      this.blocked.set(agentId, []);
    }
    if (this.deps.agents.hasOutbox(agentId)) await this.deps.agents.kick(agentId);
    await this.deps.agents.checkTriggers(agentId);
    this.deps.agents.syncWarm(agentId);
    if (this.deps.subs) void this.deps.subs.pump(agentId).catch(() => {});
  }

  private postSent(agentId: string, threadId: string, runId: string): void {
    const { store, t3, chat, agents } = this.deps;
    for (const item of t3.sentToUser?.(runId) ?? []) {
      const key = sentKey(item.id);
      if (store.isProcessed(key)) continue;
      store.markProcessed(key, threadId);
      const { text } = stripControl(item.text);
      if (!text) continue;
      const message = chat.post(agentId, "agent", "text", { text, via: "text" });
      agents.noteCliMessage(agentId, message.id);
      store.addEvent("sent-to-user", agentId, { runId, itemId: item.id, messageId: message.id });
    }
  }

  private postAnswers(agentId: string, threadId: string, run: T3Run, direct: number | undefined, steered: OutboxRow[]): string | null {
    const { store, t3, chat, agents } = this.deps;
    const send = store.send(run.runId);
    if (CONTROL_SOURCES.has(send?.source ?? "") || (!send && agents.deliveryPending(threadId))) return null;
    const answers = t3.finalAnswers(run.runId);
    const parts = this.callParts(run, t3.messages(threadId, { runId: run.runId }));
    let answered: string | null = null;
    for (const answer of run.status === "completed" ? answers.slice(0, -1) : answers) {
      if (!answer.marked || (send?.payload.meetingTask && !parts.has(answer.id))) continue;
      const key = sentKey(answer.id);
      const { topic, text, quiet } = readAnswer(answer);
      if (!store.isProcessed(key)) {
        store.markProcessed(key, threadId);
        if (quiet === "stray") store.addEvent("silent-with-text", agentId, { runId: run.runId, source: send?.source ?? "other", text: text.slice(0, 500) });
        if (quiet === null) {
          const message = chat.post(agentId, "agent", "text", { text, via: parts.has(answer.id) ? "call" : "text" });
          this.fileTopic(agentId, threadId, topic, answered === null ? send : null, [message.id, ...this.askedBetween(agentId, answered, answer.at, direct, steered)]);
          store.addEvent("answer-before-end", agentId, { runId: run.runId, answerId: answer.id, messageId: message.id });
        }
      }
      if (quiet === null) answered = answer.at;
    }
    return answered;
  }

  private askedBetween(agentId: string, after: string | null, upTo: string | null, direct: number | undefined, steered: OutboxRow[]): number[] {
    const items = steered.filter((item) => item.source !== "andrei-call" && ANDREI_SOURCES.has(item.source) && (after === null || item.created_at > after) && (upTo === null || item.created_at <= upTo));
    return [...(direct !== undefined && after === null ? [direct] : []), ...this.steeredIds(agentId, items)];
  }

  private inCall(send: ReturnType<Store["send"]>): boolean {
    return Boolean(send?.call_id) && (send!.source === "andrei-call" || EVENT_SOURCES.has(send!.source));
  }

  private noticeDirect(agentId: string, threadId: string): void {
    const store = this.deps.store;
    const after = this.lastOrdinal.get(threadId) ?? 0;
    for (const run of this.deps.t3.runs(threadId, after)) {
      const key = `direct:${run.runId}`;
      if (store.send(run.runId) || store.isProcessed(run.runId) || store.isProcessed(key)) continue;
      if (this.deps.agents.deliveryPending(threadId)) return;
      if (this.adoptRun(agentId, threadId, run)) continue;
      store.markProcessed(key, threadId);
      const user = this.deps.t3.runUserMessage(run.runId);
      const text = (user?.text ?? "").trim();
      if (!text || text === COMPACT_TEXT || CREW_HEADER.test(text)) continue;
      if (user?.createdBy === "agent" || HARNESS_TAG.test(text)) {
        store.addEvent("t3-injected", agentId, { threadId, runId: run.runId, createdBy: user?.createdBy ?? null, text: text.slice(0, 200) });
        continue;
      }
      try {
        this.deps.wake?.("direct", run.requestedAt);
      } catch {}
      const message = this.deps.chat.post(agentId, "andrei", "text", { text, via: "text", direct: true });
      this.direct.set(run.runId, message.id);
      this.deps.agents.noteAndrei(agentId);
      if (!this.deps.agents.andreiWaiting(agentId)) this.deps.agents.advanceTicks(agentId, message.id, runStarted(run.status) ? message.id : null);
      store.addEvent("andrei-direct", agentId, { threadId, runId: run.runId, messageId: message.id });
    }
  }

  private adoptRun(agentId: string, threadId: string, run: T3Run): boolean {
    const { store, t3 } = this.deps;
    const origin = t3.origin?.(run.runId) ?? null;
    if (origin === null) return false;
    if (origin.continues !== null) {
      const before = store.send(origin.continues);
      if (!before || t3.runs(threadId, 0).find((other) => other.runId === origin.continues)?.status === "completed") return false;
      const { bootstrap: _bootstrap, ...payload } = before.payload;
      store.addSend({ run_id: run.runId, agent_id: agentId, thread_id: threadId, source: before.source, call_id: before.call_id, payload: { ...payload, continues: origin.continues } });
      store.addEvent("t3-continued", agentId, { threadId, runId: run.runId, continues: origin.continues, source: before.source });
      return true;
    }
    const steer = origin.messageId === null || run.status === "cancelled" ? null : this.deps.agents.steer(origin.messageId);
    if (steer === null) return false;
    const { source, callId, payload } = steer.body;
    store.addSend({ run_id: run.runId, agent_id: agentId, thread_id: threadId, source, call_id: callId, payload });
    store.addEvent("steer-own-run", agentId, { threadId, runId: run.runId, into: steer.runId, source });
    return true;
  }

  private noteRead(agentId: string, runs: T3Run[]): void {
    const row = this.deps.store.agent(agentId);
    const delivered = row?.delivered_up_to ?? null;
    if (delivered === null || delivered <= (row?.read_up_to ?? 0)) return;
    let upTo: number | null = null;
    for (const run of runs) {
      if (!runStarted(run.status)) continue;
      const send = this.deps.store.send(run.runId);
      const direct = this.direct.get(run.runId);
      const tick = send ? this.deps.agents.tick(agentId, [send]) : direct !== undefined && direct <= delivered ? direct : null;
      if (tick !== null && (upTo === null || tick > upTo)) upTo = tick;
    }
    if (upTo !== null) this.deps.agents.advanceTicks(agentId, null, upTo);
  }

  private recordStart(agentId: string, threadId: string): void {
    if (this.startRecorded.get(agentId) === threadId) return;
    const store = this.deps.store;
    if (store.lastThreadEvent("context-start", threadId)) {
      this.startRecorded.set(agentId, threadId);
      return;
    }
    const first = this.deps.t3.runs(threadId, 0)[0];
    if (!first || !isTerminal(first.status)) return;
    const tokens = this.deps.t3.firstContextTokens(threadId);
    if (tokens === null) return;
    const budget = this.deps.cfg.startWarnTokens;
    store.addEvent("context-start", agentId, { threadId, tokens, budget });
    this.startRecorded.set(agentId, threadId);
    if (tokens > budget) this.deps.chat.post(agentId, "system", "notice", { text: TEXT.startOver(this.deps.agents.displayName(agentId), tokens, budget) });
  }

  private noticeAgentRequests(agentId: string, threadId: string): void {
    const requests = this.deps.t3.pendingRequests(threadId);
    const name = this.deps.agents.displayName(agentId);
    const link = this.deps.t3.link(threadId);
    this.blocked.set(
      agentId,
      requests.map((request) => ({ id: request.id, text: TEXT.blocked(name, request.kind), kind: request.kind, link, at: request.createdAt })),
    );
    for (const request of requests) {
      const key = `request:${request.id}`;
      if (this.deps.store.isProcessed(key)) continue;
      this.deps.store.markProcessed(key, threadId);
      this.deps.store.addEvent("agent-blocked", agentId, { requestId: request.id, kind: request.kind, payload: request.payload });
      this.deps.chat.post(agentId, "system", "notice", { text: TEXT.blocked(name, request.kind), t3Request: { kind: request.kind, link: this.deps.t3.link(threadId) } });
    }
  }

  blockedRequests(agentId: string): number {
    return this.blocked.get(agentId)?.length ?? 0;
  }

  inbox(): InboxItem[] {
    const store = this.deps.store;
    return buildInbox({
      agentIds: this.deps.agents.list.map((agent) => agent.id),
      questions: (agentId) => store.openQuestions(agentId),
      secrets: (agentId) => store.pendingSecretsOf(agentId),
      prompts: (agentId) => [...(this.blocked.get(agentId) ?? []), ...(this.deps.prompts?.waitingPrompts(agentId) ?? [])],
      missedCalls: (agentId) => store.missedCallsAfter(agentId, this.deps.agents.row(agentId).read_message_id ?? 0),
      agenda: (agentId) => store.agenda(agentId).map((item) => ({ id: `a${item.id}`, text: item.text, task: item.task, createdAt: item.createdAt, updatedAt: item.updatedAt })),
      pullRequests: () => this.deps.pullRequests?.list() ?? [],
    });
  }

  pushInbox(): void {
    const items = this.inbox();
    const json = JSON.stringify(items);
    if (json === this.inboxJson) return;
    this.inboxJson = json;
    this.deps.broadcast({ t: "inbox", items });
  }

  scheduleInbox(): void {
    if (this.inboxScheduled) return;
    this.inboxScheduled = true;
    setImmediate(() => {
      this.inboxScheduled = false;
      if (this.stopped) return;
      try {
        this.pushInbox();
      } catch (error) {
        try {
          this.deps.store.addEvent("inbox-error", null, { error: errorText(error) });
        } catch {}
      }
    });
  }

  async handleAgentRun(agentId: string, threadId: string, run: T3Run): Promise<void> {
    const send = this.deps.store.send(run.runId);
    const source = send?.source ?? "other";
    try {
      await this.handleAgentRunBody(agentId, threadId, run, source);
    } finally {
      this.deps.agents.recordRun(agentId, run, source);
    }
  }

  private async handleControlRun(agentId: string, threadId: string, run: T3Run, source: string): Promise<void> {
    const store = this.deps.store;
    const send = store.send(run.runId);
    if (run.status === "completed") {
      const text = parseTopic(this.deps.t3.finalAssistantText(run.runId) ?? "").text;
      if (text && text !== SILENT) store.addEvent(`${source}-text`, agentId, { runId: run.runId, text: text.slice(0, 500) });
    }
    if (source === "keepalive") {
      if (run.status !== "completed") store.addEvent(`${source}-ended`, agentId, { runId: run.runId, status: run.status });
      return;
    }
    let archived = false;
    if (run.status !== "completed") {
      try {
        archived = Boolean(this.deps.t3.thread(threadId)?.archivedAt);
      } catch {}
    }
    store.addEvent(`${source}-ended`, agentId, { runId: run.runId, status: run.status, archived });
    const reason = String(send?.payload.reason ?? (source === "checkpoint" ? "cold and large" : "size cap"));
    if (this.deps.agents.row(agentId).current_thread_id === threadId) this.deps.agents.dropContext(agentId, reason);
  }

  private fileTopic(agentId: string, threadId: string, topic: string | null, send: ReturnType<Store["send"]>, extra: number[]): void {
    const store = this.deps.store;
    const resolved = this.deps.agents.resolveTopic(agentId, threadId, topic);
    const cli = this.deps.agents.takeCliMessages(agentId);
    if (!resolved) return;
    const ids = [...extra, ...cli];
    const messageId = Number(send?.payload.messageId);
    if (Number.isFinite(messageId) && messageId > 0) ids.push(messageId);
    const questionId = send?.source === "answer" ? String(send.payload.questionId ?? "") : "";
    if (questionId) {
      const card = store.findQuestion(agentId, questionId);
      if (card) ids.push(card.id);
    }
    store.setTopic(ids, resolved);
  }

  private steeredIds(agentId: string, items: OutboxRow[]): number[] {
    const ids: number[] = [];
    for (const item of items) {
      const id = item.source === "answer" ? (this.deps.store.findQuestion(agentId, String(item.payload.questionId ?? ""))?.id ?? null) : Number(item.payload.messageId);
      if (id !== null && Number.isSafeInteger(id) && id > 0) ids.push(id);
    }
    return ids;
  }

  private async passOn(agentId: string, threadId: string, run: T3Run, next: string, source: string, answered: string | null, direct: number | undefined, steers: AgentSteer[]): Promise<void> {
    const { store, agents } = this.deps;
    this.spokenEarly.delete(run.runId);
    this.fragments.delete(run.runId);
    if (direct !== undefined && answered === null) this.direct.set(next, direct);
    if (agents.row(agentId).prepare_run_id === run.runId) store.updateAgent(agentId, { prepare_run_id: next });
    const again: AgentSteer[] = [];
    for (const steer of steers) {
      const fate = agents.steerFate(steer);
      if (fate === "own") continue;
      if (fate !== "read") again.push(steer);
      else if (answered === null || steer.body.items.some((item) => item.created_at > answered)) store.moveSteer(steer.messageId, next);
    }
    store.addEvent("agent-run-continued", agentId, { runId: run.runId, by: next, status: run.status, source, ...(again.length > 0 ? { resent: again.flatMap((steer) => steer.body.items.map((item) => item.id)) } : {}) });
    await this.resendSteers(agentId, run, again);
  }

  private async resendSteers(agentId: string, run: T3Run, steers: AgentSteer[]): Promise<void> {
    for (const { messageId, body } of steers) {
      this.deps.store.dropSteer(messageId);
      for (const item of body.items) await this.deps.agents.sendToAgent(agentId, item.text, item.source as "andrei-text", { callId: item.call_id, payload: { ...item.payload, resent: resends(item.payload) + 1, resentFrom: run.runId } });
    }
  }

  private runInstance(threadId: string, run: T3Run): string | null {
    try {
      return this.deps.t3.ranOn?.(threadId, run.runId) ?? null;
    } catch {
      throw new T3ReadError("Could not read the run's provider.");
    }
  }

  private async handleAgentRunBody(agentId: string, threadId: string, run: T3Run, source: string): Promise<void> {
    const instance = this.runInstance(threadId, run);
    if (this.deps.agents.config(agentId).sourceThreadId && run.status !== "cancelled") {
      const previous = this.deps.limits?.get(threadId);
      if (previous && run.ordinal > previous.ordinal && previous.provider !== instance) {
        this.deps.limits?.clear(threadId, "linked provider changed");
      }
    }
    const store = this.deps.store;
    const send = store.send(run.runId);
    const messages = this.deps.t3.messages(threadId, { runId: run.runId });
    const parts = this.callParts(run, messages);
    const calls = this.callsIn(run.runId, messages);
    const answerCalls = async (text: string, except: string | null = null, key: string | null = null) => {
      for (const callId of calls) if (callId !== except) await this.reply(callId, text, run, key);
    };
    const direct = this.direct.get(run.runId);
    this.direct.delete(run.runId);
    const steers = this.deps.agents.steers(run.runId);
    const steered = steers.flatMap((steer) => steer.body.items);
    this.postSent(agentId, threadId, run.runId);
    const answered = this.postAnswers(agentId, threadId, run, direct, steered);
    const asked = answered === null ? send : null;
    const fileRest = (topic: string | null, ids: number[] = []) => this.fileTopic(agentId, threadId, topic, asked, [...this.askedBetween(agentId, answered, null, direct, steered), ...ids]);
    if (parts.size > 0) this.finishEarly(run, messages, parts);
    const goodbye = this.saidGoodbye(threadId, run.runId);
    const next = run.status === "completed" ? null : (this.deps.t3.continuation?.(run) ?? null);
    if (next?.state === "started") {
      await this.passOn(agentId, threadId, run, next.runId, source, answered, direct, steers);
      for (const callId of calls) await this.merged(callId, run, next.runId);
      return;
    }
    const refused = next?.state === "refused";
    const hit = this.deps.limits ? limitHit(this.deps.t3, run) : null;
    const driver = instance ? this.deps.agents.driverFor(agentId, instance) : null;
    if (hit) {
      if (instance && driver === CLAUDE_DRIVER) this.loginWorked(instance, threadId, run);
      if (!CONTROL_SOURCES.has(source)) fileRest(null);
      await this.pauseAgent(agentId, threadId, run, source, calls, hit, instance, driver);
      return;
    }
    if (this.deps.logins && loginLost(this.deps.t3, run)) {
      if (!CONTROL_SOURCES.has(source)) fileRest(null);
      if (driver === "codex") {
        store.addEvent("agent-run-ended", agentId, { runId: run.runId, status: run.status, source, login: true, driver: "codex" });
        if (source !== "keepalive") this.deps.chat.notice(agentId, TEXT.codexLogin);
        await answerCalls("Не удалось войти в Codex. Проверь аккаунт и попробуй снова.");
        return;
      }
      if (!instance || driver !== CLAUDE_DRIVER) {
        if (source !== "keepalive") this.deps.chat.notice(agentId, "T3 could not sign in. Check the provider for this thread.");
        await answerCalls("Не удалось войти. Проверь аккаунт и попробуй снова.");
        return;
      }
      this.pauseAgentLogin(agentId, threadId, run, source, calls, instance);
      return;
    }
    if (instance && driver === CLAUDE_DRIVER) this.loginWorked(instance, threadId, run);
    this.limitPassed(threadId, run);
    if (CONTROL_SOURCES.has(source)) {
      await this.handleControlRun(agentId, threadId, run, source);
      return;
    }
    if (typeof send?.payload.steeredInto === "string" && run.status === "cancelled") {
      store.addEvent("agent-run-ended", agentId, { runId: run.runId, status: run.status, source, steeredInto: send.payload.steeredInto });
      if (source === "andrei-call" && send.call_id) await this.merged(send.call_id, run, send.payload.steeredInto);
      return;
    }
    if (run.status === "completed") {
      const last = this.deps.t3.finalAnswers(run.runId).at(-1);
      const part = last ? parts.get(last.id) : undefined;
      const early = this.spokenRest(threadId, run.runId);
      if (typeof send?.payload.meetingTask === "string" && this.deps.taskReady?.(agentId, send.payload.meetingTask)) {
        store.addEvent("meeting-task-ready", agentId, { runId: run.runId });
        if (!part) return;
      }
      const { topic, said, text, quiet } = readAnswer(last);
      const silent = quiet !== null;
      const posted = last?.marked === true && store.isProcessed(sentKey(last.id));
      if (quiet === "stray" && !posted) store.addEvent("silent-with-text", agentId, { runId: run.runId, source, text: text.slice(0, 500) });
      fileRest(topic, silent || posted ? [] : [this.deps.chat.post(agentId, "agent", "text", { text, via: part ? "call" : "text" }).id]);
      const rest = silent ? "" : early ? early.rest.trim() : said;
      const spoken = goodbye ? `${rest}\n[[hangup]]`.trim() : rest;
      if (part?.words && !part.stale) await this.reply(part.callId, spoken || SILENT, run, last!.id);
      else if (part && !part.stale && spoken) this.says(part.callId, spoken, last!.id, run.runId);
      await answerCalls(SILENT, part?.words ? part.callId : null, last?.id);
      store.addEvent("agent-turn", agentId, { runId: run.runId, source, silent: silent && answered === null, topic, tokens: this.deps.t3.contextTokens(threadId)?.used ?? null });
      return;
    }
    fileRest(null);
    if (run.status === "failed" && !refused) {
      store.addEvent("agent-run-ended", agentId, { runId: run.runId, status: run.status, source });
      this.deps.chat.notice(agentId, TEXT.runFailed);
      await answerCalls("Не получилось ответить. Повтори, пожалуйста.");
      return;
    }
    const reason = run.status === "interrupted" ? this.deps.t3.interruptReason(run.runId) : null;
    const latest = run.status === "interrupted" ? this.deps.t3.latestRun(threadId) : null;
    store.addEvent("agent-run-ended", agentId, { runId: run.runId, status: run.status, source, reason });
    if (run.status !== "interrupted" && run.status !== "cancelled" && !refused) {
      await answerCalls(SILENT);
      return;
    }
    const newer = latest !== null && latest.ordinal > run.ordinal;
    const text = typeof send?.payload.text === "string" ? send.payload.text : null;
    const allowed = refused ? RESENDS_AFTER_RESTART : 1;
    const fromAndrei = ANDREI_SOURCES.has(source) && text !== null;
    const lost = run.status === "cancelled" || refused || (reason === null && !newer);
    const resend = fromAndrei && lost && answered === null && resends(send!.payload) < allowed;
    if (lost && send) this.deps.agents.notesLost(threadId, send.payload);
    const again = lost ? steers.filter((steer) => this.deps.agents.steerFate(steer) !== "own" && steer.body.items.every((item) => resends(item.payload) < allowed)) : [];
    if (!resend && again.length === 0) {
      if (run.status === "interrupted" || (refused && fromAndrei && answered === null)) this.deps.chat.notice(agentId, reason === "Stopped by user" ? TEXT.runStopped : TEXT.runInterrupted);
      await answerCalls(SILENT);
      return;
    }
    this.deps.chat.notice(agentId, TEXT.resent(run.status === "cancelled"));
    store.addEvent("resend", agentId, { runId: run.runId, source, status: run.status, ...(refused ? { restart: true } : {}), ...(again.length > 0 ? { steered: again.flatMap((steer) => steer.body.items.map((item) => item.id)) } : {}) });
    if (resend) {
      const { bootstrap: _bootstrap, reason: _reason, rules: _rules, continues: _continues, ...payload } = send!.payload;
      await this.deps.agents.sendToAgent(agentId, text!, source as "andrei-text", { callId: send!.call_id, payload: { ...payload, resent: resends(payload) + 1, resentFrom: run.runId } });
    } else if (again.every((steer) => steer.body.source !== "andrei-call")) await answerCalls(SILENT);
    await this.resendSteers(agentId, run, again);
  }

  private threadSelection(threadId: string): ModelSelection | null {
    try {
      return this.deps.t3.thread(threadId)?.selection ?? null;
    } catch {
      return null;
    }
  }

  private recordLimit(threadId: string, run: T3Run, hit: T3Limit, instance: string | null, fallbackModel: string | null): ModelSelection | null {
    const selected = this.threadSelection(threadId);
    const selection = instance && instance !== selected?.instanceId ? { instanceId: instance, model: fallbackModel ?? "" } : selected;
    if (!this.deps.fallback || !instance) return selection;
    let text: string | null = null;
    try {
      text = this.deps.t3.finalAssistantText(run.runId);
    } catch {}
    this.deps.fallback.record(instance, selection?.model || fallbackModel, hit, text);
    return selection;
  }

  private async pauseAgent(agentId: string, threadId: string, run: T3Run, source: string, calls: string[], hit: T3Limit, instance: string | null, driver: string | null): Promise<void> {
    const limits = this.deps.limits!;
    const store = this.deps.store;
    this.spokenEarly.delete(run.runId);
    this.fragments.delete(run.runId);
    store.addEvent("agent-run-ended", agentId, { runId: run.runId, status: run.status, source, limit: true });
    if (driver === "codex") {
      const { pause, noticed } = limits.pause({ agentId, threadId, kind: "agent", run, hit, quiet: source === "keepalive", driver: "codex", provider: instance });
      const when = limits.label(limits.shownAt(pause));
      if (!noticed && ANDREI_SOURCES.has(source) && source !== "andrei-call") this.deps.chat.notice(agentId, TEXT.codexLimit(when, pause.resetAt !== null));
      for (const callId of calls) await this.reply(callId, `Лимит Codex исчерпан, попробую снова после ${when}.`, run);
      return;
    }
    if (!instance || driver !== CLAUDE_DRIVER) {
      if (source !== "keepalive") this.deps.chat.notice(agentId, "T3 reported a usage limit. Crew could not verify the provider for that turn.");
      for (const callId of calls) await this.reply(callId, "Лимит исчерпан. Не удалось определить аккаунт.", run);
      return;
    }
    const current = this.recordLimit(threadId, run, hit, instance, null);
    const fallback = this.deps.fallback;
    const next = fallback && current && fallback.enabled("agent", agentId) ? this.deps.agents.selectionFor(agentId, current) : null;
    const moved = next && current && fallback!.account(next.instanceId).key !== fallback!.account(current.instanceId).key ? next.instanceId : null;
    if (moved && source !== "keepalive") {
      const send = store.send(run.runId);
      if (source === "checkpoint" || source === "prepare") {
        store.addEvent("limit-moved", agentId, { threadId, runId: run.runId, from: current!.instanceId, to: moved, dropped: true });
        if (this.deps.agents.row(agentId).current_thread_id === threadId) this.deps.agents.dropContext(agentId, String(send?.payload.reason ?? "size cap"));
        return;
      }
      const text = typeof send?.payload.text === "string" ? send.payload.text : null;
      if (source === "andrei-call" && send?.call_id && text !== null && !send.payload.resent) {
        store.addEvent("limit-moved", agentId, { threadId, runId: run.runId, from: current!.instanceId, to: moved, resent: true });
        const { bootstrap: _bootstrap, reason: _reason, rules: _rules, ...payload } = send.payload;
        await this.deps.agents.sendToAgent(agentId, text, "andrei-call", { callId: send.call_id, payload: { ...payload, resent: true, resentFrom: run.runId } });
        return;
      }
      limits.pause({ agentId, threadId, kind: "agent", run, hit, provider: current!.instanceId, moved });
      store.addEvent("limit-moved", agentId, { threadId, runId: run.runId, from: current!.instanceId, to: moved });
      for (const callId of calls) await this.reply(callId, LIMIT_MOVED_CALL_TEXT, run);
      return;
    }
    const own = fallback && current ? fallback.account(current.instanceId) : null;
    const account = own?.own ? { provider: current!.instanceId, name: own.name, home: own.home } : null;
    const { pause, noticed } = limits.pause({ agentId, threadId, kind: "agent", run, hit, quiet: source === "keepalive", provider: instance, account });
    const when = limits.label(limits.shownAt(pause));
    if (!noticed && ANDREI_SOURCES.has(source) && source !== "andrei-call") this.deps.chat.notice(agentId, TEXT.limitLater(when, pause.account));
    for (const callId of calls) await this.reply(callId, limitCallText(when), run);
  }

  private loginWorked(instanceId: string, threadId: string, run: T3Run): void {
    const logins = this.deps.logins;
    if (!logins?.watching() || (run.status !== "completed" && !(this.deps.limits && limitHit(this.deps.t3, run))) || emptyRun(this.deps.t3, run)) return;
    logins.worked(instanceId, threadId, run);
  }

  private pauseAgentLogin(agentId: string, threadId: string, run: T3Run, source: string, calls: string[], instance: string): void {
    const store = this.deps.store;
    this.spokenEarly.delete(run.runId);
    this.fragments.delete(run.runId);
    store.addEvent("agent-run-ended", agentId, { runId: run.runId, status: run.status, source, login: true });
    const login = this.deps.logins!.failed(instance, threadId, run);
    this.deps.limits?.pauseLogin({ agentId, threadId, kind: "agent", run, login, quiet: source === "keepalive", provider: instance });
    const callId = calls.at(-1);
    if (callId) this.unansweredCalls.set(threadId, { callId, run });
  }

  private pauseSubLogin(sub: SubRow, run: T3Run, instance: string): void {
    const store = this.deps.store;
    const threadId = sub.thread_id;
    store.updateSub(threadId, { last_handled_run_id: run.runId, last_run_status: run.status });
    store.addEvent("subagent-run-ended", sub.agent_id, { threadId, runId: run.runId, status: run.status, login: true });
    const login = this.deps.logins!.failed(instance, threadId, run);
    this.deps.limits?.pauseLogin({ agentId: sub.agent_id, threadId, kind: "sub", run, login, provider: instance });
  }

  private subInstance(sub: SubRow): string {
    return this.deps.agents.ranOn(sub.thread_id) ?? this.deps.subs?.instanceOf?.(sub) ?? (sub.provider || CLAUDE_DRIVER);
  }

  private async tellSubsPaused(): Promise<void> {
    const { logins, limits, agents, store } = this.deps;
    if (!logins || !limits) return;
    for (const entry of logins.lost()) {
      for (const pause of limits.loginPaused(entry.home)) {
        if (pause.kind !== "sub" || pause.told || !agents.has(pause.agentId) || agents.loginHeld(pause.agentId)) continue;
        const sub = store.sub(pause.threadId);
        if (!sub || sub.state !== "active") continue;
        limits.markTold(pause.threadId);
        await this.tellSubPaused(sub, entry, pause);
      }
    }
  }

  private async tellSubPaused(sub: SubRow, entry: LoginEntry, pause: LimitPause): Promise<void> {
    const which = entry.own ? `The Claude login of ${entry.name}` : `${ownerName()}'s Claude login`;
    const text = [`[${subHeader(sub)} · paused: Claude login lost]`, `${which} is lost, which stopped its turn. Crew has told ${ownerName()} and continues it by itself once he has logged in again; nothing to do.`].join("\n");
    await this.deps.agents.sendToAgent(sub.agent_id, text, "subagent-event", { payload: { subThreadId: sub.thread_id, runId: pause.runId, login: true }, summary: `${kindOf(sub)} ${sub.thread_id} «${sub.title}» paused by a lost Claude login` });
  }

  private limitPassed(threadId: string, run: T3Run): void {
    const limits = this.deps.limits;
    if (!limits) return;
    const pause = limits.get(threadId);
    if (pause?.login && (pause.resumedAt === null || this.cutShort(pause, run))) return;
    if (pause && this.provesNothing(pause, run)) return;
    if (pause && run.ordinal > pause.ordinal && run.requestedAt >= pause.failedAt) limits.clear(threadId, `run ${run.status}`, true);
  }

  private provesNothing(pause: LimitPause, run: T3Run): boolean {
    if (!emptyRun(this.deps.t3, run)) return false;
    return pause.resumedAt === null || this.deps.t3.runUserMessage(run.runId)?.createdBy === "agent";
  }

  private cutShort(pause: LimitPause, run: T3Run): boolean {
    if (typeof this.deps.store.send(run.runId)?.payload.steeredInto === "string") return true;
    return pause.kind === "agent" && (run.status === "cancelled" || (run.status === "interrupted" && this.deps.t3.interruptReason(run.runId) === null));
  }

  private laterRuns(pause: LimitPause): T3Run[] {
    return this.deps.t3.runs(pause.threadId, pause.ordinal).filter((run) => run.status !== "queued" && run.requestedAt >= pause.failedAt && !this.isCompact(run) && !this.provesNothing(pause, run));
  }

  private pauseOver(pause: LimitPause): string | null {
    const store = this.deps.store;
    const gone = threadGone(this.deps.t3.thread(pause.threadId));
    if (gone) return gone;
    if (!this.deps.agents.has(pause.agentId)) return "agent removed";
    if (pause.kind === "agent" && store.agent(pause.agentId)?.current_thread_id !== pause.threadId) return "context changed";
    if (pause.kind === "agent" && store.agent(pause.agentId)?.stale !== 0) return "context dropped";
    if (pause.kind === "agent" && this.deps.agents.linkedProviderChanged(pause.agentId, pause.threadId, pause.provider)) return "linked provider changed";
    if (pause.kind === "sub" && store.sub(pause.threadId)?.state !== "active") return "sub-agent not active";
    if (pause.login) return this.loginOver(pause);
    const last = this.laterRuns(pause).at(-1);
    if (last && isTerminal(last.status) && store.isProcessed(last.runId) && !limitHit(this.deps.t3, last)) return `run ${last.status}`;
    return null;
  }

  private loginOver(pause: LimitPause): string | null {
    const { store } = this.deps;
    const last = this.laterRuns(pause).findLast((run) => typeof store.send(run.runId)?.payload.steeredInto !== "string");
    if (pause.resumedAt === null || !last || !isTerminal(last.status) || !store.isProcessed(last.runId) || last.requestedAt < pause.resumedAt) return null;
    if (loginLost(this.deps.t3, last) || limitHit(this.deps.t3, last)) return null;
    if (!this.cutShort(pause, last)) return `run ${last.status}`;
    this.deps.limits!.retryLater(pause.threadId);
    return null;
  }

  async resumeLimited(): Promise<void> {
    const limits = this.deps.limits;
    if (!limits) return;
    const now = this.deps.clock().getTime();
    for (const pause of limits.list()) {
      const over = this.pauseOver(pause);
      if (over) {
        limits.clear(pause.threadId, over, over.startsWith("run "));
        if (pause.kind === "agent" && this.deps.agents.has(pause.agentId)) void this.deps.agents.kick(pause.agentId).catch(() => {});
        continue;
      }
      if (pause.resumedAt !== null && now - Date.parse(pause.resumedAt) > RESUME_STUCK_MS && this.laterRuns(pause).every((run) => Boolean(pause.login) && run.requestedAt < pause.resumedAt!)) limits.retryLater(pause.threadId);
    }
    if (this.deps.fallback) {
      for (const pause of limits.list()) {
        if (pause.resumedAt !== null || pause.quiet || pause.moved || pause.login || pause.driver === "codex") continue;
        await this.moveEarly(pause);
      }
    }
    for (const pause of limits.due()) {
      await this.resumePause(pause);
      await yieldToIo();
    }
  }

  private async moveEarly(pause: LimitPause): Promise<void> {
    const fallback = this.deps.fallback!;
    const limits = this.deps.limits!;
    if (pause.kind === "agent") {
      if (!this.deps.agents.has(pause.agentId)) return;
      const current = this.deps.agents.currentSelection(pause.agentId);
      const next = current ? this.deps.agents.selectionFor(pause.agentId, current) : null;
      if (!current || !next || fallback.account(next.instanceId).key === fallback.account(current.instanceId).key) return;
      if (!fallback.room(next.instanceId, next.model).ok) return;
      limits.markMoved(pause.threadId, current.instanceId, next.instanceId);
      this.deps.store.addEvent("limit-moved", pause.agentId, { threadId: pause.threadId, runId: pause.runId, from: current.instanceId, to: next.instanceId, early: true });
      return;
    }
    const sub = this.deps.store.sub(pause.threadId);
    if (!sub || sub.state !== "active") return;
    const move = (await this.deps.subs?.moveOnLimit?.(sub, true)) ?? null;
    if (!move) return;
    if (move.outcome === "resumed") limits.clear(pause.threadId, `moved to ${move.to}`);
    else limits.markMoved(pause.threadId, move.from, move.to);
    await this.tellSubMoved(sub, move, pause.runId);
  }

  private async tellSubMoved(sub: SubRow, move: LimitMove, runId: string): Promise<void> {
    const fallback = this.deps.fallback!;
    const until = fallback.until(move.from, sub.model);
    const reset = until ? ` (it resets ${this.deps.agents.stamp(new Date(until))})` : "";
    const after = move.outcome === "held" ? "; the message to continue did not go through yet, and Crew sends it again shortly" : ", and it continues there now";
    const text = [`[${subHeader(sub)} · moved to ${fallback.label(move.to)}]`, `Its turn stopped on the usage limit of ${accountTitle(fallback.account(move.from))}${reset}, so Crew moved it to ${fallback.label(move.to)}${after}; nothing to do. Its rules, brief, your messages and its last reports went along; the rest of its context did not.`].join("\n");
    await this.deps.agents.sendToAgent(sub.agent_id, text, "subagent-event", { payload: { subThreadId: sub.thread_id, runId, limit: true, movedTo: move.to }, summary: `${kindOf(sub)} ${sub.thread_id} «${sub.title}» moved to ${move.to} by the usage limit of ${move.from}` });
  }

  private async resumePause(pause: LimitPause): Promise<boolean> {
    const limits = this.deps.limits!;
    const store = this.deps.store;
    const t3 = this.deps.t3;
    const later = this.laterRuns(pause);
    if (pause.login ? later.some((run) => !isTerminal(run.status) || !store.isProcessed(run.runId)) : later.length > 0) return false;
    if (this.resumeWaits(pause)) return false;
    if (pause.kind === "agent" && !pause.login && this.deps.calls().activeCall(pause.agentId)) return false;
    limits.markResumed(pause.threadId);
    if (pause.quiet) {
      limits.clear(pause.threadId, "reset passed");
      store.addEvent("limit-resumed", pause.agentId, { threadId: pause.threadId, kind: pause.kind, quiet: true });
      if (this.deps.agents.has(pause.agentId)) void this.deps.agents.kick(pause.agentId).catch(() => {});
      return false;
    }
    try {
      const resumeLine = pause.driver === "codex" ? CODEX_RESUME_LINE : LIMIT_RESUME_TEXT.slice(LIMIT_RESUME_TEXT.indexOf("Claude"));
      const reached = t3.messages(pause.threadId, { afterCreatedAt: pause.failedAt }).find((m) => m.role === "user" && (pause.login ? m.text.includes(LOGIN_RESUME_LINE) : m.text.includes(resumeLine) || (pause.moved !== null && pause.moved !== undefined && m.text.includes("Crew moved this thread to"))));
      if (reached) {
        store.addEvent("limit-resume-adopted", pause.agentId, { threadId: pause.threadId, runId: pause.runId, newRunId: reached.runId });
        return true;
      }
      let newRunId: string | null;
      if (pause.kind === "agent") {
        const moved = pause.login ? null : this.movedAgentText(pause);
        const stay = pause.driver === "codex" ? `[Crew · usage limit]\n${CODEX_RESUME_LINE}` : pause.login ? this.deps.agents.loginResumeText(pause.threadId, pause.from ?? pause.ordinal, pause.provider) : LIMIT_RESUME_AGENT_TEXT;
        const result = moved ? await this.deps.agents.continueMoved(pause.agentId, pause.threadId, moved, LIMIT_RESUME_AGENT_TEXT) : await this.deps.agents.resumeStopped(pause.agentId, pause.threadId, stay, pause.provider);
        if (!result.ok) throw new Error(result.error);
        newRunId = result.runId;
      } else {
        const fallback = this.deps.fallback;
        const text = pause.moved && pause.provider && fallback ? limitSwitchText(fallback.label(pause.provider), fallback.label(pause.moved), fallback.account(pause.moved).own) : pause.login ? this.subLoginText(pause) : LIMIT_RESUME_TEXT;
        const sent = await this.deps.agents.withThread(pause.threadId, () => t3.send(pause.threadId, this.subText(pause.threadId, text)));
        store.updateSub(pause.threadId, { last_run_id: sent.runId, last_run_status: "running" });
        newRunId = sent.runId;
      }
      store.addEvent("limit-resumed", pause.agentId, { threadId: pause.threadId, kind: pause.kind, runId: pause.runId, newRunId, tries: pause.tries });
      this.pushAgent(pause.agentId);
      await this.answerCall(pause);
      return true;
    } catch (error) {
      limits.retryLater(pause.threadId);
      if (isReadError(error)) throw error;
      store.addEvent("limit-resume-failed", pause.agentId, { threadId: pause.threadId, kind: pause.kind, error: errorText(error) });
      return false;
    }
  }

  private resumeWaits(pause: LimitPause): boolean {
    if (pause.driver === "codex") return false;
    const logins = this.deps.logins;
    if (!logins?.watching()) return false;
    if (pause.kind === "agent") return this.deps.agents.loginHeld(pause.agentId, pause.threadId);
    const sub = this.deps.store.sub(pause.threadId);
    return sub !== null && logins.holds(this.deps.subs?.instanceOf?.(sub) ?? this.subInstance(sub), pause.threadId);
  }

  private subLoginText(pause: LimitPause): string {
    const sub = this.deps.store.sub(pause.threadId);
    return (sub ? this.deps.subs?.loginResumeText?.(sub, pause.from ?? pause.ordinal) : null) ?? `[Crew] ${LOGIN_RESUME_LINE}`;
  }

  private async answerCall(pause: LimitPause): Promise<void> {
    const call = this.unansweredCalls.get(pause.threadId);
    this.unansweredCalls.delete(pause.threadId);
    if (call && pause.login) await this.reply(call.callId, "Не получилось ответить. Повтори, пожалуйста.", call.run);
  }

  private subText(threadId: string, text: string): string {
    const sub = this.deps.store.sub(threadId);
    return sub ? (this.deps.subs?.withHandover?.(sub, text) ?? text) : text;
  }

  private movedAgentText(pause: LimitPause): string | null {
    const fallback = this.deps.fallback;
    if (!pause.moved || !pause.provider || !fallback) return null;
    const next = this.deps.agents.selectionFor(pause.agentId)?.instanceId ?? pause.moved;
    const from = fallback.account(pause.provider);
    const to = fallback.account(next);
    if (from.key === to.key) return null;
    const until = fallback.until(pause.provider, null) ?? pause.resetAt;
    return ["[Crew · usage limit · moved]", movedResumeText({ from, toLabel: fallback.label(next), until, stamp: (iso) => this.deps.agents.stamp(new Date(iso)) })].join("\n");
  }

  private says(callId: string, text: string, key: string, runId: string): void {
    try {
      this.deps.calls().agentSays?.(callId, text, key, runId);
    } catch (error) {
      this.deps.store.addEvent("call-reply-failed", null, { callId, error: errorText(error) });
    }
  }

  private async merged(callId: string, run: T3Run, into: string): Promise<void> {
    try {
      await this.deps.calls().agentMerged?.(callId, { runId: run.runId, requestedAt: run.requestedAt, completedAt: run.completedAt }, into);
    } catch (error) {
      this.deps.store.addEvent("call-reply-failed", null, { callId, error: errorText(error) });
    }
  }

  private async reply(callId: string, text: string, run: T3Run | null = null, key: string | null = null): Promise<void> {
    try {
      await this.deps.calls().agentReply(callId, text, run ? { runId: run.runId, requestedAt: run.requestedAt, completedAt: run.completedAt } : null, key);
    } catch (error) {
      this.deps.store.addEvent("call-reply-failed", null, { callId, error: errorText(error) });
    }
  }

  private async pollSub(sub: SubRow): Promise<void> {
    await this.processRuns(sub.thread_id, (run) => this.handleSubRun(sub.thread_id, run), false);
    await this.forwardRequests(sub.thread_id);
    if (await this.stopIfGone(sub.thread_id)) return;
    this.updateSubView(sub.thread_id);
    await this.wakeAsleep(sub.thread_id);
  }

  private async wakeAsleep(threadId: string): Promise<void> {
    const { store, t3, agents } = this.deps;
    const sub = store.sub(threadId);
    const silent = sub && sub.state === "active" ? readWatch(sub).silent : undefined;
    const why = sub && silent && !silent.told ? this.asleep(sub, silent) : null;
    if (!sub || !silent || !why) {
      this.asleepSince.delete(threadId);
      return;
    }
    const now = this.deps.clock().getTime();
    const since = this.asleepSince.get(threadId) ?? now;
    this.asleepSince.set(threadId, since);
    if (now - since < ASLEEP_MS) return;
    this.asleepSince.delete(threadId);
    if (silent.nudged) {
      store.updateSub(threadId, { watchdog_json: JSON.stringify({ ...readWatch(sub), silent: { ...silent, told: true } }) });
      store.addEvent("subagent-asleep", sub.agent_id, { threadId, runId: silent.run, why });
      const lost = why === "long" ? "what it waits for has not woken it for 4 hours" : "nothing of its own is running that would wake it";
      const text = `[${subHeader(sub)} · asleep]\nIts last turn ended silent, and ${lost}. Crew told it so once, and it ended silent again. Look at it with crew sub show, then nudge it, close it (crew sub done), or park it if it waits for events by design (crew sub park).`;
      await agents.sendToAgent(sub.agent_id, text, "subagent-event", { payload: { subThreadId: threadId, runId: silent.run, asleep: true }, summary: `sub-agent ${threadId} «${sub.title}» ended silent and nothing will wake it` });
      return;
    }
    try {
      const sent = await agents.withThread(threadId, async () => (t3.latestRun(threadId)?.runId === silent.run ? t3.send(threadId, this.subText(threadId, nudgeText(why))) : null));
      if (!sent) return;
      store.updateSub(threadId, { last_run_id: sent.runId, last_run_status: "running" });
      store.addEvent("subagent-nudged", sub.agent_id, { threadId, runId: silent.run, newRunId: sent.runId, why });
      this.deps.banner("t3cli", "info", null);
    } catch (error) {
      if (isReadError(error)) throw error;
      store.addEvent("subagent-nudge-failed", sub.agent_id, { threadId, runId: silent.run, error: errorText(error) });
      this.deps.banner("t3cli", "error", TEXT.t3NotAccepting);
    }
  }

  private asleep(sub: SubRow, silent: Silent): "gone" | "none" | "long" | null {
    const { store, t3, agents, limits, logins } = this.deps;
    const threadId = sub.thread_id;
    const latest = t3.latestRun(threadId);
    if (!latest || latest.runId !== silent.run) return null;
    if (store.queuedFor(threadId) > 0 || agents.inflightFor(threadId) > 0 || limits?.held(threadId)) return null;
    if (logins?.watching() && logins.holds(this.deps.subs?.instanceOf?.(sub) ?? this.subInstance(sub))) return null;
    if (t3.backgroundTasks(threadId) > 0) return this.deps.clock().getTime() - Date.parse(latest.completedAt ?? latest.requestedAt) >= BACKGROUND_CAP_MS ? "long" : null;
    if (silent.tasks > 0) return "gone";
    return readPark(sub)?.run === silent.run ? null : "none";
  }

  async stopIfGone(threadId: string): Promise<boolean> {
    const store = this.deps.store;
    const sub = store.sub(threadId);
    if (!sub || sub.state !== "active") return false;
    let reason: string | null = threadGone(this.deps.t3.thread(threadId));
    if (reason === "thread missing" && this.deps.clock().getTime() - Date.parse(sub.created_at) < MISSING_GRACE_MS) reason = null;
    if (!reason) return false;
    const sent = this.unheard(threadId, null);
    store.updateSub(threadId, { state: "stopped" });
    store.addEvent("subagent-gone", sub.agent_id, { threadId, reason });
    const word = GONE_WORDS[reason] ?? reason;
    const advice = sub.linked ? `Its T3 thread is ${word}, so Crew marked it stopped and no longer follows it.` : `Its T3 thread is ${word}, so Crew marked this sub-agent stopped and no longer follows it. If its work is not finished, start a new sub-agent.`;
    const text = `[${subHeader(sub)} · ${reason}]\n${[...this.sentParts(sent), advice].join("\n\n")}`;
    this.markHeard(threadId, sent);
    await this.deps.agents.sendToAgent(sub.agent_id, text, "subagent-event", { payload: { subThreadId: threadId, gone: reason }, summary: `${kindOf(sub)} ${threadId} «${sub.title}»: ${reason}, marked stopped` });
    this.pushAgent(sub.agent_id);
    return true;
  }

  private sinceReport(threadId: string, ended: T3Run | null): T3Run[] {
    const { t3 } = this.deps;
    const out: T3Run[] = [];
    for (const run of t3.runs(threadId, 0).reverse()) {
      if (ended && run.ordinal > ended.ordinal) continue;
      const reported = run.status === "completed" ? !this.isCompact(run) && !emptyRun(t3, run) : run.status === "failed" && limitHit(t3, run) === null && !loginLost(t3, run);
      if (reported && run.runId !== ended?.runId) break;
      out.unshift(run);
    }
    return out;
  }

  private unheard(threadId: string, ended: T3Run | null): T3SentText[] {
    const { t3, store } = this.deps;
    return this.sinceReport(threadId, ended).flatMap((run) => {
      const reported = run.runId === ended?.runId && (run.status === "completed" || run.status === "failed");
      const answers = reported ? [] : t3.finalAnswers(run.runId).filter((answer) => answer.marked && aboveSilent(answer.text) === null);
      return [...(t3.sentToUser?.(run.runId) ?? []), ...answers.map(({ id, text, at }) => ({ id, text, at, answer: true }))].sort((a, b) => a.at.localeCompare(b.at)).filter((item) => !store.isProcessed(sentKey(item.id)));
    });
  }

  private questioned(threadId: string, ended: T3Run): boolean {
    const { t3 } = this.deps;
    const first = t3.runs(threadId, 0)[0]?.runId;
    return this.sinceReport(threadId, ended).some((run) => (t3.userInputs?.(threadId, run.runId) ?? []).slice(run.runId === first ? 1 : 0).some((message) => message.createdBy !== "agent" && asksSomething(wordsBeforeTools(message.text))));
  }

  private parkOn(sub: SubRow, run: T3Run): { parked_json?: string } {
    const park = readPark(sub);
    return park && park.run !== (this.deps.t3.latestRun(sub.thread_id)?.runId ?? null) ? { parked_json: JSON.stringify({ ...park, run: run.runId }) } : {};
  }

  private restSilent(sub: SubRow, run: T3Run, above: string): void {
    const { store, t3 } = this.deps;
    const threadId = sub.thread_id;
    const tasks = t3.backgroundTasks(threadId);
    const nudged = t3.runUserMessage(run.runId)?.text.startsWith(NUDGE_HEAD) === true;
    const park = readPark(sub);
    const { found, resumedRun } = readWatch(sub);
    store.updateSub(threadId, {
      last_handled_run_id: run.runId,
      last_run_status: run.status,
      ...(above ? { activity_text: activityLine(above), activity_at: run.completedAt } : {}),
      watchdog_json: JSON.stringify({ found, resumedRun, resumes: 0, silent: { run: run.runId, tasks, ...(nudged ? { nudged } : {}) } }),
      ...this.parkOn(sub, run),
    });
    store.addEvent("subagent-silent", sub.agent_id, { threadId, runId: run.runId, tasks, parked: park !== null, ...(above ? { text: above.slice(0, 500) } : {}) });
  }

  private markHeard(threadId: string, sent: T3SentText[]): void {
    for (const item of sent) this.deps.store.markProcessed(sentKey(item.id), threadId);
  }

  private sentParts(sent: T3SentText[], final = ""): string[] {
    return sentParts(sent, final, (date) => this.deps.agents.stamp(date));
  }

  async handleSubRun(threadId: string, run: T3Run): Promise<void> {
    const store = this.deps.store;
    const sub = store.sub(threadId);
    if (!sub || sub.state !== "active") return;
    const instance = this.runInstance(threadId, run);
    const claude = instance && this.deps.agents.driverFor(sub.agent_id, instance) === CLAUDE_DRIVER ? instance : null;
    if (run.status !== "completed" && !sub.linked && this.deps.t3.continuation?.(run)) this.returnSteers(sub, run);
    const hit = this.deps.limits && !sub.linked && claude ? limitHit(this.deps.t3, run) : null;
    if (hit && claude) {
      await this.pauseSub(sub, run, hit, claude);
      return;
    }
    const lost = Boolean(claude && this.deps.logins && loginLost(this.deps.t3, run));
    if (lost && claude && this.deps.logins) {
      if (!sub.linked) {
        this.pauseSubLogin(sub, run, claude);
        return;
      }
      this.deps.logins.failed(claude, threadId, run);
    } else if (claude && this.deps.logins?.watching()) this.loginWorked(claude, threadId, run);
    this.limitPassed(threadId, run);
    const pause = this.deps.limits?.get(threadId) ?? null;
    if (pause && this.provesNothing(pause, run)) {
      this.stayPaused(sub, run);
      return;
    }
    const watch = readWatch(sub);
    if (run.status === "completed" || run.status === "failed") {
      const { text: final, words, last, silent } = turnReport(this.deps.t3.finalAnswers(run.runId), run.status === "completed" && !sub.linked);
      const sent = this.unheard(threadId, run);
      const finish = sub.bg === 1 && this.deps.subs?.finishBackground !== undefined && this.deps.t3.latestRun(threadId)?.runId === run.runId && this.deps.t3.backgroundTasks(threadId) === 0 && (this.deps.t3.heldRuns?.(threadId) ?? []).length === 0;
      const asked = silent && this.questioned(threadId, run);
      if (silent && !asked && !finish && sent.length === 0) {
        this.restSilent(sub, run, words);
        return;
      }
      const parts = this.sentParts(sent, words);
      const text = silent && !words && parts.length > 0 ? parts.join("\n\n") : withFinal(parts, (sub.linked ? clipLinked(quoteReserved(final), threadId) : quoteReserved(words || final)) || "(no text)");
      const header = `[${subHeader(sub)} · turn ended · ${run.status}]`;
      const park = readPark(sub);
      const unparked = park !== null && park.run !== (this.deps.t3.latestRun(threadId)?.runId ?? null);
      store.updateSub(threadId, {
        last_handled_run_id: run.runId,
        last_run_status: run.status,
        ...(words ? { activity_text: activityLine(last || words), activity_at: run.completedAt } : {}),
        watchdog_json: JSON.stringify({ ...watch, resumes: 0, silent: undefined }),
        ...(unparked ? { parked_json: null } : {}),
      });
      if (sub.bg !== 1 && run.status === "completed" && this.deps.t3.latestRun(threadId)?.runId === run.runId && this.deps.t3.backgroundTasks(threadId) === 0) this.deps.taskReady?.(sub.agent_id);
      if (unparked) store.addEvent("subagent-unparked", sub.agent_id, { threadId, runId: run.runId });
      const mute = asked && !words && parts.length === 0 ? "\n(It ended this turn silent, although a message with a question reached it in this turn.)" : "";
      const note = lost ? `\n(A Claude login is lost, which stopped this turn. Crew never writes to a linked thread, so it does not continue by itself: once ${ownerName()} has logged in again, it goes on when someone writes to it.)` : finish ? "\n(Background job: Crew marked it done and archived its thread.)" : unparked ? `\n${parkEndedText(threadId)}` : "";
      store.addEvent("forward", sub.agent_id, { threadId, runId: run.runId, status: run.status, ...(sent.length > 0 ? { sent: sent.map((item) => item.id) } : {}) });
      this.markHeard(threadId, sent);
      await this.deps.agents.sendToAgent(sub.agent_id, `${header}\n${text}${mute}${note}`, "subagent-event", { payload: { subThreadId: threadId, runId: run.runId, ...(sub.linked ? { linked: true } : {}) }, summary: `${kindOf(sub)} ${threadId} «${sub.title}» ended a turn (${run.status}): ${summaryText(words || sent.at(-1)?.text || final || "(no text)")}` });
      if (finish) await this.deps.subs!.finishBackground!(threadId);
      return;
    }
    if (run.status === "interrupted" && !sub.linked) {
      await this.handleInterruptedSub(sub, run);
      return;
    }
    store.updateSub(threadId, { last_handled_run_id: run.runId, last_run_status: run.status });
    store.addEvent("subagent-run-ended", sub.agent_id, { threadId, runId: run.runId, status: run.status });
  }

  private returnSteers(sub: SubRow, run: T3Run): void {
    const { store, t3 } = this.deps;
    for (const { messageId, body } of store.steers(run.runId)) {
      const fate = t3.steerFate?.(sub.thread_id, messageId) ?? null;
      if (fate === "own" || fate === "read" || !("text" in body)) continue;
      store.dropSteer(messageId);
      store.enqueueSub(sub.agent_id, sub.thread_id, "send", { text: body.text });
      store.addEvent("subagent-resend", sub.agent_id, { threadId: sub.thread_id, runId: run.runId });
    }
  }

  private stayPaused(sub: SubRow, run: T3Run): void {
    const { store } = this.deps;
    const threadId = sub.thread_id;
    store.updateSub(threadId, { last_handled_run_id: run.runId, last_run_status: run.status, ...this.parkOn(sub, run) });
    store.addEvent("subagent-run-ended", sub.agent_id, { threadId, runId: run.runId, status: run.status, empty: true });
  }

  private async pauseSub(sub: SubRow, run: T3Run, hit: T3Limit, instance: string): Promise<void> {
    const limits = this.deps.limits!;
    const store = this.deps.store;
    store.updateSub(sub.thread_id, { last_handled_run_id: run.runId, last_run_status: run.status });
    store.addEvent("subagent-run-ended", sub.agent_id, { threadId: sub.thread_id, runId: run.runId, status: run.status, limit: true });
    this.recordLimit(sub.thread_id, run, hit, instance, sub.model);
    const move = this.deps.fallback ? ((await this.deps.subs?.moveOnLimit?.(sub)) ?? null) : null;
    if (move) {
      if (move.outcome === "held") limits.pause({ agentId: sub.agent_id, threadId: sub.thread_id, kind: "sub", run, hit, provider: move.from, moved: move.to });
      await this.tellSubMoved(sub, move, run.runId);
      return;
    }
    const later = this.deps.subs?.movesLater?.(sub) ?? null;
    const account = this.deps.subs?.limitAccount?.(sub) ?? null;
    const { pause, first } = limits.pause({ agentId: sub.agent_id, threadId: sub.thread_id, kind: "sub", run, hit, provider: sub.provider, account });
    if (!first) return;
    const at = this.deps.agents.stamp(new Date(limits.shownAt(pause)));
    const named = account ? (account.name !== account.provider ? `${account.provider} (${account.name})` : account.provider) : null;
    const limit = named ? `the usage limit of ${named}` : "Claude's usage limit";
    const switchable = account !== null || this.deps.subs?.otherAccounts?.(sub) === true;
    const after = later ? `, or on ${later} as soon as its own background work has ended (T3 moves it only then); nothing to do.` : switchable ? `. To continue it sooner on another subscription: crew sub switch ${sub.thread_id} <instance> (crew sub instance lists them with their limits).` : "; nothing to do.";
    const text = [`[${subHeader(sub)} · paused: ${named ? `usage limit of ${named}` : "Claude usage limit"}]`, `Its turn stopped on ${limit}, which resets ${at}. Crew continues it ${account ? "there " : ""}by itself after the reset${after}`].join("\n");
    await this.deps.agents.sendToAgent(sub.agent_id, text, "subagent-event", { payload: { subThreadId: sub.thread_id, runId: run.runId, limit: true, ...(sub.provider ? { provider: sub.provider } : {}) }, summary: `${kindOf(sub)} ${sub.thread_id} «${sub.title}» paused by ${limit} until ${at}` });
  }

  async handleInterruptedSub(sub: SubRow, run: T3Run): Promise<boolean> {
    if (this.resuming.has(run.runId)) return false;
    const store = this.deps.store;
    const t3 = this.deps.t3;
    const latest = t3.latestRun(sub.thread_id);
    const instance = this.deps.logins?.watching() ? (this.deps.subs?.instanceOf?.(sub) ?? this.subInstance(sub)) : null;
    if (instance !== null && this.deps.logins!.holds(instance) && this.deps.limits && !(latest && latest.ordinal > run.ordinal) && t3.interruptReason(run.runId) === null) {
      store.updateSub(sub.thread_id, { last_handled_run_id: run.runId, last_run_status: run.status });
      this.deps.limits.pauseLogin({ agentId: sub.agent_id, threadId: sub.thread_id, kind: "sub", run, login: this.deps.logins!.home(instance), provider: instance });
      return false;
    }
    if (latest && latest.ordinal > run.ordinal) {
      store.updateSub(sub.thread_id, { last_handled_run_id: run.runId });
      return false;
    }
    const reason = t3.interruptReason(run.runId);
    const before = readWatch(store.sub(sub.thread_id) ?? sub);
    if (before.resumedRun === run.runId) return false;
    const sent = this.unheard(sub.thread_id, run);
    store.updateSub(sub.thread_id, { last_handled_run_id: run.runId, last_run_status: run.status });
    const header = `[${subHeader(sub)} · turn ended · interrupted]`;
    if (reason !== null) {
      store.updateSub(sub.thread_id, { watchdog_json: JSON.stringify({ ...before, resumedRun: run.runId }) });
      store.addEvent("forward", sub.agent_id, { threadId: sub.thread_id, runId: run.runId, status: "interrupted", reason, ...(sent.length > 0 ? { sent: sent.map((item) => item.id) } : {}) });
      this.markHeard(sub.thread_id, sent);
      await this.deps.agents.sendToAgent(sub.agent_id, `${header}\n${[...this.sentParts(sent), `(${reason})`].join("\n\n")}`, "subagent-event", { payload: { subThreadId: sub.thread_id, runId: run.runId }, summary: `sub-agent ${sub.thread_id} «${sub.title}» was interrupted (${reason})` });
      return false;
    }
    const resumes = before.resumes ?? 0;
    if (resumes >= MAX_RESUMES) {
      store.updateSub(sub.thread_id, { watchdog_json: JSON.stringify({ ...before, resumedRun: run.runId }) });
      store.addEvent("resume-gave-up", sub.agent_id, { threadId: sub.thread_id, runId: run.runId, resumes });
      this.markHeard(sub.thread_id, sent);
      await this.deps.agents.sendToAgent(sub.agent_id, `${header}\n${[...this.sentParts(sent), `(Interrupted ${resumes + 1} times in a row; Crew stopped resuming it. Nudge it with crew sub send or close it.)`].join("\n\n")}`, "subagent-event", { payload: { subThreadId: sub.thread_id, runId: run.runId }, summary: `sub-agent ${sub.thread_id} «${sub.title}» keeps being interrupted; Crew stopped resuming it` });
      return false;
    }
    this.resuming.add(run.runId);
    store.updateSub(sub.thread_id, { watchdog_json: JSON.stringify({ ...before, resumes: resumes + 1, resumedRun: run.runId }) });
    try {
      const since = run.completedAt ?? run.requestedAt;
      const reached = t3.messages(sub.thread_id, { afterCreatedAt: since }).find((m) => m.role === "user" && m.text.trimStart().startsWith(RESUME_TEXT));
      if (reached) {
        store.addEvent("resume-adopted", sub.agent_id, { threadId: sub.thread_id, runId: run.runId, newRunId: reached.runId });
        return true;
      }
      const sent = await this.deps.agents.withThread(sub.thread_id, () => t3.send(sub.thread_id, this.subText(sub.thread_id, RESUME_TEXT)));
      store.updateSub(sub.thread_id, { last_run_id: sent.runId, last_run_status: "running" });
      store.addEvent("resume", sub.agent_id, { threadId: sub.thread_id, runId: run.runId, newRunId: sent.runId });
      this.deps.banner("t3cli", "info", null);
      return true;
    } catch (error) {
      store.updateSub(sub.thread_id, { watchdog_json: JSON.stringify(before) });
      if (isReadError(error)) throw error;
      const message = errorText(error);
      store.addEvent("resume-failed", sub.agent_id, { threadId: sub.thread_id, runId: run.runId, error: message });
      this.deps.banner("t3cli", "error", TEXT.t3NotAccepting);
      return false;
    } finally {
      this.resuming.delete(run.runId);
    }
  }

  private async forwardRequests(threadId: string): Promise<void> {
    const { store, t3, clock } = this.deps;
    const requests = t3.pendingRequests(threadId).filter((request) => !store.isProcessed(`request:${request.id}`));
    if (requests.length === 0) return;
    const prompts = t3.waitingPrompts();
    for (const request of requests) {
      const key = `request:${request.id}`;
      const sub = store.sub(threadId);
      if (!sub) return;
      const prompt = prompts.find((item) => item.requestId === request.id) ?? null;
      if (!prompt && clock().getTime() - Date.parse(request.createdAt) < PROMPT_ITEM_WAIT_MS) continue;
      const text = [`[${subHeader(sub)} · blocked on a T3 prompt]`, `Kind: ${request.kind}`, ...promptDetails(prompt, prompt?.type === "approval_request" ? t3.askedCall(prompt.id) : null), `It waits in T3 until someone answers: ${sub.link}`].join("\n");
      const result = await this.deps.agents.sendToAgent(sub.agent_id, text, "subagent-event", { payload: { subThreadId: threadId, requestId: request.id }, summary: `${kindOf(sub)} ${threadId} «${sub.title}» is blocked on a T3 prompt (${request.kind})` });
      if (result.ok) {
        store.markProcessed(key, threadId);
        store.addEvent("forward-request", sub.agent_id, { threadId, requestId: request.id, kind: request.kind });
      }
    }
  }

  private updateSubView(threadId: string): void {
    const store = this.deps.store;
    const sub = store.sub(threadId);
    if (!sub) return;
    const latest = currentRun(this.deps.t3, threadId);
    const fields: Partial<SubRow> = {};
    if (latest && (latest.runId !== sub.last_run_id || latest.status !== sub.last_run_status)) {
      fields.last_run_id = latest.runId;
      fields.last_run_status = latest.status;
    }
    if (latest && !isTerminal(latest.status)) {
      const activity = this.deps.t3.runActivity(latest.runId);
      if (activity && activity.at !== sub.activity_at) {
        const line = activityLine(aboveSilent(activity.text) ?? activity.text);
        if (line) {
          fields.activity_text = line;
          fields.activity_at = activity.at;
        }
      }
    }
    if (Object.keys(fields).length > 0) store.updateSub(threadId, fields);
  }

  subViews(agentId: string): SubView[] {
    const subs = this.deps.store.subs(agentId);
    const open = subs.filter((sub) => sub.state === "active" || sub.state === "queued");
    const finished = subs
      .filter((sub) => sub.state === "done" || sub.state === "stopped")
      .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))
      .slice(0, 5);
    return [...open, ...finished].map((sub) => ({
      id: sub.thread_id,
      title: sub.title,
      state: sub.state,
      runStatus: sub.state === "queued" ? null : sub.last_run_status,
      activity: sub.state === "queued" ? TEXT.subStarting : sub.activity_text,
      activityAt: sub.activity_at,
      link: sub.link,
      branch: sub.branch,
      task: sub.task,
      ...(sub.linked ? { linked: true } : {}),
      ...(this.deps.prompts?.subWaitingKind(sub.thread_id) ? { waiting: this.deps.prompts.subWaitingKind(sub.thread_id) } : {}),
      callable: this.deps.callable?.(sub.thread_id) ?? false,
    }));
  }

  agentView(agentId: string): AgentView {
    const agent = this.deps.agents.config(agentId);
    const store = this.deps.store;
    const row = this.deps.agents.row(agentId);
    const openQuestions = store.openQuestionCount(agentId);
    const unread = store.unread(agentId, row.read_message_id);
    const subagents = this.subViews(agentId);
    let call: CallView | null = null;
    try {
      call = this.deps.calls().activeCall(agentId);
    } catch {}
    const missedUnseen = store.countCalls(agentId, "missed", row.read_message_id);
    const blocked = this.blockedRequests(agentId) + (this.deps.prompts?.attention(agentId) ?? 0);
    const subWorking = subagents.some((sub) => sub.state === "active" && sub.runStatus !== null && !isTerminal(sub.runStatus));
    let agentWorking = this.agentActive.get(agentId) ?? false;
    let activity: AgentActivity | null = null;
    let model = agent.sourceThreadId ? "T3 Code" : this.deps.agents.modelFor(agentId) ?? "Unavailable";
    if (row.current_thread_id) {
      try {
        if (agent.sourceThreadId) model = this.deps.t3.thread(row.current_thread_id)?.model || model;
        const latest = this.deps.t3.latestRun(row.current_thread_id);
        const running = latest !== null && !isTerminal(latest.status);
        const inflight = this.deps.agents.inflightFor(row.current_thread_id) > 0;
        agentWorking = running || inflight;
        if (running) {
          const item = this.deps.t3.latestTurnItem(latest.runId);
          activity = waitsOnPrompt(item) ? null : { kind: classifyActivity(item, this.deps.agents.memoryPaths(agentId)), at: item?.at ?? latest.requestedAt };
        } else if (inflight) {
          activity = { kind: "thinking", at: this.deps.agents.inflightSince(row.current_thread_id) ?? this.deps.clock().toISOString() };
        }
        if (this.blockedRequests(agentId) > 0) activity = null;
      } catch {}
    }
    let status: AgentStatus;
    const ringing = call?.status === "ringing" ? 1 : 0;
    if (ringing > 0) status = "waiting-for-you";
    else if (activity !== null) status = "working";
    else if (openQuestions > 0 || missedUnseen > 0 || blocked > 0) status = "waiting-for-you";
    else if (agentWorking || subWorking) status = "working";
    else if (this.deps.agents.refreshing.has(agentId)) status = "refreshing";
    else if (!row.current_thread_id && this.deps.agents.refreshFailing(agentId)) status = "error";
    else status = "idle";
    return {
      id: agent.id,
      name: row.alias ?? agent.name,
      status,
      unread,
      readMessageId: row.read_message_id,
      openQuestions,
      attention: openQuestions + blocked + ringing + missedUnseen,
      contextTokens: this.tokens.get(agentId) ?? null,
      model,
      voiceId: this.deps.agents.voiceId(agentId, row),
      link: row.current_thread_id ? this.deps.t3.link(row.current_thread_id) : null,
      subagents,
      projectName: agent.name,
      projectDir: homeDisplay(agent.projectRoot),
      alias: row.alias ?? null,
      persona: row.persona ?? null,
      activity,
      agenda: store.agenda(agentId).map((item) => ({ id: `a${item.id}`, text: item.text, task: item.task, createdAt: item.createdAt, updatedAt: item.updatedAt })),
      schedules: scheduleViews(store, agentId),
      pinnedAt: row.pinned_at ?? null,
      lastMessageAt: store.lastMessageAt(agentId),
      deliveredUpTo: row.delivered_up_to ?? null,
      readUpTo: row.read_up_to ?? null,
      look: lookFromKey(row.look),
      baseLook: agent.baseLook ?? null,
    };
  }

  views(): AgentView[] {
    return sortViews(this.deps.agents.list.map((agent) => this.agentView(agent.id)));
  }

  forgetView(agentId: string): void {
    this.sentViews.delete(agentId);
    this.scheduleInbox();
  }

  announce(agentId: string): void {
    this.sentViews.delete(agentId);
    this.pushAgent(agentId);
  }

  pushAgent(agentId: string): void {
    this.scheduleInbox();
    const view = this.agentView(agentId);
    const json = JSON.stringify(view);
    if (this.sentViews.get(agentId) === json) return;
    this.sentViews.set(agentId, json);
    this.deps.broadcast({ t: "agent", agent: view });
  }
}
