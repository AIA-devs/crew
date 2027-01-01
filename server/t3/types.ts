import { t3Host } from "./host.ts";

export type RunStatus = "queued" | "starting" | "running" | "completed" | "failed" | "interrupted" | "cancelled" | "rolled_back" | string;

export type T3Run = { runId: string; threadId: string; ordinal: number; status: RunStatus; requestedAt: string; completedAt: string | null };

export type T3Message = { id: string; threadId: string; runId: string | null; role: "user" | "assistant" | string; text: string; createdAt: string; streaming: boolean; createdBy?: string | null; creationSource?: string | null; senderThreadId?: string | null };

export type T3Thread = {
  threadId: string;
  projectId: string;
  title: string;
  model: string;
  worktreePath: string | null;
  branch: string | null;
  link: string;
  createdAt: string;
  archivedAt: string | null;
  deletedAt: string | null;
  settled: "settled" | "active" | null;
  limitAutoResume: boolean;
  parentThreadId?: string | null;
  selection?: ModelSelection | null;
};

export type LaunchedThread = T3Thread & { launcherThreadId: string };

export type WorkFolder = { threadId: string; path: string; parents: string[] };

export type ProjectRoute = { root: string; name: string; instanceId: string | null; model?: string | null };

export type T3Request = { id: string; kind: string; createdAt: string; payload: unknown };

export type T3Limit = { resetAt: string | null; message: string };

export type T3TurnItem = { type: string; status: string; at: string; toolName: string | null; command: string | null; path: string | null };

export type T3Step = { type: string; status: string; at: string; text: string };

export type T3SentText = { id: string; text: string; at: string; answer?: boolean };

export type T3Answer = { id: string; text: string; at: string; marked: boolean };

export type T3Session = { instance: string; nativeId: string; lastRunOrdinal: number };

export type T3Helper = { id: string; threadId: string; runId: string | null; childThreadId: string | null; title: string; origin: string; status: string; progress: string | null; result: string | null; startedAt: string | null; completedAt: string | null };

export type T3BackgroundTask = { taskId: string; kind: string; command: string | null; description: string | null };

export type T3ContextTokens = { used: number; max: number; compactsAt?: number };

export type T3Compaction = { id: string; runId: string | null; at: string; before: number | null; after: number | null };

export type T3Sender = { senderThreadId: string; count: number; lastAt: string };

export type PromptType = "secret_request" | "approval_request" | "user_input_request" | "link_request";

export type SecretStatus = "pending" | "saved" | "declined" | "cancelled";

export type T3Prompt = { id: string; threadId: string; runId: string | null; type: PromptType; startedAt: string; requestId: string | null; payload: Record<string, unknown> };

export type T3Call = { type: string; tool: string | null; label: string | null; text: string };

export type T3Secret = { id: string; threadId: string; runId: string | null; label: string; reason: string; url: string | null; placeholder: string | null; delivery: "file" | "ref"; status: SecretStatus; startedAt: string };

export type SecretAnswer = { type: "save"; secret: string } | { type: "decline" };

const SECRET_STATUSES = new Set<string>(["pending", "saved", "declined", "cancelled"]);

export function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function webUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.host !== "" ? url.href : null;
  } catch {
    return null;
  }
}

export function toSecret(id: string, threadId: string, runId: string | null, payload: Record<string, any>): T3Secret {
  const status = String(payload.secretStatus ?? "");
  return {
    id,
    threadId,
    runId,
    label: textOrNull(payload.label) ?? "Secret",
    reason: typeof payload.reason === "string" ? payload.reason : "",
    url: webUrl(payload.url),
    placeholder: textOrNull(payload.placeholder),
    delivery: payload.delivery === "file" ? "file" : "ref",
    status: SECRET_STATUSES.has(status) ? (status as SecretStatus) : "cancelled",
    startedAt: String(payload.startedAt ?? payload.updatedAt ?? ""),
  };
}

export type StartInput = { projectRoot: string; message: string; title: string; model?: string; provider?: string; effort?: string; effortOption?: "reasoningEffort" | "effort"; worktreeBase?: string; branch?: string };

export type ModelSelection = { instanceId: string; model: string; options?: { id: string; value: unknown }[] };

export type T3Instance = {
  id: string; driver: string; name: string; home: string | null;
  enabled?: boolean;
  activeInProject?: true;
  hiddenModels?: string[];
  usageDenied?: boolean;
  customAuth?: boolean;
};

export type T3UsageSnapshot = { providers: unknown[]; sources: unknown[]; modelCapabilityProfiles?: Record<string, unknown> };

export const CLAUDE_DRIVER = "claudeAgent";
export const MODEL_NOT_SENT = "Crew could not apply the selected account or model. The message was not sent.";

export const BUILT_IN_INSTANCES: readonly T3Instance[] = [
  { id: "claudeAgent", driver: CLAUDE_DRIVER, name: "Claude", home: null },
  { id: "codex", driver: "codex", name: "Codex", home: null },
];

export function parseInstances(settings: unknown, expand: (path: string) => string, projectId?: string | null, includeDisabled = false): T3Instance[] {
  const found = new Map<string, T3Instance>(BUILT_IN_INSTANCES.map((instance) => [instance.id, instance]));
  const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const root = record(settings);
  const projects = record(root.projectSettingsOverrides);
  const overrides = projectId ? record(record(projects[projectId]).providerInstances) : {};
  const active = new Set<string>();
  if (includeDisabled && !projectId) {
    for (const project of Object.values(projects)) {
      for (const [id, override] of Object.entries(record(record(project).providerInstances))) {
        if (record(override).enabled === true) active.add(id);
      }
    }
  }
  const instances = record(root.providerInstances);
  const ids = new Set([...found.keys(), ...Object.keys(instances)]);
  const optIn = new Set(["cursor", "githubCopilot", "fx", "kiro", "muse", "pi", "opencode", "antigravity"]);
  for (const id of ids) {
    const item = record(instances[id]);
    const builtin = found.get(id);
    const driver = typeof item.driver === "string" && item.driver || builtin?.driver;
    if (!id || !driver) continue;
    const config = record(item.config);
    const override = record(overrides[id]).enabled;
    const global = item.enabled !== false && config.enabled !== false
      && (item.enabled === true || config.enabled === true || !optIn.has(driver));
    const enabled = driver !== "grok" && (typeof override === "boolean" ? override : global);
    if (!enabled && !includeDisabled) {
      found.delete(id);
      continue;
    }
    const home = typeof config.homePath === "string" && config.homePath.trim() ? expand(config.homePath.trim()) : null;
    const hidden = record(record(root.providerModelPreferences)[id]).hiddenModels;
    const environment = Array.isArray(item.environment) ? item.environment : Object.keys(record(item.environment));
    found.set(id, {
      id, driver, name: typeof item.displayName === "string" && item.displayName.trim() ? item.displayName.trim() : builtin?.name ?? id, home,
      ...(!enabled ? { enabled: false } : {}),
      ...(!enabled && active.has(id) && driver !== "grok" ? { activeInProject: true as const } : {}),
      ...(Array.isArray(hidden) ? { hiddenModels: hidden.filter((model): model is string => typeof model === "string") } : {}),
      ...(item.usageAccess === "denied" ? { usageDenied: true } : {}),
      ...(environment.length || config.apiKey || config.authMethod || config.baseUrl ? { customAuth: true } : {}),
    });
  }
  return [...found.values()];
}

export function selectionOf(value: unknown): ModelSelection | null {
  if (value === null || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.instanceId !== "string" || !raw.instanceId || typeof raw.model !== "string") return null;
  const options = Array.isArray(raw.options) ? raw.options.filter((option): option is { id: string; value: unknown } => option !== null && typeof option === "object" && typeof (option as { id?: unknown }).id === "string") : undefined;
  return { instanceId: raw.instanceId, model: raw.model, ...(options ? { options } : {}) };
}

export type T3Image = { path: string; name: string; mime: string; size: number };

export type SendOptions = { modelSelection?: ModelSelection; images?: T3Image[]; steer?: boolean };

export type SteerOutcome = { runId: string | null; into: string | null; messageId: string };

export type SendOutcome = { runId: string; delivery: string; messageId?: string; attached?: number; attachError?: string };

export type StartResult = { threadId: string; runId: string; link: string; selectionError?: string };

export function wantedSelection(input: StartInput): ModelSelection | null {
  if (!input.model || (!input.effort && !input.effortOption)) return null;
  const options = input.effort ? [{ id: input.effortOption ?? "effort", value: input.effort }] : [];
  return { instanceId: input.provider || "claudeAgent", model: input.model, options };
}

export function sameSelection(a: ModelSelection | null, b: ModelSelection | null): boolean {
  if (!a || !b || a.instanceId !== b.instanceId || a.model !== b.model) return false;
  const norm = (s: ModelSelection) => JSON.stringify([...(s.options ?? [])].map((o) => [o.id, o.value]).sort());
  return norm(a) === norm(b);
}

export type T3Continuation = { state: "started"; runId: string } | { state: "due"; soon: boolean } | { state: "refused" };

export type T3Origin = { messageId: string | null; continues: string | null };

export type SteerFate = "read" | "unread" | "own";

export type T3Health = { dbOk: boolean; dbError: string | null; cliOk: boolean; cliError: string | null; cliErrorAt: string | null };

export interface T3 {
  thread(threadId: string): T3Thread | null;
  runs(threadId: string, afterOrdinal?: number): T3Run[];
  latestRun(threadId: string): T3Run | null;
  ranOn?(threadId: string, runId?: string): string | null;
  ranInstances?(threadId: string): string[];
  sessions?(threadId: string): T3Session[];
  userInputs?(threadId: string, runId?: string): T3Message[];
  runSteps?(runId: string): T3Step[];
  sentToUser?(runId: string): T3SentText[];
  messages(threadId: string, opts?: { runId?: string; afterCreatedAt?: string; limit?: number }): T3Message[];
  finalAssistantText(runId: string): string | null;
  finalAnswers(runId: string): T3Answer[];
  finishesAnswers(): boolean;
  contextTokens(threadId: string): T3ContextTokens | null;
  firstContextTokens(threadId: string): number | null;
  compactions?(threadId: string): T3Compaction[];
  cacheExpiresAt(threadId: string): string | null;
  lastActivity(threadId: string): { at: string; text: string } | null;
  pendingRequests(threadId: string): T3Request[];
  waitingPrompts(): T3Prompt[];
  askedCall(promptId: string): T3Call | null;
  secretRequest(threadId: string, id: string): T3Secret | null;
  answerSecret?(threadId: string, id: string, answer: SecretAnswer): Promise<void>;
  warmSecretAnswer?(): void;
  backgroundTasks(threadId: string): number;
  helpers?(threadId: string): T3Helper[];
  backgroundTaskList?(threadId: string): T3BackgroundTask[];
  threadSenders?(threadId: string, since: string): T3Sender[];
  projectIdForRoot(root: string): string | null;
  projectRoutes?(): ProjectRoute[];
  projectRootForThread?(threadId: string): string | null;
  addProject?(root: string, title: string): Promise<{ projectId: string | null }>;
  interruptReason(runId: string): string | null;
  usageLimit(runId: string): T3Limit | null;
  didNothing(runId: string): boolean;
  loginFailure?(runId: string): boolean;
  runUserMessage(runId: string): { text: string; createdBy: string | null } | null;
  runActivity(runId: string): { at: string; text: string } | null;
  latestTurnItem(runId: string): T3TurnItem | null;
  findThread(query: { projectRoot: string; title: string; since: string }): T3Thread | null;
  instances?(projectId?: string | null, includeDisabled?: boolean): T3Instance[] | null;
  cachedProviderUsage?(): Promise<T3UsageSnapshot>;
  cachedProviderModels?(): Promise<T3UsageSnapshot>;
  setSelection?(threadId: string, selection: ModelSelection): Promise<void>;
  launchedThreads(query: { projectRoot: string; since: string }): LaunchedThread[];
  workFolders?(): WorkFolder[];
  link(threadId: string): string;
  startThread(input: StartInput): Promise<StartResult>;
  forkThread?(sourceThreadId: string, title: string): Promise<string>;
  send(threadId: string, message: string, opts?: SendOptions): Promise<SendOutcome>;
  restart?(threadId: string, targetRunId: string, message: string): Promise<{ runId: string }>;
  steer?(threadId: string, message: string): Promise<SteerOutcome>;
  continuation?(run: T3Run): T3Continuation | null;
  origin?(runId: string): T3Origin | null;
  steerFate?(threadId: string, messageId: string): SteerFate | null;
  readAt(threadId: string, messageId: string): string | null;
  heldRuns?(threadId: string): T3Run[];
  releaseHeld?(threadId: string): Promise<void>;
  stop?(threadId: string, reason: string): Promise<void>;
  settle(threadId: string, expectedLatestRunId: string): Promise<void>;
  archive?(threadId: string): Promise<void>;
  prewarmSend?(threadId: string): void;
  dropWarmSend?(threadId?: string): void;
  health(): T3Health;
  channelError?(): string | null;
  close(): void | Promise<void>;
}

export class T3ReadError extends Error {}

export const COMPACT_TEXT = "/compact";

export const SEND_TO_USER = /(?:^|_)send_to_user$/;

export const HARNESS_TAG = /^<(system-reminder|task-notification|local-command-[a-z-]+|command-(name|message|args)|bash-(input|stdout|stderr))>/i;

export const IDLE_ITEMS: ReadonlySet<string> = new Set(["notification", "system_notice", "checkpoint", "user_message", "handoff"]);

export const STEP_TYPES: ReadonlySet<string> = new Set(["assistant_message", "command_execution", "file_change", "dynamic_tool", "subagent", "web_search"]);

export function threadGone(thread: T3Thread | null): "thread missing" | "thread archived" | "thread deleted" | null {
  if (!thread) return "thread missing";
  if (thread.deletedAt) return "thread deleted";
  if (thread.archivedAt) return "thread archived";
  return null;
}

export function groupSenders(rows: { sender: unknown; at: unknown }[], threadId: string, since: string): T3Sender[] {
  const groups = new Map<string, T3Sender>();
  for (const row of rows) {
    const sender = textOrNull(row.sender);
    const at = String(row.at ?? "");
    if (!sender || sender === threadId || at < since) continue;
    const group = groups.get(sender);
    if (!group) groups.set(sender, { senderThreadId: sender, count: 1, lastAt: at });
    else {
      group.count += 1;
      if (at > group.lastAt) group.lastAt = at;
    }
  }
  return [...groups.values()].sort((a, b) => (a.senderThreadId < b.senderThreadId ? -1 : a.senderThreadId > b.senderThreadId ? 1 : 0));
}

export function helperOrder(a: { startedAt: string | null; ordinal: number }, b: { startedAt: string | null; ordinal: number }): number {
  const left = a.startedAt ?? "";
  const right = b.startedAt ?? "";
  if (left !== right) return left < right ? -1 : 1;
  return a.ordinal - b.ordinal;
}

export const TERMINAL_STATUSES = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);

const PROMPT_ITEMS: ReadonlySet<string> = new Set(["secret_request", "approval_request", "user_input_request", "link_request"]);
const OPEN_ITEMS: ReadonlySet<string> = new Set(["pending", "running", "waiting"]);
const STEERABLE_STATUSES: ReadonlySet<string> = new Set(["preparing", "starting", "running"]);
const ACTIVE_STATUSES: ReadonlySet<string> = new Set(["preparing", "starting", "running", "waiting"]);

export function openItem(status: string): boolean {
  return OPEN_ITEMS.has(status);
}

export function waitsOnPrompt(item: { type: string; status: string } | null): boolean {
  return item !== null && PROMPT_ITEMS.has(item.type) && OPEN_ITEMS.has(item.status);
}

export function isTerminal(status: RunStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

export function emptyRun(t3: Pick<T3, "didNothing">, run: T3Run): boolean {
  return run.status === "completed" && t3.didNothing(run.runId);
}

export function turnActive(t3: Pick<T3, "runs">, threadId: string): boolean {
  return t3.runs(threadId).some((run) => ACTIVE_STATUSES.has(run.status));
}

export function currentRun(t3: Pick<T3, "latestRun" | "runs">, threadId: string): T3Run | null {
  const latest = t3.latestRun(threadId);
  if (latest?.status !== "queued" && latest?.status !== "cancelled") return latest;
  return t3.runs(threadId).findLast((run) => ACTIVE_STATUSES.has(run.status)) ?? latest;
}

export type SteerPlan = { steer: boolean; running: boolean; blocked?: string; unread?: boolean };

export function steerPlan(t3: Pick<T3, "latestRun" | "runs" | "pendingRequests" | "latestTurnItem">, threadId: string): SteerPlan {
  try {
    const run = currentRun(t3, threadId);
    if (!run || isTerminal(run.status)) return { steer: true, running: false };
    if (!STEERABLE_STATUSES.has(run.status)) return { steer: false, running: true };
    const request = t3.pendingRequests(threadId)[0];
    if (request) return { steer: false, running: true, blocked: `a T3 ${request.kind} request` };
    const item = t3.latestTurnItem(run.runId);
    if (item && waitsOnPrompt(item)) return { steer: false, running: true, blocked: `a T3 prompt (${item.type})` };
    return { steer: true, running: true };
  } catch {
    return { steer: false, running: false, unread: true };
  }
}

export function threadLink(environmentId: string, threadId: string): string {
  return `${t3Host().origins[0]}/threads/${environmentId}/${encodeURIComponent(threadId)}`;
}
