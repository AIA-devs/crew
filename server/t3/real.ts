import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { T3Cli } from "./cli.ts";
import { continuationState } from "./continuation.ts";
import { T3_CODE, type T3Host } from "./host.ts";
import { T3NotSentError, T3Organizer, T3OrganizeError, T3RefusedError, type UploadImage } from "./organize.ts";
import { T3Reader } from "./read.ts";
import { liveServer, runningBin } from "./runtime.ts";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { type LaunchedThread, type ModelSelection, MODEL_NOT_SENT, selectionOf, type SecretAnswer, type SendOptions, type SendOutcome, type StartInput, type StartResult, type SteerFate, type SteerOutcome, type T3, type T3Answer, type T3BackgroundTask, type T3Call, type T3Compaction, type T3ContextTokens, type T3Continuation, type T3Health, type T3Helper, type T3Image, type T3Instance, parseInstances, type T3Limit, type T3Message, type T3Origin, type T3Prompt, type T3Request, type T3Run, type T3Secret, type T3Sender, type T3SentText, type T3Session, type T3Step, type T3Thread, type T3TurnItem, wantedSelection, type WorkFolder } from "./types.ts";

type RoutingSettings = {
  projectSettingsFolded?: boolean;
  projectSettingsOverrides?: Record<string, { defaultModelSelection?: unknown }>;
  defaultModelSelection?: unknown;
};

function projectSelection(settings: RoutingSettings, projectId: string | null, legacy: ModelSelection | null): ModelSelection | null {
  const local = projectId ? settings.projectSettingsOverrides?.[projectId] : undefined;
  if (local?.defaultModelSelection === null) return null;
  const preferred = local && Object.hasOwn(local, "defaultModelSelection") ? selectionOf(local.defaultModelSelection)
    : settings.projectSettingsFolded ? undefined : legacy;
  const enabled = parseInstances(settings, path => path, projectId);
  for (const choice of [preferred, selectionOf(settings.defaultModelSelection)]) {
    if (choice && enabled.some(i => i.id === choice.instanceId && !i.hiddenModels?.includes(choice.model))) return choice;
  }
  return null;
}

const SEND_WAIT_MS = 3_000;
const SEND_POLL_MS = 50;
const SENT_CHECK_MS = 1_000;
const STEER_WAIT_MS = 1_000;
const CHANNEL_COOLDOWN_MS = 30_000;
const CLI_NO_IMAGES = "sent through the T3 CLI, which takes no attachments";

export function uploadImages(images: T3Image[]): { uploads: UploadImage[]; error: string | null } {
  const uploads: UploadImage[] = [];
  const errors: string[] = [];
  for (const image of images) {
    try {
      const bytes = readFileSync(image.path);
      uploads.push({ type: "image", name: image.name, mimeType: image.mime, sizeBytes: bytes.length, dataUrl: `data:${image.mime};base64,${bytes.toString("base64")}` });
    } catch (error) {
      errors.push(`${image.name}: ${(error as Error).message}`);
    }
  }
  return { uploads, error: errors.length > 0 ? errors.join("; ") : null };
}

export class RealT3 implements T3 {
  readonly reader: T3Reader;
  readonly cli: T3Cli;
  readonly organizer: T3Organizer;
  private readonly settingsFile: string;
  private readonly runtimeFile: string;
  private readonly host: T3Host;
  private readonly worktreesDir: string;
  runWaitMs = 10_000;

  constructor(opts: { db: string; bin: string | null; versionsDir?: string; environmentIdFile?: string; runtimeFile?: string; cliTimeoutMs?: number; worktreesDir?: string; organizeTimeoutMs?: number; host?: T3Host; home?: string }) {
    const runtimeFile = opts.runtimeFile ?? join(dirname(opts.db), "server-runtime.json");
    this.runtimeFile = runtimeFile;
    const versions = opts.versionsDir ?? join(dirname(dirname(opts.db)), "runtime", "versions");
    const host = opts.host ?? T3_CODE;
    this.host = host;
    const bin = () => runningBin({ runtimeFile, versions, bin: opts.bin, find: host.bin });
    const cli = { timeoutMs: opts.cliTimeoutMs, args: host.args(opts.home ?? dirname(dirname(opts.db))) };
    this.reader = new T3Reader(opts.db, opts.environmentIdFile ?? join(dirname(opts.db), "environment-id"));
    this.cli = new T3Cli(bin, cli);
    this.settingsFile = join(dirname(opts.db), "settings.json");
    this.worktreesDir = opts.worktreesDir ?? join(dirname(dirname(opts.db)), "worktrees");
    this.organizer = new T3Organizer({ cli: new T3Cli(bin, cli), runtimeFile, timeoutMs: opts.organizeTimeoutMs });
  }

  thread(threadId: string): T3Thread | null {
    return this.reader.thread(threadId);
  }

  runs(threadId: string, afterOrdinal?: number): T3Run[] {
    return this.reader.runs(threadId, afterOrdinal);
  }

  latestRun(threadId: string): T3Run | null {
    return this.reader.latestRun(threadId);
  }

  ranOn(threadId: string, runId?: string): string | null {
    return this.reader.ranOn(threadId, runId);
  }

  ranInstances(threadId: string): string[] {
    return this.reader.ranInstances(threadId);
  }

  sessions(threadId: string): T3Session[] {
    return this.reader.sessions(threadId);
  }

  userInputs(threadId: string, runId?: string): T3Message[] {
    return this.reader.userInputs(threadId, runId);
  }

  runSteps(runId: string): T3Step[] {
    return this.reader.runSteps(runId);
  }

  sentToUser(runId: string): T3SentText[] {
    return this.reader.sentToUser(runId);
  }

  messages(threadId: string, opts?: { runId?: string; afterCreatedAt?: string; limit?: number }): T3Message[] {
    return this.reader.messages(threadId, opts);
  }

  finalAssistantText(runId: string): string | null {
    return this.reader.finalAssistantText(runId);
  }

  finishesAnswers(): boolean {
    return this.host.finishesAnswers(liveServer(this.runtimeFile)?.version ?? null);
  }

  finalAnswers(runId: string): T3Answer[] {
    return this.reader.finalAnswers(runId);
  }

  contextTokens(threadId: string): T3ContextTokens | null {
    return this.reader.contextTokens(threadId);
  }

  firstContextTokens(threadId: string): number | null {
    return this.reader.firstContextTokens(threadId);
  }

  compactions(threadId: string): T3Compaction[] {
    return this.reader.compactions(threadId);
  }

  cacheExpiresAt(threadId: string): string | null {
    return this.reader.cacheExpiresAt(threadId);
  }

  lastActivity(threadId: string): { at: string; text: string } | null {
    return this.reader.lastActivity(threadId);
  }

  pendingRequests(threadId: string): T3Request[] {
    return this.reader.pendingRequests(threadId);
  }

  waitingPrompts(): T3Prompt[] {
    return this.reader.waitingPrompts();
  }

  askedCall(promptId: string): T3Call | null {
    return this.reader.askedCall(promptId);
  }

  secretRequest(threadId: string, id: string): T3Secret | null {
    return this.reader.secretRequest(threadId, id);
  }

  answerSecret(threadId: string, id: string, answer: SecretAnswer): Promise<void> {
    return this.organizer.answerSecret(threadId, id, answer);
  }

  warmSecretAnswer(): void {
    this.organizer.warm();
  }

  backgroundTasks(threadId: string): number {
    return this.reader.backgroundTasks(threadId);
  }

  helpers(threadId: string): T3Helper[] {
    return this.reader.helpers(threadId);
  }

  backgroundTaskList(threadId: string): T3BackgroundTask[] {
    return this.reader.backgroundTaskList(threadId);
  }

  threadSenders(threadId: string, since: string): T3Sender[] {
    return this.reader.threadSenders(threadId, since);
  }

  projectIdForRoot(root: string): string | null {
    return this.reader.projectIdForRoot(root);
  }

  projectRoutes() {
    const settings = this.readSettings();
    return this.reader.projectRoutes((id, legacy) => settings ? projectSelection(settings, id, legacy) : null);
  }

  projectRootForThread(threadId: string): string | null {
    return this.reader.projectRootForThread(threadId);
  }

  async addProject(root: string, title: string): Promise<{ projectId: string | null }> {
    const added = await this.cli.addProject(root, title);
    try {
      return { projectId: this.reader.projectIdForRoot(root) ?? added.projectId };
    } catch {
      return added;
    }
  }

  interruptReason(runId: string): string | null {
    return this.reader.interruptReason(runId);
  }

  usageLimit(runId: string): T3Limit | null {
    return this.reader.usageLimit(runId);
  }

  didNothing(runId: string): boolean {
    return this.reader.didNothing(runId);
  }

  loginFailure(runId: string): boolean {
    return this.reader.loginFailure(runId);
  }

  runUserMessage(runId: string): { text: string; createdBy: string | null } | null {
    return this.reader.runUserMessage(runId);
  }

  runActivity(runId: string): { at: string; text: string } | null {
    return this.reader.runActivity(runId);
  }

  latestTurnItem(runId: string): T3TurnItem | null {
    return this.reader.latestTurnItem(runId);
  }

  findThread(query: { projectRoot: string; title: string; since: string }): T3Thread | null {
    return this.reader.findThread(query);
  }

  launchedThreads(query: { projectRoot: string; since: string }): LaunchedThread[] {
    return this.reader.launchedThreads(query);
  }

  workFolders(): WorkFolder[] {
    return this.reader.workFolders();
  }

  link(threadId: string): string {
    return this.reader.link(threadId);
  }

  private readSettings(): RoutingSettings | null {
    try {
      return JSON.parse(readFileSync(this.settingsFile, "utf8"));
    } catch {
      return null;
    }
  }

  instances(projectId?: string | null, includeDisabled = false): T3Instance[] | null {
    const settings = this.readSettings();
    if (!settings) return null;
    return parseInstances(settings, (path) => resolve(path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path), projectId, includeDisabled);
  }

  cachedProviderUsage() {
    return this.organizer.cachedProviderUsage();
  }

  cachedProviderModels() {
    return this.organizer.cachedProviderModels();
  }

  setSelection(threadId: string, selection: ModelSelection): Promise<void> {
    return this.organizer.setModelSelection(threadId, selection);
  }

  defaultSelection(projectRoot: string): ModelSelection | null {
    const settings = this.readSettings();
    if (!settings) return null;
    try {
      const id = this.reader.projectIdForRoot(projectRoot);
      const legacy = settings.projectSettingsFolded ? null : this.reader.projectDefaultSelection(projectRoot);
      return projectSelection(settings, id, legacy);
    } catch {
      return null;
    }
  }

  async startThread(input: StartInput): Promise<StartResult> {
    const wanted = wantedSelection(input);
    let projectId: string | null = null;
    try {
      projectId = wanted ? this.reader.projectIdForRoot(input.projectRoot) : null;
    } catch {}
    let createError: string | undefined;
    if (wanted && projectId) {
      try {
        return await this.createAndSend(input, wanted, projectId);
      } catch (error) {
        createError = `thread.create: ${(error as Error).message}`;
      }
    }
    const fallback = await this.startWithCli(input);
    return createError ? { ...fallback, selectionError: createError } : fallback;
  }

  async forkThread(sourceThreadId: string, title: string): Promise<string> {
    const targetThreadId = `crew:${randomUUID()}`;
    try {
      await this.organizer.forkThread(sourceThreadId, targetThreadId, title);
    } catch (error) {
      if (!this.exists(targetThreadId)) throw error;
    }
    return targetThreadId;
  }

  private async createAndSend(input: StartInput, wanted: ModelSelection, projectId: string): Promise<StartResult> {
    const threadId = `crew:${randomUUID()}`;
    const messageId = `crew:${randomUUID()}`;
    const worktree = input.worktreeBase && input.branch ? await this.addWorktree(input.projectRoot, input.worktreeBase, input.branch) : null;
    let created = false;
    try {
      await this.organizer.createThread({ threadId, projectId, title: input.title, modelSelection: wanted, branch: input.branch && worktree ? input.branch : null, worktreePath: worktree });
      created = true;
    } catch (error) {
      created = this.exists(threadId);
      if (!created) {
        if (worktree) await this.removeWorktree(input.projectRoot, worktree, input.branch!);
        throw error;
      }
    }
    let runId: string | null = null;
    try {
      await this.organizer.sendMessage({ threadId, messageId, text: input.message, mode: { type: "start_immediately" } });
      runId = await this.runFor(threadId, messageId);
    } catch {
      runId = await this.runFor(threadId, messageId);
      if (runId === null) runId = (await this.cli.send(threadId, input.message)).runId;
    }
    return { threadId, runId: runId ?? "", link: this.reader.link(threadId) };
  }

  private exists(threadId: string): boolean {
    try {
      return this.reader.thread(threadId) !== null;
    } catch {
      return false;
    }
  }

  private async runFor(threadId: string, messageId: string): Promise<string | null> {
    for (let waited = 0; waited <= this.runWaitMs; waited += 100) {
      try {
        const found = this.reader.runForMessage(threadId, messageId);
        if (found) return found.runId;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  }

  private async addWorktree(projectRoot: string, base: string, branch: string): Promise<string> {
    let prefix = "";
    for (const character of branch.replace(/\//g, "-")) {
      if (Buffer.byteLength(prefix + character) > 23) break;
      prefix += character;
    }
    let path = join(this.worktreesDir, basename(projectRoot), `${prefix}-${randomBytes(8).toString("hex")}`);
    while (existsSync(path)) path = `${path}-2`;
    await git(projectRoot, ["branch", "--", branch, base]);
    try {
      await git(projectRoot, ["worktree", "add", "--", path, branch]);
    } catch (error) {
      await git(projectRoot, ["branch", "-D", "--", branch]).catch(() => {});
      throw error;
    }
    return path;
  }

  private async removeWorktree(projectRoot: string, path: string, branch: string): Promise<void> {
    await git(projectRoot, ["worktree", "remove", "--force", "--", path]).catch(() => {});
    await git(projectRoot, ["branch", "-D", "--", branch]).catch(() => {});
  }

  private async startWithCli(input: StartInput): Promise<StartResult> {
    const result = await this.cli.startThread(input);
    let runId = result.runId;
    if (!runId) {
      try {
        runId = this.reader.latestRun(result.threadId)?.runId ?? "";
      } catch {}
    }
    return { threadId: result.threadId, runId, link: result.link ?? this.reader.link(result.threadId) };
  }

  private async runStatusFor(threadId: string, messageId: string): Promise<{ runId: string; status: string } | null> {
    for (let waited = 0; waited <= SEND_WAIT_MS; waited += SEND_POLL_MS) {
      try {
        const found = this.reader.runForMessage(threadId, messageId);
        if (found) return found;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, SEND_POLL_MS));
    }
    return null;
  }

  private async placement(threadId: string, messageId: string, steer: boolean, waitMs: number): Promise<SendOutcome | null> {
    for (let waited = 0; waited <= waitMs; waited += SEND_POLL_MS) {
      try {
        const own = this.reader.runForMessage(threadId, messageId);
        if (own?.steerInto) return { runId: own.steerInto, delivery: "steered", messageId };
        if (own) return { runId: own.runId, delivery: own.status === "queued" ? "queued" : "started" };
        const joined = steer ? this.reader.messageRun(threadId, messageId) : null;
        if (joined?.runId) return { runId: joined.runId, delivery: "steered", messageId };
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, SEND_POLL_MS));
    }
    return null;
  }

  async send(threadId: string, message: string, opts: SendOptions = {}): Promise<SendOutcome> {
    const images = opts.images ?? [];
    const steer = opts.steer === true;
    if (!this.organizer.failedWithin(CHANNEL_COOLDOWN_MS)) {
      const messageId = `crew:${randomUUID()}`;
      const { uploads, error: readError } = uploadImages(images);
      const modelSelection = steer ? undefined : opts.modelSelection;
      try {
        const outcome = await this.organizer.sendMessage({ threadId, messageId, text: message, mode: steer ? { type: "steer" } : { type: "queue_after_active" }, ...(modelSelection ? { modelSelection } : {}), ...(uploads.length > 0 ? { images: uploads } : {}) });
        const placed = await this.placement(threadId, messageId, steer, SEND_WAIT_MS);
        const attachError = [readError, outcome.attachError].filter(Boolean).join("; ");
        if (placed) return images.length > 0 ? { ...placed, attached: outcome.attached, ...(attachError ? { attachError } : {}) } : placed;
        throw new T3OrganizeError(`message.dispatch: T3 accepted the message but shows no run for it after ${SEND_WAIT_MS / 1000} s`);
      } catch (error) {
        if (error instanceof T3RefusedError && modelSelection) throw new T3NotSentError(MODEL_NOT_SENT);
        if (!(error instanceof T3NotSentError) && !(error instanceof T3RefusedError)) {
          const placed = await this.placement(threadId, messageId, steer, SENT_CHECK_MS);
          if (placed) return placed;
          throw error;
        }
      }
    }
    if (!steer && opts.modelSelection) {
      let selected: ModelSelection | null | undefined;
      try {
        selected = this.reader.thread(threadId)?.selection;
      } catch {}
      if (!selected || selected.instanceId !== opts.modelSelection.instanceId || selected.model !== opts.modelSelection.model) {
        throw new T3NotSentError(MODEL_NOT_SENT);
      }
    }
    const result = await this.cli.send(threadId, message);
    return images.length > 0 ? { ...result, attached: 0, attachError: CLI_NO_IMAGES } : result;
  }

  async steer(threadId: string, message: string): Promise<SteerOutcome> {
    const messageId = `crew:${randomUUID()}`;
    try {
      await this.organizer.sendMessage({ threadId, messageId, text: message, mode: { type: "steer" } });
    } catch (error) {
      if (error instanceof T3NotSentError || error instanceof T3RefusedError) throw error;
      const landed = await this.landed(threadId, messageId);
      if (!landed) throw error;
      return landed;
    }
    return (await this.landed(threadId, messageId)) ?? { runId: null, into: null, messageId };
  }

  private async landed(threadId: string, messageId: string): Promise<SteerOutcome | null> {
    for (let waited = 0; waited <= STEER_WAIT_MS; waited += SEND_POLL_MS) {
      try {
        const joined = this.reader.messageRun(threadId, messageId);
        const own = this.reader.runForMessage(threadId, messageId);
        if (own) return { runId: own.runId, into: own.steerInto, messageId };
        if (joined?.runId) return { runId: null, into: joined.runId, messageId };
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, SEND_POLL_MS));
    }
    return null;
  }

  async restart(threadId: string, targetRunId: string, message: string): Promise<{ runId: string }> {
    const messageId = `crew:${randomUUID()}`;
    await this.organizer.sendMessage({ threadId, messageId, text: message, mode: { type: "restart_active", targetRunId } });
    const run = await this.runStatusFor(threadId, messageId);
    if (!run) throw new T3OrganizeError(`message.dispatch: no run for the restart of ${targetRunId}`);
    return { runId: run.runId };
  }

  stop(threadId: string, reason: string): Promise<void> {
    return this.organizer.stop(threadId, reason);
  }

  archive(threadId: string): Promise<void> {
    return this.organizer.archive(threadId);
  }

  settle(threadId: string, expectedLatestRunId: string): Promise<void> {
    return this.organizer.settle(threadId, expectedLatestRunId);
  }

  continuation(run: T3Run): T3Continuation | null {
    return continuationState(this.reader.continuationFacts(run), run, liveServer(this.runtimeFile), Date.now());
  }

  origin(runId: string): T3Origin | null {
    return this.reader.origin(runId);
  }

  steerFate(threadId: string, messageId: string): SteerFate | null {
    return this.reader.steerFate(threadId, messageId);
  }

  readAt(threadId: string, messageId: string): string | null {
    return this.reader.readAt(threadId, messageId);
  }

  heldRuns(threadId: string): T3Run[] {
    const held = this.reader.heldRuns(threadId);
    return held.length > 0 && liveServer(this.runtimeFile) !== null ? held : [];
  }

  releaseHeld(threadId: string): Promise<void> {
    return this.organizer.releaseHeld(threadId);
  }

  prewarmSend(threadId: string): void {
    if (this.organizer.healthy) {
      this.cli.dropWarm(threadId);
      return;
    }
    this.cli.prewarm(threadId);
  }

  dropWarmSend(threadId?: string): void {
    this.cli.dropWarm(threadId);
  }

  health(): T3Health {
    const dbOk = this.reader.probe();
    return { dbOk, dbError: dbOk ? null : this.reader.lastError, cliOk: this.cli.lastError === null, cliError: this.cli.lastError, cliErrorAt: this.cli.lastErrorAt };
  }

  channelError(): string | null {
    return this.organizer.failedWithin(CHANNEL_COOLDOWN_MS) ? this.organizer.lastError : null;
  }

  async close(): Promise<void> {
    this.cli.dropWarm();
    try {
      await this.organizer.close();
    } finally {
      this.reader.close();
    }
  }
}

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync("git", ["-C", cwd, ...args], { timeout: 120_000 });
}
