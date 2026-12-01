import { dirname, join } from "node:path";
import { T3Cli } from "./cli.ts";
import { T3Organizer } from "./organize.ts";
import { T3Reader } from "./read.ts";
import { readFileSync } from "node:fs";
import { type ModelSelection, sameSelection, type StartInput, type StartResult, type T3, type T3Health, type T3Message, type T3Request, type T3Run, type T3Thread, wantedSelection } from "./types.ts";

export class RealT3 implements T3 {
  readonly reader: T3Reader;
  readonly cli: T3Cli;
  readonly organizer: T3Organizer;
  private readonly settingsFile: string;

  constructor(opts: { db: string; bin: string; environmentIdFile?: string; runtimeFile?: string; cliTimeoutMs?: number }) {
    this.reader = new T3Reader(opts.db, opts.environmentIdFile ?? join(dirname(opts.db), "environment-id"));
    this.cli = new T3Cli(opts.bin, { timeoutMs: opts.cliTimeoutMs });
    this.settingsFile = join(dirname(opts.db), "settings.json");
    this.organizer = new T3Organizer({ cli: new T3Cli(opts.bin, { timeoutMs: opts.cliTimeoutMs }), runtimeFile: opts.runtimeFile ?? join(dirname(opts.db), "server-runtime.json") });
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

  messages(threadId: string, opts?: { runId?: string; afterCreatedAt?: string; limit?: number }): T3Message[] {
    return this.reader.messages(threadId, opts);
  }

  finalAssistantText(runId: string): string | null {
    return this.reader.finalAssistantText(runId);
  }

  contextTokens(threadId: string): { used: number; max: number } | null {
    return this.reader.contextTokens(threadId);
  }

  firstContextTokens(threadId: string): number | null {
    return this.reader.firstContextTokens(threadId);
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

  backgroundTasks(threadId: string): number {
    return this.reader.backgroundTasks(threadId);
  }

  projectIdForRoot(root: string): string | null {
    return this.reader.projectIdForRoot(root);
  }

  interruptReason(runId: string): string | null {
    return this.reader.interruptReason(runId);
  }

  runUserText(runId: string): string | null {
    return this.reader.runUserText(runId);
  }

  runActivity(runId: string): { at: string; text: string } | null {
    return this.reader.runActivity(runId);
  }

  findThread(query: { projectRoot: string; title: string; since: string }): T3Thread | null {
    return this.reader.findThread(query);
  }

  link(threadId: string): string {
    return this.reader.link(threadId);
  }

  defaultSelection(projectRoot: string): ModelSelection | null {
    let project: ModelSelection | null = null;
    try {
      project = this.reader.projectDefaultSelection(projectRoot);
    } catch {
      return null;
    }
    if (project) return project;
    try {
      const settings = JSON.parse(readFileSync(this.settingsFile, "utf8")) as { defaultModelSelection?: ModelSelection | null };
      return settings.defaultModelSelection ?? null;
    } catch {
      return null;
    }
  }

  async startThread(input: StartInput): Promise<StartResult> {
    const wanted = wantedSelection(input);
    const viaDefault = wanted !== null && sameSelection(wanted, this.defaultSelection(input.projectRoot));
    const result = await this.cli.startThread(viaDefault ? { ...input, model: undefined, provider: undefined } : input);
    let selectionError: string | undefined;
    if (wanted) {
      try {
        await this.organizer.setModelSelection(result.threadId, wanted);
      } catch (error) {
        selectionError = (error as Error).message;
      }
    }
    let runId = result.runId;
    if (!runId) {
      try {
        runId = this.reader.latestRun(result.threadId)?.runId ?? "";
      } catch {}
    }
    return { threadId: result.threadId, runId, link: result.link ?? this.reader.link(result.threadId), ...(selectionError ? { selectionError } : {}) };
  }

  send(threadId: string, message: string): Promise<{ runId: string; delivery: string }> {
    return this.cli.send(threadId, message);
  }

  settle(threadId: string, expectedLatestRunId: string): Promise<void> {
    return this.organizer.settle(threadId, expectedLatestRunId);
  }

  prewarmSend(threadId: string): void {
    this.cli.prewarm(threadId);
  }

  dropWarmSend(threadId?: string): void {
    this.cli.dropWarm(threadId);
  }

  health(): T3Health {
    const dbOk = this.reader.probe();
    return { dbOk, dbError: dbOk ? null : this.reader.lastError, cliOk: this.cli.lastError === null, cliError: this.cli.lastError, cliErrorAt: this.cli.lastErrorAt };
  }

  close(): void {
    this.cli.dropWarm();
    this.reader.close();
  }
}
