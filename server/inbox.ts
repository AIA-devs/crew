import type { AgendaItem } from "./supervisor.ts";
import type { Message } from "./store.ts";

export type InboxKind = "question" | "secret" | "prompt" | "missed-call" | "agenda";
export type InboxPrompt = { id: string; text: string; kind: string; link: string; at: string };
export type InboxItem = {
  id: string;
  agentId: string;
  kind: InboxKind;
  urgent: boolean;
  at: string;
  message?: Message;
  agenda?: AgendaItem;
  prompt?: { text: string; kind: string; link: string };
};

export type InboxSources = {
  agentIds: readonly string[];
  questions(agentId: string): Message[];
  secrets(agentId: string): Message[];
  prompts(agentId: string): InboxPrompt[];
  missedCalls(agentId: string): Message[];
  agenda(agentId: string): AgendaItem[];
};

export function inboxRank(item: InboxItem): number {
  if (item.kind === "question") return item.urgent ? 0 : 2;
  if (item.kind === "secret" || item.kind === "prompt") return 1;
  if (item.kind === "missed-call") return 3;
  return 4;
}

function messageItem(kind: InboxKind, prefix: string, message: Message): InboxItem {
  return { id: `${prefix}${message.id}`, agentId: message.agentId, kind, urgent: kind === "question" && message.body?.urgent === true, at: message.createdAt, message };
}

export function buildInbox(src: InboxSources): InboxItem[] {
  const items: InboxItem[] = [];
  for (const agentId of src.agentIds) {
    for (const message of src.questions(agentId)) items.push(messageItem("question", "q", message));
    for (const message of src.secrets(agentId)) items.push(messageItem("secret", "s", message));
    for (const prompt of src.prompts(agentId)) items.push({ id: `p${prompt.id}`, agentId, kind: "prompt", urgent: false, at: prompt.at, prompt: { text: prompt.text, kind: prompt.kind, link: prompt.link } });
    for (const message of src.missedCalls(agentId)) items.push(messageItem("missed-call", "c", message));
    for (const agenda of src.agenda(agentId)) items.push({ id: agenda.id, agentId, kind: "agenda", urgent: false, at: agenda.createdAt, agenda });
  }
  const order = new Map(src.agentIds.map((id, index) => [id, index]));
  return items.sort((a, b) => {
    const rank = inboxRank(a) - inboxRank(b);
    if (rank !== 0) return rank;
    const at = Date.parse(a.at) - Date.parse(b.at);
    if (Number.isFinite(at) && at !== 0) return at;
    const agent = (order.get(a.agentId) ?? 0) - (order.get(b.agentId) ?? 0);
    if (agent !== 0) return agent;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
