import type { Chat } from "./chat.ts";
import { errorText } from "./errors.ts";
import type { InboxPrompt } from "./inbox.ts";
import type { Message, Store, SubRow } from "./store.ts";
import { T3NotSentError, T3OrganizeError, T3RefusedError } from "./t3/organize.ts";
import type { PromptType, SecretStatus, T3, T3Prompt } from "./t3/types.ts";
import { toSecret } from "./t3/types.ts";
import { TEXT } from "./texts.ts";

export type WaitingKind = "secret" | "approval" | "question" | "link";

export type SecretFrom = { kind: "agent" } | { kind: "sub-agent" | "linked"; title: string };

export type SecretBody = {
  requestId: string;
  threadId: string;
  label: string;
  reason: string;
  url?: string;
  placeholder?: string;
  delivery: "file" | "ref";
  status: SecretStatus;
  answeredAt?: string;
  from: SecretFrom;
  link: string;
  text: string;
};

export type SecretAnswerInput = { agentId: string; messageId: number; answer: "save" | "decline"; secret?: unknown };

export type SecretResult = { ok: true } | { ok: false; error: string };

export type PromptsDeps = {
  store: Store;
  t3: T3;
  chat: Chat;
  clock: () => Date;
  agentName(agentId: string): string;
  active?(agentId: string): boolean;
  wake?(how: string): void;
};

type Owner = { agentId: string; sub: SubRow | null; current: boolean };

const KINDS: Record<PromptType, WaitingKind> = { secret_request: "secret", approval_request: "approval", user_input_request: "question", link_request: "link" };
const NOTICE_KINDS: Record<PromptType, string> = { secret_request: "secret", approval_request: "command", user_input_request: "user_input", link_request: "link" };
const MAX_DEPTH = 5;
export const MAX_SECRET_LENGTH = 65_536;
const NOTICE_MAX = 200;

function flat(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function promptWhat(prompt: T3Prompt): string {
  const payload = prompt.payload as Record<string, any>;
  if (prompt.type === "approval_request") {
    const command = typeof payload.prompt === "string" ? flat(payload.prompt) : "";
    return command ? `a command to approve: ${command}` : "a command to approve";
  }
  if (prompt.type === "user_input_request") {
    const first = Array.isArray(payload.questions) ? payload.questions[0] : null;
    const question = typeof first === "string" ? first : typeof first?.question === "string" ? first.question : "";
    return question ? `a question: ${flat(question)}` : "a question";
  }
  const label = typeof payload.label === "string" ? flat(payload.label) : "";
  return label ? `to link another machine: ${label}` : "to link another machine";
}

function refusal(error: unknown): string {
  if (error instanceof T3NotSentError) return TEXT.secretUnreachable;
  if (error instanceof T3OrganizeError && !(error instanceof T3RefusedError)) return TEXT.secretUnconfirmed;
  const message = errorText(error).replace(/^secrets\.answerRequest:\s*/, "");
  return message.length > 0 && message.length <= 200 ? message : TEXT.secretFailed;
}

export class Prompts {
  private readonly deps: PromptsDeps;
  private waiting = new Map<string, number>();
  private waitingList = new Map<string, InboxPrompt[]>();
  private subWaiting = new Map<string, WaitingKind>();
  private readonly answering = new Set<number>();

  constructor(deps: PromptsDeps) {
    this.deps = deps;
  }

  poll(): void {
    const { t3 } = this.deps;
    const prompts = t3.waitingPrompts();
    const owners = new Map<string, Owner | null>();
    const counts = new Map<string, number>();
    const lists = new Map<string, InboxPrompt[]>();
    const subWaiting = new Map<string, WaitingKind>();
    const waitingIds = new Set<string>();
    for (const prompt of prompts) {
      waitingIds.add(prompt.id);
      const owner = this.owner(prompt.threadId, owners);
      if (!owner || this.deps.active?.(owner.agentId) === false) continue;
      if (owner.sub && !subWaiting.has(owner.sub.thread_id)) subWaiting.set(owner.sub.thread_id, KINDS[prompt.type]);
      if (prompt.type === "secret_request") {
        this.ensureCard(owner, prompt);
        continue;
      }
      if (owner.current && prompt.requestId !== null) continue;
      counts.set(owner.agentId, (counts.get(owner.agentId) ?? 0) + 1);
      this.ensureNotice(owner, prompt);
      const list = lists.get(owner.agentId) ?? [];
      list.push({ id: prompt.id, text: this.noticeText(owner, prompt), kind: NOTICE_KINDS[prompt.type], link: t3.link(prompt.threadId), at: prompt.startedAt });
      lists.set(owner.agentId, list);
    }
    this.syncCards(waitingIds);
    this.waiting = counts;
    this.waitingList = lists;
    this.subWaiting = subWaiting;
  }

  waitingPrompts(agentId: string): InboxPrompt[] {
    return this.waitingList.get(agentId) ?? [];
  }

  private noticeText(owner: Owner, prompt: T3Prompt): string {
    return clip(`${this.who(owner)} is waiting in T3: ${promptWhat(prompt)}`, NOTICE_MAX);
  }

  attention(agentId: string): number {
    return this.deps.store.pendingSecretCount(agentId) + (this.waiting.get(agentId) ?? 0);
  }

  subWaitingKind(threadId: string): WaitingKind | undefined {
    return this.subWaiting.get(threadId);
  }

  private owner(threadId: string, cache: Map<string, Owner | null>): Owner | null {
    if (cache.has(threadId)) return cache.get(threadId)!;
    const { store, t3 } = this.deps;
    let found: Owner | null = null;
    let id: string | null = threadId;
    for (let depth = 0; id && depth <= MAX_DEPTH; depth += 1) {
      const agentId = store.agentForThread(id);
      if (agentId) {
        found = { agentId, sub: null, current: depth === 0 && store.agent(agentId)?.current_thread_id === id };
        break;
      }
      const sub = store.sub(id);
      if (sub) {
        found = { agentId: sub.agent_id, sub, current: false };
        break;
      }
      id = t3.thread(id)?.parentThreadId ?? null;
    }
    cache.set(threadId, found);
    return found;
  }

  private who(owner: Owner): string {
    if (!owner.sub) return this.deps.agentName(owner.agentId);
    return `${owner.sub.linked ? "Linked thread" : "Sub-agent"} “${owner.sub.title}”`;
  }

  private ensureCard(owner: Owner, prompt: T3Prompt): void {
    const { store, t3, chat } = this.deps;
    const key = `secret:${prompt.id}`;
    if (store.isProcessed(key)) return;
    const secret = toSecret(prompt.id, prompt.threadId, prompt.runId, { ...prompt.payload, startedAt: prompt.startedAt });
    const from: SecretFrom = owner.sub ? { kind: owner.sub.linked ? "linked" : "sub-agent", title: owner.sub.title } : { kind: "agent" };
    const body: SecretBody = {
      requestId: secret.id,
      threadId: secret.threadId,
      label: secret.label,
      reason: secret.reason,
      ...(secret.url ? { url: secret.url } : {}),
      ...(secret.placeholder ? { placeholder: secret.placeholder } : {}),
      delivery: secret.delivery,
      status: "pending",
      from,
      link: t3.link(secret.threadId),
      text: TEXT.secretAsk(secret.label),
    };
    store.markProcessed(key, prompt.threadId);
    t3.warmSecretAnswer?.();
    const message = chat.post(owner.agentId, "agent", "secret", body);
    store.addEvent("secret-requested", owner.agentId, { messageId: message.id, requestId: secret.id, threadId: secret.threadId, label: secret.label, delivery: secret.delivery, from: from.kind });
  }

  private ensureNotice(owner: Owner, prompt: T3Prompt): void {
    const { store, t3, chat } = this.deps;
    const key = `prompt:${prompt.id}`;
    if (store.isProcessed(key)) return;
    store.markProcessed(key, prompt.threadId);
    const text = this.noticeText(owner, prompt);
    store.addEvent("prompt-waiting", owner.agentId, { threadId: prompt.threadId, itemId: prompt.id, requestId: prompt.requestId, type: prompt.type });
    chat.post(owner.agentId, "system", "notice", { text, t3Request: { kind: NOTICE_KINDS[prompt.type], link: t3.link(prompt.threadId), requestId: prompt.requestId ?? prompt.id } });
  }

  private syncCards(waitingIds: Set<string>): void {
    for (const card of this.deps.store.pendingSecrets()) {
      if (this.deps.active?.(card.agentId) === false) continue;
      const body = card.body as SecretBody;
      if (waitingIds.has(body.requestId) || this.answering.has(card.id)) continue;
      this.refresh(card);
    }
  }

  private refresh(card: Message): void {
    const body = card.body as SecretBody;
    const current = this.deps.t3.secretRequest(body.threadId, body.requestId);
    if (current?.status === "pending") return;
    this.close(card, current?.status ?? "cancelled", null);
  }

  private close(card: Message, status: SecretStatus, answeredAt: string | null): Message | null {
    const body = card.body as SecretBody;
    if (body.status !== "pending") return card;
    const { answeredAt: _old, ...rest } = body;
    const next: SecretBody = { ...rest, status, ...(answeredAt ? { answeredAt } : {}), text: TEXT.secretClosed(body.label, status) };
    this.deps.store.addEvent("secret-closed", card.agentId, { messageId: card.id, requestId: body.requestId, status });
    return this.deps.chat.update(card.id, next);
  }

  async answer(input: SecretAnswerInput): Promise<SecretResult> {
    const { store, t3, clock } = this.deps;
    const card = Number.isInteger(input.messageId) ? store.message(input.messageId) : null;
    if (!card || card.agentId !== input.agentId || card.kind !== "secret") return { ok: false, error: TEXT.secretNotFound };
    const body = card.body as SecretBody;
    if (body.status !== "pending") return { ok: false, error: TEXT.secretAlready(body.status) };
    if (input.answer !== "save" && input.answer !== "decline") return { ok: false, error: TEXT.secretFailed };
    let secret = "";
    if (input.answer === "save") {
      secret = typeof input.secret === "string" ? input.secret.trim() : "";
      if (!secret) return { ok: false, error: TEXT.secretEmpty };
      if (secret.length > MAX_SECRET_LENGTH) return { ok: false, error: TEXT.secretTooLong };
    }
    if (!t3.answerSecret) return { ok: false, error: TEXT.secretUnsupported };
    this.deps.wake?.("secret");
    if (this.answering.has(card.id)) return { ok: false, error: TEXT.secretBusy };
    this.answering.add(card.id);
    const detail = { messageId: card.id, requestId: body.requestId, threadId: body.threadId, answer: input.answer };
    try {
      await t3.answerSecret(body.threadId, body.requestId, input.answer === "save" ? { type: "save", secret } : { type: "decline" });
    } catch (error) {
      const message = refusal(error);
      store.addEvent("secret-answered", card.agentId, { ...detail, ok: false, error: message });
      try {
        const fresh = store.message(card.id);
        if (fresh) this.refresh(fresh);
      } catch {}
      return { ok: false, error: message };
    } finally {
      this.answering.delete(card.id);
    }
    store.addEvent("secret-answered", card.agentId, { ...detail, ok: true });
    const fresh = store.message(card.id);
    if (fresh) this.close(fresh, input.answer === "save" ? "saved" : "declined", clock().toISOString());
    return { ok: true };
  }
}
