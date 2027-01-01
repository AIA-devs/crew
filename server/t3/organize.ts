import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import WebSocket from "ws";
import type { T3Cli } from "./cli.ts";
import type { T3UsageSnapshot } from "./types.ts";

export class T3OrganizeError extends Error {}

export class T3RefusedError extends T3OrganizeError {}

export class T3NotSentError extends T3OrganizeError {}

export type DispatchMode = { type: "queue_after_active" } | { type: "start_immediately" } | { type: "steer" } | { type: "restart_active"; targetRunId: string };

type Session = { id: string; token: string; expiresAt: number };

export type UploadImage = { type: "image"; name: string; mimeType: string; sizeBytes: number; dataUrl: string };

export type DispatchOutcome = { attached: number; attachError?: string };

type Persist = { threadId: string; messageId: string; attachments: UploadImage[] };

type UsageUpdate = {
  type?: string;
  config?: {
    providers?: unknown[];
    modelCapabilityProfiles?: Record<string, unknown>;
    usageLimitSources?: unknown[];
    environment?: { capabilities?: { usageLimitSources?: boolean } };
    settings?: { usageLimitSources?: Record<string, { enabled?: boolean }> };
  };
  payload?: { providers?: unknown[]; sources?: unknown[]; modelCapabilityProfiles?: Record<string, unknown> };
};

const RENEW_BEFORE_MS = 3_600_000;
const SESSION_LABEL = "Crew";
const SEND_TIMEOUT_MS = 3_000;
const SECRET_TIMEOUT_MS = 15_000;
const IMAGE_SEND_TIMEOUT_MS = 20_000;
export const REVOKE_TIMEOUT_MS = 15_000;
const PERSIST_TAG = "assets.persistChatAttachments";
const COMMAND_TAG = "orchestration.dispatchCommand";
const SECRET_TAG = "secrets.answerRequest";

export const SECRET_FAILURES: Record<string, string> = {
  load_failed: "T3 could not load the secret request.",
  not_found: "This secret request no longer exists.",
  already_answered: "This secret request was already answered.",
  agent_stopped: "The agent that asked has stopped, so this secret can't be used.",
  store_failed: "T3 could not store the secret.",
  record_failed: "T3 saved the secret but could not update the request.",
};

export class T3Organizer {
  private readonly cli: T3Cli;
  private readonly runtimeFile: string;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private session: Session | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  lastError: string | null = null;
  lastErrorAt = 0;
  private issuing: Promise<string> | null = null;
  private readonly sendTimeoutMs: number;
  private readonly secretTimeoutMs: number;

  constructor(opts: { cli: T3Cli; runtimeFile: string; timeoutMs?: number; sendTimeoutMs?: number; secretTimeoutMs?: number; now?: () => number }) {
    this.cli = opts.cli;
    this.runtimeFile = opts.runtimeFile;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.sendTimeoutMs = opts.sendTimeoutMs ?? Math.min(SEND_TIMEOUT_MS, this.timeoutMs);
    this.secretTimeoutMs = opts.secretTimeoutMs ?? Math.min(SECRET_TIMEOUT_MS, this.timeoutMs);
    this.now = opts.now ?? Date.now;
  }

  get healthy(): boolean {
    return this.lastError === null;
  }

  failedWithin(ms: number): boolean {
    return this.lastError !== null && this.now() - this.lastErrorAt < ms;
  }

  async close(limitMs = REVOKE_TIMEOUT_MS): Promise<void> {
    const started = this.now();
    const left = () => Math.max(1, limitMs - (this.now() - started));
    const issuing = this.issuing;
    if (issuing) await withLimit(issuing, left(), () => new T3OrganizeError("issuing")).catch(() => {});
    const session = this.session;
    this.session = null;
    if (!session) return;
    await withLimit(this.cli.revokeSession(session.id), left(), () => new T3OrganizeError(`revoking T3 session ${session.id} took more than ${(limitMs / 1000).toFixed(0)} s`));
  }

  settle(threadId: string, expectedLatestRunId: string): Promise<void> {
    return this.serial(() => this.dispatch({ type: "thread.settle", commandId: `crew:settle:${randomUUID()}`, threadId, expectedLatestRunId }));
  }

  createThread(input: { threadId: string; projectId: string; title: string; modelSelection: Record<string, unknown>; branch?: string | null; worktreePath?: string | null }): Promise<void> {
    return this.serial(() =>
      this.dispatch({
        type: "thread.create",
        commandId: `crew:create:${randomUUID()}`,
        threadId: input.threadId,
        projectId: input.projectId,
        title: input.title,
        modelSelection: input.modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: input.branch ?? null,
        worktreePath: input.worktreePath ?? null,
        createdBy: "user",
        creationSource: "server",
      }),
    );
  }

  forkThread(sourceThreadId: string, targetThreadId: string, title: string): Promise<void> {
    return this.serial(() => this.dispatch({
      type: "thread.fork",
      commandId: `crew:fork:${targetThreadId}`,
      sourceThreadId,
      targetThreadId,
      sourcePoint: { type: "latest_stable" },
      title,
      createdBy: "user",
      creationSource: "server",
    }));
  }

  sendMessage(input: { threadId: string; messageId: string; text: string; mode: DispatchMode; modelSelection?: Record<string, unknown>; images?: UploadImage[] }): Promise<DispatchOutcome> {
    const images = input.images ?? [];
    return this.call(
      COMMAND_TAG,
      "message.dispatch",
      {
        type: "message.dispatch",
        commandId: `crew:send:${randomUUID()}`,
        threadId: input.threadId,
        messageId: input.messageId,
        text: input.text,
        attachments: [],
        createdBy: "user",
        creationSource: "server",
        ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
        dispatchMode: input.mode.type === "steer" ? { type: "start_immediately" } : input.mode,
        ...(input.mode.type === "restart_active" ? { deliveryIntent: "restart" } : input.mode.type === "steer" ? { deliveryIntent: "steer" } : {}),
      },
      images.length > 0 ? Math.max(this.sendTimeoutMs, IMAGE_SEND_TIMEOUT_MS) : this.sendTimeoutMs,
      images.length > 0 ? { threadId: input.threadId, messageId: input.messageId, attachments: images } : null,
    );
  }

  archive(threadId: string): Promise<void> {
    return this.serial(() => this.dispatch({ type: "thread.archive", commandId: `crew:archive:${randomUUID()}`, threadId }));
  }

  stop(threadId: string, reason: string): Promise<void> {
    return this.serial(() => this.dispatch({ type: "thread.stop", commandId: `crew:stop:${randomUUID()}`, threadId, reason }));
  }

  releaseHeld(threadId: string): Promise<void> {
    return this.serial(() => this.dispatch({ type: "queue.resume", commandId: `crew:resume:${randomUUID()}`, threadId }));
  }

  warm(): void {
    void this.token().catch(() => {});
  }

  answerSecret(threadId: string, turnItemId: string, answer: { type: "save"; secret: string } | { type: "decline" }): Promise<void> {
    return this.call(SECRET_TAG, SECRET_TAG, { threadId, turnItemId, answer }, this.secretTimeoutMs).then(() => undefined);
  }

  setModelSelection(threadId: string, modelSelection: Record<string, unknown>): Promise<void> {
    return this.serial(() => this.dispatch({ type: "thread.model-selection.set", commandId: `crew:model:${randomUUID()}`, threadId, modelSelection }));
  }

  cachedProviderUsage(): Promise<T3UsageSnapshot> {
    return this.cachedProviders(true);
  }

  cachedProviderModels(): Promise<T3UsageSnapshot> {
    return this.cachedProviders(false);
  }

  private async cachedProviders(includeUsage: boolean): Promise<T3UsageSnapshot> {
    const snapshot: T3UsageSnapshot = { providers: [], sources: [] };
    const setProviders = (providers: unknown[], profiles?: Record<string, unknown>) => {
      snapshot.providers = includeUsage ? providers : providers.flatMap(value => {
        if (!value || typeof value !== "object") return [];
        const { usageLimits: _limits, auth, ...provider } = value as Record<string, unknown>;
        return [{ ...provider, auth: { status: (auth as { status?: unknown } | null)?.status } }];
      });
      if (profiles) snapshot.modelCapabilityProfiles = profiles;
      else delete snapshot.modelCapabilityProfiles;
    };
    let received = false;
    let expected: string[] = [];
    const missing = () => expected.filter(id => !snapshot.sources.some(source => (source as { id?: unknown } | null)?.id === id));
    const accept = (values: unknown[]) => {
      for (const update of values) {
        const event = update as UsageUpdate | null;
        if ((event?.type === "snapshot" || event?.type === "compactSnapshot") && Array.isArray(event.config?.providers)) {
          received = true;
          setProviders(event.config.providers, event.config.modelCapabilityProfiles);
          if (!includeUsage) continue;
          if (Array.isArray(event.config.usageLimitSources)) snapshot.sources = event.config.usageLimitSources;
          if (event.config.environment?.capabilities?.usageLimitSources) {
            expected = Object.entries(event.config.settings?.usageLimitSources ?? {})
              .filter(([, value]) => value?.enabled)
              .map(([id]) => id);
          }
        } else if (includeUsage && event?.type === "usageLimitSourcesUpdated" && Array.isArray(event.payload?.sources)) {
          snapshot.sources = event.payload.sources;
        } else if (event?.type === "providerStatuses" && Array.isArray(event.payload?.providers)) {
          setProviders(event.payload.providers, event.payload.modelCapabilityProfiles);
        }
      }
      return received && missing().length === 0;
    };
    try {
      await this.callOnce("subscribeServerConfig", "providers", { usageLimitSources: includeUsage, omitKeybindings: true, workspaceSnapshotsOnDemand: true }, Math.min(5_000, this.timeoutMs), null, accept);
    } catch {
    }
    if (!received) throw new T3OrganizeError("Provider information unavailable");
    for (const id of missing()) snapshot.sources.push({ id, error: true });
    return snapshot;
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.chain.then(task, task);
    this.chain = next.catch(() => {});
    return next;
  }

  private origin(): string {
    let parsed: { origin?: unknown };
    try {
      parsed = JSON.parse(readFileSync(this.runtimeFile, "utf8"));
    } catch (error) {
      throw new T3OrganizeError(`T3 server is not running: ${(error as Error).message}`);
    }
    if (typeof parsed.origin !== "string" || !parsed.origin) throw new T3OrganizeError("T3 server runtime file has no origin");
    return parsed.origin;
  }

  private token(): Promise<string> {
    const current = this.session;
    if (current && current.expiresAt - this.now() > RENEW_BEFORE_MS) return Promise.resolve(current.token);
    if (this.issuing) return this.issuing;
    const issuing = (async () => {
      const issued = await this.cli.issueSession(SESSION_LABEL);
      this.session = { id: issued.sessionId, token: issued.token, expiresAt: Date.parse(issued.expiresAt) };
      if (current) await this.cli.revokeSession(current.id).catch(() => {});
      return issued.token;
    })();
    this.issuing = issuing;
    void issuing.finally(() => {
      if (this.issuing === issuing) this.issuing = null;
    }).catch(() => {});
    return issuing;
  }

  private async ticket(origin: string, limitMs: number): Promise<string> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.token();
      const response = await fetch(new URL("/api/auth/websocket-ticket/rpc", origin), {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(limitMs),
      });
      if (response.status === 401 || response.status === 403) {
        this.session = null;
        continue;
      }
      if (!response.ok) throw new T3OrganizeError(`T3 refused a WebSocket ticket (HTTP ${response.status})`);
      const body = (await response.json()) as { ticket?: unknown };
      if (typeof body.ticket !== "string") throw new T3OrganizeError("T3 returned no WebSocket ticket");
      return body.ticket;
    }
    throw new T3OrganizeError("T3 rejected Crew's session");
  }

  private async dispatch(command: Record<string, unknown>, limitMs = this.timeoutMs): Promise<void> {
    await this.call(COMMAND_TAG, String(command.type), command, limitMs);
  }

  private async call(tag: string, label: string, payload: Record<string, unknown>, limitMs: number, persist: Persist | null = null): Promise<DispatchOutcome> {
    try {
      const outcome = await this.callOnce(tag, label, payload, limitMs, persist);
      this.lastError = null;
      return outcome;
    } catch (error) {
      if (!(error instanceof T3RefusedError)) {
        this.lastError = (error as Error).message;
        this.lastErrorAt = this.now();
      }
      throw error;
    }
  }

  private async callOnce(tag: string, label: string, payload: Record<string, unknown>, limitMs: number, persist: Persist | null, accept?: (values: unknown[]) => boolean): Promise<DispatchOutcome> {
    const started = this.now();
    const left = () => Math.max(1, limitMs - (this.now() - started));
    const notSent = (detail: string) => new T3NotSentError(`${label}: ${detail}`);
    let ticket: string;
    let origin: string;
    try {
      origin = this.origin();
      ticket = await withLimit(this.ticket(origin, limitMs), left(), () => notSent(`no WebSocket ticket within ${(limitMs / 1000).toFixed(1)} s`));
    } catch (error) {
      if (error instanceof T3NotSentError) throw error;
      throw notSent((error as Error).message);
    }
    const url = new URL("/ws", origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("orchestrationProtocol", "2");
    if (accept && payload.usageLimitSources === true) url.searchParams.set("clientCapabilities", "httpUsageLimitSources");
    url.searchParams.set("wsTicket", ticket);
    const outcome: DispatchOutcome = { attached: 0 };
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url);
      let done = false;
      let sent = false;
      const finish = (error: Error | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        ws.removeAllListeners();
        ws.on("error", () => {});
        ws.terminate();
        if (error) reject(error);
        else resolve();
      };
      const failure = (detail: string) => (sent ? new T3OrganizeError(`${label}: ${detail}`) : notSent(detail));
      const timer = setTimeout(() => finish(failure(`T3 did not answer in ${(limitMs / 1000).toFixed(limitMs < 10_000 ? 1 : 0)} s`)), left());
      const request = (body: Record<string, unknown>) => {
        sent = true;
        ws.send(JSON.stringify({ _tag: "Request", id: "1", tag, payload: body, headers: [] }));
      };
      ws.on("open", () => {
        if (persist) ws.send(JSON.stringify({ _tag: "Request", id: "persist", tag: PERSIST_TAG, payload: persist, headers: [] }));
        else request(payload);
      });
      ws.on("message", (data: WebSocket.RawData) => {
        let frame: any;
        try {
          frame = JSON.parse(data.toString());
        } catch {
          return;
        }
        for (const message of Array.isArray(frame) ? frame : [frame]) {
          if (accept && message?._tag === "Chunk" && message.requestId === "1" && Array.isArray(message.values)) {
            if (accept(message.values)) return finish(null);
            ws.send(JSON.stringify({ _tag: "Ack", requestId: "1" }));
            continue;
          }
          if (message?._tag !== "Exit") continue;
          if (message.requestId === "persist" && !sent) {
            const stored = message.exit?._tag === "Success" ? message.exit.value?.attachments : null;
            if (Array.isArray(stored) && stored.length > 0) {
              outcome.attached = stored.length;
              request({ ...payload, attachments: stored });
            } else {
              outcome.attachError = message.exit?._tag === "Success" ? "T3 stored no attachments" : failureText(message.exit);
              request(payload);
            }
            continue;
          }
          if (message.requestId !== "1") continue;
          if (message.exit?._tag === "Success") finish(null);
          else finish(new T3RefusedError(`${label}: ${tag === SECRET_TAG ? secretFailure(message.exit) : failureText(message.exit)}`));
        }
      });
      ws.on("unexpected-response", (_request: unknown, response: { statusCode?: number }) => finish(notSent(`T3 refused the WebSocket (HTTP ${response.statusCode})`)));
      ws.on("error", (error: Error) => finish(failure(`T3 WebSocket: ${error.message}`)));
      ws.on("close", () => finish(failure("T3 closed the connection without an answer")));
    });
    return outcome;
  }
}

function withLimit<T>(work: Promise<T>, ms: number, error: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(error()), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function secretFailure(exit: any): string {
  const causes = Array.isArray(exit?.cause) ? exit.cause : [exit?.cause];
  for (const cause of causes) {
    const error = cause?.error;
    if (error?._tag === "SecretRequestError" && typeof error.reason === "string" && SECRET_FAILURES[error.reason]) return SECRET_FAILURES[error.reason]!;
    if (error?._tag === "EnvironmentAuthorizationError") return "T3 did not allow Crew to answer it.";
  }
  return "T3 refused the answer.";
}

function failureText(exit: any): string {
  const causes = Array.isArray(exit?.cause) ? exit.cause : [exit?.cause];
  for (const cause of causes) {
    const message = cause?.error?.message ?? cause?.defect?.message ?? cause?.message;
    if (typeof message === "string" && message) return message;
  }
  return JSON.stringify(exit ?? null).slice(0, 300);
}
