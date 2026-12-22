import type { Store } from "./store.ts";

export const PING_MS = 25_000;
export const LOOKING_PING_MS = 10_000;
export const DEAD_MS = 60_000;
export const CLIENT_FRAME_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const ACKED_FRAMES: ReadonlySet<string> = new Set(["send", "answer", "voice.message", "call.start", "call.text", "memory.fix"]);
export const HISTORY_LIMIT = 200;
export const CATCH_UP_OVERLAP_MS = 2 * 60_000;

export type Ack = { t: "ack"; clientId: string; callId?: string; error?: string };

export function movedFrame(callId: string): { t: "call.moved"; callId: string } {
  return { t: "call.moved", callId };
}

export type HistorySum = { count: number; sum: string };

export function historySum(stamps: readonly { id: number; at: string }[]): HistorySum {
  let hash = 0x811c9dc5;
  for (const { id, at } of stamps) {
    for (const byte of Buffer.from(`${id}:${at};`)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return { count: stamps.length, sum: hash.toString(16).padStart(8, "0") };
}

export function catchUpFrom(url: string | undefined, now: string): string | null {
  const raw = new URL(url ?? "/", "http://crew.local").searchParams.get("since");
  const at = raw === null ? NaN : Date.parse(raw);
  if (!Number.isFinite(at) || at > Date.parse(now)) return null;
  return new Date(at).toISOString();
}

export class ClientFrames {
  private readonly store: Store;
  private readonly clock: () => Date;
  private lastPrune = 0;

  constructor(store: Store, clock: () => Date) {
    this.store = store;
    this.clock = clock;
  }

  seen(clientId: string | null | undefined): Ack | null {
    if (!clientId) return null;
    const row = this.store.clientFrame(clientId);
    return row ? ({ ...row.ack, t: "ack", clientId } as Ack) : null;
  }

  accept(clientId: string | null | undefined, kind: string, agentId: string | null, extra: { callId?: string; error?: string } = {}): Ack | null {
    if (!clientId) return null;
    const ack: Ack = { t: "ack", clientId, ...extra };
    this.store.addClientFrame(clientId, kind, agentId, ack);
    this.prune();
    return ack;
  }

  private prune(): void {
    const now = this.clock().getTime();
    if (now - this.lastPrune < 60 * 60 * 1000) return;
    this.lastPrune = now;
    this.store.pruneClientFrames(new Date(now - CLIENT_FRAME_TTL_MS).toISOString());
  }
}

export class Liveness<T> {
  private readonly seenAt = new Map<T, number>();
  private readonly clock: () => number;
  readonly pingMs: number;
  readonly deadMs: number;

  constructor(opts: { clock?: () => number; pingMs?: number; deadMs?: number } = {}) {
    this.clock = opts.clock ?? (() => Date.now());
    this.pingMs = opts.pingMs ?? PING_MS;
    this.deadMs = opts.deadMs ?? DEAD_MS;
  }

  track(socket: T): void {
    this.seenAt.set(socket, this.clock());
  }

  touch(socket: T): void {
    if (this.seenAt.has(socket)) this.seenAt.set(socket, this.clock());
  }

  forget(socket: T): void {
    this.seenAt.delete(socket);
  }

  get size(): number {
    return this.seenAt.size;
  }

  sweep(): { ping: T[]; drop: T[] } {
    const now = this.clock();
    const ping: T[] = [];
    const drop: T[] = [];
    for (const [socket, at] of this.seenAt) {
      if (now - at >= this.deadMs) drop.push(socket);
      else ping.push(socket);
    }
    for (const socket of drop) this.seenAt.delete(socket);
    return { ping, drop };
  }
}

export class RecentKeys {
  private readonly keys = new Set<string>();
  private readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  has(key: string): boolean {
    return this.keys.has(key);
  }

  add(key: string): void {
    this.keys.add(key);
    if (this.keys.size > this.max) this.keys.delete(this.keys.values().next().value!);
  }
}

export class CallSockets<T> {
  private readonly byCall = new Map<string, T>();

  bind(callId: string, socket: T): T | null {
    const previous = this.byCall.get(callId) ?? null;
    this.byCall.set(callId, socket);
    return previous !== null && previous !== socket ? previous : null;
  }

  get(callId: string): T | null {
    return this.byCall.get(callId) ?? null;
  }

  unbind(callId: string): void {
    this.byCall.delete(callId);
  }

  release(socket: T): string[] {
    const released: string[] = [];
    for (const [callId, bound] of this.byCall) {
      if (bound === socket) {
        this.byCall.delete(callId);
        released.push(callId);
      }
    }
    return released;
  }
}
