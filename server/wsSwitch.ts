import { type CallSockets, type ClientFrames, parseSwitch } from "./delivery.ts";
import { errorText, UserError } from "./errors.ts";
import { OncePer } from "./oncePer.ts";
import { TEXT } from "./texts.ts";
import type { SwitchTarget } from "./voice/call.ts";

export const SWITCH_UNREADABLE = "That switch could not be read.";
export const SWITCH_UNAVAILABLE = "calls cannot be transferred here";
export const SWITCH_REJECTED_LOG_MS = 60_000;

export type SwitchCalls = {
  get(callId: string): { agentId: string } | null;
  follow?(callId: string): { id: string } | null;
  switchTo?(callId: string, to: SwitchTarget): Promise<void>;
};

export type SwitchDeps<S extends WeakKey> = {
  calls(): SwitchCalls;
  sockets: CallSockets<S>;
  frames: Pick<ClientFrames, "seen" | "accept">;
  send(socket: S, frame: object): void;
  log(kind: string, agentId: string | null, detail: unknown): void;
  now(): number;
};

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export class CallSwitches<S extends WeakKey> {
  private readonly deps: SwitchDeps<S>;
  private readonly running = new Set<string>();
  private readonly rejected: OncePer<S>;

  constructor(deps: SwitchDeps<S>) {
    this.deps = deps;
    this.rejected = new OncePer<S>(SWITCH_REJECTED_LOG_MS, deps.now);
  }

  async handle(socket: S, frame: Record<string, unknown>): Promise<void> {
    const callId = text(frame.callId);
    const clientId = text(frame.clientId) || null;
    const calls = this.deps.calls();
    const agentId = calls.get(callId)?.agentId ?? null;
    if (!this.holds(socket, callId)) return this.reject(socket, agentId, callId, "not this socket's call");
    if (!clientId) return this.reject(socket, agentId, callId, "no clientId");
    const known = this.deps.frames.seen(clientId);
    if (known) return this.deps.send(socket, known);
    if (this.running.has(clientId)) return;
    const to = parseSwitch(frame.to);
    if (!to) {
      this.reject(socket, agentId, callId, "bad switch frame");
      return this.answer(socket, clientId, agentId, SWITCH_UNREADABLE);
    }
    this.running.add(clientId);
    let error: string | null = null;
    try {
      if (!calls.switchTo) throw new UserError(SWITCH_UNAVAILABLE, 503);
      await calls.switchTo(callId, to);
    } catch (caught) {
      error = caught instanceof UserError ? caught.message : TEXT.actionFailed;
      if (!(caught instanceof UserError)) this.deps.log("ws-error", agentId, { frame: "call.switch", error: errorText(caught) });
    } finally {
      this.running.delete(clientId);
    }
    this.answer(socket, clientId, agentId, error);
  }

  private holds(socket: S, callId: string): boolean {
    if (!callId) return false;
    if (this.deps.sockets.get(callId) === socket) return true;
    const current = this.deps.calls().follow?.(callId)?.id;
    return current !== undefined && this.deps.sockets.get(current) === socket;
  }

  private reject(socket: S, agentId: string | null, callId: string, error: string): void {
    if (this.rejected.ok(socket)) this.deps.log("ws-rejected", agentId, { frame: "call.switch", callId: callId || null, error });
  }

  private answer(socket: S, clientId: string, agentId: string | null, error: string | null): void {
    const ack = this.deps.frames.accept(clientId, "call.switch", agentId, error ? { error } : {});
    if (ack) this.deps.send(socket, ack);
  }
}
