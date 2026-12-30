import { seatsOf } from "./room.ts";
import { parseTime } from "./time.ts";
import type { CallBody, CallEnvironment, CallOrigin, CallPeer, CallView, Message } from "./types.ts";

export const TRANSFER_LINE_MS = 6000;
export const ARRIVAL_TIMEOUT_MS = 10_000;

const CALL_SEGMENT = "call";

export type Server = { name: string; url: string; current: boolean };
export type LocalMove = { kind: "local"; callId: string; agentId: string; from: string | null; to: string | null };
export type RemoteMove = { kind: "remote"; agentId: string; name: string; server: string; url: string; health: string; ticket: string; look: string | null };
export type Move = LocalMove | RemoteMove;
export type Outcome = Move | { kind: "ended" };
export type ArrivalStart = "auto" | "tap";
export type CallRoute = { agentId: string; ticket: string };
type Owner = { callId: string | null; legs: string[] };
export type TransferNote = { from: string; fromServer: string | null; to: string; server: string | null; at: number };
export type Leg = { agentId: string; callId: string | null; since: number; legs: string[]; firstAt?: number; unspoken: number[]; transfer?: TransferNote };

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function environmentOf(value: unknown): CallEnvironment | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { name, url } = value as { name?: unknown; url?: unknown };
  const n = text(name);
  const u = text(url);
  return n && u ? { name: n, url: u } : undefined;
}

export function peerOf(value: unknown): CallPeer | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const agentId = text(v.agentId);
  if (!agentId) return undefined;
  const callId = text(v.callId);
  const ticket = text(v.ticket);
  const environment = environmentOf(v.environment);
  const look = v.look === null || typeof v.look === "string" ? { look: v.look } : {};
  return { agentId, name: text(v.name) ?? agentId, ...(callId ? { callId } : {}), ...(environment ? { environment } : {}), ...(ticket ? { ticket } : {}), ...look };
}

export function originOf(value: unknown): CallOrigin | undefined {
  const peer = peerOf(value);
  if (!peer) return undefined;
  return { ...peer, note: text((value as { note?: unknown }).note) };
}

export function withPeers(call: CallView): CallView {
  const { from, to, room, firstAt, ...rest } = call;
  const origin = originOf(from);
  const next = peerOf(to);
  const seats = seatsOf(room);
  return { ...rest, ...(origin ? { from: origin } : {}), ...(next ? { to: next } : {}), ...(seats ? { room: seats } : {}), ...(typeof firstAt === "string" ? { firstAt } : {}) };
}

export function callFromBody(m: Message): CallView | null {
  const b = m.body as CallBody | null;
  if (!b || typeof b.callId !== "string") return null;
  return withPeers({
    id: b.callId,
    agentId: m.agentId,
    direction: b.direction,
    status: b.status,
    reason: b.reason ?? null,
    startedAt: b.startedAt ?? m.createdAt,
    endedAt: b.endedAt ?? null,
    transcript: Array.isArray(b.transcript) ? b.transcript : [],
    from: b.from,
    to: b.to,
    room: b.room,
    ...(b.floor ? { floor: b.floor } : {}),
    firstAt: b.firstAt
  });
}

function webUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return url.username || url.password ? null : url;
}

function serverUrl(raw: string): URL | null {
  const url = webUrl(raw);
  return url && !url.search && !url.hash ? url : null;
}

function trimmedPath(url: URL): string {
  return url.pathname.replace(/\/+$/, "");
}

export function knownServer(raw: string, servers: Server[]): Server | null {
  const want = serverUrl(raw);
  if (!want) return null;
  for (const server of servers) {
    const have = serverUrl(server.url);
    if (have && have.origin === want.origin && trimmedPath(have) === trimmedPath(want)) return server;
  }
  return null;
}

export function healthUrl(base: string): string | null {
  const url = serverUrl(base);
  if (!url) return null;
  url.pathname = `${trimmedPath(url)}/healthz`;
  return url.toString();
}

export function remoteTarget(to: CallPeer | undefined, servers: Server[]): RemoteMove | null {
  if (!to?.environment || !to.ticket) return null;
  const server = knownServer(to.environment.url, servers);
  if (!server) return null;
  const url = arrivalUrl(server.url, { agentId: to.agentId, ticket: to.ticket });
  const health = healthUrl(server.url);
  return url && health ? { kind: "remote", agentId: to.agentId, name: to.name, server: server.name, url, health, ticket: to.ticket, look: to.look ?? null } : null;
}

export function ownsLeg(session: Owner | null, callId: string): boolean {
  return !!session?.callId && (session.callId === callId || session.legs.includes(callId));
}

export function transferOf(session: Owner | null, call: CallView, servers: Server[]): Outcome | null {
  const callId = session?.callId;
  if (!session || !callId) return null;
  if (call.id !== callId) {
    if (call.status === "active" && call.from?.callId === callId) return { kind: "local", callId: call.id, agentId: call.agentId, from: call.from.name, to: null };
    return null;
  }
  if (call.status === "active" || call.status === "ringing") return null;
  const to = call.to;
  if (to?.callId && to.callId !== callId && !session.legs.includes(to.callId)) return { kind: "local", callId: to.callId, agentId: to.agentId, from: null, to: to.name };
  return remoteTarget(to, servers) ?? { kind: "ended" };
}

export function arrivalStart(referrer: string, servers: Server[]): ArrivalStart {
  const from = referrer ? webUrl(referrer) : null;
  if (!from) return "tap";
  return servers.some((s) => !s.current && serverUrl(s.url)?.origin === from.origin) ? "auto" : "tap";
}

export function startsWithGreeting(call: Pick<CallView, "from"> | undefined): boolean {
  return !call?.from;
}

export function sameDocument(target: string, here: string): boolean {
  const a = webUrl(target);
  const b = webUrl(here);
  return !!a && !!b && a.origin === b.origin && a.pathname === b.pathname && a.search === b.search;
}

export function moveSession<S extends Leg>(s: S, move: { callId: string; agentId: string }, transfer: TransferNote, firstAt: number): S {
  return {
    ...s,
    agentId: move.agentId,
    callId: move.callId,
    legs: s.callId ? [...s.legs, s.callId] : s.legs,
    firstAt: s.firstAt ?? firstAt,
    unspoken: [],
    transfer
  };
}

export function callSince(session: { since: number; firstAt?: number }, call: { direction: "in" | "out"; startedAt: string; firstAt?: string } | null): number {
  const first = call?.firstAt && call.firstAt !== call.startedAt ? parseTime(call.firstAt) : null;
  if (first !== null) return first;
  if (session.firstAt !== undefined) return session.firstAt;
  return call?.direction === "in" ? (parseTime(call.startedAt) ?? session.since) : session.since;
}

export function otherDeviceCall(call: CallView | null, session: { callId: string | null; legs: string[] } | null): CallView | null {
  if (!call || call.status !== "active") return null;
  if (session && (call.id === session.callId || session.legs.includes(call.id))) return null;
  return call;
}

export function onTheLine(agent: string, server: string | null): string {
  return server ? `${agent} on ${server} is on the line` : `${agent} is on the line`;
}

export function lateTransfer(name: string): string {
  return `The transfer took too long: this is a new call with ${name}.`;
}

export function transferNotice(body: unknown, missed: ReadonlySet<string>): string {
  if (!body || typeof body !== "object") return "";
  const { text: raw, transfer } = body as { text?: unknown; transfer?: { from?: unknown; to?: unknown } };
  const said = typeof raw === "string" ? raw : "";
  const from = peerOf(transfer?.from);
  const to = peerOf(transfer?.to);
  if (!from?.callId || !to?.environment || !missed.has(from.callId)) return said;
  return `The call did not reach ${to.name} on ${to.environment.name}.`;
}

export function wantsServers(session: Owner | null, call: CallView, servers: Server[] | null): boolean {
  if (!session?.callId || call.id !== session.callId || call.status === "active" || call.status === "ringing") return false;
  return !!call.to?.environment && !servers?.length;
}

export function transferLeft(note: { at: number } | undefined, now: number): number {
  return note ? Math.max(0, note.at + TRANSFER_LINE_MS - now) : 0;
}

export function parseCallRoute(hash: string): CallRoute | null {
  const parts = hash.replace(/^#\/?/, "").split("/");
  if (parts.length !== 3 || parts[1] !== CALL_SEGMENT) return null;
  try {
    const agentId = decodeURIComponent(parts[0]);
    const ticket = decodeURIComponent(parts[2]);
    return agentId && ticket ? { agentId, ticket } : null;
  } catch {
    return null;
  }
}

export function chatHash(agentId: string): string {
  return `#/${encodeURIComponent(agentId)}`;
}

export function callRouteHash(route: CallRoute): string {
  return `${chatHash(route.agentId)}/${CALL_SEGMENT}/${encodeURIComponent(route.ticket)}`;
}

export function arrivalUrl(base: string, route: CallRoute): string | null {
  const url = serverUrl(base);
  if (!url) return null;
  url.hash = callRouteHash(route);
  return url.toString();
}
