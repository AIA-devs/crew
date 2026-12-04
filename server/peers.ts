import { UserError } from "./errors.ts";
import { CREW_MESSAGES, ownerName, quoteReserved } from "./protocol.ts";
import type { Kind, Message, PeerMessageRow, Role, Store } from "./store.ts";

export const PEER_TEXT_MAX = 8000;
export const PEER_CONVERSATION_MAX = 12;
export const PEER_HOURLY_MAX = 20;
export const PEER_REPEAT_MS = 10 * 60 * 1000;
export const PEER_RECENT_MS = 3 * 24 * 60 * 60 * 1000;
export const PEER_NOTICE_CHARS = 200;
export const PEER_LINE_CHARS = 160;
const HOUR_MS = 60 * 60 * 1000;

export type PeerAgents = {
  readonly list: readonly { id: string; name: string; projectRoot: string }[];
  displayName(agentId: string): string;
  areaSummary(agentId: string): string;
  queue(agentId: string, text: string, source: "peer", opts: { payload: Record<string, unknown>; summary: string }): number;
  kick(agentId: string): Promise<void>;
  stamp(date?: Date): string;
};

export type PeerChat = { post(agentId: string, role: Role, kind: Kind, body: unknown, topic?: string | null): Message };

export type PeersDeps = { store: Store; agents: PeerAgents; chat: PeerChat; clock: () => Date };

export type Sent = { id: string; to: string; text: string };

function flat(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function headerName(name: string): string {
  return name.replace(/[[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}

export function conversationId(conversation: number): string {
  return `t${conversation}`;
}

function parseConversation(id: string): number | null {
  const match = /^t(\d{1,12})$/i.exec(id.trim());
  return match ? Number(match[1]) : null;
}

function cleanTask(task: string | null): string | null {
  const slug = (task ?? "").trim();
  return slug ? slug.slice(0, 80) : null;
}

export class Peers {
  private readonly deps: PeersDeps;

  constructor(deps: PeersDeps) {
    this.deps = deps;
  }

  private name(agentId: string): string {
    return headerName(this.deps.agents.displayName(agentId)) || agentId;
  }

  private others(agentId: string): string {
    const rest = this.deps.agents.list.filter((agent) => agent.id !== agentId);
    if (rest.length === 0) return "there are no other super agents in this Crew";
    return `the other super agents: ${rest.map((agent) => (this.name(agent.id) === agent.id ? agent.id : `${agent.id} (${this.name(agent.id)})`)).join(", ")}`;
  }

  resolve(from: string, target: string): string {
    const key = target.trim().toLowerCase();
    if (!key) throw new UserError("usage: crew tell <agent> [--task <slug>] <text>|-");
    const list = this.deps.agents.list;
    const found = list.find((agent) => agent.id.toLowerCase() === key) ?? list.find((agent) => this.name(agent.id).toLowerCase() === key || agent.name.toLowerCase() === key);
    if (!found) throw new UserError(`unknown agent "${target.trim()}"; ${this.others(from)}`, 404);
    if (found.id === from) throw new UserError(`${target.trim()} is you; ${this.others(from)}`);
    return found.id;
  }

  private clean(text: string): string {
    const clean = (text ?? "").trim();
    if (!clean) throw new UserError("the message is empty");
    if (clean.length > PEER_TEXT_MAX) throw new UserError(`the message is longer than ${PEER_TEXT_MAX} characters: put the long part in a file and send its path`);
    return clean;
  }

  private guard(from: string, to: string, text: string, conversation: PeerMessageRow[] | null): void {
    const now = this.deps.clock().getTime();
    if (conversation && conversation.length >= PEER_CONVERSATION_MAX) {
      throw new UserError(`conversation ${conversationId(conversation[0]!.conversation)} has reached ${PEER_CONVERSATION_MAX} messages, so Crew closed it. If the matter still needs an answer, ask ${ownerName()}.`, 429);
    }
    const lastHour = this.deps.store.peerSentSince(from, new Date(now - HOUR_MS).toISOString());
    if (lastHour.length >= PEER_HOURLY_MAX) {
      throw new UserError(`you sent ${lastHour.length} messages to other super agents in the last hour; Crew allows ${PEER_HOURLY_MAX}. If it cannot wait, ask ${ownerName()}.`, 429);
    }
    const since = now - PEER_REPEAT_MS;
    const inConversation = conversation ? conversation[0]!.conversation : null;
    const same = lastHour.find((row) => row.to === to && row.text === text && Date.parse(row.createdAt) >= since && (inConversation === null || row.conversation === inConversation));
    if (same) {
      throw new UserError(`you sent this same text to ${this.name(to)} at ${this.deps.agents.stamp(new Date(same.createdAt))} (${conversationId(same.conversation)}); it was delivered, do not send it again`, 409);
    }
  }

  tell(from: string, target: string, text: string, task: string | null = null): Sent {
    const to = this.resolve(from, target);
    const clean = this.clean(text);
    this.guard(from, to, clean, null);
    const row = this.deps.store.addPeerMessage({ conversation: null, from, to, text: clean, task: cleanTask(task) });
    this.deliver(row, 1);
    const id = conversationId(row.conversation);
    return { id, to, text: `${id} sent to ${this.name(to)}. The answer comes back to you as a message headed [Agent ${this.name(to)} · ${id}]: do not wait or check for it.` };
  }

  reply(from: string, idText: string, text: string, task: string | null = null): Sent {
    const conversation = parseConversation(idText);
    const rows = conversation === null ? [] : this.deps.store.peerConversation(conversation);
    const first = rows[0];
    if (!first || (first.from !== from && first.to !== from)) throw new UserError(`no conversation ${idText.trim() || "(none)"} of yours; start one with crew tell <agent> <text>`, 404);
    const to = first.from === from ? first.to : first.from;
    if (!this.deps.agents.list.some((agent) => agent.id === to)) throw new UserError(`${to} is no longer one of the super agents in this Crew; ${this.others(from)}`, 410);
    const clean = this.clean(text);
    this.guard(from, to, clean, rows);
    const row = this.deps.store.addPeerMessage({ conversation: first.conversation, from, to, text: clean, task: cleanTask(task) });
    this.deliver(row, rows.length + 1);
    const id = conversationId(row.conversation);
    return { id, to, text: `sent to ${this.name(to)} in ${id} (message ${rows.length + 1} of at most ${PEER_CONVERSATION_MAX})` };
  }

  private deliver(row: PeerMessageRow, index: number): void {
    const { agents, chat, store } = this.deps;
    const id = conversationId(row.conversation);
    const fromName = this.name(row.from);
    const toName = this.name(row.to);
    const config = agents.list.find((agent) => agent.id === row.from);
    const area = config && config.name !== fromName ? `${config.id}, area ${config.name}` : row.from;
    const hint = index === 1 ? CREW_MESSAGES.peerFirst(fromName, area, id, PEER_CONVERSATION_MAX) : CREW_MESSAGES.peerNext(fromName, id, index, PEER_CONVERSATION_MAX);
    const text = `[Agent ${fromName} · ${id}]\n${hint}\n${quoteReserved(row.text)}`;
    const outboxId = agents.queue(row.to, text, "peer", { payload: { conversation: id, from: row.from, peerMessageId: row.id }, summary: `${fromName} (${id}): ${flat(row.text, 200)}` });
    const notice = `${fromName} → ${toName}: ${flat(row.text, PEER_NOTICE_CHARS)}`;
    const peer = { id, from: row.from, to: row.to, messageId: row.id };
    chat.post(row.from, "system", "notice", { text: notice, peer });
    chat.post(row.to, "system", "notice", { text: notice, peer });
    store.addEvent("peer-message", row.from, { to: row.to, conversation: id, peerMessageId: row.id, index, chars: row.text.length, outboxId });
    void agents.kick(row.to).catch(() => {});
  }

  lines(agentId: string): { agents: string[]; conversations: string[] } {
    const { agents, store } = this.deps;
    const others = agents.list.filter((agent) => agent.id !== agentId);
    if (others.length === 0) return { agents: [], conversations: [] };
    const agentLines = others.map((agent) => {
      const name = this.name(agent.id);
      const area = agents.areaSummary(agent.id);
      return [agent.id, name !== agent.name ? `${name} (area ${agent.name})` : name, agent.projectRoot, ...(area ? [area] : [])].join(" · ");
    });
    const since = new Date(this.deps.clock().getTime() - PEER_RECENT_MS).toISOString();
    const grouped = new Map<number, PeerMessageRow[]>();
    for (const row of store.peerConversationsSince(agentId, since)) grouped.set(row.conversation, [...(grouped.get(row.conversation) ?? []), row]);
    const conversations = [...grouped.values()].map((rows) => {
      const first = rows[0]!;
      const last = rows.at(-1)!;
      const other = first.from === agentId ? first.to : first.from;
      const task = rows.filter((row) => row.from === agentId && row.task).at(-1)?.task ?? null;
      const who = (id: string) => (id === agentId ? "you" : this.name(id));
      return [
        conversationId(first.conversation),
        `with ${this.name(other)} (${other})`,
        `started by ${who(first.from)} ${agents.stamp(new Date(first.createdAt))}`,
        `${rows.length} of at most ${PEER_CONVERSATION_MAX} messages`,
        ...(task ? [`your task ${task}`] : []),
        `last: ${who(last.from)} → ${who(last.to)} ${agents.stamp(new Date(last.createdAt))}: «${flat(last.text, PEER_LINE_CHARS)}»`,
      ].join(" · ");
    });
    return { agents: agentLines, conversations };
  }
}
