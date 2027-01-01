import { randomUUID } from "node:crypto";
import type { LaunchedThread, ModelSelection, T3Instance, PromptType, SecretAnswer, SecretStatus, SendOptions, SendOutcome, StartInput, StartResult, SteerFate, SteerOutcome, T3, T3Answer, T3BackgroundTask, T3Call, T3Compaction, T3ContextTokens, T3Continuation, T3Health, T3Helper, T3Image, T3Limit, T3Message, T3Origin, T3Prompt, T3Request, T3Run, T3Secret, T3Sender, T3SentText, T3Session, T3Step, T3Thread, T3TurnItem, WorkFolder } from "./types.ts";
import { BUILT_IN_INSTANCES, groupSenders, helperOrder, IDLE_ITEMS, isTerminal, openItem, SEND_TO_USER, STEP_TYPES, T3ReadError, threadLink, toSecret, wantedSelection } from "./types.ts";

type FakeThread = T3Thread & { projectRoot: string; launchedBy: string | null; parentThreadId: string | null; rootThreadId: string | null };
type FakeRun = T3Run & { interruptReason: string | null; limit?: T3Limit | null; login?: boolean; steerInto?: string; instance?: string | null; messageId?: string; held?: boolean; continues?: string; cut?: "due" | "refused" };
type FakeRequest = T3Request & { threadId: string; status: "pending" | "resolved" };
type FakeItem = { threadId: string; runId: string | null; kind: string; text: string; at: string; status?: string; promptId?: string; toolName?: string | null; command?: string | null; path?: string | null };
type FakePrompt = T3Prompt & { waiting: boolean; call: T3Call | null };
type FakeHelper = T3Helper & { ordinal: number };
type FakeTask = T3BackgroundTask & { threadId: string };
export type HelperInput = { title: string; origin?: string; status?: string; progress?: string | null; result?: string | null; child?: boolean; startedAt?: string };
export type HelperFields = Partial<Pick<T3Helper, "title" | "status" | "progress" | "result">>;

const NOT_RUNNING = "T3 is not running";

const BACKGROUND_REFUSAL = "thread.model-selection.set: The current session is still running background agents or commands, and this change would end them. Wait for them to finish, or press Stop, then try again.";

const HELPER_RUN_END: Record<string, string> = { completed: "completed", failed: "failed", cancelled: "cancelled", interrupted: "interrupted", stopped: "interrupted" };
export type FakeSecretAnswer = { threadId: string; id: string; type: "save" | "decline"; secret?: string };

export type FakeCall = { kind: "start"; input: StartInput } | { kind: "send"; threadId: string; message: string };

export class FakeT3 implements T3 {
  readonly threads = new Map<string, FakeThread>();
  readonly runList = new Map<string, FakeRun[]>();
  readonly messageList = new Map<string, T3Message[]>();
  readonly finals = new Set<string>();
  answersFinish = false;
  down = false;
  steersUnread = false;
  readonly releases: string[] = [];
  failNextRelease: string | null = null;
  private readonly unreadSteers = new Map<string, boolean>();
  private readonly readTimes = new Map<string, string>();
  readonly items: FakeItem[] = [];
  readonly requests: FakeRequest[] = [];
  readonly prompts: FakePrompt[] = [];
  readonly secretAnswers: FakeSecretAnswer[] = [];
  failNextSecretAnswer: string | null = null;
  secretWarmups = 0;
  secretAnswerGate: Promise<void> | null = null;
  readonly tokens = new Map<string, T3ContextTokens>();
  readonly firstTokens = new Map<string, number>();
  readonly compactionList = new Map<string, T3Compaction[]>();
  readonly cacheExpiry = new Map<string, string | null>();
  cacheTtlMs = 3_600_000;
  readonly calls: FakeCall[] = [];
  readonly settles: { threadId: string; runId: string; error: string | null }[] = [];
  readonly environmentId = "fake-env";
  autoReply: ((threadId: string, userText: string) => string | null) | null = null;
  autoReplyDelayMs = 1000;
  readonly warm = new Set<string>();
  dbError: string | null = null;
  cliError: string | null = null;
  failNextStart: string | null = null;
  failNextSend: string | null = null;
  failAfterStart: string | null = null;
  startGate: Promise<void> | null = null;
  failAfterSend: string | null = null;
  projects = new Map<string, string>();
  readonly projectTitles = new Map<string, string>();
  failNextAddProject: string | null = null;
  instanceList: T3Instance[] | null = [...BUILT_IN_INSTANCES];
  cachedProviderModels?: T3["cachedProviderModels"];
  readonly selectionSets: { threadId: string; selection: ModelSelection }[] = [];
  failNextSelection: string | null = null;
  now: () => Date;
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(opts: { now?: () => Date } = {}) {
    this.now = opts.now ?? (() => new Date());
  }

  private iso(): string {
    return this.now().toISOString();
  }

  private readCheck(): void {
    if (this.dbError) throw new T3ReadError(`T3 database: ${this.dbError}`);
  }

  link(threadId: string): string {
    return threadLink(this.environmentId, threadId);
  }

  private threadView(thread: FakeThread): T3Thread {
    const { projectRoot: _root, launchedBy: _launcher, rootThreadId: _rootThread, ...view } = thread;
    return { ...view };
  }

  thread(threadId: string): T3Thread | null {
    this.readCheck();
    const thread = this.threads.get(threadId);
    return thread ? this.threadView(thread) : null;
  }

  findThread(query: { projectRoot: string; title: string; since: string }): T3Thread | null {
    this.readCheck();
    const found = [...this.threads.values()]
      .filter((t) => t.projectRoot === query.projectRoot && t.title === query.title && t.createdAt >= query.since && !t.deletedAt)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
    return found ? this.threadView(found) : null;
  }

  launchedThreads(query: { projectRoot: string; since: string }): LaunchedThread[] {
    this.readCheck();
    return [...this.threads.values()]
      .filter((t) => t.projectRoot === query.projectRoot && t.createdAt >= query.since && !t.archivedAt && !t.deletedAt && !t.parentThreadId && t.launchedBy)
      .sort((a, b) => (a.createdAt === b.createdAt ? (a.threadId < b.threadId ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1))
      .map((t) => ({ ...this.threadView(t), launcherThreadId: t.launchedBy! }));
  }

  workFolders(): WorkFolder[] {
    this.readCheck();
    return [...this.threads.values()].map((t) => ({ threadId: t.threadId, path: t.worktreePath ?? t.projectRoot, parents: t.rootThreadId ? [t.rootThreadId, ...(t.parentThreadId ? [t.parentThreadId] : [])] : [] }));
  }

  runs(threadId: string, afterOrdinal = 0): T3Run[] {
    this.readCheck();
    return (this.runList.get(threadId) ?? []).filter((run) => run.ordinal > afterOrdinal).map((run) => this.runView(run));
  }

  private runView(run: FakeRun): T3Run {
    const { interruptReason: _reason, limit: _limit, login: _login, steerInto: _steerInto, instance: _instance, messageId: _messageId, held: _held, continues: _continues, cut: _cut, ...view } = run;
    return { ...view };
  }

  ranOn(threadId: string, runId?: string): string | null {
    this.readCheck();
    const runs = (this.runList.get(threadId) ?? []).filter((run) => (runId === undefined || run.runId === runId) && run.status !== "queued" && !(run.status === "cancelled" && run.steerInto) && run.instance);
    return runs[runs.length - 1]?.instance ?? null;
  }

  ranInstances(threadId: string): string[] {
    this.readCheck();
    const runs = (this.runList.get(threadId) ?? []).filter((run) => run.status !== "queued" && !(run.status === "cancelled" && run.steerInto) && run.instance);
    return [...new Set(runs.map((run) => run.instance!).reverse())].reverse();
  }

  readonly sessionList = new Map<string, T3Session[]>();

  sessions(threadId: string): T3Session[] {
    this.readCheck();
    return (this.sessionList.get(threadId) ?? []).map((session) => ({ ...session }));
  }

  userInputs(threadId: string, runId?: string): T3Message[] {
    return this.messages(threadId)
      .filter((m) => m.role === "user" && (!runId || m.runId === runId))
      .map((m) => ({ ...m, creationSource: m.creationSource ?? (m.createdBy === "agent" ? "mcp" : "server"), senderThreadId: this.senderOf.get(m.id) ?? null }));
  }

  runSteps(runId: string): T3Step[] {
    this.readCheck();
    return this.items
      .filter((item) => item.runId === runId)
      .map((item) => ({ type: item.kind === "assistant" ? "assistant_message" : item.kind, status: item.status ?? "completed", at: item.at, text: item.text || item.command || item.path || item.toolName || "" }))
      .filter((step) => STEP_TYPES.has(step.type));
  }

  sentToUser(runId: string): T3SentText[] {
    this.readCheck();
    return this.items.filter((item) => item.runId === runId && item.status !== "running" && SEND_TO_USER.test(item.toolName ?? "")).map((item) => ({ id: item.promptId!, text: item.text, at: item.at }));
  }

  sendToUser(threadId: string, text: string): void {
    this.items.push({ threadId, runId: this.activeRun(threadId)?.runId ?? null, kind: "dynamic_tool", text, at: this.iso(), status: "completed", toolName: "mcp__t3-code__send_to_user", promptId: `turn-item:fake:tool:${randomUUID()}` });
  }

  latestRun(threadId: string): T3Run | null {
    this.readCheck();
    const runs = (this.runList.get(threadId) ?? []).filter((run) => !((run.status === "cancelled" || run.status === "queued") && run.steerInto));
    const last = runs[runs.length - 1];
    return last ? this.runView(last) : null;
  }

  messages(threadId: string, opts: { runId?: string; afterCreatedAt?: string; limit?: number } = {}): T3Message[] {
    this.readCheck();
    let list = (this.messageList.get(threadId) ?? []).filter((m) => !isThinking(m) && (!opts.runId || m.runId === opts.runId) && (!opts.afterCreatedAt || m.createdAt > opts.afterCreatedAt));
    if (opts.limit !== undefined) list = list.slice(-opts.limit);
    return list.map((m) => ({ ...m }));
  }

  finalAssistantText(runId: string): string | null {
    this.readCheck();
    for (const list of this.messageList.values()) {
      const found = list.filter((m) => m.runId === runId && m.role === "assistant" && !isThinking(m));
      if (found.length > 0) return found[found.length - 1]!.text;
    }
    return null;
  }

  finishesAnswers(): boolean {
    return this.answersFinish;
  }

  finalAnswers(runId: string): T3Answer[] {
    this.readCheck();
    const found = [...this.messageList.values()].flat().filter((m) => m.runId === runId && m.role === "assistant" && !isThinking(m));
    return found.filter((m, index) => index === found.length - 1 || this.finals.has(m.id)).map((m) => ({ id: m.id, text: m.text, at: m.createdAt, marked: this.finals.has(m.id) }));
  }

  runUserMessage(runId: string): { text: string; createdBy: string | null } | null {
    this.readCheck();
    for (const list of this.messageList.values()) {
      const found = list.find((m) => m.runId === runId && m.role === "user");
      if (found) return { text: found.text, createdBy: found.createdBy ?? "user" };
    }
    return null;
  }

  runActivity(runId: string): { at: string; text: string } | null {
    this.readCheck();
    const found = this.items.filter((item) => item.runId === runId && item.text.trim());
    const last = found[found.length - 1];
    return last ? { at: last.at, text: last.text } : null;
  }

  latestTurnItem(runId: string): T3TurnItem | null {
    this.readCheck();
    const last = this.items.filter((item) => item.runId === runId).at(-1);
    if (!last) return null;
    const type = last.kind === "assistant" ? "assistant_message" : last.kind;
    return { type, status: last.status ?? "completed", at: last.at, toolName: last.toolName ?? null, command: last.command ?? null, path: last.path ?? null };
  }

  contextTokens(threadId: string): T3ContextTokens | null {
    this.readCheck();
    const value = this.tokens.get(threadId);
    return value ? { ...value } : null;
  }

  firstContextTokens(threadId: string): number | null {
    this.readCheck();
    return this.firstTokens.get(threadId) ?? null;
  }

  compactions(threadId: string): T3Compaction[] {
    this.readCheck();
    return (this.compactionList.get(threadId) ?? []).map((item) => ({ ...item }));
  }

  cacheExpiresAt(threadId: string): string | null {
    this.readCheck();
    if (this.cacheExpiry.has(threadId)) return this.cacheExpiry.get(threadId) ?? null;
    const runs = this.runList.get(threadId) ?? [];
    const last = runs[runs.length - 1];
    if (!last) return null;
    return new Date(Date.parse(last.completedAt ?? last.requestedAt) + this.cacheTtlMs).toISOString();
  }

  setCacheExpiry(threadId: string, iso: string | null): void {
    this.cacheExpiry.set(threadId, iso);
  }

  lastActivity(threadId: string): { at: string; text: string } | null {
    this.readCheck();
    const list = (this.messageList.get(threadId) ?? []).filter((m) => m.role === "assistant");
    const last = list[list.length - 1];
    return last ? { at: last.createdAt, text: last.text } : null;
  }

  readonly background = new Map<string, number>();
  readonly helperItems: FakeHelper[] = [];
  readonly taskList: FakeTask[] = [];
  readonly senderOf = new Map<string, string>();

  backgroundTasks(threadId: string): number {
    this.readCheck();
    const helpers = this.helperItems.filter((item) => item.threadId === threadId && openItem(this.helperStatus(item))).length;
    const tasks = this.taskList.filter((task) => task.threadId === threadId).length;
    return (this.background.get(threadId) ?? 0) + helpers + tasks;
  }

  helpers(threadId: string): T3Helper[] {
    this.readCheck();
    return this.helperItems
      .filter((item) => item.threadId === threadId)
      .sort(helperOrder)
      .map(({ ordinal: _ordinal, ...item }) => ({ ...item, status: this.helperStatus(item) }));
  }

  backgroundTaskList(threadId: string): T3BackgroundTask[] {
    this.readCheck();
    return this.taskList.filter((task) => task.threadId === threadId && task.kind !== "subagent").map(({ threadId: _thread, ...task }) => ({ ...task }));
  }

  threadSenders(threadId: string, since: string): T3Sender[] {
    this.readCheck();
    const rows = (this.messageList.get(threadId) ?? [])
      .filter((m) => m.role === "user")
      .slice(-200)
      .map((m) => ({ sender: this.senderOf.get(m.id) ?? null, at: m.createdAt }));
    return groupSenders(rows, threadId, since);
  }

  private helperStatus(item: T3Helper): string {
    const run = item.runId ? (this.runList.get(item.threadId) ?? []).find((r) => r.runId === item.runId) : null;
    return run?.status === "rolled_back" ? "stopped" : item.status;
  }

  addHelper(parentThreadId: string, input: HelperInput): { id: string; childThreadId: string | null } {
    const parent = this.threads.get(parentThreadId);
    if (!parent) throw new Error(`fake T3: no thread ${parentThreadId}`);
    const origin = input.origin ?? "provider_native";
    const status = input.status ?? "running";
    const delegated = origin === "app_owned";
    const childThreadId = input.child === false ? null : delegated ? `thread:delegated-task:fake-${randomUUID()}` : `thread:subagent:${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const run = this.activeRun(parentThreadId) ?? (this.runList.get(parentThreadId) ?? []).at(-1) ?? null;
    const id = `turn-item:fake:subagent:${randomUUID()}`;
    this.helperItems.push({
      id,
      threadId: parentThreadId,
      runId: run?.runId ?? null,
      childThreadId,
      title: input.title,
      origin,
      status,
      progress: input.progress ?? null,
      result: input.result ?? null,
      startedAt: input.startedAt ?? this.iso(),
      completedAt: openItem(status) ? null : this.iso(),
      ordinal: this.helperItems.length + 1,
    });
    if (childThreadId) this.startChild(parent, childThreadId, input.title, delegated, status);
    return { id, childThreadId };
  }

  private startChild(parent: FakeThread, childThreadId: string, title: string, delegated: boolean, status: string): void {
    this.createThread({ title, projectRoot: parent.projectRoot, threadId: childThreadId, parentThreadId: parent.threadId, rootThreadId: parent.rootThreadId ?? parent.threadId });
    if (!delegated) {
      const id = randomUUID();
      this.messageList.get(childThreadId)!.push({ id, threadId: childThreadId, runId: null, role: "user", text: title, createdAt: this.iso(), streaming: false, createdBy: "agent" });
      this.senderOf.set(id, parent.threadId);
      return;
    }
    this.inject(childThreadId, title, "agent", parent.threadId);
    const run = this.activeRun(childThreadId);
    if (run && !openItem(status)) this.finishRun(run, null, HELPER_RUN_END[status] ?? "completed");
  }

  setHelper(id: string, fields: HelperFields): void {
    const helper = this.helperItems.find((item) => item.id === id);
    if (!helper) throw new Error(`fake T3: no helper ${id}`);
    for (const [key, value] of Object.entries(fields)) if (value !== undefined) Object.assign(helper, { [key]: value });
    if (fields.status === undefined) return;
    const open = openItem(fields.status);
    helper.completedAt = open ? null : (helper.completedAt ?? this.iso());
    const run = helper.childThreadId ? this.activeRun(helper.childThreadId) : null;
    if (run && !open) this.finishRun(run, helper.result, HELPER_RUN_END[fields.status] ?? "completed");
  }

  addBackgroundTask(threadId: string, input: { kind?: string; command?: string | null; description?: string | null } = {}): string {
    const taskId = `b${randomUUID().replace(/-/g, "").slice(0, 8)}`;
    this.taskList.push({ threadId, taskId, kind: input.kind ?? "command", command: input.command ?? null, description: input.description ?? null });
    return taskId;
  }

  endBackgroundTask(threadId: string, taskId: string): void {
    const at = this.taskList.findIndex((task) => task.threadId === threadId && task.taskId === taskId);
    if (at >= 0) this.taskList.splice(at, 1);
  }

  backgroundEnds(threadId: string, taskId: string, end: { empty?: boolean; notice?: boolean } = {}): string {
    const task = this.taskList.find((item) => item.threadId === threadId && item.taskId === taskId);
    if (!task) throw new Error(`fake T3: no background task ${taskId} on ${threadId}`);
    if (this.activeRun(threadId)) throw new Error(`fake T3: a turn is running on ${threadId}`);
    this.endBackgroundTask(threadId, taskId);
    const text = task.kind === "subagent" ? "Agent terminated early due to an API error: You've hit your 5-hour limit" : `Background command "${task.description ?? task.command ?? taskId}" completed (exit code 0)`;
    const runId = this.enqueueRun(threadId, text, "agent");
    this.messageList.get(threadId)!.at(-1)!.creationSource = "provider";
    const idle = (kind: string) => this.items.push({ threadId, runId, kind, text: "", at: this.iso() });
    idle("notification");
    if (!end.empty) return runId;
    if (end.notice) idle("system_notice");
    idle("checkpoint");
    this.finishRun(this.activeRun(threadId)!, null, "completed");
    return runId;
  }

  pendingRequests(threadId: string): T3Request[] {
    this.readCheck();
    return this.requests.filter((r) => r.threadId === threadId && r.status === "pending").map((r) => ({ id: r.id, kind: r.kind, createdAt: r.createdAt, payload: r.payload }));
  }

  waitingPrompts(): T3Prompt[] {
    this.readCheck();
    return this.prompts.filter((p) => p.waiting).map(({ waiting: _waiting, call: _call, ...prompt }) => ({ ...prompt, payload: { ...prompt.payload } }));
  }

  askedCall(promptId: string): T3Call | null {
    this.readCheck();
    return this.prompts.find((p) => p.id === promptId)?.call ?? null;
  }

  secretRequest(threadId: string, id: string): T3Secret | null {
    this.readCheck();
    const prompt = this.prompts.find((p) => p.id === id && p.threadId === threadId && p.type === "secret_request");
    return prompt ? toSecret(prompt.id, prompt.threadId, prompt.runId, { ...prompt.payload, startedAt: prompt.startedAt }) : null;
  }

  warmSecretAnswer(): void {
    this.secretWarmups += 1;
  }

  async answerSecret(threadId: string, id: string, answer: SecretAnswer): Promise<void> {
    if (this.secretAnswerGate) await this.secretAnswerGate;
    if (this.failNextSecretAnswer) {
      const message = this.failNextSecretAnswer;
      this.failNextSecretAnswer = null;
      throw new Error(message);
    }
    const prompt = this.prompts.find((p) => p.id === id && p.threadId === threadId && p.type === "secret_request");
    if (!prompt) throw new Error("secrets.answerRequest: This secret request no longer exists.");
    if (prompt.payload.secretStatus !== "pending") throw new Error("secrets.answerRequest: This secret request was already answered.");
    const run = (this.runList.get(threadId) ?? []).find((r) => r.runId === prompt.runId);
    if (!run || isTerminal(run.status)) throw new Error("secrets.answerRequest: The agent that asked has stopped, so this secret can't be used.");
    this.secretAnswers.push(answer.type === "save" ? { threadId, id, type: "save", secret: answer.secret } : { threadId, id, type: "decline" });
    prompt.payload.secretStatus = answer.type === "save" ? "saved" : "declined";
    prompt.waiting = false;
    this.settleItem(id);
  }

  projectIdForRoot(root: string): string | null {
    this.readCheck();
    return this.projects.get(root) ?? null;
  }

  projectRootForThread(threadId: string): string | null {
    this.readCheck();
    return this.threads.get(threadId)?.projectRoot ?? null;
  }

  async addProject(root: string, title: string): Promise<{ projectId: string | null }> {
    if (this.failNextAddProject) {
      const error = this.failNextAddProject;
      this.failNextAddProject = null;
      throw new Error(error);
    }
    if (this.projects.has(root)) throw new Error(`An active project already exists for '${root}'`);
    const projectId = `fake-project:${randomUUID()}`;
    this.projects.set(root, projectId);
    this.projectTitles.set(projectId, title);
    return { projectId };
  }

  usageLimit(runId: string): T3Limit | null {
    this.readCheck();
    for (const runs of this.runList.values()) {
      const run = runs.find((r) => r.runId === runId);
      if (run) return run.limit ? { ...run.limit } : null;
    }
    return null;
  }

  didNothing(runId: string): boolean {
    this.readCheck();
    if (this.items.some((item) => item.runId === runId && !IDLE_ITEMS.has(item.kind))) return false;
    return ![...this.messageList.values()].some((list) => list.some((message) => message.runId === runId && message.role === "assistant"));
  }

  loginFailure(runId: string): boolean {
    this.readCheck();
    return [...this.runList.values()].some((runs) => runs.some((run) => run.runId === runId && run.login === true));
  }

  interruptReason(runId: string): string | null {
    this.readCheck();
    for (const runs of this.runList.values()) {
      const run = runs.find((r) => r.runId === runId);
      if (run) return run.interruptReason;
    }
    return null;
  }

  async startThread(input: StartInput): Promise<StartResult> {
    this.calls.push({ kind: "start", input: { ...input } });
    if (this.startGate) await this.startGate;
    if (this.failNextStart || this.cliError) {
      const message = this.failNextStart ?? this.cliError!;
      this.failNextStart = null;
      throw new Error(message);
    }
    const threadId = this.createThread({ title: input.title, projectRoot: input.projectRoot, model: input.model, branch: input.branch ?? null, worktreePath: input.worktreeBase ? `/fake/worktrees/${input.branch ?? threadIdTail()}` : null });
    if (input.model) this.threads.get(threadId)!.selection = wantedSelection(input) ?? { instanceId: input.provider || "claudeAgent", model: input.model, options: [] };
    const runId = this.enqueueRun(threadId, input.message);
    if (this.failAfterStart) {
      const message = this.failAfterStart;
      this.failAfterStart = null;
      throw new Error(message);
    }
    return { threadId, runId, link: this.link(threadId) };
  }

  instances(_projectId?: string | null, includeDisabled = false): T3Instance[] | null {
    return this.instanceList ? this.instanceList.filter((item) => includeDisabled || item.enabled !== false).map((instance) => ({ ...instance })) : null;
  }

  async setSelection(threadId: string, selection: ModelSelection): Promise<void> {
    if (this.failNextSelection) {
      const message = this.failNextSelection;
      this.failNextSelection = null;
      throw new Error(message);
    }
    const thread = this.threads.get(threadId);
    if (!thread || thread.deletedAt) throw new Error("T3 thread not found");
    if (this.activeRun(threadId) && selection.instanceId !== thread.selection?.instanceId) throw new Error(`Thread ${threadId} has an active turn. Wait for it to finish, then retry the provider selection change.`);
    if (this.backgroundTasks(threadId) > 0 && selection.instanceId !== thread.selection?.instanceId) throw new Error(BACKGROUND_REFUSAL);
    this.selectionSets.push({ threadId, selection: { ...selection } });
    thread.selection = { ...selection };
    thread.model = selection.model;
  }

  async forkThread(sourceThreadId: string, title: string): Promise<string> {
    const source = this.threads.get(sourceThreadId);
    if (!source || source.deletedAt) throw new Error("T3 thread not found");
    const threadId = this.createThread({ ...source, title, threadId: randomUUID(), parentThreadId: sourceThreadId, launchedBy: null });
    const stableRuns = this.runs(sourceThreadId).filter((run) => isTerminal(run.status));
    const stableIds = new Set(stableRuns.map((run) => run.runId));
    this.messageList.set(threadId, this.messages(sourceThreadId)
      .filter((message) => !message.streaming && (message.runId === null || stableIds.has(message.runId)))
      .map((message) => ({ ...message, id: randomUUID(), threadId, runId: null })));
    return threadId;
  }

  async restart(threadId: string, targetRunId: string, message: string): Promise<{ runId: string }> {
    if (this.failNextSend) {
      const error = this.failNextSend;
      this.failNextSend = null;
      throw new Error(error);
    }
    this.calls.push({ kind: "send", threadId, message });
    const run = this.activeRun(threadId);
    if (run && run.runId === targetRunId) this.finishRun(run, null, "interrupted", null);
    return { runId: this.enqueueRun(threadId, message) };
  }

  readonly steered: { threadId: string; message: string; into: string | null }[] = [];

  steerPlaceholder = false;

  async steer(threadId: string, message: string): Promise<SteerOutcome> {
    if (this.failNextSend || this.down) {
      const error = this.failNextSend ?? NOT_RUNNING;
      this.failNextSend = null;
      throw new Error(error);
    }
    const active = this.activeRun(threadId);
    this.calls.push({ kind: "send", threadId, message });
    this.steered.push({ threadId, message, into: active?.runId ?? null });
    if (!active) {
      const runId = this.enqueueRun(threadId, message);
      return { runId, into: null, messageId: this.messageList.get(threadId)!.at(-1)!.id };
    }
    if (!this.steerPlaceholder) return { runId: null, into: active.runId, messageId: this.joinSteer(threadId, active.runId, message) };
    const runId = this.steerPlaceholderRun(threadId, active.runId, message);
    return { runId, into: active.runId, messageId: this.messageList.get(threadId)!.at(-1)!.id };
  }

  private joinSteer(threadId: string, runId: string, message: string): string {
    const id = randomUUID();
    this.messageList.get(threadId)!.push({ id, threadId, runId, role: "user", text: message, createdAt: this.iso(), streaming: false });
    this.unreadSteers.set(id, this.steersUnread);
    if (!this.steersUnread) this.readTimes.set(id, this.iso());
    return id;
  }

  steerFate(threadId: string, messageId: string): SteerFate | null {
    this.readCheck();
    if ((this.runList.get(threadId) ?? []).some((run) => run.messageId === messageId)) return "own";
    const unread = this.unreadSteers.get(messageId);
    return unread === undefined ? null : unread ? "unread" : "read";
  }

  readAt(threadId: string, messageId: string): string | null {
    this.readCheck();
    return (this.messageList.get(threadId) ?? []).some((message) => message.id === messageId) ? (this.readTimes.get(messageId) ?? null) : null;
  }

  readSteers(): void {
    this.steersUnread = false;
    for (const [id, unread] of this.unreadSteers) {
      if (!unread) continue;
      this.unreadSteers.set(id, false);
      this.readTimes.set(id, this.iso());
    }
  }

  origin(runId: string): T3Origin | null {
    this.readCheck();
    const run = this.findRun(runId);
    return run ? { messageId: run.messageId ?? null, continues: run.continues ?? null } : null;
  }

  private findRun(runId: string): FakeRun | null {
    return [...this.runList.values()].flat().find((run) => run.runId === runId) ?? null;
  }

  continuation(run: T3Run): T3Continuation | null {
    this.readCheck();
    const next = (this.runList.get(run.threadId) ?? []).find((other) => other.continues === run.runId);
    if (next) return { state: "started", runId: next.runId };
    const cut = this.findRun(run.runId)?.cut;
    if (cut === undefined) return null;
    return cut === "due" ? { state: "due", soon: !this.down } : { state: "refused" };
  }

  heldRuns(threadId: string): T3Run[] {
    this.readCheck();
    if (this.down) return [];
    return (this.runList.get(threadId) ?? []).filter((run) => run.status === "queued" && run.held).map((run) => this.runView(run));
  }

  async releaseHeld(threadId: string): Promise<void> {
    if (this.failNextRelease || this.down) {
      const error = this.failNextRelease ?? NOT_RUNNING;
      this.failNextRelease = null;
      throw new Error(error);
    }
    this.releases.push(threadId);
    for (const run of this.runList.get(threadId) ?? []) run.held = false;
    this.startQueued(threadId);
  }

  stopServer(): void {
    this.down = true;
    for (const [threadId, runs] of this.runList) {
      for (const run of runs) if (run.status === "queued") run.held = true;
      for (const run of runs.filter((item) => !isTerminal(item.status) && item.status !== "queued")) {
        run.status = "cancelled";
        run.completedAt = this.iso();
        run.cut = "due";
        if (!this.answersFinish) continue;
        const messages = this.messageList.get(threadId)!;
        for (const message of messages.filter((item) => item.runId === run.runId && this.unreadSteers.get(item.id) === true)) this.holdSteer(threadId, message);
      }
    }
  }

  private holdSteer(threadId: string, message: T3Message): string {
    const runs = this.runList.get(threadId)!;
    const ordinal = nextOrdinal(runs);
    const runId = `run:thread:${threadId}:ordinal:${ordinal}`;
    runs.push({ runId, threadId, ordinal, status: "queued", requestedAt: this.iso(), completedAt: null, interruptReason: null, messageId: message.id, held: true });
    message.runId = runId;
    return runId;
  }

  ownRun(threadId: string, words: string): { runId: string } {
    const message = this.messageList.get(threadId)!.findLast((item) => item.role === "user" && item.text.endsWith(words))!;
    return { runId: this.holdSteer(threadId, message) };
  }

  startServer(continues: boolean | null = true): void {
    this.down = false;
    if (continues !== null) this.decideCut(continues);
  }

  decideCut(continues: boolean): void {
    for (const [threadId, runs] of this.runList) {
      for (const run of runs.filter((item) => item.cut === "due")) {
        if (!continues || runs.some((other) => other.ordinal > run.ordinal && other.status !== "queued")) run.cut = "refused";
        else this.findRun(this.enqueueRun(threadId, "Continue where you left off.", "agent"))!.continues = run.runId;
      }
    }
  }

  private steerPlaceholderRun(threadId: string, into: string, message: string): string {
    const runs = this.runList.get(threadId)!;
    const ordinal = nextOrdinal(runs);
    const runId = `run:thread:${threadId}:ordinal:${ordinal}`;
    runs.push({ runId, threadId, ordinal, status: "cancelled", requestedAt: this.iso(), completedAt: this.iso(), interruptReason: null, steerInto: into });
    this.joinSteer(threadId, into, message);
    return runId;
  }

  async stop(threadId: string, reason: string): Promise<void> {
    const run = this.activeRun(threadId);
    if (run) this.finishRun(run, null, "interrupted", reason);
  }

  prewarmSend(threadId: string): void {
    this.warm.add(threadId);
  }

  dropWarmSend(threadId?: string): void {
    if (threadId === undefined) this.warm.clear();
    else this.warm.delete(threadId);
  }

  readonly selections: { threadId: string; message: string; modelSelection: ModelSelection | null }[] = [];
  readonly images: { threadId: string; runId: string; images: T3Image[] }[] = [];
  imagesRefused: string | null = null;

  async send(threadId: string, message: string, opts: SendOptions = {}): Promise<SendOutcome> {
    this.selections.push({ threadId, message, modelSelection: opts.modelSelection ?? null });
    this.warm.delete(threadId);
    this.calls.push({ kind: "send", threadId, message });
    if (this.failNextSend || this.cliError || this.down) {
      const error = this.failNextSend ?? this.cliError ?? NOT_RUNNING;
      this.failNextSend = null;
      throw new Error(error);
    }
    const thread = this.threads.get(threadId);
    if (!thread || thread.deletedAt) throw new Error(`t3 thread send failed (exit 1): thread ${threadId} not found`);
    if (thread.archivedAt) throw new Error(`t3 thread send failed (exit 1): thread ${threadId} is archived`);
    const busy = this.busy(threadId);
    const target = opts.steer ? this.activeRun(threadId) : null;
    if (target && target.status !== "queued" && target.status !== "waiting") {
      this.steered.push({ threadId, message, into: target.runId });
      thread.settled = null;
      if (this.steerPlaceholder) this.steerPlaceholderRun(threadId, target.runId, message);
      else return { runId: target.runId, delivery: "steered", messageId: this.joinSteer(threadId, target.runId, message) };
      return { runId: target.runId, delivery: "steered" };
    }
    if (opts.modelSelection && !opts.steer) {
      thread.selection = { ...opts.modelSelection };
      thread.model = opts.modelSelection.model;
    }
    const runId = this.enqueueRun(threadId, message);
    thread.settled = null;
    if (this.failAfterSend) {
      const error = this.failAfterSend;
      this.failAfterSend = null;
      throw new Error(error);
    }
    const images = opts.images ?? [];
    if (images.length === 0) return { runId, delivery: busy ? "queued" : "started" };
    if (this.imagesRefused) return { runId, delivery: busy ? "queued" : "started", attached: 0, attachError: this.imagesRefused };
    this.images.push({ threadId, runId, images });
    return { runId, delivery: busy ? "queued" : "started", attached: images.length };
  }

  async settle(threadId: string, expectedLatestRunId: string): Promise<void> {
    const thread = this.threads.get(threadId);
    const runs = this.runList.get(threadId) ?? [];
    const latest = runs[runs.length - 1];
    const error = !thread || thread.deletedAt ? `Thread ${threadId} not found` : thread.archivedAt ? `Thread ${threadId} is archived.` : latest?.runId !== expectedLatestRunId ? "The thread received another run before settlement." : this.activeRun(threadId) ? `Thread ${threadId} is still running. Stop it before settling.` : this.requests.some((r) => r.threadId === threadId && r.status === "pending") ? `Thread ${threadId} is waiting on an approval or question. Answer it before settling.` : null;
    this.settles.push({ threadId, runId: expectedLatestRunId, error });
    if (error) throw new Error(`thread.settle: ${error}`);
    thread!.settled = "settled";
  }

  unsettle(threadId: string): void {
    const thread = this.threads.get(threadId);
    if (thread) thread.settled = "active";
  }

  health(): T3Health {
    return { dbOk: this.dbError === null, dbError: this.dbError, cliOk: this.cliError === null, cliError: this.cliError, cliErrorAt: this.cliError ? this.iso() : null };
  }

  close(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  createThread(opts: { title: string; projectRoot?: string; model?: string; branch?: string | null; worktreePath?: string | null; threadId?: string; launchedBy?: string | null; parentThreadId?: string | null; rootThreadId?: string | null }): string {
    const threadId = opts.threadId ?? randomUUID();
    const projectRoot = opts.projectRoot ?? "/fake/project";
    this.threads.set(threadId, {
      threadId,
      projectId: this.projects.get(projectRoot) ?? `fake-project:${projectRoot}`,
      title: opts.title,
      model: opts.model ?? "claude-opus-5-6",
      worktreePath: opts.worktreePath ?? null,
      branch: opts.branch ?? null,
      link: this.link(threadId),
      createdAt: this.iso(),
      archivedAt: null,
      deletedAt: null,
      settled: null,
      limitAutoResume: false,
      projectRoot,
      launchedBy: opts.launchedBy ?? null,
      parentThreadId: opts.parentThreadId ?? null,
      rootThreadId: opts.rootThreadId ?? null,
    });
    this.runList.set(threadId, []);
    this.messageList.set(threadId, []);
    return threadId;
  }

  async archive(threadId: string): Promise<void> {
    const thread = this.threads.get(threadId);
    if (!thread || thread.deletedAt) throw new Error(`thread.archive: Thread ${threadId} not found`);
    thread.archivedAt = this.iso();
  }

  remove(threadId: string): void {
    const thread = this.threads.get(threadId);
    if (thread) thread.deletedAt = this.iso();
  }

  forget(threadId: string): void {
    this.threads.delete(threadId);
  }

  activeRun(threadId: string): FakeRun | null {
    const runs = this.runList.get(threadId) ?? [];
    return runs.find((run) => run.status === "running") ?? runs.find((run) => !isTerminal(run.status)) ?? null;
  }

  private busy(threadId: string): boolean {
    const runs = this.runList.get(threadId) ?? [];
    return runs.some((run) => !isTerminal(run.status) && !(run.status === "queued" && run.held));
  }

  inject(threadId: string, text: string, createdBy = "agent", senderThreadId: string | null = null): string {
    return this.enqueueRun(threadId, text, createdBy, senderThreadId);
  }

  private enqueueRun(threadId: string, userText: string, createdBy = "user", senderThreadId: string | null = null): string {
    const runs = this.runList.get(threadId)!;
    const sender = senderThreadId ?? (runs.length === 0 ? (this.threads.get(threadId)?.launchedBy ?? null) : null);
    const ordinal = nextOrdinal(runs);
    const runId = `run:thread:${threadId}:ordinal:${ordinal}`;
    const busy = this.busy(threadId);
    const messageId = randomUUID();
    const held = busy && runs.some((other) => other.status === "queued" && other.held);
    const run: FakeRun = { runId, threadId, ordinal, status: busy ? "queued" : "running", requestedAt: this.iso(), completedAt: null, interruptReason: null, instance: this.threads.get(threadId)?.selection?.instanceId ?? null, messageId, held };
    runs.push(run);
    this.messageList.get(threadId)!.push({ id: messageId, threadId, runId, role: "user", text: userText, createdAt: this.iso(), streaming: false, createdBy });
    if (sender) this.senderOf.set(messageId, sender);
    if (!busy) this.scheduleAutoReply(run);
    return runId;
  }

  private scheduleAutoReply(run: FakeRun): void {
    if (!this.autoReply) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      const current = (this.runList.get(run.threadId) ?? []).find((r) => r.runId === run.runId);
      if (!current || current.status !== "running" || !this.autoReply) return;
      const userText = this.messageList.get(run.threadId)!.find((m) => m.runId === run.runId && m.role === "user")?.text ?? "";
      let reply: string | null;
      try {
        reply = this.autoReply(run.threadId, userText);
      } catch {
        reply = null;
      }
      if (reply !== null) this.finishRun(current, reply, "completed");
    }, this.autoReplyDelayMs);
    timer.unref?.();
    this.timers.add(timer);
  }

  private finishRun(run: FakeRun, text: string | null, status: string, interruptReason: string | null = null, limit: T3Limit | null = null): void {
    if (text !== null) this.messageList.get(run.threadId)!.push({ id: randomUUID(), threadId: run.threadId, runId: run.runId, role: "assistant", text, createdAt: this.iso(), streaming: false });
    run.status = status;
    run.completedAt = this.iso();
    run.interruptReason = interruptReason;
    run.limit = limit;
    if (status === "failed" || interruptReason !== null) for (const other of this.runList.get(run.threadId) ?? []) if (other.status === "queued") other.held = true;
    this.startQueued(run.threadId);
  }

  private startQueued(threadId: string): void {
    const runs = this.runList.get(threadId) ?? [];
    if (runs.some((run) => !isTerminal(run.status) && run.status !== "queued")) return;
    const next = runs.find((run) => run.status === "queued" && !run.held);
    if (!next) return;
    if (runs.some((run) => run.status !== "queued" && !run.steerInto && run.ordinal > next.ordinal)) {
      next.ordinal = nextOrdinal(runs);
      runs.push(...runs.splice(runs.indexOf(next), 1));
    }
    next.status = "running";
    next.instance = this.threads.get(threadId)?.selection?.instanceId ?? next.instance ?? null;
    this.scheduleAutoReply(next);
  }

  reply(threadId: string, text: string | null, status = "completed"): string {
    const run = this.activeRun(threadId);
    if (!run) throw new Error(`fake T3: no active run on ${threadId}`);
    this.finishRun(run, text, status);
    return run.runId;
  }

  hitLimit(threadId: string, resetAt: string | null, text = "You've hit your limit · resets 7am (UTC). Switch to another model, or manage usage credits to continue."): string {
    const run = this.activeRun(threadId);
    if (!run || run.status !== "running") throw new Error(`fake T3: no running run on ${threadId}`);
    this.finishRun(run, text, "failed", null, { resetAt, message: "Claude API rate limit reached. Try again later." });
    return run.runId;
  }

  loseLogin(threadId: string, text: string | null = "Failed to authenticate: OAuth session expired and could not be refreshed"): string {
    const run = this.activeRun(threadId);
    if (!run || run.status !== "running") throw new Error(`fake T3: no running run on ${threadId}`);
    run.login = true;
    this.finishRun(run, text, "failed");
    return run.runId;
  }

  interrupt(threadId: string, reason: string | null = null): string {
    const run = this.activeRun(threadId);
    if (!run) throw new Error(`fake T3: no active run on ${threadId}`);
    this.finishRun(run, null, "interrupted", reason);
    return run.runId;
  }

  compact(threadId: string, status = "completed", reason: string | null = null): string {
    const runId = this.enqueueRun(threadId, "/compact");
    const run = this.runList.get(threadId)!.find((r) => r.runId === runId)!;
    if (run.status === "running") this.finishRun(run, null, status, reason);
    return runId;
  }

  autoCompact(threadId: string, before = 367_000, after = 9000): T3Compaction {
    const item = { id: `turn-item:fake:compaction:${randomUUID()}`, runId: this.activeRun(threadId)?.runId ?? null, at: this.iso(), before, after };
    this.compactionList.set(threadId, [...(this.compactionList.get(threadId) ?? []), item]);
    this.setTokens(threadId, after);
    return item;
  }

  narrate(threadId: string, text: string, opts: { streaming?: boolean; thinking?: boolean } = {}): string {
    const run = this.activeRun(threadId);
    const id = opts.thinking ? `message:provider:claudeAgent:native-item:msg_${randomUUID()}%3Athinking%3A1` : randomUUID();
    this.messageList.get(threadId)!.push({ id, threadId, runId: run?.runId ?? null, role: "assistant", text, createdAt: this.iso(), streaming: opts.streaming === true });
    if (!opts.thinking) this.items.push({ threadId, runId: run?.runId ?? null, kind: "assistant", text, at: this.iso() });
    return id;
  }

  answer(threadId: string, text: string): string {
    const id = this.narrate(threadId, text);
    this.finals.add(id);
    return id;
  }

  stream(threadId: string, messageId: string, text: string, streaming = true): void {
    const message = (this.messageList.get(threadId) ?? []).find((m) => m.id === messageId);
    if (!message) throw new Error(`no message ${messageId} in ${threadId}`);
    message.text = text;
    message.streaming = streaming;
  }

  think(threadId: string, text: string): void {
    const run = this.activeRun(threadId);
    this.items.push({ threadId, runId: run?.runId ?? null, kind: "reasoning", text, at: this.iso() });
  }

  work(threadId: string, item: { type: string; toolName?: string; command?: string; path?: string }): void {
    const run = this.activeRun(threadId);
    this.items.push({ threadId, runId: run?.runId ?? null, kind: item.type, text: "", at: this.iso(), toolName: item.toolName ?? null, command: item.command ?? null, path: item.path ?? null });
  }

  setTokens(threadId: string, used: number, max = 1_000_000, compactsAt?: number): void {
    this.tokens.set(threadId, { used, max, ...(compactsAt ? { compactsAt } : {}) });
    if (!this.firstTokens.has(threadId)) this.firstTokens.set(threadId, used);
  }

  addRequest(threadId: string, kind: string, payload: unknown): string {
    const id = `runtime-request:fake:${randomUUID()}`;
    this.requests.push({ id, threadId, kind, createdAt: this.iso(), payload, status: "pending" });
    return id;
  }

  addPrompt(threadId: string, type: PromptType, payload: Record<string, unknown>, opts: { requestId?: string | null; call?: T3Call } = {}): string {
    const run = this.activeRun(threadId) ?? (this.runList.get(threadId) ?? []).at(-1) ?? null;
    const id = `turn-item:fake:${type}:${randomUUID()}`;
    this.prompts.push({ id, threadId, runId: run?.runId ?? null, type, startedAt: this.iso(), requestId: opts.requestId ?? null, payload: { ...payload }, waiting: true, call: opts.call ?? null });
    if (run) this.items.push({ threadId, runId: run.runId, kind: type, text: "", at: this.iso(), status: "waiting", promptId: id });
    return id;
  }

  requestSecret(threadId: string, input: { label: string; reason?: string; url?: string; placeholder?: string; delivery?: "file" }): string {
    return this.addPrompt(threadId, "secret_request", { reason: "", ...input, secretStatus: "pending" });
  }

  private settleItem(promptId: string): void {
    for (const item of this.items) if (item.promptId === promptId) item.status = "completed";
  }

  endPrompt(id: string, secretStatus: SecretStatus = "cancelled"): void {
    const prompt = this.prompts.find((p) => p.id === id);
    if (!prompt) return;
    prompt.waiting = false;
    this.settleItem(id);
    if (prompt.type === "secret_request") prompt.payload.secretStatus = secretStatus;
  }

  resolveRequest(id: string): void {
    const request = this.requests.find((r) => r.id === id);
    if (request) request.status = "resolved";
  }

  sentTo(threadId: string): string[] {
    return this.calls.filter((c): c is Extract<FakeCall, { kind: "send" }> => c.kind === "send" && c.threadId === threadId).map((c) => c.message);
  }

  userMessages(threadId: string): string[] {
    return (this.messageList.get(threadId) ?? []).filter((m) => m.role === "user").map((m) => m.text);
  }
}

function nextOrdinal(runs: FakeRun[]): number {
  return Math.max(0, ...runs.map((run) => run.ordinal)) + 1;
}

function isThinking(message: T3Message): boolean {
  return message.id.includes("%3Athinking%3A");
}

function threadIdTail(): string {
  return randomUUID().slice(0, 8);
}
