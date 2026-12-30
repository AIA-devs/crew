import assert from "node:assert/strict";
import { UserError } from "../server/errors.ts";
import type { PeerChecker } from "../server/peerKey.ts";
import type { T3Thread } from "../server/t3/types.ts";
import { type TransferCalls, Transfers, type TransfersDeps } from "../server/transfers.ts";
import type { Arrival, CallPeer, CallView, RoomSeat } from "../server/voice/call.ts";

export const NOT_IN_CALL = "You are not in a live call: crew transfer moves a live call.";
export const MOVING = "This call is already being transferred.";
export const NOT_YOURS = "That thread is not one of your tasks.";
export const DONE_TAIL = ". He hears them now, not you: nothing more you write in this call is spoken. Write what matters from this call into memory, then end this turn with (silent).";
export const ENVIRONMENTS = [
  { name: "Box", url: "https://box.example.ts.net" },
  { name: "Mac", url: "https://mac.example.ts.net:8443" },
];
export const TICKET = "Tk_0123456789abcdefghijk";
export const NEL = String.fromCodePoint(0x85);
export const RLO = String.fromCodePoint(0x202e);
export const LINE = String.fromCodePoint(0x2028);
export const KEY = Buffer.alloc(32, 9);

export type Leg = CallView & { hidden?: boolean; moving?: boolean; language?: string | null };

export class FakeCalls implements TransferCalls {
  readonly legs = new Map<string, Leg>();
  readonly opened: { agentId: string; arrival: Arrival }[] = [];
  readonly transfers: { callId: string; to: { agentId: string; note?: string | null; intro?: string[] } }[] = [];
  readonly away: { callId: string; to: CallPeer }[] = [];
  readonly abandoned: { callId: string; why: string }[] = [];
  readonly rooms = new Map<string, RoomSeat[]>();
  readonly trail: string[] = [];
  said: string | null = null;
  openError: Error | null = null;
  onOpen: (() => void) | null = null;
  openGate: Promise<void> | null = null;
  private readonly ends = new Map<string, AbortController>();
  private seq = 0;

  add(agentId: string, extra: Partial<Leg> = {}): Leg {
    this.seq += 1;
    const leg: Leg = { id: `c${this.seq}`, agentId, direction: "in", status: "active", reason: null, startedAt: new Date(this.seq * 1000).toISOString(), firstAt: new Date(this.seq * 1000).toISOString(), endedAt: null, transcript: [], ...extra };
    this.legs.set(leg.id, leg);
    return leg;
  }

  get(callId: string): CallView | null {
    const leg = this.legs.get(callId);
    return leg ? { ...leg } : null;
  }

  handoffRoom(callId: string): RoomSeat[] {
    return this.rooms.get(callId) ?? [];
  }

  activeCall(agentId: string): CallView | null {
    const found = [...this.legs.values()].filter((leg) => leg.agentId === agentId && (leg.status === "active" || leg.status === "ringing")).at(-1);
    return found ? { ...found } : null;
  }

  assertMovable(callId: string): void {
    const leg = this.legs.get(callId);
    if (!leg || leg.status !== "active" || leg.hidden) throw new UserError(NOT_IN_CALL, 409);
    if (leg.moving) throw new UserError(MOVING, 409);
  }

  speechLanguage(callId: string): string | null {
    return this.legs.get(callId)?.language ?? null;
  }

  endSignal(callId: string): AbortSignal | null {
    const leg = this.legs.get(callId);
    if (!leg || leg.status !== "active") return null;
    const found = this.ends.get(callId) ?? new AbortController();
    this.ends.set(callId, found);
    return found.signal;
  }

  end(callId: string): void {
    const leg = this.legs.get(callId);
    if (leg) leg.status = "ended";
    this.ends.get(callId)?.abort();
  }

  async open(agentId: string, arrival: Arrival): Promise<CallView> {
    this.opened.push({ agentId, arrival });
    this.onOpen?.();
    if (this.openGate) await this.openGate;
    if (this.openError) throw this.openError;
    if (this.activeCall(agentId)) throw new UserError(`${agentId} is already in a call.`, 409);
    return { ...this.add(agentId, { hidden: true, from: { ...arrival.from, note: arrival.note } }) };
  }

  abandon(callId: string, why: string): boolean {
    this.abandoned.push({ callId, why });
    const leg = this.legs.get(callId);
    if (!leg?.hidden || leg.status !== "active") return false;
    leg.status = "ended";
    return true;
  }

  async transfer(callId: string, to: { agentId: string; note?: string | null; intro?: string[] }): Promise<CallView> {
    this.assertMovable(callId);
    const leg = this.legs.get(callId)!;
    if (to.agentId === leg.agentId) throw new UserError("You already hold this call.", 400);
    this.transfers.push({ callId, to });
    if (this.openError) throw this.openError;
    leg.moving = true;
    return { ...this.add(to.agentId, { hidden: true }) };
  }

  async transferAway(callId: string, to: CallPeer): Promise<string | null> {
    this.assertMovable(callId);
    this.away.push({ callId, to });
    this.legs.get(callId)!.moving = true;
    return this.said;
  }

  assertFree(agentId: string, holder: string | null = null): void {
    this.trail.push(`free ${agentId}`);
    if (agentId === holder) throw new UserError("You already hold this call.", 400);
    if (this.activeCall(agentId)) throw new UserError(`${agentId} is already in a call.`, 409);
  }

  holdWords(callId: string): void {
    this.trail.push(`hold ${callId}`);
  }

  returnWords(callId: string): void {
    this.trail.push(`return ${callId}`);
  }
}

export type Sent = { url: string; init: RequestInit; body: Record<string, unknown> };
export type Agent = { id: string; name: string; createdBy?: string; projectRoot?: string; sourceThreadId?: string };

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function thread(threadId: string, extra: Partial<T3Thread> = {}): T3Thread {
  return { threadId, projectId: "p-alpha", title: "Release checklist", model: "m", worktreePath: null, branch: null, link: `https://app.t3.codes/threads/env-1/${threadId}`, createdAt: "2026-12-01T09:00:00.000Z", archivedAt: null, deletedAt: null, settled: "settled", limitAutoResume: false, ...extra };
}

export function harness(opts: { environmentName?: string | null; environments?: { name: string; url: string }[]; frontAgent?: string | null; agents?: Agent[]; answer?: (sent: Sent) => Promise<Response> | Response; realFetch?: boolean; timeoutMs?: number; bodyMs?: number; allowedOrigins?: string[]; peer?: (now: () => number) => PeerChecker } = {}) {
  const calls = new FakeCalls();
  let list: Agent[] = opts.agents ?? [
    { id: "alpha", name: "Alpha", projectRoot: "/p/alpha" },
    { id: "beta", name: "Beta", projectRoot: "/p/beta" },
  ];
  const sent: Sent[] = [];
  const posted: { agentId: string; body: { text: string; transfer: { from: CallPeer; to: CallPeer } } }[] = [];
  const events: { kind: string; agentId: string | null; detail: Record<string, unknown> }[] = [];
  const threads = new Map<string, T3Thread>();
  const holders = new Map<string, string>();
  const subs = new Map<string, { agentId: string; alias?: string; state?: string }>();
  const chats: { creatorId: string; threadId: string }[] = [];
  const caught: string[] = [];
  const gate: { wait: Promise<void> | null } = { wait: null };
  let now = Date.parse("2026-12-17T10:00:00.000Z");
  const deps: TransfersDeps = {
    environments: opts.environments ?? ENVIRONMENTS,
    environmentName: opts.environmentName === undefined ? "Box" : opts.environmentName,
    frontAgent: opts.frontAgent ?? null,
    allowedOrigins: opts.allowedOrigins ?? ["https://box.example.ts.net"],
    calls: () => calls,
    agents: {
      get list() {
        return list;
      },
      has: (agentId) => list.some((agent) => agent.id === agentId),
      displayName: (agentId) => list.find((agent) => agent.id === agentId)?.name ?? agentId,
    },
    resolve: (from, target) => {
      const key = target.toLowerCase();
      const found = list.find((agent) => agent.id === key || agent.name.toLowerCase() === key);
      if (!found) throw new UserError(`unknown agent "${target}"; the other super agents: beta (Beta)`, 404);
      if (found.id === from) throw new UserError(`${target} is you; the other super agents: beta (Beta)`);
      return found.id;
    },
    subThread: (agentId, ref) => {
      const own = [...subs].filter(([, sub]) => sub.agentId === agentId);
      const exact = own.find(([threadId, sub]) => threadId === ref || sub.alias === ref);
      if (exact) return exact[0];
      const matches = ref.length >= 4 ? own.filter(([threadId]) => threadId.startsWith(ref)) : [];
      if (matches.length === 1) return matches[0]![0];
      throw new UserError(`no sub-agent ${ref} (see crew sub list)`, 404);
    },
    store: {
      agent: (agentId) => (list.some((agent) => agent.id === agentId) ? { current_thread_id: [...holders].find(([, holder]) => holder === agentId)?.[0] ?? null, archived_at: null } : null),
      agentForThread: (threadId) => holders.get(threadId) ?? null,
      sub: (threadId) => (subs.has(threadId) ? { agent_id: subs.get(threadId)!.agentId, state: subs.get(threadId)!.state ?? "active" } : null),
    },
    t3: { thread: (threadId) => threads.get(threadId) ?? null, link: (threadId) => `https://app.t3.codes/threads/env-1/${threadId}`, projectIdForRoot: (root) => (root.startsWith("/p/") ? `p-${root.slice(3)}` : null) },
    voiceChatFor: async (creatorId, threadId) => {
      chats.push({ creatorId, threadId });
      if (gate.wait) await gate.wait;
      return { agentId: "chat", intro: ["You are Release checklist.", "When he moves on, hand the call back."], done: () => caught.push(threadId) };
    },
    post: (agentId, body) => posted.push({ agentId, body }),
    log: (kind, agentId, detail) => events.push({ kind, agentId, detail: detail as Record<string, unknown> }),
    ...(opts.realFetch
      ? {}
      : {
          fetch: (async (url: string | URL | Request, init?: RequestInit) => {
            const entry = { url: String(url), init: init ?? {}, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> };
            sent.push(entry);
            if (!opts.answer) throw new Error("no fetch expected");
            return opts.answer(entry);
          }) as typeof fetch,
        }),
    now: () => now,
    timeoutMs: opts.timeoutMs,
    bodyMs: opts.bodyMs,
    peer: opts.peer ? opts.peer(() => now) : null,
  };
  const transfers = new Transfers(deps);
  const hold = () => {
    let release: () => void = () => {};
    gate.wait = new Promise<void>((resolve) => (release = resolve));
    return () => {
      gate.wait = null;
      release();
    };
  };
  return {
    transfers,
    calls,
    sent,
    posted,
    events,
    threads,
    holders,
    subs,
    chats,
    caught,
    hold,
    setAgents: (next: Agent[]) => {
      list = next;
    },
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

export async function refused(promise: Promise<unknown>, status: number, message: string | RegExp): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof UserError, String(error));
    assert.equal(error.status, status);
    if (typeof message === "string") assert.equal(error.message, message);
    else assert.match(error.message, message);
    return true;
  });
}

export const taken = (_sent: Sent) => json(200, { ok: true, ticket: TICKET, agent: { id: "front", name: "Front" }, environment: "Mac" });
export const tick = () => new Promise((resolve) => setImmediate(resolve));
