import { randomBytes } from "node:crypto";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { CallControl } from "./actions.ts";
import { readBody, sendJson } from "./api.ts";
import { AGENT_ID, type Environment } from "./config.ts";
import { flat, fold, frontAgentOf, networkError, readLimited } from "./directory.ts";
import { errorText, UserError } from "./errors.ts";
import { originAllowed } from "./http.ts";
import { threadIdOf, threadReference } from "./roster.ts";
import { TRANSFER_TEXT } from "./texts.ts";
import type { T3Thread } from "./t3/types.ts";
import type { Arrival, CallPeer, CallView } from "./voice/call.ts";

export const NOTE_MAX = 600;
export const LAST_WORDS_MAX = 600;
export const HANDOFF_NAME_MAX = 60;
export const HANDOFF_TIMEOUT_MS = 25_000;
export const HANDOFF_RATE_MAX = 10;
export const HANDOFF_STRANGERS_MAX = 30;
export const HANDOFF_RATE_MS = 60_000;
export const HANDOFF_ANSWER_MAX = 64 * 1024;
export const TICKET_TTL_MS = 10 * 60_000;
const LANGUAGE = /^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$/i;
const TICKET = /^[A-Za-z0-9_-]{8,128}$/;
const HOST = /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/;
const LOOPBACK: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type TransferCalls = {
  activeCall(agentId: string): CallView | null;
  assertMovable?(callId: string): void;
  speechLanguage?(callId: string): string | null;
  open?(agentId: string, arrival: Arrival): Promise<CallView>;
  abandon?(callId: string, why: string): boolean;
  transfer?(callId: string, to: { agentId: string; note?: string | null; intro?: string[] }): Promise<CallView>;
  transferAway?(callId: string, to: CallPeer): Promise<void>;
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
  sub?(threadId: string): { agent_id: string } | null;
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
};

export type TransferInput = { target?: unknown; thread?: unknown; note?: unknown };
export type Transferred = { text: string; callId: string; to: CallPeer };
export type HandoffRequest = { method?: string; headers: IncomingHttpHeaders; body(): Promise<unknown>; gone?(): boolean };
export type HandoffAnswer = { status: number; body: Record<string, unknown>; read: boolean };

type Target = { kind: "local"; agentId: string; intro?: string[]; done?(): void } | { kind: "remote"; env: Environment; agentId: string | null };
type Handoff = { agentId: string | null; from: { environment: Environment; agentId: string; name: string }; note: string | null; lastWords: string | null; language: string | null };
type Bucket = { hits: number[]; loggedAt: number | null };
type Answer = Omit<HandoffAnswer, "read">;

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function lastWordsOf(call: CallView): string | null {
  const text = call.transcript.findLast((line) => line.who === "andrei")?.text;
  const clean = text ? fold(text) : "";
  if (!clean) return null;
  return clean.length > LAST_WORDS_MAX ? `…${clean.slice(clean.length - LAST_WORDS_MAX + 1).trimStart()}` : clean;
}

function refused(status: number, error: string): Answer {
  return { status, body: { ok: false, error } };
}

function hostnameOf(url: string): string | null {
  return URL.canParse(url) ? new URL(url).hostname.toLowerCase() : null;
}

function withoutTicket(peer: CallPeer): CallPeer {
  const { ticket: _ticket, ...rest } = peer;
  return rest;
}

export class Transfers {
  private readonly deps: TransfersDeps;
  private readonly strangers: Bucket = { hits: [], loggedAt: null };
  private readonly senders = new Map<string, Bucket>();
  private readonly tickets = new Map<string, { callId: string; agentId: string; at: number }>();
  private readonly unclaimed = new Map<string, string>();
  private readonly moving = new Set<string>();

  constructor(deps: TransfersDeps) {
    this.deps = deps;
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
    const note = this.note(input.note);
    this.moving.add(leg.id);
    try {
      const resolved = thread ? await this.threadTarget(callerId, thread) : this.target(callerId, leg, target);
      const current = this.leg(callerId, leg.id);
      this.notStraightBack(current, resolved);
      if (resolved.kind === "remote") return await this.send(callerId, current, resolved.env, resolved.agentId, note);
      const done = await this.local(callerId, current, resolved.agentId, note, resolved.intro);
      this.settled(callerId, resolved.done);
      return done;
    } finally {
      this.moving.delete(leg.id);
    }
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
      const names = this.others().map((item) => item.name).join(", ") || "none";
      throw new UserError(TRANSFER_TEXT.unknownServer(fold(serverPart).slice(0, HANDOFF_NAME_MAX), names), 404);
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
    const same = from.environment
      ? target.kind === "remote" && target.env.name.toLowerCase() === from.environment.name.toLowerCase() && target.agentId?.toLowerCase() === from.agentId.toLowerCase()
      : target.kind === "local" && target.agentId === from.agentId;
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

  private async threadTarget(callerId: string, ref: string): Promise<Target> {
    const { store, t3 } = this.deps;
    const shown = fold(ref).slice(0, 200);
    const threadId = this.threadOf(callerId, ref);
    if (!threadId) throw new UserError(TRANSFER_TEXT.noThread(shown), 404);
    const thread = t3.thread(threadId);
    if (!thread) throw new UserError(TRANSFER_TEXT.noThread(shown), 404);
    if (thread.deletedAt) throw new UserError(TRANSFER_TEXT.threadGone, 409);
    const holder = store.agentForThread(threadId);
    if (holder === callerId) throw new UserError(TRANSFER_TEXT.ownThread, 400);
    if (!this.mayName(callerId, thread)) throw new UserError(TRANSFER_TEXT.notYourTask, 403);
    if (holder) {
      if (this.deps.agents.has(holder)) return { kind: "local", agentId: holder };
      throw new UserError(TRANSFER_TEXT.threadGone, 409);
    }
    const chat = await this.deps.voiceChatFor(callerId, threadId);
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
      lastWords: lastWordsOf(leg),
      language: this.languageOf(leg.id),
    };
    const answer = await this.post(env, body).catch((error: unknown) => {
      const reason = error instanceof UserError ? error.message : networkError(error, this.timeoutMs());
      this.deps.log("call-transfer-failed", callerId, { callId: leg.id, server: env.name, error: reason });
      throw new UserError(TRANSFER_TEXT.notTaken(env.name, reason), 502);
    });
    const to: CallPeer = { agentId: answer.agent.id, name: answer.agent.name, environment: { name: env.name, url: env.url }, ticket: answer.ticket };
    await calls.transferAway(leg.id, to);
    const shown = withoutTicket(to);
    this.notify(callerId, TRANSFER_TEXT.noticeTo(`${to.name} on ${env.name}`), this.peerOf(callerId, leg.id), shown);
    return { text: TRANSFER_TEXT.done(`${to.name} on ${env.name}`), callId: leg.id, to: shown };
  }

  private languageOf(callId: string): string | null {
    const language = this.deps.calls().speechLanguage?.(callId) ?? null;
    return language && LANGUAGE.test(language) ? language : null;
  }

  private timeoutMs(): number {
    return this.deps.timeoutMs ?? HANDOFF_TIMEOUT_MS;
  }

  private async post(env: Environment, body: object): Promise<{ ticket: string; agent: { id: string; name: string } }> {
    const fetcher = this.deps.fetch ?? fetch;
    const response = await fetcher(`${env.url}/api/handoff`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-crew-handoff": "1" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs()),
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
    return { ticket: answer.ticket, agent: { id, name: name || id } };
  }

  async handoff(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let gone = false;
    res.once("close", () => {
      if (!res.writableEnded) gone = true;
    });
    const answer = await this.receive({ method: req.method, headers: req.headers, body: () => readBody(req), gone: () => gone });
    if (!answer.read) req.resume();
    if (!gone) sendJson(res, answer.status, answer.body);
  }

  async receive(request: HandoffRequest): Promise<HandoffAnswer> {
    const headers = request.headers;
    if (header(headers["x-crew-handoff"])?.trim() !== "1") return { ...this.stranger(403, TRANSFER_TEXT.forbidden, "header"), read: false };
    if (request.method !== "POST") return { ...this.stranger(405, "use POST", "method"), read: false };
    if (!this.hostAllowed(header(headers.host))) return { ...this.stranger(403, TRANSFER_TEXT.forbidden, "host"), read: false };
    if (!originAllowed(header(headers.origin), header(headers.host), this.deps.allowedOrigins ?? [])) return { ...this.stranger(403, TRANSFER_TEXT.forbidden, "origin"), read: false };
    const here = this.deps.environmentName;
    if (here === null) return { ...this.stranger(503, TRANSFER_TEXT.nameless("This server"), "nameless"), read: false };
    if (!/^application\/json\b/i.test(header(headers["content-type"])?.trim() ?? "")) return { ...this.stranger(400, TRANSFER_TEXT.notJson, "content-type"), read: false };
    let raw: unknown;
    try {
      raw = await request.body();
    } catch (error) {
      const status = error instanceof UserError ? error.status : 400;
      return { ...this.stranger(status, TRANSFER_TEXT.unreadable(status === 413 ? "too large" : "not JSON"), "body"), read: true };
    }
    const handoff = this.parse(raw);
    if (typeof handoff === "string") return { ...this.stranger(400, TRANSFER_TEXT.unreadable(handoff), "body"), read: true };
    return { ...(await this.arrive(here, handoff, request)), read: true };
  }

  private hostAllowed(value: string | undefined): boolean {
    if (value === undefined) return true;
    const host = value.trim().toLowerCase();
    if (!HOST.test(host)) return false;
    const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]!;
    if (LOOPBACK.has(name)) return true;
    const own = this.deps.environments.find((env) => env.name === this.deps.environmentName)?.url;
    return [...(own ? [own] : []), ...(this.deps.allowedOrigins ?? [])].some((url) => hostnameOf(url) === name);
  }

  private take(bucket: Bucket, max: number): boolean {
    const now = this.now();
    while (bucket.hits.length > 0 && now - bucket.hits[0]! >= HANDOFF_RATE_MS) bucket.hits.shift();
    if (bucket.hits.length >= max) return false;
    bucket.hits.push(now);
    return true;
  }

  private logRefusal(bucket: Bucket, agentId: string | null, detail: object): void {
    const now = this.now();
    if (bucket.loggedAt !== null && now - bucket.loggedAt < HANDOFF_RATE_MS) return;
    bucket.loggedAt = now;
    this.deps.log("handoff-refused", agentId, detail);
  }

  private stranger(status: number, error: string, why: string): Answer {
    if (!this.take(this.strangers, HANDOFF_STRANGERS_MAX)) {
      this.logRefusal(this.strangers, null, { status: 429, why });
      return refused(429, TRANSFER_TEXT.tooMany);
    }
    this.logRefusal(this.strangers, null, { status, why, ...(status === 403 ? {} : { error }) });
    return refused(status, error);
  }

  private bucketOf(server: string): Bucket {
    const key = server.toLowerCase();
    const found = this.senders.get(key);
    if (found) return found;
    const made: Bucket = { hits: [], loggedAt: null };
    this.senders.set(key, made);
    return made;
  }

  private refuse(bucket: Bucket, server: string, status: number, error: string, agentId: string | null = null): Answer {
    this.logRefusal(bucket, agentId, { status, error, fromEnvironment: server });
    return refused(status, error);
  }

  private parse(raw: unknown): Handoff | string {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "not an object";
    const body = raw as Record<string, unknown>;
    const text = (value: unknown, field: string, max: number, required: boolean): string | null => {
      if (value === undefined || value === null) {
        if (required) throw new Error(`${field} is missing`);
        return null;
      }
      if (typeof value !== "string") throw new Error(`${field} is not text`);
      const clean = fold(value);
      if (clean.length > max) throw new Error(`${field} is longer than ${max} characters`);
      if (required && !clean) throw new Error(`${field} is empty`);
      return clean || null;
    };
    try {
      const agentId = text(body.agentId, "agentId", HANDOFF_NAME_MAX, false);
      const from = body.from && typeof body.from === "object" && !Array.isArray(body.from) ? (body.from as Record<string, unknown>) : null;
      if (!from) return "from is missing";
      const environment = text(from.environment, "from.environment", HANDOFF_NAME_MAX, true)!;
      const env = this.others().find((item) => item.name.toLowerCase() === environment.toLowerCase());
      if (!env) return "from.environment is not another server of this server's CREW_ENVIRONMENTS";
      const fromAgent = text(from.agentId, "from.agentId", HANDOFF_NAME_MAX, true)!;
      if (!AGENT_ID.test(fromAgent)) return "from.agentId is not an agent id";
      const name = text(from.name, "from.name", HANDOFF_NAME_MAX, true)!;
      const note = text(body.note, "note", NOTE_MAX, false);
      const lastWords = text(body.lastWords, "lastWords", LAST_WORDS_MAX, false);
      const language = text(body.language, "language", 16, false);
      if (language !== null && !LANGUAGE.test(language)) return "language is not a language tag";
      return { agentId, from: { environment: env, agentId: fromAgent, name }, note, lastWords, language };
    } catch (error) {
      return errorText(error);
    }
  }

  private findAgent(wanted: string): string | null {
    const { agents } = this.deps;
    if (agents.has(wanted)) return wanted;
    const key = wanted.toLowerCase();
    return agents.list.find((agent) => agent.id.toLowerCase() === key)?.id ?? agents.list.find((agent) => this.name(agent.id).toLowerCase() === key || agent.name.toLowerCase() === key)?.id ?? null;
  }

  private async arrive(here: string, handoff: Handoff, request: HandoffRequest): Promise<Answer> {
    const env = handoff.from.environment;
    const bucket = this.bucketOf(env.name);
    if (!this.take(bucket, HANDOFF_RATE_MAX)) return this.refuse(bucket, env.name, 429, TRANSFER_TEXT.tooMany);
    const agentId = handoff.agentId ? this.findAgent(handoff.agentId) : this.front();
    if (!agentId) return handoff.agentId ? this.refuse(bucket, env.name, 404, TRANSFER_TEXT.noAgent(handoff.agentId, here)) : this.refuse(bucket, env.name, 409, TRANSFER_TEXT.noFront(here));
    const calls = this.deps.calls();
    if (!calls.open) return this.refuse(bucket, env.name, 503, "calls cannot be transferred here", agentId);
    this.dropUnclaimed(env.name);
    if (request.gone?.()) return this.refuse(bucket, env.name, 400, TRANSFER_TEXT.senderGone, agentId);
    let leg: CallView;
    try {
      leg = await calls.open(agentId, { from: { agentId: handoff.from.agentId, name: handoff.from.name, environment: { name: env.name, url: env.url } }, note: handoff.note, lastWords: handoff.lastWords, language: handoff.language });
    } catch (error) {
      if (error instanceof UserError) return this.refuse(bucket, env.name, error.status, error.message, agentId);
      this.deps.log("handoff-failed", agentId, { error: errorText(error) });
      return refused(500, TRANSFER_TEXT.failed);
    }
    if (request.gone?.()) {
      this.abandon(leg.id);
      this.deps.log("handoff-cancelled", agentId, { callId: leg.id, fromEnvironment: env.name });
      return refused(400, TRANSFER_TEXT.senderGone);
    }
    const ticket = this.issue(leg.id, agentId);
    this.unclaimed.set(env.name.toLowerCase(), leg.id);
    this.deps.log("call-transfer-arrived", agentId, { callId: leg.id, fromEnvironment: env.name, fromAgent: handoff.from.agentId, noteChars: handoff.note?.length ?? 0 });
    return { status: 200, body: { ok: true, ticket, agent: { id: agentId, name: this.name(agentId) }, environment: here } };
  }

  private dropUnclaimed(server: string): void {
    const key = server.toLowerCase();
    const callId = this.unclaimed.get(key);
    if (!callId) return;
    this.unclaimed.delete(key);
    this.abandon(callId);
  }

  private abandon(callId: string): void {
    for (const [ticket, entry] of this.tickets) if (entry.callId === callId) this.tickets.delete(ticket);
    try {
      this.deps.calls().abandon?.(callId, "cancelled");
    } catch (error) {
      this.deps.log("handoff-cancel-failed", null, { callId, error: errorText(error) });
    }
  }

  private issue(callId: string, agentId: string): string {
    const now = this.now();
    for (const [ticket, entry] of this.tickets) if (now - entry.at > TICKET_TTL_MS) this.tickets.delete(ticket);
    const ticket = randomBytes(16).toString("base64url");
    this.tickets.set(ticket, { callId, agentId, at: now });
    return ticket;
  }

  callOf(ticket: string): string | null {
    const entry = this.tickets.get(ticket);
    if (!entry) return null;
    if (this.now() - entry.at > TICKET_TTL_MS) {
      this.tickets.delete(ticket);
      return null;
    }
    return entry.callId;
  }

  private claimed(ticket: string, callId: string): void {
    this.tickets.delete(ticket);
    for (const [server, held] of this.unclaimed) if (held === callId) this.unclaimed.delete(server);
  }

  ticketed(control: CallControl): CallControl {
    return {
      ring: (agentId, reason) => control.ring(agentId, reason),
      activeCall: (agentId) => control.activeCall(agentId),
      ...(control.start ? { start: (agentId: string) => control.start!(agentId) } : {}),
      get: (callId) => control.get?.(this.callOf(callId) ?? callId) ?? null,
      ...(control.follow ? { follow: (callId: string) => control.follow!(callId) } : {}),
      ...(control.typed ? { typed: (callId: string, text: string) => control.typed!(callId, text) } : {}),
      claim: (ticket) => {
        const callId = this.callOf(ticket);
        if (!callId) return null;
        const claimed = control.claim?.(callId) ?? null;
        if (claimed) this.claimed(ticket, callId);
        return claimed;
      },
      ...(control.transfer ? { transfer: (callId: string, to: { agentId: string; note?: string | null; intro?: string[] }) => control.transfer!(callId, to) } : {}),
    };
  }
}
