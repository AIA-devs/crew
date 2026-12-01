import type { Kind, Message, Role, Store } from "./store.ts";

export class Chat {
  private readonly store: Store;
  private readonly broadcast: (msg: object) => void;
  onAgentChange: (agentId: string) => void = () => {};

  constructor(store: Store, broadcast: (msg: object) => void) {
    this.store = store;
    this.broadcast = broadcast;
  }

  post(agentId: string, role: Role, kind: Kind, body: unknown, topic: string | null = null): Message {
    const message = this.store.addMessage(agentId, role, kind, body, topic);
    this.broadcast({ t: "message", message });
    this.onAgentChange(agentId);
    return message;
  }

  update(id: number, body: unknown): Message | null {
    const message = this.store.updateMessage(id, body);
    if (!message) return null;
    this.broadcast({ t: "message", message });
    this.onAgentChange(message.agentId);
    return message;
  }

  notice(agentId: string, text: string): Message {
    return this.post(agentId, "system", "notice", { text });
  }
}
