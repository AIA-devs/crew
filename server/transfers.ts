import type { IncomingMessage, ServerResponse } from "node:http";
import type { CallControl } from "./actions.ts";
import { AGENT_ID, type Environment } from "./config.ts";
import { flat, fold, frontAgentOf, networkError, readLimited } from "./directory.ts";
import { errorText, UserError } from "./errors.ts";
import { HANDOFF_NAME_MAX, type HandoffAnswer, type HandoffRequest, Handoffs, LANGUAGE, NOTE_MAX } from "./handoff.ts";
import { PEER_HEADER, type PeerChecker } from "./peerKey.ts";
import { readRoom } from "./seats.ts";
import { lookFromKey } from "../web/src/brand/bird.ts";
import { threadIdOf, threadReference } from "./roster.ts";
import { TRANSFER_TEXT } from "./texts.ts";
import type { T3Thread } from "./t3/types.ts";
import type { Arrival, CallPeer, CallView, RoomSeat, SwitchTarget } from "./voice/call.ts";

export { HANDOFF_BODY_MAX, HANDOFF_BODY_MS, HANDOFF_NAME_MAX, HANDOFF_RATE_MAX, HANDOFF_RATE_MS, HANDOFF_STRANGERS_MAX, LAST_WORDS_MAX, NOTE_MAX, TICKET_TTL_MS } from "./handoff.ts";
export type { HandoffAnswer, HandoffRequest } from "./handoff.ts";
export const HANDOFF_TIMEOUT_MS = 25_000;
export const HANDOFF_ANSWER_MAX = 64 * 1024;
const TICKET = /^[A-Za-z0-9_-]{8,128}$/;
const ACTIVE_TASK: ReadonlySet<string> = new Set(["active", "queued"]);

export type TransferCalls = {
  activeCall(agentId: string): CallView | null;
  get?(callId: string): CallView | null;
  handoffRoom?(callId: string): RoomSeat[];
  assertMovable?(callId: string): void;
  speechLanguage?(callId: string): string | null;
  open?(agentId: string, arrival: Arrival): Promise<CallView>;
  abandon?(callId: string, why: string): boolean;
  endSignal?(callId: string): AbortSignal | null;
  transfer?(callId: string, to: { agentId: string; note?: string | null; intro?: string[] }): Promise<CallView>;
  transferAway?(callId: string, to: CallPeer): Promise<string | null | void>;
  assertFree?(agentId: string, holder?: string | null): void;
  holdWords?(callId: string): void;
  returnWords?(callId: string): void;
};

export type TransferAgent = { id: string; name: string; createdBy?: string; projectRoot?: string; sourceThreadId?: string };

export type TransferAgents = {
  readonly list: readonly TransferAgent[];
  has(agentId: string): boolean;
  displayName(agentId: string): string;
};

export type TransferStore = {
  agent(agentId: string): { current_thread_id: string | null; archived_at: string | null } | null;
  agentForThread(threadId: string): string | null;
  sub?(threadId: string): { agent_id: string; state?: string } | null;
};

export type VoiceChatFor = (creatorId: string, threadId: string) => Promise<{ agentId: string; intro: string[]; done?(): void }>;

export type TransfersDeps = {
  environments: readonly Environment[];
  environmentName: string | null;
  frontAgent: string | null;
  allowedOrigins?: string[];
  calls(): TransferCalls;
  agents: TransferAgents;
  resolve(from: string, target: string): string;
  subThread?(agentId: string, ref: string): string | null;
  store: TransferStore;
  t3: { thread(threadId: string): T3Thread | null; link(threadId: string): string; projectIdForRoot?(root: string): string | null };
  voiceChatFor: VoiceChatFor;
  post(agentId: string, body: { text: string; transfer: { from: CallPeer; to: CallPeer } }): void;
  log(kind: string, agentId: string | null, detail: object): void;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  bodyMs?: number;
  peer?: PeerChecker | null;
};

export type TransferInput = { target?: unknown; thread?: unknown; note?: unknown };
type Destination = Omit<CallPeer, "environment"> & { environment?: { name: string; url?: string } };
export type Transferred = { text: string; callId: string; to: Destination };

type Target = { kind: "local"; agentId: string; intro?: string[]; done?(): void } | { kind: "remote"; env: Environment; agentId: string | null };

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function withoutTicket(peer: CallPeer): CallPeer {
  const { ticket: _ticket, ...rest } = peer;
  return rest;
}

export class Transfers {
  meeting?: import("./voice/meeting.ts").Meetings;
  private readonly deps: TransfersDeps;
  private readonly desk: Handoffs;
  private readonly moving = new Set<string>();

  constructor(deps: TransfersDeps) {
    this.deps = deps;
    this.desk = new Handoffs(deps, () => this.front());
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private others(): Environment[] {
    const own = this.deps.environmentName;
    return this.deps.environments.filter((env) => env.name !== own);
  }

  front(): string | null {
    return frontAgentOf(this.deps.frontAgent, this.deps.agents.list);
  }

  checkFront(): void {
    const configured = this.deps.frontAgent;
    if (configured && !this.deps.agents.has(configured)) this.deps.log("front-agent-missing", null, { frontAgent: configured, front: this.front() });
  }

  private name(agentId: string): string {
    return fold(this.deps.agents.displayName(agentId)).slice(0, HANDOFF_NAME_MAX) || agentId;
  }

  private leg(callerId: string, expected?: string): CallView {
    const calls = this.deps.calls();
    const leg = calls.activeCall(callerId);
    if (!leg || leg.status !== "active" || leg.agentId !== callerId || (expected !== undefined && leg.id !== expected)) throw new UserError(TRANSFER_TEXT.notInCall, 409);
    calls.assertMovable?.(leg.id);
    if (expected === undefined && this.moving.has(leg.id)) throw new UserError(TRANSFER_TEXT.alreadyMoving, 409);
    return leg;
  }

  private note(raw: unknown): string | null {
    if (raw !== undefined && raw !== null && typeof raw !== "string") throw new UserError(TRANSFER_TEXT.usage);
    const note = fold(raw ?? "");
    if (note.length > NOTE_MAX) throw new UserError(TRANSFER_TEXT.noteTooLong);
    return note || null;
  }

  async transfer(callerId: string, input: TransferInput): Promise<Transferred> {
    if ((input.target !== undefined && input.target !== null && typeof input.target !== "string") || (input.thread !== undefined && input.thread !== null && typeof input.thread !== "string")) throw new UserError(TRANSFER_TEXT.usage);
    const target = typeof input.target === "string" ? input.target.trim() : "";
    const thread = typeof input.thread === "string" ? input.thread.trim() : "";
    if ((target === "") === (thread === "")) throw new UserError(TRANSFER_TEXT.usage);
    const leg = this.leg(callerId);
    if (leg.floor && this.meeting) return this.meeting.transfer(leg, input);
    const note = this.note(input.note);
    this.moving.add(leg.id);
    try {
      const resolved = thread ? await this.threadTarget(callerId, thread) : this.target(callerId, leg, target);
      const current = this.leg(callerId, leg.id);
      this.notStraightBack(current, resolved);
      return await this.move(callerId, current, resolved, note);
    } finally {
      this.moving.delete(leg.id);
    }
  }

  async switchCall(callId: string, to: SwitchTarget, note: string, ready: () => void = () => {}): Promise<Transferred> {
    if (this.moving.has(callId)) throw new UserError(TRANSFER_TEXT.alreadyMoving, 409);
    this.moving.add(callId);
    try {
      const found = this.deps.calls().get?.(callId) ?? null;
      if (!found || found.status !== "active") throw new UserError(TRANSFER_TEXT.notInCall, 409);
      const callerId = found.agentId;
      this.leg(callerId, callId);
      const clean = this.note(note);
      const resolved = await this.switchTarget(callerId, to);
      const leg = this.leg(callerId, callId);
      this.takes(callerId, resolved);
      ready();
      return await this.move(callerId, leg, resolved, clean);
    } finally {
      this.moving.delete(callId);
    }
  }

  private takes(callerId: string, resolved: Target): void {
    const calls = this.deps.calls();
    if (resolved.kind === "local") {
      calls.assertFree?.(resolved.agentId, callerId);
      return;
    }
    if (this.deps.environmentName === null) throw new UserError(TRANSFER_TEXT.noOwnName, 503);
    if (!calls.transferAway) throw new UserError("calls cannot be transferred here", 503);
  }

  callable(threadId: string): boolean {
    if (!this.listedTask(threadId)) return false;
    try {
      const thread = this.deps.t3.thread(threadId);
      if (!thread || thread.deletedAt) return false;
      const holder = this.deps.store.agentForThread(threadId);
      return holder === null || this.deps.agents.has(holder);
    } catch {
      return false;
    }
  }

  private async move(callerId: string, leg: CallView, resolved: Target, note: string | null): Promise<Transferred> {
    if (resolved.kind === "remote") return this.send(callerId, leg, resolved.env, resolved.agentId, note);
    const done = await this.local(callerId, leg, resolved.agentId, note, resolved.intro);
    this.settled(callerId, resolved.done);
    return done;
  }

  async meetingThread(callerId: string, id: string, owner = true) {
    const target = await this.threadTarget(callerId, id, owner);
    if (target.kind !== "local") throw new UserError(TRANSFER_TEXT.noThread(id), 404);
    return target;
  }

  private async switchTarget(callerId: string, to: SwitchTarget): Promise<Target> {
    const text = (value: unknown): string => {
      if (typeof value !== "string" || !value.trim()) throw new UserError(TRANSFER_TEXT.usage);
      return value.trim();
    };
    if ("threadId" in to) return this.threadTarget(callerId, text(to.threadId), true);
    if (!("environment" in to)) return { kind: "local", agentId: this.deps.resolve(callerId, text(to.agentId)) };
    const server = text(to.environment);
    const agentId = to.agentId === undefined ? "" : text(to.agentId);
    const env = this.serverOf(server);
    if (env) return { kind: "remote", env, agentId: agentId || null };
    if (!this.ownServer(server)) throw this.unknownServer(server);
    if (agentId) return { kind: "local", agentId: this.deps.resolve(callerId, agentId) };
    const front = this.front();
    if (!front) throw new UserError(TRANSFER_TEXT.noFront(this.deps.environmentName ?? server), 409);
    return { kind: "local", agentId: front };
  }

  private unknownServer(name: string): UserError {
    const names = this.others().map((item) => item.name).join(", ") || "none";
    return new UserError(TRANSFER_TEXT.unknownServer(fold(name).slice(0, HANDOFF_NAME_MAX), names), 404);
  }

  private settled(callerId: string, done: (() => void) | undefined): void {
    try {
      done?.();
    } catch (error) {
      this.deps.log("call-transfer-mark-failed", callerId, { error: errorText(error) });
    }
  }

  private serverOf(name: string): Environment | null {
    const key = name.trim().toLowerCase();
    if (!key) return null;
    return this.others().find((env) => env.name.toLowerCase() === key) ?? null;
  }

  private ownServer(name: string): boolean {
    const key = name.trim().toLowerCase();
    const own = this.deps.environmentName;
    return key === "here" || (own !== null && own.toLowerCase() === key);
  }

  private target(callerId: string, leg: CallView, target: string): Target {
    if (target.toLowerCase() === "back") return this.back(callerId, leg);
    const slash = target.indexOf("/");
    const serverPart = slash >= 0 ? target.slice(0, slash) : target;
    const agentPart = slash >= 0 ? target.slice(slash + 1).trim() : "";
    const env = this.serverOf(serverPart);
    if (env) return { kind: "remote", env, agentId: agentPart || null };
    if (slash >= 0) {
      if (this.ownServer(serverPart) && agentPart) return { kind: "local", agentId: this.deps.resolve(callerId, agentPart) };
      throw this.unknownServer(serverPart);
    }
    return { kind: "local", agentId: this.deps.resolve(callerId, target) };
  }

  private back(callerId: string, leg: CallView): Target {
    const { agents } = this.deps;
    const from = leg.from;
    if (from?.environment) {
      const env = this.serverOf(from.environment.name);
      if (env) return { kind: "remote", env, agentId: from.agentId || null };
    } else if (from && from.agentId !== callerId && agents.has(from.agentId)) {
      return { kind: "local", agentId: from.agentId };
    }
    const createdBy = agents.list.find((agent) => agent.id === callerId)?.createdBy;
    if (createdBy && createdBy !== callerId && agents.has(createdBy)) return { kind: "local", agentId: createdBy };
    const front = this.front();
    if (front && front !== callerId) return { kind: "local", agentId: front };
    throw new UserError(TRANSFER_TEXT.nobodyBack, 409);
  }

  private notStraightBack(leg: CallView, target: Target): void {
    const from = leg.from;
    if (!from || leg.transcript.some((line) => line.who === "andrei")) return;
    const same = from.environment ? target.kind === "remote" && target.env.name.toLowerCase() === from.environment.name.toLowerCase() : target.kind === "local" && target.agentId === from.agentId;
    if (same) throw new UserError(TRANSFER_TEXT.straightBack(fold(from.name).slice(0, HANDOFF_NAME_MAX) || from.agentId), 409);
  }

  private threadOf(callerId: string, ref: string): string | null {
    try {
      const sub = this.deps.subThread?.(callerId, ref) ?? null;
      if (sub) return sub;
    } catch {}
    const parsed = threadIdOf(ref);
    if (!parsed) return null;
    if (parsed.environmentId && parsed.environmentId !== threadReference(this.deps.t3.link(parsed.threadId))?.environmentId) return null;
    return parsed.threadId;
  }

  private listedTask(threadId: string): boolean {
    try {
      const sub = this.deps.store.sub?.(threadId);
      return Boolean(sub && ACTIVE_TASK.has(sub.state ?? "") && this.deps.agents.has(sub.agent_id));
    } catch {
      return false;
    }
  }

  private taskOwner(threadId: string): string | null {
    try {
      return this.deps.store.sub?.(threadId)?.agent_id ?? null;
    } catch {
      return null;
    }
  }

  private projectOf(agentId: string): string | null {
    const root = this.deps.agents.list.find((agent) => agent.id === agentId)?.projectRoot;
    const lookup = this.deps.t3.projectIdForRoot;
    if (!root || !lookup) return null;
    try {
      return lookup.call(this.deps.t3, root);
    } catch {
      return null;
    }
  }

  private mayName(callerId: string, thread: T3Thread): boolean {
    const owner = this.taskOwner(thread.threadId);
    if (owner === callerId) return true;
    if (owner !== null && this.front() === callerId) return true;
    const project = this.projectOf(callerId);
    return project !== null && project === thread.projectId;
  }

  private creatorOf(threadId: string, callerId: string): string {
    const owner = this.taskOwner(threadId);
    return owner && this.deps.agents.has(owner) ? owner : callerId;
  }

  private async threadTarget(callerId: string, ref: string, his = false): Promise<Target> {
    const { store, t3 } = this.deps;
    const shown = fold(ref).slice(0, 200);
    const threadId = this.threadOf(callerId, ref);
    if (!threadId || (his && !this.listedTask(threadId))) throw new UserError(TRANSFER_TEXT.noThread(shown), 404);
    const thread = t3.thread(threadId);
    if (!thread) throw new UserError(TRANSFER_TEXT.noThread(shown), 404);
    if (thread.deletedAt) throw new UserError(TRANSFER_TEXT.threadGone, 409);
    const holder = store.agentForThread(threadId);
    if (holder === callerId) throw new UserError(TRANSFER_TEXT.ownThread, 400);
    if (!his && !this.mayName(callerId, thread)) throw new UserError(TRANSFER_TEXT.notYourTask, 403);
    if (holder) {
      if (this.deps.agents.has(holder)) return { kind: "local", agentId: holder };
      throw new UserError(TRANSFER_TEXT.threadGone, 409);
    }
    const chat = await this.deps.voiceChatFor(his ? this.creatorOf(threadId, callerId) : callerId, threadId);
    return { kind: "local", agentId: chat.agentId, intro: chat.intro, ...(chat.done ? { done: chat.done } : {}) };
  }

  private peerOf(agentId: string, callId?: string): CallPeer {
    return { agentId, name: this.name(agentId), ...(callId ? { callId } : {}) };
  }

  private async local(callerId: string, leg: CallView, agentId: string, note: string | null, intro?: string[]): Promise<Transferred> {
    const calls = this.deps.calls();
    if (!calls.transfer) throw new UserError("calls cannot be transferred here", 503);
    const next = await calls.transfer(leg.id, { agentId, note, ...(intro && intro.length > 0 ? { intro } : {}) });
    const from = this.peerOf(callerId, leg.id);
    const to = this.peerOf(agentId, next.id);
    this.notify(callerId, TRANSFER_TEXT.noticeTo(to.name), from, to);
    this.notify(agentId, TRANSFER_TEXT.noticeFrom(from.name, note), from, to);
    return { text: TRANSFER_TEXT.done(to.name), callId: leg.id, to };
  }

  private notify(agentId: string, text: string, from: CallPeer, to: CallPeer): void {
    try {
      this.deps.post(agentId, { text, transfer: { from, to } });
    } catch (error) {
      this.deps.log("call-transfer-notice-failed", agentId, { error: errorText(error) });
    }
  }

  private async send(callerId: string, leg: CallView, env: Environment, agentId: string | null, note: string | null): Promise<Transferred> {
    const own = this.deps.environmentName;
    if (own === null) throw new UserError(TRANSFER_TEXT.noOwnName, 503);
    const calls = this.deps.calls();
    if (!calls.transferAway) throw new UserError("calls cannot be transferred here", 503);
    const body = {
      ...(agentId ? { agentId: fold(agentId).slice(0, HANDOFF_NAME_MAX) } : {}),
      from: { environment: own, agentId: callerId, name: this.name(callerId) },
      note,
      lastWords: null,
      language: this.languageOf(leg.id),
      firstAt: leg.firstAt,
      ...(calls.handoffRoom ? { room: readRoom(calls.handoffRoom(leg.id), { environments: this.deps.environments, sender: this.deps.environments.find((item) => item.name === own) ?? { name: own, url: "" }, now: this.now() }) } : {}),
    };
    const ended = calls.endSignal ? calls.endSignal(leg.id) : undefined;
    if (ended === null || ended?.aborted) throw new UserError(TRANSFER_TEXT.notInCall, 409);
    calls.holdWords?.(leg.id);
    try {
      const answer = await this.post(env, body, ended ?? null).catch((error: unknown) => {
        const over = ended?.aborted === true;
        const reason = over ? "the call ended" : error instanceof UserError ? error.message : networkError(error, this.timeoutMs());
        this.deps.log("call-transfer-failed", callerId, { callId: leg.id, server: env.name, error: reason });
        throw over ? new UserError(TRANSFER_TEXT.endedWhileSending(env.name), 409) : new UserError(TRANSFER_TEXT.notTaken(env.name, reason), 502);
      });
      const to: CallPeer = { agentId: answer.agent.id, name: answer.agent.name, environment: { name: env.name, url: env.url }, ticket: answer.ticket, ...(answer.agent.look ? { look: answer.agent.look } : {}) };
      const said = (await calls.transferAway(leg.id, to)) ?? null;
      const shown = withoutTicket(to);
      this.notify(callerId, TRANSFER_TEXT.noticeTo(`${to.name} on ${env.name}`), this.peerOf(callerId, leg.id), shown);
      const done = TRANSFER_TEXT.done(`${to.name} on ${env.name}`);
      return { text: said ? `${done}\n${TRANSFER_TEXT.movedWords(env.name, said)}` : done, callId: leg.id, to: shown };
    } catch (error) {
      calls.returnWords?.(leg.id);
      throw error;
    }
  }

  private languageOf(callId: string): string | null {
    const language = this.deps.calls().speechLanguage?.(callId) ?? null;
    return language && LANGUAGE.test(language) ? language : null;
  }

  private timeoutMs(): number {
    return this.deps.timeoutMs ?? HANDOFF_TIMEOUT_MS;
  }

  private async post(env: Environment, body: object, ended: AbortSignal | null): Promise<{ ticket: string; agent: { id: string; name: string; look: string | null } }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException("Handoff timed out", "TimeoutError")), this.timeoutMs());
    try {
      return await this.requestHandoff(env, body, ended ? AbortSignal.any([controller.signal, ended]) : controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  private async requestHandoff(env: Environment, body: object, signal: AbortSignal) {
    const fetcher = this.deps.fetch ?? fetch;
    const payload = JSON.stringify(body);
    const peer = this.deps.peer ?? null;
    const response = await fetcher(`${env.url}/api/handoff`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-crew-handoff": "1", ...(peer ? { [PEER_HEADER]: peer.sign("POST", "/api/handoff", env.name, payload) } : {}) },
      body: payload,
      redirect: "error",
      signal,
    });
    const text = await readLimited(response, HANDOFF_ANSWER_MAX);
    let raw: unknown = null;
    let unreadable = false;
    try {
      raw = JSON.parse(text);
    } catch {
      unreadable = true;
    }
    const answer = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    if (response.status !== 200) {
      const said = typeof answer.error === "string" ? flat(answer.error, 300) : "";
      throw new UserError(said || `HTTP ${response.status}`);
    }
    const agent = answer.agent && typeof answer.agent === "object" ? (answer.agent as Record<string, unknown>) : null;
    const id = typeof agent?.id === "string" ? agent.id.trim() : "";
    const name = typeof agent?.name === "string" ? flat(agent.name, HANDOFF_NAME_MAX) : "";
    if (unreadable || answer.ok !== true || typeof answer.ticket !== "string" || !TICKET.test(answer.ticket) || !id || id.length > HANDOFF_NAME_MAX || !AGENT_ID.test(id)) throw new UserError("its answer could not be read");
    const look = typeof agent?.look === "string" && lookFromKey(agent.look) ? agent.look : null;
    return { ticket: answer.ticket, agent: { id, name: name || id, look } };
  }

  handoff(req: IncomingMessage, res: ServerResponse): Promise<void> {
    return this.desk.handoff(req, res);
  }

  receive(request: HandoffRequest): Promise<HandoffAnswer> {
    return this.desk.receive(request);
  }

  callOf(ticket: string): string | null {
    return this.desk.callOf(ticket);
  }

  ticketed(control: CallControl): CallControl {
    return this.desk.ticketed(control);
  }
}
