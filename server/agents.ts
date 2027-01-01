import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import type { Chat } from "./chat.ts";
import { type AgentConfig, type Config, instanceNames } from "./config.ts";
import { applyConnectors } from "./connectors.ts";
import { type ContextDecision, type ContextInput, decideContext, sizeLimit } from "./context.ts";
import { errorText, UserError } from "./errors.ts";
import { isAttachmentList, nativeImages } from "./files.ts";
import { type Fallback, moveLine, ownProfileNote, type Role, supportsModel } from "./fallback.ts";
import { HANDLE_LINE, lastRan, ownWords, recordLine, sessionFile, type Stopped, stoppedHeading, stoppedTurn, unanswered } from "./handover.ts";
import { limitHit } from "./limits.ts";
import { loginLost, type Logins, loginResumeText } from "./logins.ts";
import { ANDREI_SOURCES, CREW_MESSAGES, EVENT_SOURCES, formatStamp, inQuietHours, isOwnerHeader, ownerName, stampHeader, steeredLine } from "./protocol.ts";
import { repositoryNow } from "./repo.ts";
import type { MemoryKeeper, MemoryNews } from "./memoryKeeper.ts";
import { ARCHIVE_TEMPLATE, openTaskLines, readMemory } from "./memoryFiles.ts";
import { INDEX_FILE, MEMORY_TEMPLATE, moveMemory, needsMove, RECENT_TEMPLATE } from "./memoryMove.ts";
import { ARCHIVE_FILE, MEMORY_BUDGET, MEMORY_FILE, RECENT_BUDGET, RECENT_FILE } from "./memoryPass.ts";
import { MEMORY_HEAD, rulesChange, type RulesChange, rulesInBootstrap } from "./rules.ts";
import type { SleepState } from "./sleep.ts";
import type { AgendaRow, AgentRow, Message, OutboxRow, SteerBody, SteerRow, Store } from "./store.ts";
import { isCodexModelId, type CodexModel } from "./t3/codex.ts";
import { t3Host } from "./t3/host.ts";
import type { ModelSelection, SteerFate, T3, T3Compaction, T3ContextTokens, T3Instance, T3Run } from "./t3/types.ts";
import { COMPACT_TEXT, currentRun, isTerminal, MODEL_NOT_SENT, openItem, steerPlan, T3ReadError, threadGone, waitsOnPrompt } from "./t3/types.ts";
import { taskSection } from "./taskState.ts";
import { TEXT } from "./texts.ts";
import { heldIds, transcriptPath } from "./transcripts.ts";
import { pickVoice, type Voice } from "./voice/voices.ts";

export { ANDREI_QUIET_MS } from "./context.ts";

export type ModelCatalog = ReadonlyMap<string, CodexModel[]>;
type SavedCodexModel = CodexModel & { instanceId: string };

export const MODEL_SLUGS: Record<string, string> = { opus: "claude-opus-5-6", fable: "claude-fable-5-2" };
export const DEFAULT_MODEL = MODEL_SLUGS.opus;
export const REFRESH_RETRY_MS = 60_000;
export const OUTBOX_RETRY_MS = 30_000;
export const MOVE_RETRY_MS = 60_000;
export const MOVED_CALL_LINES = 40;
export const MAX_ATTEMPTS = 120;
export const MISSING_GRACE_MS = 2 * 60 * 1000;
export const ADOPT_WINDOW_MS = 10 * 60 * 1000;
export const RECHECK_AFTER_FAILURES = 3;
export const ADOPT_SKEW_MS = 5_000;
export const SINCE_LINES = 8;
export const CALL_PREP_MAX_MS = 120_000;
export const CALL_PREP_POLL_MS = 250;
export const CHAT_EFFORT = "xhigh";
export const CALL_EFFORT = "medium";
export const SINCE_CHARS = 260;
export const AREA_CHARS = 240;
export const TAIL_CHARS = 2000;
export const TAIL_TOTAL_CHARS = 30_000;
export const TAIL_SCAN = 600;
export const MEMORY_CUT = 40_000;
export const LIST_MAX_LINES = 10;
export const REFRESH_NOTICE = TEXT.refreshed;
export const ALIAS_MAX = 32;
export const PERSONA_MAX = 1500;
export const AGENDA_MAX = 160;

export const MEMORY_FILES: Record<string, string> = {
  [MEMORY_FILE]: MEMORY_TEMPLATE,
  [RECENT_FILE]: RECENT_TEMPLATE,
  [ARCHIVE_FILE]: ARCHIVE_TEMPLATE,
  "log.md": "# Log\n",
};

export const V0_FILES = ["handoff.md", "tasks.md", "notes.md"];

export type SendSource =
  | "andrei-text"
  | "andrei-voice"
  | "andrei-call"
  | "andrei-memory"
  | "answer"
  | "subagent-event"
  | "watchdog"
  | "external"
  | "peer"
  | "prepare"
  | "checkpoint"
  | "keepalive"
  | "call-control"
  | "profile"
  | "schedule"
  | "schedule-removed"
  | "created"
  | "resume"
  | "other";

export type SendResult = { ok: true; runId: string | null; queued: boolean; merged?: boolean; into?: string | null; busy?: boolean } | { ok: false; error: string };

const SLOW_DELIVERY_MS = 3000;

export type SendOptions = { callId?: string | null; payload?: Record<string, unknown>; summary?: string };

const RETRYABLE: ReadonlySet<string> = new Set(["andrei-text", "andrei-voice", "answer", "andrei-memory", "subagent-event", "watchdog", "external", "peer", "profile", "schedule", "schedule-removed", "created", "other"]);
const NO_CONTEXT: ReadonlySet<string> = new Set(["profile", "schedule-removed"]);
const QUIET_SOURCES: ReadonlySet<string> = new Set(["keepalive"]);
const ANDREI_INPUT: ReadonlySet<string> = new Set(["andrei-text", "andrei-voice", "answer"]);
const STEER_INTO: ReadonlySet<string> = new Set([...ANDREI_INPUT, "andrei-memory", "resume", ...EVENT_SOURCES]);

type Unit = { items: OutboxRow[]; text: string; source: string; callId: string | null; payload: Record<string, unknown> };
type ItemOutcome = "delivered" | "retry";
export type AgentSteer = SteerRow<Extract<SteerBody, { items: OutboxRow[] }>>;
export type AgentMove = { from: string; to: string; now: boolean; back: boolean; reason: string };
type Left = { threadId: string; at: string };
type BootExtra = { stopped?: Stopped | null; leaving?: boolean; again?: Left | null; rules?: RulesChange | null };
type Notes = { rules: RulesUpdate | null; news: MemoryNews | null };
type RulesUpdate = { from: string | null; to: string; text: string; change: RulesChange | null };
type Reached = { runId: string; text: string };
type Carried = { source: string; payload: Record<string, unknown> };

export function tickOf(items: Carried[], cardId: (questionId: string) => number | null): number | null {
  let top: number | null = null;
  for (const item of items) {
    if (!ANDREI_INPUT.has(item.source)) continue;
    const id = item.source === "answer" ? cardId(String(item.payload.questionId ?? "")) : Number(item.payload.messageId);
    if (id !== null && Number.isSafeInteger(id) && id > 0 && (top === null || id > top)) top = id;
  }
  return top;
}

export function steeredText(text: string, finishes = false, kind: "steered" | "steeredCall" = "steered"): string {
  const line = steeredLine(kind, finishes);
  const cut = text.indexOf("\n");
  return cut < 0 ? `${text}\n${line}` : `${text.slice(0, cut)}\n${line}${text.slice(cut)}`;
}

export function deliverable(items: OutboxRow[]): OutboxRow[] {
  const held = items.findIndex((item) => heldIds(item).length > 0);
  if (held < 0) return items;
  return items.filter((item, index) => index < held || (heldIds(item).length === 0 && !ANDREI_INPUT.has(item.source)));
}

export function memoryText(file: string, text: string, budget: number): string {
  const clean = text.trim();
  if (!clean) return `(${file} is empty)`;
  if (clean.length <= budget) return clean;
  const shown = clean.length <= MEMORY_CUT ? clean : clean.slice(0, clean.lastIndexOf("\n", MEMORY_CUT) > 0 ? clean.lastIndexOf("\n", MEMORY_CUT) : MEMORY_CUT);
  return `${shown}\n${CREW_MESSAGES.memoryOver(file, clean.length, budget, shown.length < clean.length)}`;
}

export type Profile = { alias: string | null; persona: string | null };

export function cleanProfile(alias: string | null, persona: string | null): Profile | null {
  const name = (alias ?? "").replace(/\s+/g, " ").trim();
  const character = (persona ?? "").trim();
  if (name.length > ALIAS_MAX || character.length > PERSONA_MAX) return null;
  return { alias: name || null, persona: character || null };
}

export function withHostRules(rules: string): string {
  return [rules.trimEnd(), t3Host().rules].filter(Boolean).join("\n\n");
}

export function withProfile(rules: string, profile: Profile, projectName: string): string {
  let text = rules.trimEnd();
  if (profile.alias) {
    const line = `${ownerName()} named you ${profile.alias}; your area is ${projectName}.`;
    const newline = text.indexOf("\n");
    text = text.startsWith("#") ? (newline < 0 ? `${text}\n\n${line}` : `${text.slice(0, newline)}\n\n${line}${text.slice(newline)}`) : `${line}\n\n${text}`;
  }
  if (profile.persona) text = `${text}\n\n## Your character (set by ${ownerName()})\n\n${CREW_MESSAGES.persona}\n\n${profile.persona}`;
  return `${text}\n`;
}

const SECTION = /\{\{([#^])([A-Za-z]\w*)\}\}(\n?)((?:(?!\{\{[#^][A-Za-z]\w*\}\})[\s\S])*?)\{\{\/\2\}\}(\n?)/g;

export function renderSections(text: string, flags: Readonly<Record<string, boolean>>): string {
  let out = text;
  let removed = false;
  for (;;) {
    const next = out.replace(SECTION, (whole: string, kind: string, name: string, open: string, body: string, close: string) => {
      if (!Object.hasOwn(flags, name)) return whole;
      const keep = flags[name] === (kind === "#");
      if (!keep) removed = true;
      if (open && (body === "" || body.endsWith("\n"))) return keep ? body : "";
      return `${keep ? open + body : ""}${close}`;
    });
    if (next === out) break;
    out = next;
  }
  return removed ? out.replace(/\n{3,}/g, "\n\n") : out;
}

export function agendaLine(item: AgendaRow): string {
  return `a${item.id} · ${item.task ?? "-"} · ${item.text}`;
}

function newest(lines: string[], none: string, more: (count: number) => string): string {
  if (lines.length === 0) return none;
  if (lines.length <= LIST_MAX_LINES) return lines.join("\n");
  return [more(lines.length - LIST_MAX_LINES), ...lines.slice(-LIST_MAX_LINES)].join("\n");
}

function fitTail(lines: string[], max: number): string[] {
  const kept: string[] = [];
  let chars = 0;
  for (const line of lines.toReversed()) {
    if (kept.length > 0 && chars + line.length > max) break;
    kept.unshift(line);
    chars += line.length;
  }
  return kept.length < lines.length ? [CREW_MESSAGES.olderChat(lines.length - kept.length), ...kept] : kept;
}

function cut(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function lastTwoFailed(runs: T3Run[]): boolean {
  const terminal = runs.filter((run) => isTerminal(run.status)).sort((a, b) => b.ordinal - a.ordinal);
  return terminal.length >= 2 && terminal[0]!.status === "failed" && terminal[1]!.status === "failed";
}

export function isCallEnded(text: string): boolean {
  return isOwnerHeader(text, "call ended");
}

function endsCall(item: OutboxRow): boolean {
  return item.source === "call-control" && isCallEnded(item.text);
}

export function attachedSuffix(body: { attachments?: unknown }, filesDir: string | null): string {
  if (!filesDir || !isAttachmentList(body.attachments)) return "";
  return ` (attached: ${body.attachments
    .map((file) => {
      const transcript = file.transcript ? transcriptPath(filesDir, file.transcript) : null;
      return `${join(filesDir, file.id, file.name)}${transcript ? ` with its transcript ${transcript}` : ""}`;
    })
    .join(", ")})`;
}

export function renderChatLine(message: Message, stamp: (iso: string) => string, pendingAnswers: ReadonlySet<string> = new Set(), filesDir: string | null = null, wide = false): string | null {
  const body = message.body ?? {};
  const at = stamp(message.createdAt);
  if (message.kind === "text") {
    if (body.via === "call") return null;
    const who = message.role === "andrei" ? ownerName() : message.role === "agent" ? "you" : null;
    if (!who) return null;
    const via = body.via === "voice" ? " (voice)" : "";
    const re = typeof body.replyTo?.text === "string" ? ` (in reply to «${cut(body.replyTo.text, 120)}»)` : "";
    const text = cut(String(body.text ?? ""), TAIL_CHARS);
    return `${at} · ${who}${via}${re}:${text ? ` ${text}` : ""}${attachedSuffix(body, filesDir)}`;
  }
  if (message.kind === "question") {
    const pending = pendingAnswers.has(String(body.questionId));
    const answer = pending ? "his answer follows below" : body.status === "answered" ? `${ownerName()} answered: ${cut(String(body.answer ?? ""), 300)}` : "no answer yet";
    return `${at} · you: card ${body.questionId} «${cut(String(body.task ?? ""), 80)}»: ${cut(String(body.question ?? ""), 300)} → ${answer}`;
  }
  if (message.kind === "call") {
    const who = body.direction === "out" ? `you called ${ownerName()}` : `${ownerName()} called you`;
    const reason = body.reason ? `, reason: ${cut(String(body.reason), 200)}` : "";
    const transcript: { who: string; text: string }[] = Array.isArray(body.transcript) ? body.transcript : [];
    const tail = transcript.slice(wide ? -MOVED_CALL_LINES : -4).map((line) => `${line.who === "andrei" ? ownerName() : "you"}: ${cut(line.text, 200)}`);
    const lines = transcript.length > 0 ? ` (${transcript.length} lines; last: ${tail.join(" / ")})` : "";
    return `${at} · call: ${who}, ${body.status}${reason}${lines}`;
  }
  return null;
}

export type AgentsDeps = {
  cfg: Config;
  agents: AgentConfig[];
  store: Store;
  t3: T3;
  chat: Chat;
  clock: () => Date;
  banner(key: string, level: "info" | "error", text: string | null): void;
  callActive(agentId: string, callId?: string): boolean;
  callTook?(callId: string, runId: string, resentFrom: string | null, busy: boolean, version?: number): void;
  callQuiet?(agentId: string): string | null;
  releasing?(threadId: string): boolean;
  onChange(agentId: string): void;
  onSettingsChange?(): void;
  subLines?(agentId: string): string[];
  scheduleLines?(agentId: string): string[];
  peerLines?(agentId: string): { agents: string[]; conversations: string[] };
  serverLines?(): string[];
  serversReady?(): Promise<void>;
  sleep?(): SleepState;
  voices?: Voice[];
  random?: () => number;
  limits?: { held(threadId: string): boolean; paused(threadId: string): boolean; get?(threadId: string): { login?: string | null; provider?: string | null; resumedAt: string | null } | null; clear?(threadId: string, reason: string): unknown };
  logins?: Pick<Logins, "holds" | "watching">;
  loginWait?(agentId: string, instanceId: string): void;
  fallback?: Fallback;
  keeper?(): MemoryKeeper | null;
};

const DROPPED_FOR_RULES = /^rules changed(?:, cache already expired)?$/;
const CONTROL_SOURCES: ReadonlySet<string> = new Set(["keepalive", "checkpoint", "prepare"]);
const OWN_SOURCES: ReadonlySet<string> = new Set([...CONTROL_SOURCES, "resume"]);
const LIMIT_PASS: ReadonlySet<string> = new Set([...ANDREI_SOURCES, "call-control"]);

export class Agents {
  readonly refreshing = new Set<string>();
  private readonly deps: AgentsDeps;
  private current: AgentConfig[];
  private readonly byId: Map<string, AgentConfig>;
  private readonly knownDrivers = new Map<string, string>();
  private readonly retryAt = new Map<string, number>();
  private readonly failures = new Map<string, number>();
  private readonly inflight = new Map<string, number>();
  private readonly inflightAt = new Map<string, string>();
  private readonly lastAndrei = new Map<string, number>();
  private readonly checking = new Set<string>();
  private readonly outboxRetryAt = new Map<string, number>();
  private readonly chains = new Map<string, Promise<void>>();
  private readonly waiting = new Map<number, SendResult | null>();
  private readonly sendFailures = new Map<string, number>();
  private readonly gone = new Map<string, string>();
  private readonly pendingStart = new Map<string, { title: string; at: number }>();
  private readonly holdRun = new Map<string, { runId: string; threadId: string }>();
  private readonly cliMessages = new Map<string, number[]>();
  private readonly lastTopic = new Map<string, { threadId: string; topic: string }>();
  private readonly warmed = new Map<string, string>();
  private readonly returnTried = new Map<string, Left>();

  constructor(deps: AgentsDeps) {
    this.deps = deps;
    this.current = [...deps.agents];
    this.byId = new Map(deps.agents.map((agent) => [agent.id, agent]));
  }

  get list(): AgentConfig[] {
    return this.current;
  }

  config(agentId: string): AgentConfig {
    const agent = this.byId.get(agentId);
    if (!agent) throw new UserError(`unknown agent ${agentId}`, 404);
    return agent;
  }

  has(agentId: string): boolean {
    return this.byId.has(agentId);
  }

  row(agentId: string): AgentRow {
    const row = this.deps.store.agent(agentId);
    if (!row) throw new UserError(`unknown agent ${agentId}`, 404);
    return row;
  }

  agentDir(agentId: string): string {
    return join(this.deps.cfg.home, "agents", agentId);
  }

  filesDir(): string {
    return join(this.deps.cfg.home, "files");
  }

  memoryDir(agentId: string): string {
    return join(this.agentDir(agentId), "memory");
  }

  memoryPaths(agentId: string): string[] {
    const dir = this.memoryDir(agentId);
    const rel = relative(homedir(), dir);
    return rel && !rel.startsWith("..") && !rel.startsWith("/") ? [dir, `~/${rel}`, `$HOME/${rel}`, `\${HOME}/${rel}`] : [dir];
  }

  profile(agentId: string): Profile {
    const row = this.deps.store.agent(agentId);
    return { alias: row?.alias ?? null, persona: row?.persona ?? null };
  }

  displayName(agentId: string): string {
    const agent = this.byId.get(agentId);
    if (!agent) return agentId;
    return this.profile(agentId).alias ?? agent.name;
  }

  private caps(tokens: T3ContextTokens | null): { cap: number; hard: number } {
    const { capTokens, hardCapTokens } = this.deps.cfg;
    const limit = sizeLimit(tokens?.compactsAt ?? null, tokens?.max ?? null);
    return { cap: Math.min(capTokens, limit), hard: Math.min(Math.max(capTokens, hardCapTokens), limit) };
  }

  capLine(agentId: string, tokens: T3ContextTokens | null): string {
    const { longContext, capPauseMs } = this.deps.cfg;
    const { cap, hard } = this.caps(tokens);
    return longContext.includes(agentId) && hard > cap ? `cap ${cap} after a pause of ${Math.round(capPauseMs / 60_000)} minutes, ${hard} at once` : `cap ${cap}`;
  }

  stamp(date: Date = this.deps.clock(), seconds = false): string {
    return formatStamp(date, this.deps.cfg.timezone, seconds);
  }

  init(): void {
    for (const agent of this.list) {
      this.setUp(agent);
      this.takeBack(agent.id);
    }
  }

  private takeBack(agentId: string): void {
    const { store, t3 } = this.deps;
    const row = this.row(agentId);
    if (row.stale === 0 || !row.current_thread_id || row.prepare_run_id || !DROPPED_FOR_RULES.test(row.reset_reason ?? "")) return;
    try {
      if (threadGone(t3.thread(row.current_thread_id)) !== null) return;
    } catch (error) {
      store.addEvent("context-take-back-failed", agentId, { threadId: row.current_thread_id, error: errorText(error) });
      return;
    }
    store.updateAgent(agentId, { stale: 0, reset_reason: null, reset_requested_at: null });
    store.addEvent("context-taken-back", agentId, { threadId: row.current_thread_id, reason: row.reset_reason });
  }

  private setUp(agent: AgentConfig): void {
    const { store } = this.deps;
    const row = store.ensureAgent(agent.id, agent.name);
    if (agent.sourceThreadId && agent.forkThreadId && row.current_thread_id === null && agent.forkThreadId !== agent.sourceThreadId) {
      store.addAgentThread(agent.forkThreadId, agent.id, "voice chat fork");
      store.updateAgent(agent.id, { current_thread_id: agent.forkThreadId, stale: 0 });
    }
    this.renderFolder(agent);
    try {
      if (!agent.sourceThreadId && applyConnectors(agent.projectRoot, agent.connectors) === "written") this.deps.store.addEvent("connectors", agent.id, { projectRoot: agent.projectRoot, keep: agent.connectors ?? null });
    } catch (error) {
      this.deps.store.addEvent("connectors-failed", agent.id, { projectRoot: agent.projectRoot, error: errorText(error) });
    }
    const last = row.last_andrei_at ?? store.lastAndreiAt(agent.id);
    if (last) this.lastAndrei.set(agent.id, Date.parse(last));
  }

  add(agent: AgentConfig): void {
    if (this.byId.has(agent.id)) throw new Error(`agent ${agent.id} is already running`);
    this.byId.set(agent.id, agent);
    try {
      this.setUp(agent);
    } catch (error) {
      this.byId.delete(agent.id);
      throw error;
    }
    this.current = [...this.current, agent];
    this.assignVoice(agent.id);
    this.deps.onChange(agent.id);
  }

  remove(agentId: string): AgentConfig | null {
    const agent = this.byId.get(agentId);
    if (!agent) return null;
    this.current = this.current.filter((item) => item.id !== agentId);
    this.byId.delete(agentId);
    this.deps.banner(`model:${agentId}`, "error", null);
    const warm = this.warmed.get(agentId);
    if (warm) this.deps.t3.dropWarmSend?.(warm);
    for (const map of [this.retryAt, this.failures, this.outboxRetryAt, this.sendFailures, this.gone, this.pendingStart, this.holdRun, this.lastTopic, this.warmed, this.cliMessages]) map.delete(agentId);
    return agent;
  }

  private readRule(path: string, fallback: string): string {
    try {
      return readFileSync(path, "utf8");
    } catch {
      this.deps.store.addEvent("rules-missing", null, { path });
      return fallback;
    }
  }

  crewMaintainer(): string | null {
    return this.current.find((item) => item.maintainsCrew)?.id ?? null;
  }

  fill(agent: AgentConfig, text: string): string {
    const name = this.displayName(agent.id);
    const maintainer = this.crewMaintainer();
    const other = maintainer !== null && maintainer !== agent.id ? maintainer : "";
    return renderSections(text, { maintainsCrew: maintainer === agent.id, crewMaintainer: other !== "", projects: this.deps.cfg.frontAgent !== null })
      .replaceAll("{{name}}", () => name)
      .replaceAll("{{id}}", agent.id)
      .replaceAll("{{projectRoot}}", agent.projectRoot)
      .replaceAll("{{memoryDir}}", this.memoryDir(agent.id))
      .replaceAll("{{provider}}", this.provider(agent.id))
      .replaceAll("{{subProvider}}", agent.subProvider?.[0] ?? (this.deps.cfg.subProvider || "claudeAgent"))
      .replaceAll("{{crewMaintainer}}", other)
      .replaceAll("{{owner}}", ownerName())
      .replace(/\{\{t3:(\w+)\}\}/g, (_, tool: string) => t3Host().tool(tool));
  }

  ownInstances(agentId: string, role: Role): string[] {
    const agent = this.byId.get(agentId);
    if (role === "agent") return agent?.sourceThreadId ? [] : (agent?.provider ?? []);
    const chosen = instanceNames(this.deps.store.agent(agentId)?.sub_provider);
    return chosen.length > 0 ? chosen : (agent?.subProvider ?? []);
  }

  ownChainLine(agentId: string, role: Role): string {
    if (this.ownInstances(agentId, role).length < 2 || !this.deps.fallback || (role === "agent" && this.isCodex(agentId))) return "";
    const model = role === "agent" ? this.row(agentId).model || DEFAULT_MODEL : null;
    return ` · own chain ${this.deps.fallback.chainText(role, agentId, model, (iso) => this.stamp(new Date(iso)), this.projectInstances(agentId))}`;
  }

  provider(agentId: string): string {
    return this.ownInstances(agentId, "agent")[0] ?? (this.deps.cfg.provider || "claudeAgent");
  }

  areaSummary(agentId: string): string {
    const agent = this.config(agentId);
    let text = "";
    try {
      text = readFileSync(agent.identity, "utf8");
    } catch {
      return "";
    }
    const paragraph = this.fill(agent, text)
      .split(/\n\s*\n/)
      .map((part) => part.trim())
      .find((part) => part !== "" && !part.startsWith("#"));
    return paragraph ? cut(paragraph, AREA_CHARS) : "";
  }

  private rulesReadable(agent: AgentConfig): boolean {
    return [join(this.deps.cfg.rulesDir, "SHARED.md"), agent.identity].every((path) => {
      try {
        return readFileSync(path, "utf8").trim() !== "";
      } catch {
        return false;
      }
    });
  }

  noteRules(agentId: string, threadId: string): void {
    const agent = this.config(agentId);
    const version = this.rulesVersion(agent);
    this.deps.store.setAgentThreadRules(threadId, version);
    this.deps.store.saveRuleText(agentId, version, this.renderRules(agent).trim());
  }

  private oldRules(agentId: string, threadId: string, version: string | null): string | null {
    const known = version === null ? null : this.deps.store.ruleText(agentId, version);
    if (known !== null) return known;
    const messages = this.deps.t3.userInputs?.(threadId) ?? this.deps.t3.messages(threadId).filter((message) => message.role === "user");
    for (const message of messages.toReversed()) {
      const rules = rulesInBootstrap(message.text);
      if (rules !== null) return rules;
    }
    return null;
  }

  private rulesUpdate(agentId: string, threadId: string): RulesUpdate | null {
    const agent = this.config(agentId);
    if (agent.sourceThreadId) return null;
    const from = this.deps.store.agentThreadRules(threadId);
    const to = this.rulesVersion(agent);
    if (from === to || !this.rulesReadable(agent)) return null;
    const text = this.renderRules(agent).trim();
    return { from, to, text, change: rulesChange(this.oldRules(agentId, threadId, from), text) };
  }

  private notesFor(agentId: string, threadId: string, unit: Unit): Notes {
    const notes: Notes = { rules: null, news: null };
    if (this.deps.callActive(agentId) || (unit.callId !== null && !isCallEnded(unit.text))) return notes;
    try {
      notes.rules = this.rulesUpdate(agentId, threadId);
    } catch (error) {
      this.deps.store.addEvent("rules-change-failed", agentId, { threadId, error: errorText(error) });
    }
    try {
      notes.news = this.deps.keeper?.()?.news(agentId, threadId) ?? null;
    } catch (error) {
      this.deps.store.addEvent("memory-news-failed", agentId, { threadId, error: errorText(error) });
    }
    return notes;
  }

  private notesReached(agentId: string, threadId: string, notes: Notes): void {
    if (notes.rules) this.rulesReached(agentId, threadId, notes.rules);
    if (!notes.news) return;
    const { ids, text, recent } = notes.news;
    this.deps.store.setMemoryTold(ids, recent === null ? "lines" : "yes");
    if (recent !== null) this.deps.store.setAgentThreadRecent(threadId, recent);
    this.deps.store.addEvent("memory-told", agentId, { threadId, passes: ids, chars: text.length, last: recent !== null });
  }

  private rulesReached(agentId: string, threadId: string, update: RulesUpdate): void {
    const { store } = this.deps;
    store.tx(() => {
      store.setAgentThreadRules(threadId, update.to);
      store.saveRuleText(agentId, update.to, update.text);
    });
    store.addEvent("rules-changed", agentId, { threadId, from: update.from, to: update.to, chars: update.change?.text.length ?? 0, full: update.change?.full ?? false });
  }

  notesLost(threadId: string, payload: Record<string, unknown>): void {
    if (Array.isArray(payload.memory)) {
      this.deps.store.setMemoryTold(payload.memory.map(Number), "no");
      if (payload.recent === true) this.deps.store.setAgentThreadRecent(threadId, "");
    }
    const sent = payload.rules as { from?: string | null; to?: string } | undefined;
    if (sent?.to && this.deps.store.agentThreadRules(threadId) === sent.to) this.deps.store.setAgentThreadRules(threadId, sent.from ?? null);
  }

  private ruleSources(agent: AgentConfig): { shared: string; identity: string } {
    return {
      shared: this.readRule(join(this.deps.cfg.rulesDir, "SHARED.md"), `# You are {{name}}, one of {{owner}}'s super agents in Crew\n`),
      identity: this.readRule(agent.identity, `## Your area: {{name}}\n`),
    };
  }

  renderRules(agent: AgentConfig): string {
    const { shared, identity } = this.ruleSources(agent);
    return withProfile(this.fill(agent, `${withHostRules(shared)}\n\n${identity.trim()}\n`), this.profile(agent.id), agent.name);
  }

  rulesVersion(agent: AgentConfig): string {
    const { shared, identity } = this.ruleSources(agent);
    const maintainer = this.crewMaintainer();
    const crew = maintainer === null ? "" : maintainer === agent.id ? "\0maintains Crew" : `\0Crew: ${maintainer}`;
    const projects = this.deps.cfg.frontAgent === null ? "" : "\0projects";
    return createHash("sha256").update(shared).update("\0").update(identity).update(crew).update(projects).update(t3Host().rules).digest("hex").slice(0, 16);
  }

  writeRules(agent: AgentConfig): void {
    mkdirSync(this.agentDir(agent.id), { recursive: true });
    writeFileSync(join(this.agentDir(agent.id), "RULES.md"), this.renderRules(agent));
  }

  subagentPreamble(agentId: string): string {
    const agent = this.config(agentId);
    return this.fill(agent, withHostRules(this.readRule(join(this.deps.cfg.rulesDir, "SUBAGENT.md"), "# Crew sub-agent rules\n\nYou are a sub-agent of {{name}}. Your final text goes to {{name}}, never to {{owner}}.\n"))).trim();
  }

  moveOldMemory(agentId: string): void {
    const dir = this.memoryDir(agentId);
    if (!needsMove(dir)) return;
    const { store, clock } = this.deps;
    try {
      const { plan, backup } = moveMemory(dir, clock());
      store.addEvent(plan.missing.length > 0 ? "memory-move-refused" : "memory-moved", agentId, { lines: plan.lines, toMemory: plan.toMemory, toRecent: plan.toRecent, missing: plan.missing, backup });
    } catch (error) {
      store.addEvent("memory-move-refused", agentId, { error: errorText(error) });
    }
  }

  isRefreshing(agentId: string): boolean {
    return this.refreshing.has(agentId);
  }

  renderFolder(agent: AgentConfig): void {
    const memory = this.memoryDir(agent.id);
    mkdirSync(join(memory, "tasks"), { recursive: true });
    mkdirSync(join(memory, "closed"), { recursive: true });
    this.writeRules(agent);
    this.moveOldMemory(agent.id);
    for (const [file, content] of Object.entries(MEMORY_FILES)) {
      const path = join(memory, file);
      if (!existsSync(path)) writeFileSync(path, content);
    }
  }

  hasV0Memory(agentId: string): boolean {
    return V0_FILES.some((file) => existsSync(join(this.memoryDir(agentId), file)));
  }

  agentForThread(threadId: string): string | null {
    const agentId = this.deps.store.agentForThread(threadId);
    return agentId && this.byId.has(agentId) ? agentId : null;
  }

  inflightFor(threadId: string): number {
    return this.inflight.get(threadId) ?? 0;
  }

  inflightSince(threadId: string): string | null {
    return this.inflightAt.get(threadId) ?? null;
  }

  private beginSend(threadId: string): void {
    const count = this.inflight.get(threadId) ?? 0;
    if (count === 0) this.inflightAt.set(threadId, this.deps.clock().toISOString());
    this.inflight.set(threadId, count + 1);
  }

  private endSend(threadId: string): void {
    const left = (this.inflight.get(threadId) ?? 1) - 1;
    if (left > 0) {
      this.inflight.set(threadId, left);
      return;
    }
    this.inflight.delete(threadId);
    this.inflightAt.delete(threadId);
  }

  deliveryPending(threadId: string): boolean {
    return this.inflightFor(threadId) > 0 || this.deps.store.outboxAttempted(threadId);
  }

  tick(agentId: string, items: Carried[]): number | null {
    return tickOf(items, (questionId) => this.deps.store.findQuestion(agentId, questionId)?.id ?? null);
  }

  advanceTicks(agentId: string, delivered: number | null, read: number | null): void {
    if (this.deps.store.advanceTicks(agentId, delivered, read)) this.deps.onChange(agentId);
  }

  andreiWaiting(agentId: string): boolean {
    return this.deps.store.outbox(agentId).some((item) => ANDREI_INPUT.has(item.source));
  }

  noteAndrei(agentId: string, words = true): void {
    const now = this.deps.clock();
    this.lastAndrei.set(agentId, now.getTime());
    if (words && this.has(agentId)) this.deps.store.updateAgent(agentId, { last_andrei_at: now.toISOString() });
  }

  lastAndreiAt(agentId: string): number | null {
    return this.lastAndrei.get(agentId) ?? null;
  }

  refreshFailing(agentId: string): boolean {
    return (this.failures.get(agentId) ?? 0) > 0;
  }

  goneReason(agentId: string): string | null {
    return this.gone.get(agentId) ?? null;
  }

  usable(agentId: string): boolean {
    const row = this.row(agentId);
    return row.current_thread_id !== null && row.stale === 0 && !this.gone.has(agentId);
  }

  noteCliMessage(agentId: string, messageId: number): void {
    const list = this.cliMessages.get(agentId) ?? [];
    list.push(messageId);
    this.cliMessages.set(agentId, list);
  }

  takeCliMessages(agentId: string): number[] {
    const list = this.cliMessages.get(agentId) ?? [];
    this.cliMessages.delete(agentId);
    return list;
  }

  resolveTopic(agentId: string, threadId: string, topic: string | null): string | null {
    if (topic) {
      this.lastTopic.set(agentId, { threadId, topic });
      return topic;
    }
    const previous = this.lastTopic.get(agentId);
    return previous && previous.threadId === threadId ? previous.topic : null;
  }

  chain<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(key) ?? Promise.resolve();
    const run = previous.then(fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.chains.set(key, tail);
    void tail.then(() => {
      if (this.chains.get(key) === tail) this.chains.delete(key);
    });
    return run;
  }

  withThread<T>(threadId: string, fn: () => Promise<T>): Promise<T> {
    return this.chain(`thread:${threadId}`, fn);
  }

  queue(agentId: string, text: string, source: SendSource, opts: SendOptions = {}): number {
    this.config(agentId);
    const stamped = stampHeader(text, this.stamp());
    const payload = { ...(opts.payload ?? {}), text: stamped };
    const id = this.deps.store.enqueue(agentId, stamped, source, opts.callId ?? null, payload);
    if (ANDREI_SOURCES.has(source)) this.noteAndrei(agentId);
    if (EVENT_SOURCES.has(source)) {
      const line = opts.summary ?? `${source === "watchdog" ? "watchdog" : "event"}: ${cut(stamped.split("\n").slice(1).join(" ") || stamped, SINCE_CHARS)}`;
      this.deps.store.addEvent("forwarded", agentId, { source, line, outboxId: id });
    }
    return id;
  }

  async sendToAgent(agentId: string, text: string, source: SendSource, opts: SendOptions = {}): Promise<SendResult> {
    const id = this.queue(agentId, text, source, opts);
    this.waiting.set(id, null);
    try {
      await this.kick(agentId);
      return this.waiting.get(id) ?? { ok: true, runId: null, queued: true };
    } finally {
      this.waiting.delete(id);
    }
  }

  hasOutbox(agentId: string): boolean {
    return this.deps.store.outboxSize(agentId) > 0;
  }

  turnSent(agentId: string, callId: string): boolean {
    const store = this.deps.store;
    return !store.outbox(agentId).some((item) => item.call_id === callId) && store.sentToCall(agentId, callId);
  }

  withdrawTurn(agentId: string, callId: string): boolean {
    const store = this.deps.store;
    if (this.chains.has(`agent:${agentId}`) || store.sentToCall(agentId, callId)) return false;
    for (const item of store.outbox(agentId)) if (item.call_id === callId) store.dequeue(item.id);
    return true;
  }

  kick(agentId: string, force = false): Promise<void> {
    return this.chain(`agent:${agentId}`, () => this.drain(agentId, force));
  }

  flushOutbox(agentId: string, force = false): Promise<void> {
    return this.kick(agentId, force);
  }

  private settle(id: number, result: SendResult): void {
    if (this.waiting.has(id)) this.waiting.set(id, result);
  }

  private threadBusy(threadId: string): boolean {
    if (this.inflightFor(threadId) > 0) return true;
    const latest = this.deps.t3.latestRun(threadId);
    if (latest === null || isTerminal(latest.status)) return this.deps.releasing?.(threadId) === true;
    return latest.status !== "queued" || !this.keptBack(threadId);
  }

  private keptBack(threadId: string): boolean {
    const held = new Set((this.deps.t3.heldRuns?.(threadId) ?? []).map((run) => run.runId));
    return held.size > 0 && this.deps.releasing?.(threadId) !== true && this.deps.t3.runs(threadId, 0).every((run) => isTerminal(run.status) || held.has(run.runId));
  }

  private continuedSoon(threadId: string): boolean {
    const latest = this.deps.t3.latestRun(threadId);
    if (latest === null || latest.status === "completed" || !isTerminal(latest.status)) return false;
    const next = this.deps.t3.continuation?.(latest) ?? null;
    return next?.state === "due" && next.soon;
  }

  working(agentId: string): boolean {
    if (this.refreshing.has(agentId) || this.deps.store.outbox(agentId).some((item) => !endsCall(item) && !EVENT_SOURCES.has(item.source))) return true;
    const threadId = this.row(agentId).current_thread_id;
    try {
      return threadId !== null && this.threadBusy(threadId);
    } catch {
      return true;
    }
  }

  private holdingForCallEnd(agentId: string, row: AgentRow): boolean {
    const hold = this.holdRun.get(agentId);
    if (!hold) return false;
    if (hold.threadId !== row.current_thread_id) {
      this.holdRun.delete(agentId);
      return false;
    }
    const latest = this.deps.t3.latestRun(hold.threadId);
    const runs = latest ? this.deps.t3.runs(hold.threadId, Math.max(0, latest.ordinal - 20)) : [];
    const run = runs.find((r) => r.runId === hold.runId);
    if (run && isTerminal(run.status)) {
      this.holdRun.delete(agentId);
      return false;
    }
    return true;
  }

  releaseRun(agentId: string, runId: string): void {
    if (this.holdRun.get(agentId)?.runId === runId) {
      this.holdRun.delete(agentId);
      void this.kick(agentId).catch(() => {});
    }
  }

  private nextUnit(items: OutboxRow[], holdEvents: boolean, inCall: boolean, quietCall: string | null = null): Unit | null {
    const unit = this.plainUnit(items, holdEvents && quietCall === null, inCall);
    if (!unit || quietCall === null || !EVENT_SOURCES.has(unit.source)) return unit;
    const text = `${CREW_MESSAGES.quietCall}\n\n${unit.text}`;
    return { ...unit, text, callId: quietCall, payload: { ...unit.payload, text } };
  }

  private plainUnit(items: OutboxRow[], holdEvents: boolean, inCall: boolean): Unit | null {
    if (inCall) {
      const next = items.findIndex((item) => !EVENT_SOURCES.has(item.source));
      const words = next > 0 ? items[next]! : null;
      if (words && words.source === "andrei-call") {
        const events = items.slice(0, next);
        const text = [words.text, CREW_MESSAGES.duringCall, ...events.map((item) => item.text)].join("\n\n");
        return { items: [words, ...events], text, source: words.source, callId: words.call_id, payload: { ...words.payload, text } };
      }
    }
    const start = items.findIndex((item) => !(EVENT_SOURCES.has(item.source) && holdEvents));
    if (start < 0) return null;
    const first = items[start]!;
    if (endsCall(first)) {
      const ends = items.filter(endsCall);
      const text = ends.map((item) => item.text).join("\n\n");
      return { items: ends, text, source: first.source, callId: first.call_id, payload: { ...first.payload, text } };
    }
    if (!EVENT_SOURCES.has(first.source)) return { items: [first], text: first.text, source: first.source, callId: first.call_id, payload: first.payload };
    const batch: OutboxRow[] = [];
    for (let index = start; index < items.length && EVENT_SOURCES.has(items[index]!.source); index += 1) batch.push(items[index]!);
    if (batch.length === 1) return { items: batch, text: first.text, source: first.source, callId: null, payload: first.payload };
    const sources = new Set(batch.map((item) => item.source));
    const source = sources.size === 1 ? first.source : sources.has("subagent-event") ? "subagent-event" : sources.has("external") ? "external" : sources.has("peer") ? "peer" : sources.has("schedule") ? "schedule" : "watchdog";
    return { items: batch, text: batch.map((item) => item.text).join("\n\n"), source, callId: null, payload: { batch: batch.map((item) => item.id), text: batch.map((item) => item.text).join("\n\n") } };
  }

  private async drain(agentId: string, force: boolean): Promise<void> {
    for (;;) {
      if (!this.byId.has(agentId) || this.refreshing.has(agentId)) return;
      const row = this.row(agentId);
      if (row.prepare_run_id) return;
      const items = deliverable(this.deps.store.outbox(agentId));
      if (items.length === 0) {
        this.outboxRetryAt.delete(agentId);
        return;
      }
      if (this.waitsForLogin(agentId, items)) return;
      const threadId = row.current_thread_id;
      const usable = threadId !== null && row.stale === 0 && !this.gone.has(agentId);
      let holdEvents: boolean;
      let inCall: boolean;
      let quietCall: string | null = null;
      const callEndWaiting = items.some(endsCall);
      let holdCallEnd: boolean;
      try {
        if (usable && this.continuedSoon(threadId!)) return;
        inCall = this.deps.callActive(agentId);
        const threadBusy = usable && this.threadBusy(threadId!);
        holdCallEnd = inCall || threadBusy;
        holdEvents = inCall || callEndWaiting || threadBusy || (usable && this.holdingForCallEnd(agentId, row));
        if (inCall && usable && !threadBusy) quietCall = this.deps.callQuiet?.(agentId) ?? null;
      } catch (error) {
        this.deps.store.addEvent("drain-read-failed", agentId, { error: errorText(error) });
        return;
      }
      let limited = false;
      try {
        limited = usable && this.deps.limits?.held(threadId!) === true;
      } catch {}
      const pool = items.filter((item) => (!limited || LIMIT_PASS.has(item.source) || item.first_attempt_at) && !(holdCallEnd && endsCall(item)));
      const unit = this.nextUnit(pool, holdEvents || limited, inCall, quietCall);
      if (!unit) return;
      if (limited && !unit.items.every((item) => LIMIT_PASS.has(item.source) || item.first_attempt_at)) return;
      const now = this.deps.clock().getTime();
      if (!usable && unit.items.every((item) => NO_CONTEXT.has(item.source))) {
        this.deps.store.tx(() => {
          for (const item of unit.items) this.deps.store.dequeue(item.id);
        });
        for (const source of new Set(unit.items.map((item) => item.source))) this.deps.store.addEvent(`${source}-skipped`, agentId, { reason: source === "profile" ? "no usable thread; the next context reads it from its rules" : "no usable thread; the next context reads the list as it is" });
        continue;
      }
      if (!usable) {
        if (this.config(agentId).sourceThreadId) {
          const error = "The T3 Code copy for this voice chat is unavailable.";
          this.deps.store.tx(() => {
            for (const item of unit.items) this.deps.store.dequeue(item.id);
          });
          if (ANDREI_INPUT.has(unit.source)) this.deps.chat.notice(agentId, error);
          for (const item of unit.items) this.settle(item.id, { ok: false, error });
          continue;
        }
        const retryAt = this.retryAt.get(agentId);
        if (!force && retryAt && now < retryAt) return;
        if (!(await this.bootstrap(agentId, unit))) return;
        continue;
      }
      let move: AgentMove | null = null;
      try {
        move = this.moveDue(agentId);
        if (move?.now && (this.steerInto(agentId, threadId!, unit) !== null || this.alreadyReached(threadId!, unit) !== null)) move = null;
        if (move?.now && this.occupied(threadId!)) return;
      } catch (error) {
        this.deps.store.addEvent("drain-read-failed", agentId, { error: errorText(error) });
        return;
      }
      if (move?.now) {
        const moveAt = this.retryAt.get(agentId);
        if (!force && moveAt && now < moveAt) return;
        if (!(await this.bootstrap(agentId, unit, move))) return;
        continue;
      }
      const retryAt = this.outboxRetryAt.get(agentId);
      if (!force && retryAt && now < retryAt) return;
      if ((await this.deliverUnit(agentId, threadId!, unit)) === "retry") {
        this.outboxRetryAt.set(agentId, this.deps.clock().getTime() + OUTBOX_RETRY_MS);
        return;
      }
    }
  }

  syncWarm(agentId: string): void {
    const t3 = this.deps.t3;
    if (!t3.prewarmSend) return;
    let want: string | null = null;
    try {
      const row = this.row(agentId);
      if (row.current_thread_id && row.stale === 0 && !this.gone.has(agentId) && !this.refreshing.has(agentId) && this.deps.callActive(agentId)) want = row.current_thread_id;
    } catch {
      want = null;
    }
    const had = this.warmed.get(agentId);
    if (had && had !== want) {
      t3.dropWarmSend?.(had);
      this.warmed.delete(agentId);
    }
    if (!want) return;
    t3.prewarmSend(want);
    this.warmed.set(agentId, want);
  }

  private alreadyReached(threadId: string, unit: Unit): Reached | null {
    const first = unit.items[0]!;
    if (first.thread_id !== threadId || !first.first_attempt_at) return null;
    const since = new Date(Date.parse(first.first_attempt_at) - ADOPT_SKEW_MS).toISOString();
    const want = unit.text.trim();
    const found = this.deps.t3
      .messages(threadId, { afterCreatedAt: since })
      .find((m) => m.role === "user" && m.runId !== null && (m.text.trim() === want || (m.text.startsWith(CREW_MESSAGES.rulesHead) && m.text.trim().endsWith(`\n${want}`))) && this.deps.store.send(m.runId) === null);
    return found?.runId ? { runId: found.runId, text: found.text.trim() } : null;
  }

  private afterDelivery(agentId: string, threadId: string, unit: Unit, result: Extract<SendResult, { ok: true }>, steered = false): void {
    const { runId } = result;
    const turn = runId ?? result.into ?? null;
    const resentFrom = typeof unit.payload.resentFrom === "string" ? unit.payload.resentFrom : null;
    if (unit.source === "andrei-call" && unit.callId && turn && (resentFrom || !unit.items.some((item) => this.waiting.has(item.id)))) {
      const version = unit.payload.floorVersion;
      this.deps.callTook?.(unit.callId, turn, resentFrom, result.busy === true, typeof version === "number" ? version : undefined);
    }
    for (const item of unit.items) this.settle(item.id, result);
    if (runId && unit.source === "call-control" && isCallEnded(unit.text)) this.holdRun.set(agentId, { runId, threadId });
    const tick = this.tick(agentId, unit.items);
    if (tick !== null) this.advanceTicks(agentId, tick, steered ? tick : null);
  }

  private async deliverUnit(agentId: string, threadId: string, unit: Unit): Promise<ItemOutcome> {
    const store = this.deps.store;
    let reached: Reached | null;
    const notes = this.notesFor(agentId, threadId, unit);
    const { rules } = notes;
    const blocks = [rules?.change?.text, notes.news?.text].filter((block): block is string => Boolean(block));
    const text = blocks.length > 0 ? [...blocks, CREW_MESSAGES.handle, unit.text].join("\n\n") : unit.text;
    try {
      reached = this.alreadyReached(threadId, unit);
    } catch (error) {
      store.addEvent("send-check-failed", agentId, { error: errorText(error) });
      return "retry";
    }
    if (reached) {
      const { runId } = reached;
      if (reached.text === text.trim()) this.notesReached(agentId, threadId, notes);
      store.tx(() => {
        store.addSend({ run_id: runId, agent_id: agentId, thread_id: threadId, source: unit.source, call_id: unit.callId, payload: unit.payload });
        for (const item of unit.items) store.dequeue(item.id);
      });
      store.addEvent("send-adopted", agentId, { runId, source: unit.source });
      this.sendFailures.delete(agentId);
      this.afterDelivery(agentId, threadId, unit, { ok: true, runId, queued: false });
      this.deps.onChange(agentId);
      return "delivered";
    }
    const attemptAt = this.deps.clock().toISOString();
    const target = this.steerInto(agentId, threadId, unit);
    const busy = unit.source === "andrei-call" && this.busyElsewhere(threadId, unit.callId);
    const steered = target ? await this.rawSteer(agentId, threadId, target, this.withSteeredLine(agentId, unit, target)) : null;
    const steeredAt = this.deps.clock().toISOString();
    const result = steered ?? (await this.rawSend(agentId, threadId, text, unit.source, unit.callId, { ...unit.payload, ...(rules?.change ? { rules: { from: rules.from, to: rules.to } } : {}), ...(notes.news ? { memory: notes.news.ids, recent: notes.news.recent !== null } : {}) }));
    if (result.ok) {
      if (unit.source === "andrei-call") this.noteSlowDelivery(agentId, unit, result, attemptAt, target === null ? null : steeredAt);
      if (steered === null) this.notesReached(agentId, threadId, notes);
      store.tx(() => {
        for (const item of unit.items) store.dequeue(item.id);
      });
      this.afterDelivery(agentId, threadId, unit, busy ? { ...result, busy } : result, steered !== null);
      return "delivered";
    }
    for (const item of unit.items) store.markAttempt(item.id, threadId, attemptAt);
    const failures = (this.sendFailures.get(agentId) ?? 0) + 1;
    this.sendFailures.set(agentId, failures);
    if (failures % RECHECK_AFTER_FAILURES === 0) {
      try {
        const reason = this.checkThread(agentId);
        if (reason) store.addEvent("thread-gone", agentId, { threadId, reason, after: "failed sends" });
      } catch {}
    }
    const attempts = Math.max(...unit.items.map((item) => item.attempts)) + 1;
    if (RETRYABLE.has(unit.source) && attempts < MAX_ATTEMPTS) {
      if (attempts === 1 && ANDREI_INPUT.has(unit.source)) this.deps.chat.notice(agentId, result.error === MODEL_NOT_SENT ? `${MODEL_NOT_SENT} Crew will retry.` : TEXT.notDeliveredYet);
      for (const item of unit.items) this.settle(item.id, { ok: true, runId: null, queued: true });
      return "retry";
    }
    const dropped = unit.source === "andrei-call" ? unit.items.filter((item) => !EVENT_SOURCES.has(item.source)) : unit.items;
    store.tx(() => {
      for (const item of dropped) store.dequeue(item.id);
    });
    store.addEvent("send-dropped", agentId, { source: unit.source, attempts, error: result.error, kept: unit.items.length - dropped.length });
    if (ANDREI_INPUT.has(unit.source)) this.deps.chat.notice(agentId, TEXT.notDelivered);
    for (const item of dropped) this.settle(item.id, result);
    return "retry";
  }

  private noteSlowDelivery(agentId: string, unit: Unit, result: SendResult & { ok: true }, attemptAt: string, steeredAt: string | null): void {
    const words = unit.items.filter((item) => item.source === "andrei-call");
    if (words.length === 0) return;
    const now = this.deps.clock().getTime();
    const since = Math.min(...words.map((item) => Date.parse(item.created_at)));
    if (now - since < SLOW_DELIVERY_MS) return;
    const sentFrom = Date.parse(steeredAt ?? attemptAt);
    this.deps.store.addEvent("call-delivery-slow", agentId, {
      callId: unit.callId,
      runId: result.runId ?? result.into ?? null,
      ms: now - since,
      queueMs: Date.parse(attemptAt) - since,
      steerMs: steeredAt === null ? null : sentFrom - Date.parse(attemptAt),
      sendMs: result.merged ? null : now - sentFrom,
      attempts: Math.max(...words.map((item) => item.attempts)) + 1,
      channelError: this.deps.t3.channelError?.() ?? null,
    });
  }

  private steersChat(unit: Unit): boolean {
    return ANDREI_INPUT.has(unit.source) && nativeImages(unit.payload.attachments).length === 0;
  }

  private withSteeredLine(agentId: string, unit: Unit, target: string): Unit {
    const first = unit.source === "andrei-call" && unit.callId !== null && this.deps.callActive(agentId, unit.callId) && this.deps.store.send(target)?.call_id !== unit.callId && !this.steeredNow(target).some((item) => item.call_id === unit.callId);
    if (!first && !this.steersChat(unit)) return unit;
    return { ...unit, text: steeredText(unit.text, this.deps.t3.finishesAnswers(), first ? "steeredCall" : "steered") };
  }

  private steerInto(agentId: string, threadId: string, unit: Unit): string | null {
    if (this.steersChat(unit)) return this.chatSteerTarget(agentId, threadId);
    return unit.source === "andrei-call" ? this.callSteerTarget(threadId) : null;
  }

  private occupied(threadId: string): boolean {
    if (this.inflightFor(threadId) > 0) return true;
    const open = this.deps.t3.runs(threadId, 0).filter((run) => !isTerminal(run.status));
    if (open.length === 0) return false;
    const last = open.some((run) => run.status !== "queued") ? null : lastRan(this.deps.t3, threadId);
    return last === null || limitHit(this.deps.t3, last) === null;
  }

  private callSteerTarget(threadId: string): string | null {
    const { t3, store } = this.deps;
    if (!t3.steer) return null;
    try {
      const plan = steerPlan(t3, threadId);
      const run = plan.steer && plan.running ? currentRun(t3, threadId) : null;
      if (!run || CONTROL_SOURCES.has(store.send(run.runId)?.source ?? "")) return null;
      return (t3.runUserMessage(run.runId)?.text ?? "").trim() === COMPACT_TEXT ? null : run.runId;
    } catch {
      return null;
    }
  }

  async drawingSelection(agentId: string, threadId: string, callId: string, floorVersion: number, line: string): Promise<void> {
    if (this.row(agentId).current_thread_id !== threadId || !this.deps.callActive(agentId, callId)) return;
    const target = this.callSteerTarget(threadId);
    if (!target) return;
    const active = (item: Pick<OutboxRow, "call_id" | "source" | "payload"> | null) =>
      item?.source === "andrei-call" && item.call_id === callId && item.payload.floorVersion === floorVersion;
    if (!active(this.deps.store.send(target)) && !this.steeredNow(target).some(active)) return;
    const text = "[Crew · drawing]\n" + line + "\n(Context only. Continue the current task. If the task is over reply (silent). Never speak or act on a tap alone.)";
    await this.rawSteer(agentId, threadId, target, { items: [], text, source: "call-control", callId, payload: {} });
  }

  private busyElsewhere(threadId: string, callId: string | null): boolean {
    try {
      const run = currentRun(this.deps.t3, threadId);
      if (!run || isTerminal(run.status)) return false;
      const send = this.deps.store.send(run.runId);
      return send?.source !== "andrei-call" || send.call_id !== callId;
    } catch {
      return false;
    }
  }

  callOf(messageId: string): string | null {
    const body = this.steer(messageId)?.body;
    return body?.source === "andrei-call" ? body.callId : null;
  }

  private chatSteerTarget(agentId: string, threadId: string): string | null {
    if (!this.deps.t3.steer) return null;
    try {
      if (this.deps.callActive(agentId)) return null;
      const latest = this.deps.t3.latestRun(threadId);
      if (!latest || latest.status !== "running") return null;
      const source = this.deps.store.send(latest.runId)?.source;
      if (!source || !STEER_INTO.has(source)) return null;
      if (this.deps.t3.pendingRequests(threadId).length > 0) return null;
      if (waitsOnPrompt(this.deps.t3.latestTurnItem(latest.runId))) return null;
      return latest.runId;
    } catch {
      return null;
    }
  }

  steers(runId: string): AgentSteer[] {
    return this.deps.store.steers(runId).filter((row): row is AgentSteer => "items" in row.body);
  }

  steer(messageId: string): AgentSteer | null {
    const row = this.deps.store.steer(messageId);
    return row && "items" in row.body ? (row as AgentSteer) : null;
  }

  steerFate(steer: AgentSteer): SteerFate | null {
    return this.deps.t3.steerFate?.(steer.threadId, steer.messageId) ?? null;
  }

  steeredNow(runId: string): OutboxRow[] {
    return this.steers(runId).flatMap((row) => row.body.items);
  }

  private async rawSteer(agentId: string, threadId: string, target: string, unit: Unit): Promise<SendResult | null> {
    this.beginSend(threadId);
    try {
      if (!this.config(agentId).sourceThreadId) {
        const selection = this.deps.t3.thread(threadId)?.selection;
        if (selection) this.requireModel(agentId, selection.instanceId, selection.model, this.projectInstances(agentId, threadId));
      }
      const { runId, into, messageId } = await this.deps.t3.steer!(threadId, unit.text);
      const host = into ?? target;
      if (runId) this.deps.store.addSend({ run_id: runId, agent_id: agentId, thread_id: threadId, source: unit.source, call_id: unit.callId, payload: { ...unit.payload, ...(into ? { steeredInto: into } : {}) } });
      if ((into || !runId) && unit.items.some((item) => ANDREI_SOURCES.has(item.source))) this.deps.store.addSteer({ messageId, threadId, runId: host, body: { items: unit.items, source: unit.source, callId: unit.callId, payload: unit.payload } });
      this.deps.store.addEvent("steer", agentId, { threadId, into: runId && !into ? null : host, runId });
      this.deps.onChange(agentId);
      return { ok: true, runId, queued: false, merged: runId === null, ...(runId === null ? { into: host } : {}) };
    } catch (error) {
      this.deps.store.addEvent("steer-failed", agentId, { threadId, target, error: errorText(error) });
      return null;
    } finally {
      this.endSend(threadId);
    }
  }

  projectInstances(agentId: string, threadId = this.row(agentId).current_thread_id, root = this.config(agentId).projectRoot): T3Instance[] | null {
    const { t3 } = this.deps;
    try {
      let projectId = (threadId && t3.thread(threadId)?.projectId) || t3.projectIdForRoot(root);
      if (!projectId && !threadId) {
        const previous = this.row(agentId).current_thread_id;
        if (previous && t3.projectRootForThread?.(previous) === root) projectId = t3.thread(previous)?.projectId ?? null;
      }
      const list = t3.instances?.(projectId, true) ?? null;
      for (const item of list ?? []) this.knownDrivers.set(item.id, item.driver);
      return list;
    } catch {
      return null;
    }
  }

  driverFor(agentId: string, id: string): string | null {
    if (id === "codex" || id === "claudeAgent") return id;
    const driver = this.projectInstances(agentId)?.find(item => item.id === id)?.driver ?? this.knownDrivers.get(id);
    if (driver) return driver;
    const saved = this.deps.store.setting(`codexModel:${agentId}`) as SavedCodexModel | null;
    if (saved?.instanceId === id) return "codex";
    const current = this.liveSelection(agentId);
    return current?.instanceId === id && isCodexModelId(current.model) ? "codex" : null;
  }

  isCodex(agentId: string): boolean {
    const thread = this.config(agentId).sourceThreadId ? this.row(agentId).current_thread_id : null;
    const linked = thread ? this.liveSelection(agentId)?.instanceId ?? this.ranOn(thread) : null;
    return this.driverFor(agentId, linked ?? this.provider(agentId)) === "codex";
  }

  private liveSelection(agentId: string): ModelSelection | null {
    const threadId = this.row(agentId).current_thread_id;
    try {
      return threadId ? this.deps.t3.thread(threadId)?.selection ?? null : null;
    } catch {
      return null;
    }
  }

  modelFor(agentId: string): string | null {
    const saved = this.row(agentId).model;
    if (saved) return saved;
    if (!this.isCodex(agentId)) return DEFAULT_MODEL;
    const current = this.liveSelection(agentId);
    return current?.instanceId === this.provider(agentId) ? current.model : null;
  }

  private codexChoice(agentId: string, instanceId: string, model: string): CodexModel | null {
    if (instanceId !== this.provider(agentId) || !isCodexModelId(model)) return null;
    const saved = this.deps.store.setting(`codexModel:${agentId}`) as SavedCodexModel | null;
    if (saved?.instanceId === instanceId && saved.slug === model) return saved;
    const current = this.liveSelection(agentId);
    const same = current?.instanceId === instanceId && current.model === model;
    if (model === "gpt-6.3-astra" && (same || (!saved && this.row(agentId).model === model && instanceId === "codex"))) {
      return { slug: model, efforts: [CHAT_EFFORT, CALL_EFFORT] };
    }
    if (!same) return null;
    const effort = current.options?.find(option => option.id === "reasoningEffort")?.value;
    return { slug: model, efforts: typeof effort === "string" ? [effort] : [] };
  }

  canUseModel(agentId: string, instance: T3Instance | undefined, model: string): boolean {
    if (!instance || instance.enabled === false || instance.hiddenModels?.includes(model)) return false;
    if (instance.driver === "codex") return this.codexChoice(agentId, instance.id, model) !== null;
    return supportsModel(instance, model) && model.startsWith("claude-") && !this.isCodex(agentId);
  }

  private turnOptions(agentId: string, instanceId: string, model: string): { effort?: string; effortOption?: "reasoningEffort" } {
    const effort = this.turnEffort(agentId);
    if (!this.isCodex(agentId)) return { effort };
    const choice = this.codexChoice(agentId, instanceId, model);
    const options = choice?.efforts;
    const selected = options?.includes(effort) ? effort : options?.length === 1 ? options[0] : undefined;
    return { effortOption: "reasoningEffort", ...(selected ? { effort: selected } : {}) };
  }

  private turnSelection(agentId: string, instanceId: string, model: string): ModelSelection {
    const { effort, effortOption } = this.turnOptions(agentId, instanceId, model);
    return { instanceId, model, options: effort ? [{ id: effortOption ?? "effort", value: effort }] : [] };
  }

  eligibleInstances(agentId: string, role: Role): string[] {
    const list = this.projectInstances(agentId);
    const model = role === "agent" ? this.modelFor(agentId) : null;
    const chain = this.deps.fallback?.chain(role, agentId) ?? this.ownInstances(agentId, role);
    return chain.filter(id => {
      const instance = list?.find(item => item.id === id);
      return role === "sub" ? supportsModel(instance, null) : Boolean(model && this.canUseModel(agentId, instance, model));
    });
  }

  private requireModel(agentId: string, instanceId: string, model: string, list: T3Instance[] | null): void {
    const item = list?.find(instance => instance.id === instanceId);
    if (this.canUseModel(agentId, item, model)) return;
    if (!item && model === DEFAULT_MODEL && !this.isCodex(agentId) && !this.row(agentId).model && instanceId === this.provider(agentId) && !this.deps.fallback?.enabled("agent", agentId)) {
      const global = this.deps.t3.instances?.(null, true);
      if (!global?.some(other => other.id === instanceId)) return;
    }
    throw new UserError(MODEL_NOT_SENT, 409);
  }

  instanceFor(agentId: string, model: string | null, current: string | null, list = this.projectInstances(agentId)): string {
    const fallback = this.deps.fallback;
    if (!fallback?.enabled("agent", agentId) || this.config(agentId).sourceThreadId || this.isCodex(agentId)) return this.provider(agentId);
    return (list && fallback.pick("agent", model, agentId, list)) ?? (current !== null && fallback.inChain("agent", agentId, current) ? current : this.provider(agentId));
  }

  currentSelection(agentId: string): ModelSelection | null {
    const threadId = this.row(agentId).current_thread_id;
    if (!threadId || !this.deps.fallback?.enabled("agent", agentId)) return null;
    try {
      return this.deps.t3.thread(threadId)?.selection ?? null;
    } catch {
      return null;
    }
  }

  turnEffort(agentId: string): string {
    let inCall = false;
    try {
      inCall = this.deps.callActive(agentId);
    } catch {}
    return inCall ? CALL_EFFORT : CHAT_EFFORT;
  }

  selectionFor(agentId: string, current: ModelSelection | null = this.currentSelection(agentId)): ModelSelection | null {
    if (this.config(agentId).sourceThreadId) return null;
    const model = this.modelFor(agentId);
    if (!model) return null;
    const list = this.projectInstances(agentId);
    const instanceId = this.instanceFor(agentId, model, current?.instanceId ?? null, list);
    if (!this.canUseModel(agentId, list?.find(item => item.id === instanceId), model)) return null;
    return this.turnSelection(agentId, instanceId, model);
  }

  ranOn(threadId: string): string | null {
    try {
      return this.deps.t3.ranOn?.(threadId) ?? null;
    } catch {
      return null;
    }
  }

  private isBack(agentId: string, from: string, to: string): boolean {
    const chain = this.deps.fallback?.chain("agent", agentId) ?? [];
    return chain.includes(to) && chain.indexOf(from) > chain.indexOf(to);
  }

  moveDue(agentId: string): AgentMove | null {
    const fallback = this.deps.fallback;
    const row = this.row(agentId);
    const agent = this.config(agentId);
    const threadId = row.current_thread_id;
    if (!fallback?.enabled("agent", agentId) || !threadId || row.stale !== 0 || agent.sourceThreadId || this.isCodex(agentId)) return null;
    const t3 = this.deps.t3;
    const ran = t3.ranInstances?.(threadId) ?? [];
    const from = ran.at(-1) ?? t3.thread(threadId)?.selection?.instanceId ?? null;
    if (from === null) return null;
    const model = row.model || DEFAULT_MODEL;
    const list = this.projectInstances(agentId, threadId);
    if (!list) return null;
    const to = this.instanceFor(agentId, model, from, list);
    const split = ran.length > 1 && agent.boundThreadId !== threadId;
    if ((from === to && !split) || !fallback.room(to, model, list).ok) return null;
    if (split) return { from, to, now: true, back: false, reason: `the thread changed subscription and lost its context, now on ${to}` };
    const room = fallback.room(from, model, list);
    if (!room.ok) return { from, to, now: true, back: false, reason: `moved from ${from} to ${to}: ${room.why === "missing" ? "model unavailable" : "usage limit"}` };
    if (!this.isBack(agentId, from, to) || t3.backgroundTasks(threadId) > 0) return null;
    const expires = t3.cacheExpiresAt(threadId);
    const cold = expires === null || this.deps.clock().getTime() >= Date.parse(expires);
    if (fallback.own("agent", agentId) && (expires === null || !cold)) return null;
    return { from, to, now: cold, back: true, reason: `moved back from ${from} to ${to}` };
  }

  private sendSelection(agentId: string, threadId: string): ModelSelection | null {
    if (this.config(agentId).sourceThreadId) return null;
    const model = this.modelFor(agentId);
    if (!model) throw new UserError(MODEL_NOT_SENT, 409);
    let instanceId: string;
    let selected: string | undefined;
    try {
      selected = this.deps.t3.thread(threadId)?.selection?.instanceId;
      instanceId = this.deps.t3.ranOn?.(threadId) ?? selected ?? this.provider(agentId);
    } catch {
      throw new UserError(MODEL_NOT_SENT, 409);
    }
    const list = this.projectInstances(agentId, threadId);
    this.requireModel(agentId, instanceId, model, list);
    if (selected && selected !== instanceId) this.requireModel(agentId, selected, model, list);
    return this.turnSelection(agentId, instanceId, model);
  }

  recordPath(threadId: string, instanceId: string): string | null {
    try {
      const session = (this.deps.t3.sessions?.(threadId) ?? []).findLast((item) => item.instance === instanceId);
      const home = this.deps.fallback?.account(instanceId).home ?? null;
      return session && home ? sessionFile(home, session.nativeId) : null;
    } catch {
      return null;
    }
  }

  private movedLine(agentId: string, previous: string, instance: string, model: string, again: Left | null, rulesChanged: boolean): string | null {
    const fallback = this.deps.fallback;
    const from = this.ranOn(previous);
    if (!fallback || !from || from === instance || this.isCodex(agentId)) return null;
    const room = fallback.room(from, model, this.projectInstances(agentId));
    const why = !room.ok && room.why !== "missing" ? "limit" : this.isBack(agentId, from, instance) && this.movedAway(agentId, from) ? "back" : "chosen";
    const to = fallback.account(instance);
    const line = moveLine({ why, what: "your work", from: fallback.account(from), to, toLabel: fallback.label(instance), until: room.ok ? null : room.until, stamp: (iso) => this.stamp(new Date(iso)) });
    const record = recordLine(this.recordPath(previous, from));
    if (again) return CREW_MESSAGES.returned(line, this.stamp(new Date(again.at)), fallback.label(from), record, rulesChanged);
    return [CREW_MESSAGES.moved(line, record), ...(to.own ? [ownProfileNote()] : [])].join(" ");
  }

  private movedAway(agentId: string, instance: string): boolean {
    if (!this.deps.fallback?.own("agent", agentId)) return true;
    const last = this.deps.store.lastEvent(agentId, "agent-moved")?.detail as { to?: string; back?: boolean } | null | undefined;
    return last?.to === instance && last.back === false;
  }

  private leftThread(agentId: string, instance: string): { threadId: string } | null {
    const detail = this.deps.store.lastEvent(agentId, "agent-moved")?.detail as { from?: string; left?: string | null } | null | undefined;
    return detail?.left && detail.from === instance ? { threadId: detail.left } : null;
  }

  private leaves(threadId: string, move: AgentMove | null): boolean {
    if (!move || move.back) return false;
    const { t3 } = this.deps;
    return (t3.ranInstances?.(threadId) ?? []).length === 1 && t3.backgroundTasks(threadId) === 0;
  }

  private returnable(agentId: string, instance: string): Left | null {
    const { t3, store, cfg } = this.deps;
    const threadId = this.leftThread(agentId, instance)?.threadId;
    if (!threadId || this.returnTried.has(agentId) || threadGone(t3.thread(threadId)) !== null) return null;
    const ran = t3.ranInstances?.(threadId) ?? [];
    const used = t3.contextTokens(threadId)?.used ?? null;
    const last = lastRan(t3, threadId);
    if (ran.length !== 1 || ran[0] !== instance || used === null || used >= cfg.idleDropTokens || last === null || t3.backgroundTasks(threadId) > 0) return null;
    if (this.compactions(threadId).length > 0) return null;
    return t3.runs(threadId, 0).every((run) => isTerminal(run.status) && store.isProcessed(run.runId)) ? { threadId, at: last.requestedAt } : null;
  }

  private async sendBack(agentId: string, again: Left, text: string): Promise<{ threadId: string; runId: string; link: string }> {
    const { t3, clock } = this.deps;
    const link = t3.link(again.threadId);
    this.returnTried.set(agentId, { threadId: again.threadId, at: clock().toISOString() });
    this.beginSend(again.threadId);
    try {
      const modelSelection = this.sendSelection(agentId, again.threadId);
      const sent = await t3.send(again.threadId, text, modelSelection ? { modelSelection } : {});
      return { threadId: again.threadId, runId: sent.runId, link };
    } finally {
      this.endSend(again.threadId);
    }
  }

  private returnReached(agentId: string): { threadId: string; runId: string; link: string } | null {
    const tried = this.returnTried.get(agentId);
    if (!tried) return null;
    const { t3, store } = this.deps;
    const since = new Date(Date.parse(tried.at) - ADOPT_SKEW_MS).toISOString();
    const found = t3.messages(tried.threadId, { afterCreatedAt: since }).find((m) => m.role === "user" && m.runId !== null && store.send(m.runId) === null);
    return found?.runId ? { threadId: tried.threadId, runId: found.runId, link: t3.link(tried.threadId) } : null;
  }

  private stoppedIn(threadId: string, unit: Unit): Stopped | null {
    return stoppedTurn(this.deps.t3, threadId, (runId) => {
      const send = this.deps.store.send(runId);
      if (send && CONTROL_SOURCES.has(send.source)) return null;
      return { given: this.givenTo(runId), before: typeof send?.payload.stopped === "string" ? send.payload.stopped : null, repeated: unit.payload.resentFrom === runId };
    });
  }

  private givenTo(runId: string): string | null {
    const send = this.deps.store.send(runId);
    if (typeof send?.payload.text === "string") return send.payload.text;
    if (!send?.payload.bootstrap) return null;
    const whole = this.deps.t3.runUserMessage(runId)?.text ?? "";
    const at = whole.lastIndexOf(`\n${HANDLE_LINE}\n`);
    return ownWords(at < 0 ? whole : whole.slice(at + HANDLE_LINE.length + 2));
  }

  loginResumeText(threadId: string, from: number, provider?: string | null): string {
    const waiting = unanswered(this.deps.t3, threadId, from, (runId) => (OWN_SOURCES.has(this.deps.store.send(runId)?.source ?? "") ? "" : this.givenTo(runId)), provider);
    return loginResumeText("agent", waiting);
  }

  nextInstance(agentId: string): string {
    if (this.config(agentId).sourceThreadId) return this.liveSelection(agentId)?.instanceId ?? this.provider(agentId);
    if (this.isCodex(agentId)) return this.provider(agentId);
    const row = this.row(agentId);
    const model = row.model || DEFAULT_MODEL;
    const threadId = row.current_thread_id;
    if (threadId === null || row.stale !== 0 || this.gone.has(agentId)) return this.instanceFor(agentId, model, null);
    try {
      const move = this.moveDue(agentId);
      if (move?.now) return move.to;
      return this.deps.t3.ranOn?.(threadId) ?? this.deps.t3.thread(threadId)?.selection?.instanceId ?? this.provider(agentId);
    } catch {
      return this.provider(agentId);
    }
  }

  loginHeld(agentId: string, threadId: string | null = null): boolean {
    return this.deps.logins?.watching() === true && !this.isCodex(agentId) && this.deps.logins.holds(this.nextInstance(agentId), threadId);
  }

  linkedProviderChanged(agentId: string, threadId: string, provider?: string | null): boolean {
    if (!this.config(agentId).sourceThreadId) return false;
    const selected = this.deps.t3.thread(threadId)?.selection?.instanceId;
    return !provider || !selected || selected !== provider;
  }

  private waitsForLogin(agentId: string, items: OutboxRow[]): boolean {
    const threadId = this.row(agentId).current_thread_id;
    const pause = threadId === null ? null : (this.deps.limits?.get?.(threadId) ?? null);
    if (threadId && pause && this.linkedProviderChanged(agentId, threadId, pause.provider)) {
      this.deps.limits?.clear?.(threadId, "linked provider changed");
      return this.loginHeld(agentId);
    }
    if (this.loginHeld(agentId)) {
      if (items.some((item) => ANDREI_INPUT.has(item.source))) this.deps.loginWait?.(agentId, this.nextInstance(agentId));
      return true;
    }
    return Boolean(pause?.login) && pause!.resumedAt === null;
  }

  continueMoved(agentId: string, threadId: string, text: string, stay: string): Promise<SendResult> {
    return this.chain(`agent:${agentId}`, async () => {
      const row = this.row(agentId);
      if (row.current_thread_id !== threadId || row.stale !== 0 || this.gone.has(agentId) || this.refreshing.has(agentId)) return { ok: false, error: "context changed" };
      const move = this.moveDue(agentId);
      if (!move) return this.rawSend(agentId, threadId, stampHeader(stay, this.stamp()), "resume", null, { text: stay });
      if (this.occupied(threadId)) return { ok: false, error: "a turn is running" };
      const unit: Unit = { items: [], text, source: "resume", callId: null, payload: { text } };
      if (!(await this.bootstrap(agentId, unit, move))) return { ok: false, error: "the new context did not start" };
      const fresh = this.row(agentId).current_thread_id;
      return { ok: true, runId: fresh ? (this.deps.t3.latestRun(fresh)?.runId ?? null) : null, queued: false };
    });
  }

  private async rawSend(agentId: string, threadId: string, text: string, source: string, callId: string | null, payload: Record<string, unknown>): Promise<SendResult> {
    this.beginSend(threadId);
    try {
      const modelSelection = this.sendSelection(agentId, threadId);
      const images = nativeImages(payload.attachments);
      const result = await this.deps.t3.send(threadId, text, { ...(modelSelection ? { modelSelection } : {}), ...(images.length > 0 ? { images } : {}) });
      this.syncWarm(agentId);
      this.deps.store.addSend({ run_id: result.runId, agent_id: agentId, thread_id: threadId, source, call_id: callId, payload });
      if (images.length > 0) this.deps.store.addEvent(result.attached === images.length ? "images-attached" : "images-path-only", agentId, { runId: result.runId, images: images.length, attached: result.attached ?? 0, ...(result.attachError ? { error: result.attachError } : {}) });
      this.sendFailures.delete(agentId);
      this.deps.banner("t3cli", "info", null);
      this.deps.banner(`model:${agentId}`, "error", null);
      this.deps.onChange(agentId);
      return { ok: true, runId: result.runId, queued: false };
    } catch (error) {
      const message = errorText(error);
      this.syncWarm(agentId);
      this.deps.store.addEvent("send-failed", agentId, { source, threadId, error: message });
      if (message === MODEL_NOT_SENT) this.deps.banner(`model:${agentId}`, "error", `${this.displayName(agentId)} · ${message}`);
      else this.deps.banner("t3cli", "error", TEXT.t3NotAccepting);
      return { ok: false, error: message };
    } finally {
      this.endSend(threadId);
    }
  }

  checkThread(agentId: string): string | null {
    const row = this.row(agentId);
    const threadId = row.current_thread_id;
    if (!threadId) {
      this.gone.delete(agentId);
      return null;
    }
    const thread = this.deps.t3.thread(threadId);
    let reason: string | null = threadGone(thread);
    if (reason === "thread missing") {
      const started = this.deps.store.agentThreadStartedAt(threadId);
      if (started && this.deps.clock().getTime() - Date.parse(started) < MISSING_GRACE_MS) reason = null;
    }
    if (reason) this.gone.set(agentId, reason);
    else this.gone.delete(agentId);
    return reason;
  }

  sinceAndrei(agentId: string, exclude: ReadonlySet<number>): string[] {
    const row = this.row(agentId);
    const events = this.deps.store.eventsSince(agentId, "forwarded", row.last_andrei_at);
    const lines = events
      .filter((event) => !exclude.has(Number((event.detail as { outboxId?: number })?.outboxId)))
      .map((event) => `${this.stamp(new Date(event.at))} · ${cut(String((event.detail as { line?: string })?.line ?? ""), SINCE_CHARS + 140)}`);
    return lines.slice(-SINCE_LINES);
  }

  adoptionText(agentId: string, header: string[], text: string): string {
    return this.bootstrapText(agentId, { items: [], text, source: "created", callId: null, payload: {} }, header);
  }

  bootstrapText(agentId: string, unit: Unit, header: string[] | null = null, instance: string | null = null, extra: BootExtra = {}): string {
    const agent = this.config(agentId);
    const store = this.deps.store;
    const queued = store.outbox(agentId);
    const queuedIds = new Set(queued.map((item) => item.id));
    const queuedMessages = new Set(queued.map((item) => Number(item.payload.messageId)).filter((id) => Number.isFinite(id) && id > 0));
    const pendingAnswers = new Set(queued.filter((item) => item.source === "answer").map((item) => String(item.payload.questionId)));
    const memory = this.memoryDir(agentId);
    this.moveOldMemory(agentId);
    const leftover = readMemory(memory, INDEX_FILE).trim();
    const open = openTaskLines(memory);
    const subs = this.deps.subLines?.(agentId) ?? [];
    const questions = store.openQuestions(agentId).map((q) => `${q.body.questionId} · ${cut(String(q.body.task ?? ""), 80)} · ${cut(String(q.body.question ?? ""), 300)}`);
    const since = this.sinceAndrei(agentId, queuedIds);
    const agenda = store.agenda(agentId).map(agendaLine);
    const schedules = this.deps.scheduleLines?.(agentId) ?? [];
    const peers = this.deps.peerLines?.(agentId) ?? { agents: [], conversations: [] };
    const servers = this.deps.serverLines?.() ?? [];
    const sleep = this.deps.sleep?.() ?? null;
    const stamp = (iso: string) => this.stamp(new Date(iso));
    const previous = this.row(agentId).current_thread_id;
    const again = extra.again ?? null;
    const moved = previous !== null && instance !== null ? this.movedLine(agentId, previous, instance, this.row(agentId).model || DEFAULT_MODEL, again, Boolean(extra.rules)) : null;
    const lines = store
      .recentMessages(agentId, TAIL_SCAN)
      .filter((m) => !queuedMessages.has(m.id) && (again === null || m.createdAt > again.at))
      .map((m) => renderChatLine(m, stamp, pendingAnswers, this.filesDir(), moved !== null))
      .filter((line): line is string => line !== null)
      .filter((_line, index, all) => index >= all.length - this.deps.cfg.tailMessages);
    const chat = fitTail(lines, TAIL_TOTAL_CHARS);
    const tasks = taskSection(memory, this.tasksOf(agentId, unit, queuedMessages));
    const lost = previous === null ? [] : this.lostWork(previous);
    const migration = this.hasV0Memory(agentId) ? ["", CREW_MESSAGES.migration] : [];
    const archive: string[] = [];
    const left = again === null && instance !== null ? this.leftThread(agentId, instance) : null;
    for (const threadId of new Set([previous, left?.threadId ?? null])) {
      if (threadId === null) continue;
      try {
        if (threadGone(this.deps.t3.thread(threadId)) !== null || (moved === null ? this.threadBusy(threadId) : this.occupied(threadId))) continue;
        archive.push(extra.leaving && threadId === previous ? CREW_MESSAGES.keepPrevious(threadId) : CREW_MESSAGES.archivePrevious(threadId));
      } catch {
        continue;
      }
    }
    const fallback = this.deps.fallback;
    const own = instance !== null && fallback && this.driverFor(agentId, instance) === "claudeAgent" ? fallback.account(instance) : null;
    const profile = moved !== null ? [moved] : own?.own ? [CREW_MESSAGES.ownProfile(fallback!.label(instance!))] : [];
    return [
      ...(header ?? [again ? `[Crew · back in your context · ${this.stamp()}]` : `[Crew · new context · ${this.stamp()}]`, ...archive, ...profile]),
      ...(again ? (extra.rules ? ["", extra.rules.text] : []) : [this.renderRules(agent).trim()]),
      "",
      MEMORY_HEAD,
      memoryText(MEMORY_FILE, readMemory(memory, MEMORY_FILE), MEMORY_BUDGET),
      ...(leftover ? [CREW_MESSAGES.memoryLeftover, leftover] : []),
      CREW_MESSAGES.recentHead,
      memoryText(RECENT_FILE, readMemory(memory, RECENT_FILE), RECENT_BUDGET),
      ...(this.deps.keeper?.()?.pending(agentId) ? [CREW_MESSAGES.memoryPending] : []),
      ...migration,
      CREW_MESSAGES.openTasksHead,
      open.length > 0 ? open.join("\n") : "(none)",
      CREW_MESSAGES.tasksHead,
      ...(tasks.length > 0 ? [CREW_MESSAGES.tasksWhy, ...tasks] : [CREW_MESSAGES.tasksNone]),
      "## Your repository now",
      repositoryNow(agent.projectRoot),
      "## Sub-agents now",
      newest(subs, "(none)", CREW_MESSAGES.moreSubs),
      ...(subs.some((line) => line.includes(" · idle")) ? [CREW_MESSAGES.idleSubs] : []),
      ...(lost.length > 0 ? [CREW_MESSAGES.lostHead, CREW_MESSAGES.lostWhy, ...lost] : []),
      `## Open questions to ${ownerName()}`,
      newest(questions, "(none)", CREW_MESSAGES.moreQuestions),
      `## To discuss with ${ownerName()} (your list in Crew)`,
      agenda.length > 0 ? agenda.join("\n") : "(empty)",
      "## Your reminders and watchers in Crew (crew later, crew watch)",
      schedules.length > 0 ? schedules.join("\n") : "(none)",
      ...(peers.agents.length > 0
        ? ["## Other super agents (crew tell <id>)", peers.agents.join("\n"), "## Your conversations with other super agents, last 3 days (crew reply <id>)", peers.conversations.length > 0 ? peers.conversations.join("\n") : "(none)"]
        : []),
      ...(servers.length > 0 ? ["## Other Crew servers (crew transfer <Server>[/<agent>], crew directory)", servers.join("\n")] : []),
      `## What reached you since ${ownerName()}'s last message`,
      since.length > 0 ? since.join("\n") : "(nothing)",
      again ? `## The last messages of your chat with ${ownerName()} since you left this context` : `## The last messages of your chat with ${ownerName()}`,
      chat.length > 0 ? chat.join("\n") : again ? "(none)" : "(none yet)",
      ...(sleep ? ["", CREW_MESSAGES.asleep(this.stamp(new Date(sleep.since)))] : []),
      ...(extra.stopped ? ["", stoppedHeading(extra.stopped), extra.stopped.text] : []),
      "",
      CREW_MESSAGES.handle,
      "",
      unit.text,
    ].join("\n");
  }

  private tasksOf(agentId: string, unit: Unit, queued: ReadonlySet<number>): string[] {
    const { store } = this.deps;
    const slugs: (string | null | undefined)[] = [];
    for (const { payload } of [unit, ...unit.items]) {
      const sub = typeof payload.subThreadId === "string" ? store.sub(payload.subThreadId) : null;
      if (sub?.agent_id === agentId) slugs.push(sub.task);
      if (typeof payload.task === "string") slugs.push(payload.task);
      if (payload.questionId) slugs.push(store.findQuestion(agentId, String(payload.questionId))?.topic);
      const replyTo = Number(store.message(Number(payload.messageId) || 0)?.body?.replyTo?.id);
      const answered = replyTo > 0 ? store.message(replyTo) : null;
      if (answered?.agentId === agentId) slugs.push(answered.topic);
      if (payload.conversation) slugs.push(store.peerConversation(Number(payload.conversation)).findLast((row) => row.from === agentId && row.task)?.task);
    }
    slugs.push(store.recentMessages(agentId, TAIL_SCAN).findLast((message) => message.topic && message.topic !== "general" && !queued.has(message.id))?.topic);
    return slugs.filter((slug): slug is string => Boolean(slug));
  }

  private lostWork(threadId: string): string[] {
    const { t3 } = this.deps;
    try {
      const last = t3.latestRun(threadId);
      const ended = (at: string | null) => last !== null && at !== null && at >= last.requestedAt;
      const commands = threadGone(t3.thread(threadId)) === null ? (t3.backgroundTaskList?.(threadId) ?? []) : [];
      const helpers = (t3.helpers?.(threadId) ?? [])
        .filter((helper) => openItem(helper.status) || (helper.status === "interrupted" && ended(helper.completedAt)))
        .map((helper) => `- sub-agent «${cut(helper.title, 160)}»${helper.startedAt ? `, started ${this.stamp(new Date(helper.startedAt))}` : ""}${helper.childThreadId && helper.origin === "app_owned" ? `, its thread ${helper.childThreadId} may still run and reports to nobody` : ""}`);
      return [...helpers, ...commands.map((task) => `- command: ${cut(task.description ?? task.command ?? task.taskId, 160)}`)];
    } catch {
      return [];
    }
  }

  private startTitle(agent: AgentConfig, now: Date): { title: string; retry: { title: string; at: number } | null } {
    const pending = this.pendingStart.get(agent.id);
    if (pending && now.getTime() - pending.at < ADOPT_WINDOW_MS) return { title: pending.title, retry: pending };
    return { title: `${agent.name} · Crew`, retry: null };
  }

  private adoptable(agent: AgentConfig, title: string, since: number): { threadId: string; runId: string; link: string } | null {
    const found = this.deps.t3.findThread({ projectRoot: agent.projectRoot, title, since: new Date(since - 60_000).toISOString() });
    if (!found || found.archivedAt || this.deps.store.agentForThread(found.threadId)) return null;
    const first = this.deps.t3.runs(found.threadId, 0)[0];
    return { threadId: found.threadId, runId: first?.runId ?? "", link: found.link };
  }

  private async bootstrap(agentId: string, unit: Unit, move: AgentMove | null = null): Promise<boolean> {
    if (this.refreshing.has(agentId)) return false;
    const agent = this.config(agentId);
    this.refreshing.add(agentId);
    this.deps.onChange(agentId);
    const store = this.deps.store;
    const before = this.row(agentId);
    const old = before.current_thread_id;
    const reason = !old ? "first input" : move ? move.reason : (this.gone.get(agentId) ?? before.reset_reason ?? "stale");
    try {
      const now = this.deps.clock();
      if (old) this.deps.keeper?.()?.dropped(agentId, old, this.droppedUpTo(agentId, unit));
      const { title, retry } = this.startTitle(agent, now);
      let started = this.returnReached(agentId) ?? (retry ? this.adoptable(agent, title, retry.at) : null);
      const adopted = started !== null;
      if (!started) await this.deps.serversReady?.().catch(() => {});
      const model = this.modelFor(agentId);
      if (!model) throw new UserError(MODEL_NOT_SENT, 409);
      const rules = this.rulesVersion(agent);
      const rulesText = this.renderRules(agent).trim();
      const list = this.projectInstances(agentId, null);
      const instance = this.instanceFor(agentId, model, null, list);
      const ranBefore = old ? this.ranOn(old) : null;
      const stopped = old && !this.gone.has(agentId) ? this.stoppedIn(old, unit) : null;
      const leaving = old !== null && this.leaves(old, move);
      const again = !started && instance !== null && ranBefore !== null && ranBefore !== instance ? this.returnable(agentId, instance) : null;
      let recent: string | null = null;
      const opening = (extra: BootExtra): string => {
        const text = this.bootstrapText(agentId, unit, null, instance, { stopped, ...extra });
        recent = readMemory(this.memoryDir(agentId), RECENT_FILE);
        return text;
      };
      if (again) started = await this.sendBack(agentId, again, opening({ again, rules: this.rulesUpdate(agentId, again.threadId)?.change ?? null }));
      if (!started) {
        this.requireModel(agentId, instance, model, list);
        if (!retry) this.pendingStart.set(agentId, { title, at: now.getTime() });
        const message = opening({ leaving });
        const begun = await this.deps.t3.startThread({ projectRoot: agent.projectRoot, message, title, model, provider: instance, ...this.turnOptions(agentId, instance, model) });
        if (begun.selectionError) store.addEvent("agent-effort-failed", agentId, { threadId: begun.threadId, error: begun.selectionError });
        started = begun;
      }
      const fresh = started;
      const returned = store.agentThreadRules(fresh.threadId) !== null;
      store.tx(() => {
        if (returned) store.reopenAgentThread(fresh.threadId, reason);
        else store.addAgentThread(fresh.threadId, agentId, reason);
        store.setAgentThreadRules(fresh.threadId, rules);
        store.setAgentThreadRecent(fresh.threadId, recent);
        store.saveRuleText(agentId, rules, rulesText);
        if (old && old !== fresh.threadId) store.endAgentThread(old, reason);
        store.updateAgent(agentId, { current_thread_id: fresh.threadId, stale: 0, reset_requested_at: null, reset_reason: null, prepare_run_id: null });
        if (fresh.runId) store.addSend({ run_id: fresh.runId, agent_id: agentId, thread_id: fresh.threadId, source: unit.source, call_id: unit.callId, payload: { ...unit.payload, bootstrap: true, reason, ...(stopped ? { stopped: stopped.text } : {}) } });
        for (const item of unit.items) store.dequeue(item.id);
      });
      this.deps.keeper?.()?.toldBefore(agentId, now.toISOString());
      this.pendingStart.delete(agentId);
      this.returnTried.delete(agentId);
      store.dropOutbox(agentId, "profile");
      store.dropOutbox(agentId, "schedule-removed");
      this.gone.delete(agentId);
      this.holdRun.delete(agentId);
      this.retryAt.delete(agentId);
      this.failures.delete(agentId);
      this.sendFailures.delete(agentId);
      this.outboxRetryAt.delete(agentId);
      this.deps.banner(`refresh:${agentId}`, "error", null);
      this.deps.banner(`model:${agentId}`, "error", null);
      store.addEvent("refresh", agentId, { reason, from: old, to: fresh.threadId, runId: fresh.runId, adopted, returned, source: unit.source });
      if (ranBefore && ranBefore !== instance) store.addEvent("agent-moved", agentId, { from: ranBefore, to: instance, back: this.isBack(agentId, ranBefore, instance), until: this.deps.fallback?.until(ranBefore, model) ?? null, left: leaving ? old : null, returned });
      if (!returned && (old || !unit.items.some((item) => item.source === "created"))) this.deps.chat.notice(agentId, REFRESH_NOTICE);
      if (fresh.runId) this.afterDelivery(agentId, fresh.threadId, unit, { ok: true, runId: fresh.runId, queued: false });
      return true;
    } catch (error) {
      const message = errorText(error);
      const count = (this.failures.get(agentId) ?? 0) + 1;
      this.failures.set(agentId, count);
      this.retryAt.set(agentId, this.deps.clock().getTime() + REFRESH_RETRY_MS);
      store.addEvent("refresh-failed", agentId, { reason, error: message, attempt: count });
      this.deps.banner(`refresh:${agentId}`, "error", message === MODEL_NOT_SENT ? `${this.displayName(agentId)} · ${message}` : TEXT.refreshFailedBanner(this.displayName(agentId)));
      if (count === 1) this.deps.chat.notice(agentId, message === MODEL_NOT_SENT ? `${message} Crew will retry.` : TEXT.refreshFailed);
      for (const item of unit.items) this.settle(item.id, { ok: true, runId: null, queued: true });
      return false;
    } finally {
      this.refreshing.delete(agentId);
      this.deps.onChange(agentId);
    }
  }

  async prepareCall(agentId: string, callId: string, maxWaitMs = CALL_PREP_MAX_MS): Promise<"fresh" | "kept" | "busy"> {
    const row = this.row(agentId);
    const threadId = row.current_thread_id;
    if (this.loginHeld(agentId)) return "kept";
    if (threadId !== null && row.stale === 0 && !this.gone.has(agentId)) {
      try {
        if (this.threadBusy(threadId)) return "busy";
        if (!this.moveDue(agentId)?.now) return "kept";
      } catch {
        return "kept";
      }
    }
    this.queue(agentId, CREW_MESSAGES.callStarting, "call-control", { callId, payload: { callStart: true } });
    await this.kick(agentId);
    const fresh = this.row(agentId).current_thread_id;
    if (!fresh || fresh === threadId) return "kept";
    this.deps.store.addEvent("call-fresh-context", agentId, { from: threadId, to: fresh });
    const until = Date.now() + maxWaitMs;
    for (;;) {
      let done = true;
      try {
        const run = this.deps.t3.latestRun(fresh);
        done = run !== null && (isTerminal(run.status) || (this.deps.store.send(run.runId)?.source ?? "call-control") !== "call-control");
      } catch {
        done = false;
      }
      if (done || Date.now() >= until) return "fresh";
      await new Promise((resolve) => setTimeout(resolve, CALL_PREP_POLL_MS));
    }
  }

  private droppedUpTo(agentId: string, unit: Unit | null = null): string {
    const { store, clock } = this.deps;
    const waiting = [...store.outbox(agentId), ...(unit?.items ?? [])];
    const times = waiting.flatMap((item) => [item.created_at, store.message(Number(item.payload.messageId) || 0)?.createdAt ?? item.created_at]);
    if (times.length === 0) return clock().toISOString();
    return new Date(Math.min(...times.map((time) => Date.parse(time))) - 1).toISOString();
  }

  dropContext(agentId: string, reason: string): void {
    const row = this.row(agentId);
    if (row.current_thread_id) this.deps.keeper?.()?.dropped(agentId, row.current_thread_id, this.droppedUpTo(agentId));
    this.deps.store.updateAgent(agentId, { stale: 1, prepare_run_id: null, reset_requested_at: null, reset_reason: reason });
    this.deps.store.addEvent("context-dropped", agentId, { reason, threadId: row.current_thread_id });
    this.holdRun.delete(agentId);
    this.deps.onChange(agentId);
    void this.kick(agentId).catch(() => {});
  }

  private compactions(threadId: string): T3Compaction[] {
    const started = this.deps.store.agentThreadStartedAt(threadId);
    return started === null ? [] : (this.deps.t3.compactions?.(threadId) ?? []).filter((item) => item.at >= started);
  }

  private noteCompactions(agentId: string): void {
    const { store } = this.deps;
    const { current_thread_id: threadId, stale } = this.row(agentId);
    if (threadId === null || stale !== 0) return;
    for (const { id, runId, at, before, after } of this.compactions(threadId)) {
      const key = `compaction:${id}`;
      if (store.isProcessed(key)) continue;
      store.markProcessed(key, threadId);
      store.setAgentThreadRecent(threadId, "");
      store.addEvent("context-compacted", agentId, { threadId, runId, at, before, after });
      this.deps.keeper?.()?.dropped(agentId, threadId, at);
    }
  }

  requestReset(agentId: string, reason: string): void {
    if (this.config(agentId).sourceThreadId) throw new UserError("This voice chat keeps its T3 Code copy.", 409);
    this.deps.store.updateAgent(agentId, { reset_requested_at: this.deps.clock().toISOString(), reset_reason: reason || "reset requested" });
    this.deps.store.addEvent("reset-requested", agentId, { reason });
  }

  get voices(): Voice[] {
    return this.deps.voices ?? [];
  }

  voiceId(agentId: string, row?: { voice_id: string | null }): string | null {
    if (this.deps.cfg.voiceMode === "speechify") {
      const id = this.deps.store.setting(`speechifyVoice:${agentId}`);
      return typeof id === "string" ? id : null;
    }
    return (row ?? this.deps.store.agent(agentId))?.voice_id ?? null;
  }

  private saveVoice(agentId: string, voiceId: string): void {
    if (this.deps.cfg.voiceMode === "speechify") this.deps.store.setSetting(`speechifyVoice:${agentId}`, voiceId);
    else this.deps.store.updateAgent(agentId, { voice_id: voiceId });
  }

  private availableVoice(taken: string[]): string | null {
    const { voiceMode, voiceId } = this.deps.cfg;
    if (voiceMode === "speechify" && !taken.includes(voiceId) && this.voices.some(v => v.id === voiceId)) return voiceId;
    return pickVoice(this.voices, taken, this.deps.random);
  }

  assignVoice(agentId: string): string | null {
    const known = new Set(this.voices.map((voice) => voice.id));
    const current = this.voiceId(agentId);
    const taken = this.list.filter((agent) => agent.id !== agentId).map((agent) => this.voiceId(agent.id)).filter((id): id is string => id !== null && known.has(id));
    if (current && known.has(current) && !taken.includes(current)) return current;
    const voiceId = this.availableVoice(taken);
    if (!voiceId) return current;
    this.saveVoice(agentId, voiceId);
    this.deps.store.addEvent("voice-assigned", agentId, { voiceId, previous: current });
    return voiceId;
  }

  assignVoices(): string[] {
    const known = new Set(this.voices.map((voice) => voice.id));
    const taken: string[] = [];
    const missing: { id: string; previous: string | null }[] = [];
    for (const agent of this.list) {
      const current = this.voiceId(agent.id);
      if (current && known.has(current)) taken.push(current);
      else missing.push({ id: agent.id, previous: current });
    }
    const assigned: string[] = [];
    for (const { id, previous } of missing) {
      const voiceId = this.availableVoice(taken);
      if (!voiceId) continue;
      taken.push(voiceId);
      this.saveVoice(id, voiceId);
      this.deps.store.addEvent("voice-assigned", id, { voiceId, previous });
      assigned.push(id);
    }
    return assigned;
  }

  setVoice(agentId: string, voiceId: string): boolean {
    this.config(agentId);
    if (!this.voices.some((voice) => voice.id === voiceId)) throw new UserError("unknown voice. Choose a voice from the current list.");
    if (this.voiceId(agentId) === voiceId) return false;
    this.saveVoice(agentId, voiceId);
    this.deps.store.addEvent("voice", agentId, { voiceId });
    this.deps.onChange(agentId);
    this.deps.onSettingsChange?.();
    return true;
  }

  allowSelfChanges(agentId: string): boolean {
    this.config(agentId);
    return this.deps.store.setting(`allowSelfChanges:${agentId}`) === true;
  }

  setAllowSelfChanges(agentId: string, allowed: boolean): void {
    if (typeof allowed !== "boolean") throw new UserError("Choose whether the bird can change its own model and voice.");
    if (this.allowSelfChanges(agentId) === allowed) return;
    this.deps.store.setSetting(`allowSelfChanges:${agentId}`, allowed);
    this.deps.store.addEvent("self-changes", agentId, { allowed });
    this.deps.onSettingsChange?.();
  }

  setProfile(agentId: string, alias: string | null, persona: string | null): "changed" | "same" | "too-long" {
    const agent = this.config(agentId);
    const next = cleanProfile(alias, persona);
    if (!next) return "too-long";
    const before = this.profile(agentId);
    if (before.alias === next.alias && before.persona === next.persona) return "same";
    const store = this.deps.store;
    store.updateAgent(agentId, { alias: next.alias, persona: next.persona });
    store.addEvent("agent-profile", agentId, { alias: next.alias, persona: next.persona, before });
    try {
      this.writeRules(agent);
    } catch (error) {
      store.addEvent("rules-write-failed", agentId, { error: errorText(error) });
    }
    this.deps.onChange(agentId);
    if (!this.usable(agentId)) return "changed";
    store.dropOutbox(agentId, "profile");
    const text = CREW_MESSAGES.profile(this.stamp(), agent.name, next.alias, next.persona);
    const summary = `profile: ${ownerName()} ${next.alias ? `named you ${next.alias}` : "took back your name"}, ${next.persona ? "set your character" : "no character"}`;
    this.queue(agentId, text, "profile", { summary });
    void this.kick(agentId).catch(() => {});
    return "changed";
  }

  setPinned(agentId: string, pinned: boolean): boolean {
    this.config(agentId);
    const row = this.row(agentId);
    if (pinned === (row.pinned_at !== null)) return false;
    const at = pinned ? this.deps.clock().toISOString() : null;
    this.deps.store.updateAgent(agentId, { pinned_at: at });
    this.deps.store.addEvent("agent-pin", agentId, { pinned });
    this.deps.onChange(agentId);
    return true;
  }

  addAgenda(agentId: string, text: string, task: string | null): { item: AgendaRow; updated: boolean } {
    this.config(agentId);
    const clean = (text ?? "").replace(/\s+/g, " ").trim();
    if (!clean) throw new UserError("the text is empty: crew agenda add [--task <slug>] <a few words he understands>");
    if (clean.length > AGENDA_MAX) throw new UserError(`the text is ${clean.length} characters; keep it to one line of at most ${AGENDA_MAX}`);
    const slug = (task ?? "").trim() || null;
    const result = this.deps.store.addAgenda(agentId, clean, slug);
    this.deps.store.addEvent(result.updated ? "agenda-update" : "agenda-add", agentId, { itemId: `a${result.item.id}`, task: slug, text: clean });
    this.deps.onChange(agentId);
    return result;
  }

  doneAgenda(agentId: string, itemId: string, by: "agent" | "andrei"): "done" | "already" | "unknown" {
    this.config(agentId);
    const match = /^a?(\d+)$/.exec((itemId ?? "").trim());
    if (!match) return "unknown";
    const outcome = this.deps.store.doneAgenda(agentId, Number(match[1]), by);
    if (outcome === "done") {
      this.deps.store.addEvent("agenda-done", agentId, { itemId: `a${match[1]}`, by });
      this.deps.onChange(agentId);
    }
    return outcome;
  }

  modelChoices(agentId: string, catalog?: ModelCatalog): string[] {
    const agent = this.config(agentId);
    if (agent.sourceThreadId) return [];
    const row = this.row(agentId);
    const { t3 } = this.deps;
    try {
      const id = row.stale || this.gone.has(agentId) ? null : row.current_thread_id;
      const thread = id ? t3.thread(id) : null;
      if (id && threadGone(thread)) return [];
      const selected = thread?.selection?.instanceId;
      const ran = id ? t3.ranOn?.(id) : null;
      if (id && !selected && !ran) return [];
      const instances = this.projectInstances(agentId, id);
      if (!instances) return [];
      if (this.isCodex(agentId)) {
        const provider = this.provider(agentId);
        if ((selected && selected !== provider) || (ran && ran !== provider)) return [];
        const instance = instances.find(item => item.id === provider);
        if (instance?.driver !== "codex" || instance.enabled === false) return [];
        return (catalog?.get(provider) ?? []).map(item => item.slug).filter(slug => !instance.hiddenModels?.includes(slug));
      }
      return Object.values(MODEL_SLUGS).filter((model) => {
        const supports = (instance: string) => supportsModel(instances.find(item => item.id === instance), model);
        return (!selected || supports(selected)) && (!ran || supports(ran)) && supports(this.instanceFor(agentId, model, null, instances));
      });
    } catch {
      return [];
    }
  }

  setModel(agentId: string, model: string, catalog?: ModelCatalog): string {
    if (this.config(agentId).sourceThreadId) throw new UserError("Choose the model for this voice chat in its T3 Code copy.", 409);
    const codex = this.isCodex(agentId);
    const slug = !codex && Object.hasOwn(MODEL_SLUGS, model) ? MODEL_SLUGS[model] : model;
    if (!codex && !Object.values(MODEL_SLUGS).includes(slug)) throw new UserError("Unknown model. Choose Opus or Fable.");
    if (!this.modelChoices(agentId, catalog).includes(slug)) throw new UserError("Crew could not verify this model for the current provider.", 409);
    const instanceId = this.provider(agentId);
    const choice = codex ? catalog?.get(instanceId)?.find(item => item.slug === slug) : null;
    if (!choice && this.row(agentId).model === slug) return slug;
    const { store } = this.deps;
    const save = () => {
      if (choice) store.setSetting(`codexModel:${agentId}`, { instanceId, ...choice });
      store.updateAgent(agentId, { model: slug });
    };
    if (choice) store.tx(save);
    else save();
    this.deps.store.addEvent("model", agentId, { model: slug });
    this.deps.onChange(agentId);
    this.deps.onSettingsChange?.();
    return slug;
  }

  recordRun(agentId: string, run: T3Run, source: string): void {
    if (!QUIET_SOURCES.has(source) && run.completedAt) this.deps.store.updateAgent(agentId, { last_real_turn_at: run.completedAt });
    this.releaseRun(agentId, run.runId);
  }

  contextInput(agentId: string): ContextInput {
    const row = this.row(agentId);
    const t3 = this.deps.t3;
    const store = this.deps.store;
    const cfg = this.deps.cfg;
    const threadId = row.current_thread_id;
    const now = this.deps.clock();
    let gone: string | null = null;
    let runActive = false;
    let unprocessed = false;
    let failedTwice = false;
    let tokens: T3ContextTokens | null = null;
    let compacted = false;
    let cacheExpiresAt: number | null = null;
    let lastRunCompletedAt: number | null = null;
    let prepareRunStatus: string | null = null;
    let prepareRunRequestedAt: number | null = null;
    let background = false;
    let move: AgentMove | null = null;
    if (threadId && row.stale === 0) {
      move = this.moveDue(agentId);
      background = t3.backgroundTasks(threadId) > 0;
      gone = this.checkThread(agentId);
      const latest = t3.latestRun(threadId);
      const runs = latest ? t3.runs(threadId, Math.max(0, latest.ordinal - 20)) : [];
      runActive = runs.some((run) => !isTerminal(run.status)) || this.inflightFor(threadId) > 0;
      unprocessed = runs.some((run) => isTerminal(run.status) && !store.isProcessed(run.runId));
      failedTwice = lastTwoFailed(runs.filter((run) => !QUIET_SOURCES.has(store.send(run.runId)?.source ?? "") && limitHit(t3, run) === null && !loginLost(t3, run)));
      tokens = t3.contextTokens(threadId);
      compacted = this.compactions(threadId).length > 0;
      const expires = t3.cacheExpiresAt(threadId);
      cacheExpiresAt = expires ? Date.parse(expires) : null;
      const finished = runs.filter((run) => isTerminal(run.status) && run.completedAt).sort((a, b) => b.ordinal - a.ordinal)[0];
      lastRunCompletedAt = finished?.completedAt ? Date.parse(finished.completedAt) : null;
      if (row.prepare_run_id) {
        const found = runs.find((run) => run.runId === row.prepare_run_id) ?? t3.runs(threadId, 0).find((run) => run.runId === row.prepare_run_id);
        prepareRunStatus = found ? (isTerminal(found.status) && !store.isProcessed(found.runId) ? "running" : found.status) : null;
        prepareRunRequestedAt = found ? Date.parse(found.requestedAt) : null;
      }
    }
    const { cap, hard } = this.caps(tokens);
    return {
      now: now.getTime(),
      hasThread: threadId !== null,
      stale: row.stale !== 0,
      threadGone: gone,
      prepareRunId: row.prepare_run_id,
      prepareRunStatus,
      prepareRunRequestedAt,
      prepareReason: row.reset_reason,
      runActive,
      unprocessed,
      queued: this.hasOutbox(agentId),
      callActive: this.deps.callActive(agentId),
      lastAndreiAt: this.lastAndreiAt(agentId),
      resetRequested: row.reset_requested_at !== null,
      resetReason: row.reset_reason,
      lastTwoFailed: failedTwice,
      limitPaused: threadId !== null && row.stale === 0 && (this.deps.limits?.paused(threadId) === true || this.loginHeld(agentId)),
      moveWaits: move !== null && !move.back,
      moveBack: move?.back ? move.reason : null,
      contextUsed: tokens?.used ?? null,
      compacted,
      background,
      cacheExpiresAt,
      lastRealTurnAt: row.last_real_turn_at ? Date.parse(row.last_real_turn_at) : null,
      lastRunCompletedAt,
      quiet: inQuietHours(now, cfg.quietHours, cfg.timezone),
      capTokens: cap,
      hardCapTokens: hard,
      capPauseMs: cfg.longContext.includes(agentId) ? cfg.capPauseMs : 0,
      idleDropTokens: cfg.idleDropTokens,
      keepWarmMs: cfg.keepWarmMs,
      keepAliveEveryMs: cfg.keepAliveEveryMs,
    };
  }

  async checkTriggers(agentId: string): Promise<ContextDecision> {
    if (this.config(agentId).sourceThreadId) return { action: "none" };
    if (this.refreshing.has(agentId) || this.checking.has(agentId)) return { action: "none" };
    this.checking.add(agentId);
    try {
      this.noteCompactions(agentId);
      const input = this.contextInput(agentId);
      const decision = decideContext(input);
      if (decision.action === "stale") {
        if (input.threadGone) this.deps.store.addEvent("thread-gone", agentId, { threadId: this.row(agentId).current_thread_id, reason: input.threadGone });
        this.dropContext(agentId, decision.reason);
      } else if (decision.action === "checkpoint") await this.sendControl(agentId, CREW_MESSAGES.checkpoint, "checkpoint", decision.reason);
      else if (decision.action === "prepare") await this.sendControl(agentId, CREW_MESSAGES.prepare, "prepare", "size cap");
      else if (decision.action === "keepalive") await this.sendControl(agentId, CREW_MESSAGES.keepalive, "keepalive", null);
      return decision;
    } finally {
      this.checking.delete(agentId);
    }
  }

  resumeStopped(agentId: string, threadId: string, text: string, provider?: string | null): Promise<SendResult> {
    return this.chain(`agent:${agentId}`, async () => {
      const row = this.row(agentId);
      if (row.current_thread_id !== threadId || row.stale !== 0 || this.gone.has(agentId)) return { ok: false, error: "context changed" };
      if (this.linkedProviderChanged(agentId, threadId, provider)) {
        this.deps.limits?.clear?.(threadId, "linked provider changed");
        return { ok: false, error: "linked provider changed" };
      }
      return this.rawSend(agentId, threadId, stampHeader(text, this.stamp()), "resume", null, { text });
    });
  }

  private sendControl(agentId: string, text: string, source: "checkpoint" | "prepare" | "keepalive", reason: string | null): Promise<boolean> {
    return this.chain(`agent:${agentId}`, async () => {
      const row = this.row(agentId);
      const threadId = row.current_thread_id;
      if (!threadId || row.stale !== 0 || row.prepare_run_id || this.refreshing.has(agentId) || this.gone.has(agentId) || this.hasOutbox(agentId)) return false;
      const result = await this.rawSend(agentId, threadId, text, source, null, { text, ...(reason ? { reason } : {}) });
      if (!result.ok || !result.runId) return false;
      if (source === "keepalive") this.deps.store.updateAgent(agentId, { last_keepalive_at: this.deps.clock().toISOString() });
      else this.deps.store.updateAgent(agentId, { prepare_run_id: result.runId, reset_reason: reason });
      this.deps.store.addEvent(source, agentId, { runId: result.runId, reason });
      return true;
    });
  }
}

export function isReadError(error: unknown): boolean {
  return error instanceof T3ReadError;
}
