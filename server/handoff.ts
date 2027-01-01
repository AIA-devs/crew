import { randomBytes } from "node:crypto";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { CallControl } from "./actions.ts";
import { AGENT_ID, type Environment } from "./config.ts";
import { errorText, UserError } from "./errors.ts";
import { fold } from "./fold.ts";
import { hostAllowed, originAllowed } from "./http.ts";
import { PEER_HEADER, type PeerChecker, requestPath } from "./peerKey.ts";
import { answerPeer, jsonObject, ownAddress, readCapped } from "./peerRequest.ts";
import { readRoom } from "./seats.ts";
import { TRANSFER_TEXT } from "./texts.ts";
import type { TransferAgents, TransferCalls } from "./transfers.ts";
import type { CallView, RoomSeat } from "./voice/call.ts";

export const NOTE_MAX = 600;
export const LAST_WORDS_MAX = 600;
export const HANDOFF_NAME_MAX = 60;
export const HANDOFF_RATE_MAX = 10;
export const HANDOFF_STRANGERS_MAX = 30;
export const HANDOFF_RATE_MS = 60_000;
export const HANDOFF_BODY_MAX = 64 * 1024;
export const HANDOFF_BODY_MS = 10_000;
export const TICKET_TTL_MS = 10 * 60_000;
export const LANGUAGE = /^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$/i;
export const FIRST_AT_MAX_MS = 24 * 60 * 60_000;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export type HandoffRequest = { method?: string; path?: string; headers: IncomingHttpHeaders; body(): Promise<unknown>; gone?(): boolean };
export type HandoffAnswer = { status: number; body: Record<string, unknown>; read: boolean };
export type HandoffDeps = {
  environments: readonly Environment[];
  environmentName: string | null;
  allowedOrigins?: string[];
  calls(): TransferCalls;
  agents: TransferAgents;
  log(kind: string, agentId: string | null, detail: object): void;
  now?: () => number;
  bodyMs?: number;
  peer?: PeerChecker | null;
};

type Handoff = { agentId: string | null; from: { environment: Environment; agentId: string; name: string }; note: string | null; lastWords: string | null; language: string | null; room: RoomSeat[]; firstAt: string | null };
type Bucket = { hits: number[]; loggedAt: number | null };
type Answer = Omit<HandoffAnswer, "read">;

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function firstAtOf(raw: unknown, now: number): string | null {
  if (typeof raw !== "string" || raw.length > 40 || !ISO_TIME.test(raw)) return null;
  const at = Date.parse(raw);
  return Number.isFinite(at) && at <= now && now - at <= FIRST_AT_MAX_MS ? new Date(at).toISOString() : null;
}

function refused(status: number, error: string): Answer {
  return { status, body: { ok: false, error } };
}

export class Handoffs {
  private readonly deps: HandoffDeps;
  private readonly front: () => string | null;
  private readonly strangers: Bucket = { hits: [], loggedAt: null };
  private readonly senders = new Map<string, Bucket>();
  private readonly tickets = new Map<string, { callId: string; agentId: string; at: number }>();
  private readonly unclaimed = new Map<string, string | null>();

  constructor(deps: HandoffDeps, front: () => string | null) {
    this.deps = deps;
    this.front = front;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private name(agentId: string): string {
    return fold(this.deps.agents.displayName(agentId)).slice(0, HANDOFF_NAME_MAX) || agentId;
  }

  private others(): Environment[] {
    return this.deps.environments.filter((env) => env.name !== this.deps.environmentName);
  }

  async handoff(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let gone = false;
    res.once("close", () => {
      if (!res.writableEnded) gone = true;
    });
    const body = () => readCapped(req, HANDOFF_BODY_MAX, this.deps.bodyMs ?? HANDOFF_BODY_MS);
    const answer = await this.receive({ method: req.method, path: requestPath(req.url), headers: req.headers, body, gone: () => gone });
    if (!gone) answerPeer(res, answer.status, answer.body);
  }

  async receive(request: HandoffRequest): Promise<HandoffAnswer> {
    const headers = request.headers;
    const peer = this.deps.peer ?? null;
    const early = (status: number, error: string, why: string, read = false): HandoffAnswer => ({ ...(peer ? this.stranger(403, TRANSFER_TEXT.forbidden, why, {}, true) : this.stranger(status, error, why)), read });
    if (header(headers["x-crew-handoff"])?.trim() !== "1") return early(403, TRANSFER_TEXT.forbidden, "header");
    if (request.method !== "POST") return early(405, "use POST", "method");
    if (!hostAllowed(header(headers.host), ownAddress(this.deps.environments, this.deps.environmentName), this.deps.allowedOrigins ?? [])) return early(403, TRANSFER_TEXT.forbidden, "host");
    if (!originAllowed(header(headers.origin), header(headers.host), this.deps.allowedOrigins ?? [])) return early(403, TRANSFER_TEXT.forbidden, "origin");
    const here = this.deps.environmentName;
    if (here === null) return early(503, TRANSFER_TEXT.nameless("This server"), "nameless");
    if (!/^application\/json\b/i.test(header(headers["content-type"])?.trim() ?? "")) return early(400, TRANSFER_TEXT.notJson, "content-type");
    const signature = header(headers[PEER_HEADER]);
    if (peer && !peer.fresh(signature)) return early(403, TRANSFER_TEXT.forbidden, "signature");
    let raw: unknown;
    try {
      raw = await request.body();
    } catch (error) {
      const status = error instanceof UserError ? error.status : 400;
      const why = status === 413 ? `larger than ${HANDOFF_BODY_MAX / 1024} KiB` : status === 408 ? `not complete within ${(this.deps.bodyMs ?? HANDOFF_BODY_MS) / 1000} s` : "not JSON";
      return early(status, TRANSFER_TEXT.unreadable(why), "body", true);
    }
    const bytes = typeof raw === "string" || Buffer.isBuffer(raw) ? raw : null;
    if (peer) {
      const verdict = bytes === null ? "forbidden" : peer.verify(signature, request.method ?? "POST", request.path ?? "/api/handoff", here, bytes);
      if (verdict === "busy") return { ...refused(429, TRANSFER_TEXT.peersBusy), read: true };
      if (verdict !== "ok") return early(403, TRANSFER_TEXT.forbidden, "signature", true);
    }
    const parsed = bytes === null ? raw : jsonObject(bytes);
    if (parsed === null) return { ...this.stranger(400, TRANSFER_TEXT.unreadable("not JSON"), "body"), read: true };
    const handoff = this.parse(parsed);
    if (typeof handoff === "string") return { ...this.stranger(400, TRANSFER_TEXT.unreadable(handoff), "body"), read: true };
    return { ...(await this.arrive(here, handoff, request)), read: true };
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

  private stranger(status: number, error: string, why: string, extra: object = {}, silent = false): Answer {
    if (!this.take(this.strangers, HANDOFF_STRANGERS_MAX)) {
      this.logRefusal(this.strangers, null, { status: silent ? 403 : 429, why, ...extra });
      return silent ? refused(403, TRANSFER_TEXT.forbidden) : refused(429, TRANSFER_TEXT.tooMany);
    }
    this.logRefusal(this.strangers, null, { status, why, ...(status === 403 ? {} : { error }), ...extra });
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
      const room = readRoom(body.room, { environments: this.deps.environments, sender: env, now: this.now() });
      return { agentId, from: { environment: env, agentId: fromAgent, name }, note, lastWords, language, room, firstAt: firstAtOf(body.firstAt, this.now()) };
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
    const sender = { fromEnvironment: env.name };
    const agentId = handoff.agentId ? this.findAgent(handoff.agentId) : this.front();
    if (!agentId) return handoff.agentId ? this.stranger(404, TRANSFER_TEXT.noAgent(handoff.agentId, here), "agent", sender) : this.stranger(409, TRANSFER_TEXT.noFront(here), "front", sender);
    const calls = this.deps.calls();
    if (!calls.open) return this.stranger(503, "calls cannot be transferred here", "calls", sender);
    if (request.gone?.()) return this.stranger(400, TRANSFER_TEXT.senderGone, "gone", sender);
    const key = env.name.toLowerCase();
    if (this.unclaimed.get(key) === null) return this.stranger(409, TRANSFER_TEXT.handoffBusy(env.name), "busy", sender);
    const bucket = this.bucketOf(env.name);
    if (!this.take(bucket, HANDOFF_RATE_MAX)) return this.refuse(bucket, env.name, 429, TRANSFER_TEXT.tooMany);
    this.reserve(key);
    let leg: CallView;
    try {
      leg = await calls.open(agentId, { from: { agentId: handoff.from.agentId, name: handoff.from.name, environment: { name: env.name, url: env.url } }, note: handoff.note, lastWords: handoff.lastWords, language: handoff.language, room: handoff.room, ...(handoff.firstAt ? { firstAt: handoff.firstAt } : {}) });
    } catch (error) {
      this.release(key);
      if (error instanceof UserError) return this.refuse(bucket, env.name, error.status, error.message, agentId);
      this.deps.log("handoff-failed", agentId, { error: errorText(error) });
      return refused(500, TRANSFER_TEXT.failed);
    }
    if (request.gone?.()) {
      this.release(key);
      this.abandon(leg.id);
      this.deps.log("handoff-cancelled", agentId, { callId: leg.id, fromEnvironment: env.name });
      return refused(400, TRANSFER_TEXT.senderGone);
    }
    const ticket = this.issue(leg.id, agentId);
    this.unclaimed.set(key, leg.id);
    this.deps.log("call-transfer-arrived", agentId, { callId: leg.id, fromEnvironment: env.name, fromAgent: handoff.from.agentId, noteChars: handoff.note?.length ?? 0 });
    return { status: 200, body: { ok: true, ticket, agent: { id: agentId, name: this.name(agentId), ...(leg.room?.[0]?.look ? { look: leg.room[0].look } : {}) }, environment: here } };
  }

  private reserve(key: string): void {
    const previous = this.unclaimed.get(key);
    this.unclaimed.set(key, null);
    if (previous) this.abandon(previous);
  }

  private release(key: string): void {
    if (this.unclaimed.get(key) === null) this.unclaimed.delete(key);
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
