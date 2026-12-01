import { newClientId } from "./client.ts";

type Presence = { attention: boolean; agentId: string | null };
type Peer = Presence & { at: number };
type TabMessage =
  | ({ type: "hello" | "presence"; tabId: string } & Presence)
  | { type: "bye"; tabId: string }
  | { type: "call-owner"; tabId: string; agentId: string; callId: string | null };

const PEER_TTL = 12000;

export const tabId = newClientId();

const channel: BroadcastChannel | null = (() => {
  try {
    return typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("crew-tabs");
  } catch {
    return null;
  }
})();
const peers = new Map<string, Peer>();
const ownerHandlers = new Set<(agentId: string, callId: string | null) => void>();
let self: Presence = { attention: false, agentId: null };

function post(m: TabMessage): void {
  try {
    channel?.postMessage(m);
  } catch {
    return;
  }
}

if (channel) {
  channel.onmessage = (ev: MessageEvent<TabMessage>) => {
    const m = ev.data;
    if (!m || typeof m !== "object" || m.tabId === tabId) return;
    if (m.type === "hello" || m.type === "presence") {
      peers.set(m.tabId, { attention: !!m.attention, agentId: m.agentId ?? null, at: Date.now() });
      if (m.type === "hello") post({ type: "presence", tabId, ...self });
    } else if (m.type === "bye") {
      peers.delete(m.tabId);
    } else if (m.type === "call-owner") {
      for (const fn of ownerHandlers) fn(m.agentId, m.callId);
    }
  };
  post({ type: "hello", tabId, ...self });
  setInterval(() => {
    post({ type: "presence", tabId, ...self });
    const now = Date.now();
    for (const [id, p] of peers) if (now - p.at > PEER_TTL) peers.delete(id);
  }, 4000);
  window.addEventListener("pagehide", () => post({ type: "bye", tabId }));
}

function livePeers(): [string, Peer][] {
  const now = Date.now();
  return [...peers].filter(([, p]) => now - p.at <= PEER_TTL);
}

export function setPresence(p: Presence): void {
  if (p.attention === self.attention && p.agentId === self.agentId) return;
  self = p;
  post({ type: "presence", tabId, ...self });
}

export function isLeader(): boolean {
  return livePeers().every(([id]) => id > tabId);
}

export function viewedElsewhere(agentId: string): boolean {
  return livePeers().some(([, p]) => p.attention && p.agentId === agentId);
}

export function anyTabAttentive(): boolean {
  return self.attention || livePeers().some(([, p]) => p.attention);
}

export function announceCall(agentId: string, callId: string | null): void {
  post({ type: "call-owner", tabId, agentId, callId });
}

export function onCallOwner(fn: (agentId: string, callId: string | null) => void): () => void {
  ownerHandlers.add(fn);
  return () => {
    ownerHandlers.delete(fn);
  };
}
