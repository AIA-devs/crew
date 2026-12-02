import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import WebSocket from "ws";
import type { T3Cli } from "./cli.ts";

export class T3OrganizeError extends Error {}

export class T3RefusedError extends T3OrganizeError {}

export class T3NotSentError extends T3OrganizeError {}

export type DispatchMode = { type: "queue_after_active" } | { type: "start_immediately" } | { type: "steer" } | { type: "restart_active"; targetRunId: string };

type Session = { id: string; token: string; expiresAt: number };

export type UploadImage = { type: "image"; name: string; mimeType: string; sizeBytes: number; dataUrl: string };

export type DispatchOutcome = { attached: number; attachError?: string };

type Persist = { threadId: string; messageId: string; attachments: UploadImage[] };

const RENEW_BEFORE_MS = 3_600_000;
const SESSION_LABEL = "Crew";
const SEND_TIMEOUT_MS = 3_000;
const IMAGE_SEND_TIMEOUT_MS = 20_000;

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

  constructor(opts: { cli: T3Cli; runtimeFile: string; timeoutMs?: number; sendTimeoutMs?: number; now?: () => number }) {
    this.cli = opts.cli;
    this.runtimeFile = opts.runtimeFile;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.sendTimeoutMs = opts.sendTimeoutMs ?? Math.min(SEND_TIMEOUT_MS, this.timeoutMs);
    this.now = opts.now ?? Date.now;
  }

  get healthy(): boolean {
    return this.lastError === null;
  }

  failedWithin(ms: number): boolean {
    return this.lastError !== null && this.now() - this.lastErrorAt < ms;
  }

  settle(threadId: string, expectedLatestRunId: string): Promise<void> {
    return this.serial(() => this.command({ type: "thread.settle", commandId: `crew:settle:${randomUUID()}`, threadId, expectedLatestRunId }));
  }

  createThread(input: { threadId: string; projectId: string; title: string; modelSelection: Record<string, unknown>; branch?: string | null; worktreePath?: string | null }): Promise<void> {
    return this.serial(() =>
      this.command({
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

  sendMessage(input: { threadId: string; messageId: string; text: string; mode: DispatchMode; modelSelection?: Record<string, unknown>; images?: UploadImage[] }): Promise<DispatchOutcome> {
    const images = input.images ?? [];
    return this.dispatch(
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
    return this.serial(() => this.command({ type: "thread.archive", commandId: `crew:archive:${randomUUID()}`, threadId }));
  }

  stop(threadId: string, reason: string): Promise<void> {
    return this.serial(() => this.command({ type: "thread.stop", commandId: `crew:stop:${randomUUID()}`, threadId, reason }));
  }

  setModelSelection(threadId: string, modelSelection: Record<string, unknown>): Promise<void> {
    return this.serial(() => this.command({ type: "thread.model-selection.set", commandId: `crew:model:${randomUUID()}`, threadId, modelSelection }));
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

  private async command(command: Record<string, unknown>): Promise<void> {
    await this.dispatch(command);
  }

  private async dispatch(command: Record<string, unknown>, limitMs = this.timeoutMs, persist: Persist | null = null): Promise<DispatchOutcome> {
    try {
      const outcome = await this.dispatchOnce(command, limitMs, persist);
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

  private async dispatchOnce(command: Record<string, unknown>, limitMs: number, persist: Persist | null): Promise<DispatchOutcome> {
    const started = this.now();
    const left = () => Math.max(1, limitMs - (this.now() - started));
    const notSent = (detail: string) => new T3NotSentError(`${command.type}: ${detail}`);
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
      const failure = (detail: string) => (sent ? new T3OrganizeError(`${command.type}: ${detail}`) : notSent(detail));
      const timer = setTimeout(() => finish(failure(`T3 did not answer in ${(limitMs / 1000).toFixed(limitMs < 10_000 ? 1 : 0)} s`)), left());
      const sendCommand = (payload: Record<string, unknown>) => {
        sent = true;
        ws.send(JSON.stringify({ _tag: "Request", id: "1", tag: "orchestration.dispatchCommand", payload, headers: [] }));
      };
      ws.on("open", () => {
        if (persist) ws.send(JSON.stringify({ _tag: "Request", id: "persist", tag: "assets.persistChatAttachments", payload: persist, headers: [] }));
        else sendCommand(command);
      });
      ws.on("message", (data: WebSocket.RawData) => {
        let frame: any;
        try {
          frame = JSON.parse(data.toString());
        } catch {
          return;
        }
        for (const message of Array.isArray(frame) ? frame : [frame]) {
          if (message?._tag !== "Exit") continue;
          if (message.requestId === "persist" && !sent) {
            const stored = message.exit?._tag === "Success" ? message.exit.value?.attachments : null;
            if (Array.isArray(stored) && stored.length > 0) {
              outcome.attached = stored.length;
              sendCommand({ ...command, attachments: stored });
            } else {
              outcome.attachError = message.exit?._tag === "Success" ? "T3 stored no attachments" : failureText(message.exit);
              sendCommand(command);
            }
            continue;
          }
          if (message.requestId !== "1") continue;
          if (message.exit?._tag === "Success") finish(null);
          else finish(new T3RefusedError(`${command.type}: ${failureText(message.exit)}`));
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

function failureText(exit: any): string {
  const causes = Array.isArray(exit?.cause) ? exit.cause : [exit?.cause];
  for (const cause of causes) {
    const message = cause?.error?.message ?? cause?.defect?.message ?? cause?.message;
    if (typeof message === "string" && message) return message;
  }
  return JSON.stringify(exit ?? null).slice(0, 300);
}
