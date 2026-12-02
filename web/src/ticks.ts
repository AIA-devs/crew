import type { Outgoing } from "./client.ts";
import type { AgentView, Message } from "./types.ts";

export type Tick = "pending" | "sent" | "delivered" | "read";

export const TICK_LABEL: Record<Tick, string> = { pending: "Sending", sent: "Sent", delivered: "Delivered", read: "Read" };

function carriesTicks(m: Message): boolean {
  if (m.kind === "text") return m.role === "andrei" && m.body?.via !== "call";
  if (m.kind === "question") return m.body?.status === "answered" && typeof m.body?.answer === "string" && m.body?.closedBy !== "chat";
  return false;
}

export function messageTick(m: Message, agent: Pick<AgentView, "deliveredUpTo" | "readUpTo">): Tick | null {
  if (!carriesTicks(m)) return null;
  if (agent.readUpTo != null && m.id <= agent.readUpTo) return "read";
  if (agent.deliveredUpTo != null && m.id <= agent.deliveredUpTo) return "delivered";
  return "sent";
}

export function outgoingTick(o: Outgoing): Tick {
  return o.ackedAt !== null ? "sent" : "pending";
}
