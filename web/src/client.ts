import { clampSpeechRate } from "./audio/stretch.ts";
import { Presentations, type LocalDemoFrame, type Presentation } from "./presentation.ts";
import { PresentationClock } from "./presentationClock.ts";
import { parseLook } from "./brand/bird.ts";
import type { AgentView, ArchivedAgent, Attachment, CallView, ClientFrame, InboxItem, Look, MemoryAction, MemoryView, Message, NewAgentInfo, Phase, Presence, PresenceWhy, ReplyRef, ServerFrame, SleepState, TodoItem, UsageMeter, VoiceView } from "./types.ts";
import { SubscriptionRequests, type SubscriptionRequest, type Subscriptions } from "./subscriptions.ts";
import { usageOf } from "./usage.ts";
import { callFromBody, withPeers } from "./transfer.ts";
import { sleepOf, sortAgents } from "./util.ts";

export type ConnState = "connecting" | "open" | "closed";

export type OutKind = "text" | "voice" | "answer" | "call" | "calltext" | "memory";

export type Outgoing = {
  clientId: string;
  kind: OutKind;
  agentId: string;
  text: string;
  questionId: string | null;
  replyTo?: ReplyRef | null;
  attachments?: Attachment[];
  memory?: { itemId: string; action: MemoryAction };
  createdAt: string;
  sentAt: number | null;
  ackedAt: number | null;
  failed: boolean;
  error: string | null;
};

export type State = {
  conn: ConnState;
  ready: boolean;
  agents: AgentView[];
  voices: VoiceView[];
  speechRate: number;
  sleep: SleepState;
  messages: Record<string, Message[]>;
  calls: Record<string, CallView>;
  phases: Record<string, Phase>;
  banner: { level: "info" | "error"; text: string } | null;
  outbox: Outgoing[];
  inbox: InboxItem[] | null;
  todos: TodoItem[] | null;
  usage: UsageMeter[];
  memories: Record<string, MemoryView | null>;
  archived: ArchivedAgent[];
  newAgent: NewAgentInfo | null;
};

type AudioHeader = { speaker?: import("./types.ts").RoomSeat; floorVersion?: number; callId: string; seq: number; item?: number; mime: string; kind?: string };

type Handlers = {
  subscriptionsChanged: () => void;
  message: (m: Message, isNew: boolean) => void;
  call: (c: CallView, prev: CallView | undefined) => void;
  audio: (h: AudioHeader, data: ArrayBuffer) => void;
  demo: (frame: LocalDemoFrame) => void;
  stopAudio: (callId: string) => void;
  snapshot: () => void;
  open: () => void;
  ack: (clientId: string, callId: string | null, error: string | null) => void;
  moved: (callId: string) => void;
  missedQuestions: (questions: Message[]) => void;
  removed: (agentId: string) => void;
};

type Payload = { frame: ClientFrame; binary?: ArrayBuffer };
type Stored = { item: Outgoing; frame: ClientFrame; binary?: string };

const MAX_MESSAGES = 600;
const ACK_TIMEOUT = 45000;
const CALL_START_TTL = 12000;
const ACKED_MESSAGE_TTL = 180000;
const ACKED_ANSWER_TTL = 15000;
const SILENCE_LIMIT = 60000;
const RETRY_CAP = 10000;
const CALL_RETRY_CAP = 3000;
const STORAGE_PREFIX = "crew.outbox.";
const RELOADED_KEY = "crew.reloadedFor";
const STORAGE_MAX_BYTES = 2_000_000;
const STORAGE_MAX_AGE = 7 * 86400000;
const SECRET_TIMEOUT = 20000;
const AGENT_TIMEOUT = 20000;
const CREATE_TIMEOUT = 90000;
const AGENT_FRAME_WAIT = 5000;

export const SECRET_OFFLINE = "No connection to Crew. Try again when it is back.";
export const SECRET_NO_ANSWER = "No answer from Crew. Check the card or T3.";
export const SECRET_DROPPED = "The connection dropped. Check the card or T3.";
export const AGENT_OFFLINE = "No connection to Crew. Try again when it is back.";
export const AGENT_NO_ANSWER = "No answer from Crew. Check the list before you try again.";
export const AGENT_DROPPED = "The connection dropped. Check the list before you try again.";

type SecretWait = { resolve: () => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> };
type Expect = "present" | "absent";
type AgentWait = { resolve: (agentId: string) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout>; expect: Expect; agentId: string | null };
type Landing = { agentId: string; expect: Expect; resolve: (agentId: string) => void; timer: ReturnType<typeof setTimeout> };

function lookOf(value: unknown): Look | null {
  return parseLook(value);
}

function agentOf(raw: AgentView): AgentView {
  const look = lookOf(raw.look);
  const baseLook = lookOf(raw.baseLook);
  if (raw.look === look && raw.baseLook === baseLook) return raw;
  return { ...raw, look, baseLook };
}

function archivedOf(value: unknown): ArchivedAgent[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((a): a is ArchivedAgent => !!a && typeof a.id === "string" && typeof a.name === "string")
    .map((a) => ({ id: a.id, name: a.name, archivedAt: typeof a.archivedAt === "string" ? a.archivedAt : "", look: lookOf(a.look), baseLook: lookOf(a.baseLook) }));
}

function newAgentOf(value: unknown): NewAgentInfo | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { projectsDir?: unknown; looks?: NewAgentInfo["looks"]; voiceChats?: unknown };
  if (typeof v.projectsDir !== "string") return null;
  return { projectsDir: v.projectsDir, looks: v.looks, ...(v.voiceChats === true ? { voiceChats: true } : {}) };
}

function ownBundle(): string | null {
  const name = new URL(import.meta.url).pathname.split("/").pop() ?? "";
  return /^index-[\w-]+\.js$/.test(name) ? name : null;
}

function insertMessage(list: Message[] | undefined, m: Message): { list: Message[]; isNew: boolean } {
  const arr = list ? list.slice() : [];
  const idx = arr.findIndex((x) => x.id === m.id);
  if (idx >= 0) {
    arr[idx] = m;
    return { list: arr, isNew: false };
  }
  let pos = arr.length;
  while (pos > 0 && arr[pos - 1].id > m.id) pos--;
  arr.splice(pos, 0, m);
  if (arr.length > MAX_MESSAGES) arr.splice(0, arr.length - MAX_MESSAGES);
  return { list: arr, isNew: true };
}

export function newClientId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

function fromBase64(s: string): ArrayBuffer {
  const raw = atob(s);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer;
}

function store(item: Outgoing, payload: Payload): void {
  if (payload.binary && payload.binary.byteLength > STORAGE_MAX_BYTES) return;
  try {
    const rec: Stored = { item, frame: payload.frame, binary: payload.binary ? toBase64(payload.binary) : undefined };
    localStorage.setItem(STORAGE_PREFIX + item.clientId, JSON.stringify(rec));
  } catch {
    return;
  }
}

function unstore(clientId: string): void {
  try {
    localStorage.removeItem(STORAGE_PREFIX + clientId);
  } catch {
    return;
  }
}

function restore(): { item: Outgoing; payload: Payload }[] {
  const out: { item: Outgoing; payload: Payload }[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(STORAGE_PREFIX)) continue;
      const rec = JSON.parse(localStorage.getItem(key) ?? "null") as Stored | null;
      if (!rec?.item?.clientId || !rec.frame) continue;
      if (Date.now() - Date.parse(rec.item.createdAt) > STORAGE_MAX_AGE) {
        localStorage.removeItem(key);
        i--;
        continue;
      }
      out.push({
        item: { ...rec.item, sentAt: null, ackedAt: null, failed: false, error: null },
        payload: { frame: rec.frame, binary: rec.binary ? fromBase64(rec.binary) : undefined }
      });
    }
  } catch {
    return out;
  }
  return out.sort((a, b) => a.item.createdAt.localeCompare(b.item.createdAt));
}

function inboxOf(value: unknown): InboxItem[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((i): i is InboxItem => !!i && typeof i.id === "string" && typeof i.kind === "string" && (typeof i.agentId === "string" || (i.kind === "pr" && i.agentId === null)));
}

function todosOf(value: unknown): TodoItem[] {
  if (!Array.isArray(value)) return [];
  return value.filter((i): i is TodoItem => !!i && typeof i.id === "string" && typeof i.title === "string" && typeof i.done === "boolean");
}

export function memoryItemOf(view: MemoryView | null | undefined, itemId: string) {
  for (const section of view?.sections ?? []) {
    const item = section.items.find((i) => i.id === itemId);
    if (item) return item;
  }
  return null;
}

function memorySettled(item: Outgoing, view: MemoryView | null | undefined): boolean {
  if (!item.memory || !view || view.agentId !== item.agentId) return false;
  const line = memoryItemOf(view, item.memory.itemId);
  if (!line) return true;
  const p = line.pending;
  if (!p || p.action !== item.memory.action) return false;
  return item.memory.action === "forget" || (p.text ?? "") === item.text;
}

function settledBy(item: Outgoing, m: Message): boolean {
  if (m.agentId !== item.agentId) return false;
  const body = m.body ?? {};
  if (typeof body.clientId === "string") return body.clientId === item.clientId;
  if (item.questionId && m.kind === "question") return body.questionId === item.questionId && body.status === "answered";
  if (m.role !== "andrei" || m.kind !== "text") return false;
  if (item.kind === "voice" && !item.questionId) return body.via === "voice";
  if (item.kind === "text") return body.via !== "voice" && typeof body.text === "string" && body.text.trim() === item.text.trim() && (body.attachments?.length ?? 0) === (item.attachments?.length ?? 0);
  return false;
}

function questionSettles(item: Outgoing, m: Message): boolean {
  return !!item.questionId && m.kind === "question" && m.agentId === item.agentId && m.body?.questionId === item.questionId && m.body?.status === "answered";
}

function currentCall(call: CallView, previous: CallView | undefined, fromHistory: boolean): CallView {
  if (!previous?.floor || call.status !== "active") return call;
  if (!call.floor || call.floor.revision < previous.floor.revision || previous.status === "ended") return previous;
  if (!fromHistory) return call;
  return call.floor.revision === previous.floor.revision ? previous : { ...call, transcript: previous.transcript };
}

export class CrewClient {
  readonly presentations = new Presentations();
  readonly presentationClock = new PresentationClock();
  private state: State = {
    conn: "connecting",
    ready: false,
    agents: [],
    voices: [],
    speechRate: 1,
    sleep: null,
    messages: {},
    calls: {},
    phases: {},
    banner: null,
    outbox: [],
    inbox: null,
    todos: null,
    usage: [],
    memories: {},
    archived: [],
    newAgent: null
  };
  private listeners = new Set<() => void>();
  private handlers: { [K in keyof Handlers]: Set<Handlers[K]> } = {
    subscriptionsChanged: new Set(),
    message: new Set(),
    call: new Set(),
    audio: new Set(),
    demo: new Set(),
    stopAudio: new Set(),
    snapshot: new Set(),
    open: new Set(),
    ack: new Set(),
    moved: new Set(),
    missedQuestions: new Set(),
    removed: new Set()
  };
  private ws: WebSocket | null = null;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAt = 0;
  private callActive = false;
  private presence: Presence | null = null;
  private memoryWatch: string | null = null;
  private newerWeb: string | null = null;
  private expectBinary: AudioHeader | null = null;
  private payloads = new Map<string, Payload>();
  private subscriptionRequests = new SubscriptionRequests();
  private secretWaits = new Map<string, SecretWait>();
  private agentWaits = new Map<string, AgentWait>();
  private landing = new Map<string, Landing>();
  private freshSocket = true;
  private lastRx = 0;
  private started = false;
  private url: string;

  constructor(url?: string) {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    this.url = url ?? `${proto}//${location.host}/ws`;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getState = (): State => this.state;

  on<K extends keyof Handlers>(name: K, fn: Handlers[K]): () => void {
    const set = this.handlers[name] as Set<Handlers[K]>;
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  }

  private emit<K extends keyof Handlers>(name: K, ...args: Parameters<Handlers[K]>): void {
    for (const fn of this.handlers[name] as Set<(...a: Parameters<Handlers[K]>) => void>) {
      try {
        fn(...args);
      } catch (err) {
        if (name !== "demo") console.error(err);
      }
    }
  }

  private set(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    if (patch.calls || patch.conn) this.presentations.reconcile(this.state.calls, this.state.conn !== "open");
    if (patch.conn && patch.conn !== "open") {
      this.presentationClock.reset();
      this.subscriptionRequests.dropped();
    }
    if (patch.calls) this.presentationClock.reconcile(patch.calls);
    for (const fn of this.listeners) fn();
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    const restored = restore();
    if (restored.length) {
      for (const r of restored) this.payloads.set(r.item.clientId, r.payload);
      this.set({ outbox: restored.map((r) => r.item) });
    }
    this.connect();
    window.addEventListener("online", () => this.reconnectNow());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") this.reconnectNow();
    });
    setInterval(() => this.tick(), 1000);
  }

  private reconnectNow(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.attempt = 0;
    this.connect();
  }

  private forceReconnect(): void {
    const old = this.ws;
    this.ws = null;
    try {
      old?.close();
    } catch {
      void 0;
    }
    this.failSecrets(SECRET_DROPPED);
    this.failAgentWaits(AGENT_DROPPED);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.attempt = 0;
    this.set({ conn: "connecting" });
    this.connect();
  }

  private connect(): void {
    this.retryTimer = null;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.scheduleRetry();
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    this.expectBinary = null;
    this.freshSocket = true;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.lastRx = Date.now();
      this.set({ conn: "open" });
      this.resendAll();
      if (this.presence) this.rawSend({ t: "presence", ...this.presence });
      if (this.memoryWatch) this.rawSend({ t: "memory.get", agentId: this.memoryWatch });
      this.emit("open");
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.lastRx = Date.now();
      if (typeof ev.data === "string") {
        let frame: ServerFrame;
        try {
          frame = JSON.parse(ev.data) as ServerFrame;
        } catch {
          return;
        }
        this.handle(frame);
      } else if (ev.data instanceof ArrayBuffer) {
        const header = this.expectBinary;
        this.expectBinary = null;
        if (header) this.emit("audio", header, ev.data);
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.failSecrets(SECRET_DROPPED);
      this.failAgentWaits(AGENT_DROPPED);
      this.set({ conn: this.attempt >= 2 ? "closed" : "connecting" });
      this.scheduleRetry();
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        return;
      }
    };
  }

  private scheduleRetry(): void {
    if (this.retryTimer) return;
    const cap = this.callActive ? CALL_RETRY_CAP : RETRY_CAP;
    const base = Math.min(cap / 1.2, 500 * Math.pow(2, this.attempt));
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    this.attempt++;
    if (this.attempt > 2 && this.state.conn !== "closed") this.set({ conn: "closed" });
    this.retryAt = Date.now() + delay;
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private reloadIfNewer(): void {
    const web = this.newerWeb;
    if (!web || this.callActive) return;
    try {
      if (sessionStorage.getItem(RELOADED_KEY) === web) return;
      sessionStorage.setItem(RELOADED_KEY, web);
    } catch {
      return;
    }
    location.reload();
  }

  setCallActive(active: boolean): void {
    this.callActive = active;
    if (!active) this.reloadIfNewer();
    if (!active || !this.retryTimer || this.retryAt - Date.now() <= CALL_RETRY_CAP) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryAt = Date.now() + CALL_RETRY_CAP;
    this.retryTimer = setTimeout(() => this.connect(), CALL_RETRY_CAP);
  }

  private isOpen(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  private rawSend(frame: ClientFrame, binary?: ArrayBuffer): boolean {
    if (!this.ws || !this.isOpen()) return false;
    try {
      this.ws.send(JSON.stringify(frame));
      if (binary) this.ws.send(binary);
      return true;
    } catch {
      return false;
    }
  }

  private patchItems(ids: Set<string>, fn: (o: Outgoing) => Outgoing | null): void {
    let changed = false;
    const next: Outgoing[] = [];
    for (const o of this.state.outbox) {
      if (!ids.has(o.clientId)) {
        next.push(o);
        continue;
      }
      const r = fn(o);
      changed = true;
      if (r) next.push(r);
      else {
        this.payloads.delete(o.clientId);
        unstore(o.clientId);
      }
    }
    if (changed) this.set({ outbox: next });
  }

  private transmit(ids: string[]): void {
    if (!this.isOpen()) return;
    const sent = new Set<string>();
    for (const id of ids) {
      const p = this.payloads.get(id);
      if (!p) continue;
      if (!this.rawSend(p.frame, p.binary)) break;
      sent.add(id);
    }
    if (sent.size) {
      const now = Date.now();
      this.patchItems(sent, (o) => (o.sentAt === null ? { ...o, sentAt: now } : o));
    }
  }

  private resendAll(): void {
    const now = Date.now();
    const stale = new Set(
      this.state.outbox.filter((o) => o.kind === "call" && now - Date.parse(o.createdAt) > CALL_START_TTL).map((o) => o.clientId)
    );
    if (stale.size) this.patchItems(stale, () => null);
    this.transmit(this.state.outbox.filter((o) => o.ackedAt === null).map((o) => o.clientId));
  }

  private add(item: Outgoing, payload: Payload, persist: boolean): void {
    this.payloads.set(item.clientId, payload);
    if (persist) store(item, payload);
    this.set({ outbox: [...this.state.outbox, item] });
    this.transmit([item.clientId]);
  }

  private makeItem(kind: OutKind, agentId: string, text: string, questionId: string | null): Outgoing {
    return { clientId: newClientId(), kind, agentId, text, questionId, createdAt: new Date().toISOString(), sentAt: null, ackedAt: null, failed: false, error: null };
  }

  sendText(agentId: string, text: string, replyTo: ReplyRef | null = null, attachments: Attachment[] = []): string {
    const files = attachments.length > 0 ? { attachments: attachments.map((a) => a.id) } : {};
    const item = { ...this.makeItem("text", agentId, text, null), ...(replyTo ? { replyTo } : {}), ...(attachments.length > 0 ? { attachments } : {}) };
    this.add(item, { frame: { t: "send", agentId, text, clientId: item.clientId, ...(replyTo ? { replyTo: replyTo.id } : {}), ...files } }, true);
    return item.clientId;
  }

  sendVoice(agentId: string, mime: string, data: ArrayBuffer, questionId: string | null = null, replyTo: ReplyRef | null = null, attachments: Attachment[] = []): string {
    if (questionId) this.dropFailedAnswers(questionId);
    const withFiles = !questionId && attachments.length > 0;
    const item = { ...this.makeItem("voice", agentId, "", questionId), ...(replyTo && !questionId ? { replyTo } : {}), ...(withFiles ? { attachments } : {}) };
    const frame: ClientFrame = questionId
      ? { t: "voice.message", agentId, mime, clientId: item.clientId, questionId }
      : { t: "voice.message", agentId, mime, clientId: item.clientId, ...(replyTo ? { replyTo: replyTo.id } : {}), ...(withFiles ? { attachments: attachments.map((a) => a.id) } : {}) };
    this.add(item, { frame, binary: data }, true);
    return item.clientId;
  }

  sendCallText(agentId: string, callId: string, text: string): string {
    const item = this.makeItem("calltext", agentId, text, null);
    this.add(item, { frame: { t: "call.text", agentId, callId, text, clientId: item.clientId, floorVersion: this.state.calls[callId]?.floor?.floorVersion } }, false);
    return item.clientId;
  }

  answer(agentId: string, questionId: string, value: string): string {
    this.dropFailedAnswers(questionId);
    const item = this.makeItem("answer", agentId, value, questionId);
    this.add(item, { frame: { t: "answer", agentId, questionId, value, clientId: item.clientId } }, true);
    return item.clientId;
  }

  refreshInbox(): boolean {
    return this.rawSend({ t: "inbox.refresh" });
  }

  addTodo(title: string): boolean {
    return this.rawSend({ t: "todo.add", title });
  }

  setTodo(id: string, change: { done?: boolean; title?: string }): boolean {
    return this.rawSend({ t: "todo.set", id, ...change });
  }

  removeTodo(id: string): boolean {
    return this.rawSend({ t: "todo.remove", id });
  }

  subscriptions(request: SubscriptionRequest): Promise<Subscriptions> {
    const nonce = newClientId();
    return this.subscriptionRequests.request(nonce, () => this.rawSend({ ...request, nonce }));
  }

  refreshUsage(): boolean {
    return this.rawSend({ t: "usage.refresh" });
  }

  watchMemory(agentId: string | null): void {
    if (this.memoryWatch === agentId) return;
    this.memoryWatch = agentId;
    this.rawSend({ t: "memory.get", agentId });
  }

  fixMemory(agentId: string, itemId: string, action: MemoryAction, text = ""): string {
    this.dropFailedMemory(agentId, itemId);
    const item: Outgoing = { ...this.makeItem("memory", agentId, action === "correct" ? text : "", null), memory: { itemId, action } };
    const frame: ClientFrame = action === "correct" ? { t: "memory.fix", clientId: item.clientId, agentId, itemId, action, text } : { t: "memory.fix", clientId: item.clientId, agentId, itemId, action };
    this.add(item, { frame }, true);
    return item.clientId;
  }

  dropFailedMemory(agentId?: string, itemId?: string): void {
    const ids = new Set(
      this.state.outbox.filter((o) => o.kind === "memory" && o.failed && (agentId === undefined || o.agentId === agentId) && (itemId === undefined || o.memory?.itemId === itemId)).map((o) => o.clientId)
    );
    if (ids.size) this.patchItems(ids, () => null);
  }

  private settleMemory(agentId: string): void {
    const view = this.state.memories[agentId];
    const ids = new Set(this.state.outbox.filter((o) => o.kind === "memory" && o.agentId === agentId && o.ackedAt !== null && memorySettled(o, view)).map((o) => o.clientId));
    if (ids.size) this.patchItems(ids, () => null);
  }

  private dropFailedAnswers(questionId: string): void {
    const ids = new Set(this.state.outbox.filter((o) => o.questionId === questionId && o.failed).map((o) => o.clientId));
    if (ids.size) this.patchItems(ids, () => null);
  }

  retry(clientId: string): void {
    const item = this.state.outbox.find((o) => o.clientId === clientId);
    const payload = this.payloads.get(clientId);
    if (!item || !payload) return;
    if (!item.error) {
      this.patchItems(new Set([clientId]), (o) => ({ ...o, failed: false, sentAt: null }));
      this.transmit([clientId]);
      return;
    }
    const fresh: Outgoing = { ...item, clientId: newClientId(), sentAt: null, ackedAt: null, failed: false, error: null };
    const frame = { ...payload.frame, clientId: fresh.clientId } as ClientFrame;
    this.patchItems(new Set([clientId]), () => null);
    this.add(fresh, { frame, binary: payload.binary }, true);
  }

  answerSecret(agentId: string, messageId: number, answer: "save" | "decline", secret = ""): Promise<void> {
    if (!this.isOpen()) return Promise.reject(new Error(SECRET_OFFLINE));
    const nonce = newClientId();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.settleSecret(nonce, SECRET_NO_ANSWER), SECRET_TIMEOUT);
      this.secretWaits.set(nonce, { resolve, reject, timer });
      const sent = this.rawSend(answer === "save" ? { t: "secret.answer", agentId, messageId, answer, secret, nonce } : { t: "secret.answer", agentId, messageId, answer, nonce });
      if (!sent) this.settleSecret(nonce, SECRET_OFFLINE);
    });
  }

  private settleSecret(nonce: string, error: string | null): void {
    const wait = this.secretWaits.get(nonce);
    if (!wait) return;
    this.secretWaits.delete(nonce);
    clearTimeout(wait.timer);
    if (error === null) wait.resolve();
    else wait.reject(new Error(error));
  }

  private failSecrets(error: string): void {
    for (const nonce of [...this.secretWaits.keys()]) this.settleSecret(nonce, error);
  }

  createAgent(name: string, look: Look, area: string, persona: string | null, threadUrl?: string): Promise<string> {
    return this.agentRequest((nonce) => ({ t: "agent.create", nonce, name, look, area, persona, ...(threadUrl ? { threadUrl } : {}) }), CREATE_TIMEOUT, "present", null);
  }

  setLook(agentId: string, look: Look): Promise<string> {
    return this.agentRequest((nonce) => ({ t: "agent.look", nonce, agentId, look }), AGENT_TIMEOUT, "present", agentId);
  }

  archiveAgent(agentId: string): Promise<string> {
    return this.agentRequest((nonce) => ({ t: "agent.archive", nonce, agentId }), AGENT_TIMEOUT, "absent", agentId);
  }

  restoreAgent(agentId: string): Promise<string> {
    return this.agentRequest((nonce) => ({ t: "agent.restore", nonce, agentId }), AGENT_TIMEOUT, "present", agentId);
  }

  private agentRequest(frame: (nonce: string) => ClientFrame, timeout: number, expect: Expect, agentId: string | null): Promise<string> {
    if (!this.isOpen()) return Promise.reject(new Error(AGENT_OFFLINE));
    const nonce = newClientId();
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => this.settleAgent(nonce, null, AGENT_NO_ANSWER), timeout);
      this.agentWaits.set(nonce, { resolve, reject, timer, expect, agentId });
      if (!this.rawSend(frame(nonce))) this.settleAgent(nonce, null, AGENT_OFFLINE);
    });
  }

  private settleAgent(nonce: string, agentId: string | null, error: string | null): void {
    const wait = this.agentWaits.get(nonce);
    if (!wait) return;
    this.agentWaits.delete(nonce);
    clearTimeout(wait.timer);
    const id = agentId ?? wait.agentId;
    if (error !== null || id === null) wait.reject(new Error(error ?? AGENT_NO_ANSWER));
    else this.land(nonce, { agentId: id, expect: wait.expect, resolve: wait.resolve, timer: setTimeout(() => this.landed(nonce), AGENT_FRAME_WAIT) });
  }

  private land(nonce: string, landing: Landing): void {
    this.landing.set(nonce, landing);
    this.checkLanding();
  }

  private landed(nonce: string): void {
    const l = this.landing.get(nonce);
    if (!l) return;
    clearTimeout(l.timer);
    this.landing.delete(nonce);
    l.resolve(l.agentId);
  }

  private checkLanding(): void {
    for (const [nonce, l] of this.landing) {
      const there = this.state.agents.some((a) => a.id === l.agentId);
      if ((l.expect === "present") === there) this.landed(nonce);
    }
  }

  private failAgentWaits(error: string): void {
    for (const nonce of [...this.agentWaits.keys()]) this.settleAgent(nonce, null, error);
  }

  setVoice(agentId: string, voiceId: string): boolean {
    return this.rawSend({ t: "agent.voice", agentId, voiceId });
  }

  setPresence(visible: boolean, agentId: string | null, why: PresenceWhy | null = null): void {
    const reason = visible ? null : why;
    if (this.presence && this.presence.visible === visible && this.presence.agentId === agentId && (this.presence.why ?? null) === reason) return;
    this.presence = reason ? { visible, agentId, why: reason } : { visible, agentId };
    this.rawSend({ t: "presence", ...this.presence });
  }

  setSpeechRate(rate: number): boolean {
    return this.rawSend({ t: "settings.speechRate", rate: clampSpeechRate(rate) });
  }

  setProfile(agentId: string, alias: string | null, persona: string | null): boolean {
    return this.rawSend({ t: "agent.profile", agentId, alias, persona });
  }

  agendaDone(agentId: string, itemId: string): boolean {
    return this.rawSend({ t: "agenda.done", agentId, itemId });
  }

  scheduleCancel(agentId: string, itemId: string): boolean {
    return this.rawSend({ t: "schedule.cancel", agentId, itemId });
  }

  setPinned(agentId: string, pinned: boolean): boolean {
    return this.rawSend({ t: "agent.pin", agentId, pinned });
  }

  setSleep(on: boolean): boolean {
    return this.rawSend({ t: "sleep.set", on });
  }

  markRead(agentId: string): void {
    if (this.isOpen()) this.rawSend({ t: "read", agentId });
  }

  diag(agentId: string, event: string, detail: string): boolean {
    return this.rawSend({ t: "diag", agentId, event, detail });
  }

  callFrame(frame: ClientFrame, binary?: ArrayBuffer): boolean {
    if (frame.t === "call.accept") return this.rawSend({ ...frame, meeting: true }, binary);
    if (frame.t !== "call.start") return this.rawSend(frame, binary);
    if (!this.isOpen()) return false;
    const made = this.makeItem("call", frame.agentId, "", null);
    const item = frame.clientId ? { ...made, clientId: frame.clientId } : made;
    this.add(item, { frame: { ...frame, meeting: true, clientId: item.clientId } }, false);
    if (this.state.outbox.find((o) => o.clientId === item.clientId)?.sentAt != null) return true;
    this.patchItems(new Set([item.clientId]), () => null);
    return false;
  }

  cancelCallStart(clientId: string): void {
    this.patchItems(new Set([clientId]), (item) => item.kind === "call" ? null : item);
  }

  get connected(): boolean {
    return this.isOpen();
  }

  localDemoEpoch(meta: Presentation): number | undefined {
    if (!this.isOpen() || this.freshSocket || !this.callActive || this.presentations.main()?.meta !== meta) return;
    return this.presentations.localEpoch(meta, this.state.calls[meta.callId]);
  }

  localDemo(meta: Presentation, data: Record<string, unknown>): boolean {
    const { callId, floorVersion, id } = meta;
    const epoch = this.localDemoEpoch(meta);
    if (epoch === undefined) return false;
    return this.rawSend({ t: "call.present", action: "local", callId, floorVersion, id, data: { ...data, epoch } });
  }

  phase(callId: string): Phase | undefined {
    return this.state.phases[callId];
  }

  private tick(): void {
    const now = Date.now();
    if (this.isOpen() && now - this.lastRx > SILENCE_LIMIT) {
      this.forceReconnect();
      return;
    }
    const failing = new Set<string>();
    const drop = new Set<string>();
    for (const o of this.state.outbox) {
      if (o.kind === "call") {
        if (now - Date.parse(o.createdAt) > CALL_START_TTL + 3000) drop.add(o.clientId);
        continue;
      }
      if (o.ackedAt === null) {
        if (!o.failed && o.sentAt !== null && now - o.sentAt > ACK_TIMEOUT) failing.add(o.clientId);
        continue;
      }
      const ttl = o.kind === "answer" || o.kind === "memory" || o.questionId ? ACKED_ANSWER_TTL : ACKED_MESSAGE_TTL;
      if (now - o.ackedAt > ttl) drop.add(o.clientId);
    }
    if (failing.size) this.patchItems(failing, (o) => ({ ...o, failed: true }));
    if (drop.size) this.patchItems(drop, () => null);
  }

  private onAck(clientId: string, callId: string | null, error: string | null): void {
    const item = this.state.outbox.find((o) => o.clientId === clientId);
    if (item && item.kind === "calltext") {
      this.patchItems(new Set([clientId]), () => null);
    } else if (item && error && item.kind !== "call") {
      if (item.kind === "memory") unstore(clientId);
      this.patchItems(new Set([clientId]), (o) => ({ ...o, failed: true, error, ackedAt: null }));
    } else if (item) {
      const answered = !!item.questionId && this.isAnswered(item.agentId, item.questionId);
      const fixed = item.kind === "memory" && memorySettled(item, this.state.memories[item.agentId]);
      if (item.kind === "call" || answered || fixed) this.patchItems(new Set([clientId]), () => null);
      else {
        unstore(clientId);
        this.patchItems(new Set([clientId]), (o) => ({ ...o, ackedAt: Date.now(), failed: false }));
      }
    }
    this.emit("ack", clientId, callId, error);
  }

  private isAnswered(agentId: string, questionId: string): boolean {
    return (this.state.messages[agentId] ?? []).some((m) => m.kind === "question" && m.body?.questionId === questionId && m.body?.status === "answered");
  }

  private settle(messages: Message[]): void {
    const ids = new Set<string>();
    const used = new Set<number>();
    for (const o of this.state.outbox) {
      if (o.kind === "call") continue;
      const hit = messages.find((m) => !used.has(m.id) && (settledBy(o, m) || questionSettles(o, m)));
      if (!hit) continue;
      ids.add(o.clientId);
      if (hit.kind !== "question") used.add(hit.id);
    }
    if (ids.size) this.patchItems(ids, () => null);
  }

  private handle(frame: ServerFrame): void {
    switch (frame.t) {
      case "snapshot": {
        const rejoin = this.freshSocket;
        this.freshSocket = false;
        this.applySnapshot((frame.agents ?? []).map(agentOf), frame.messages ?? {}, clampSpeechRate(frame.speechRate), sleepOf(frame.sleep), inboxOf(frame.inbox), rejoin);
        this.set({ archived: archivedOf(frame.archived), newAgent: newAgentOf(frame.newAgent), usage: usageOf(frame.usage), todos: todosOf(frame.todos) });
        this.checkLanding();
        return;
      }
      case "inbox": {
        const inbox = inboxOf(frame.items);
        if (inbox) this.set({ inbox });
        return;
      }
      case "todos":
        if (Array.isArray(frame.items)) this.set({ todos: todosOf(frame.items) });
        return;
      case "subscriptions.result":
        this.subscriptionRequests.receive(frame);
        return;
      case "subscriptions.changed":
        this.emit("subscriptionsChanged");
        return;
      case "usage":
        if (Array.isArray(frame.meters)) this.set({ usage: usageOf(frame.meters) });
        return;
      case "memory": {
        const agentId = frame.memory && typeof frame.memory.agentId === "string" ? frame.memory.agentId : typeof frame.agentId === "string" ? frame.agentId : null;
        if (!agentId) return;
        const view = frame.memory && Array.isArray(frame.memory.sections) ? frame.memory : null;
        this.set({ memories: { ...this.state.memories, [agentId]: view } });
        this.settleMemory(agentId);
        return;
      }
      case "sleep":
        this.set({ sleep: sleepOf(frame.sleep) });
        return;
      case "settings":
        this.set({ speechRate: clampSpeechRate(frame.speechRate) });
        return;
      case "voices":
        this.set({ voices: Array.isArray(frame.voices) ? frame.voices.filter((v) => v && typeof v.id === "string") : [] });
        return;
      case "version":
        this.newerWeb = frame.web !== ownBundle() && ownBundle() !== null ? frame.web : null;
        this.reloadIfNewer();
        return;
      case "agent": {
        if (!frame.agent || typeof frame.agent.id !== "string") return;
        const agent = agentOf(frame.agent);
        const agents = this.state.agents.slice();
        const idx = agents.findIndex((a) => a.id === agent.id);
        if (idx >= 0) agents[idx] = agent;
        else agents.push(agent);
        this.set({ agents: sortAgents(agents) });
        this.checkLanding();
        return;
      }
      case "agent.removed": {
        if (typeof frame.agentId !== "string") return;
        const agentId = frame.agentId;
        if (!this.state.agents.some((a) => a.id === agentId)) return;
        this.set({ agents: this.state.agents.filter((a) => a.id !== agentId) });
        this.checkLanding();
        this.emit("removed", agentId);
        return;
      }
      case "archived":
        this.set({ archived: archivedOf(frame.archived) });
        return;
      case "agent.result":
        if (typeof frame.nonce === "string") {
          const error = frame.ok === true ? null : typeof frame.error === "string" && frame.error ? frame.error : "Crew refused it. Try again.";
          this.settleAgent(frame.nonce, error === null && typeof frame.agentId === "string" ? frame.agentId : null, error);
        }
        return;
      case "message":
        this.applyMessage(frame.message);
        return;
      case "call":
        this.applyCall(withPeers(frame.call));
        return;
      case "call.presentation":
        if (this.state.calls[frame.callId]?.floor?.floorVersion === frame.floorVersion) {
          this.presentationClock.enqueue(frame, () => this.presentations.accept(frame, this.state.calls[frame.callId], (control) => this.rawSend(control)));
        }
        return;
      case "call.demo": {
        const epoch = this.presentations.localEpoch(frame, this.state.calls[frame.callId]);
        if (epoch !== undefined && this.isOpen() && !this.freshSocket && this.callActive &&
            frame.data && typeof frame.data === "object" && !Array.isArray(frame.data) && frame.data.epoch === epoch) {
          this.emit("demo", frame);
        }
        return;
      }
      case "call.phase":
        this.set({ phases: { ...this.state.phases, [frame.callId]: frame.phase } });
        return;
      case "call.audio":
        this.expectBinary = { callId: frame.callId, floorVersion: frame.floorVersion, speaker: frame.speaker, item: frame.item, seq: frame.seq, mime: frame.mime, kind: typeof frame.kind === "string" ? frame.kind : undefined };
        return;
      case "call.stopAudio": {
        const floorVersion = this.presentationClock.cancel(frame.callId);
        this.emit("stopAudio", frame.callId);
        const call = this.state.calls[frame.callId];
        if (floorVersion !== undefined && call?.status === "active" && call.floor?.floorVersion === floorVersion) {
          this.rawSend({ t: "call.present", action: "sync", callId: frame.callId, floorVersion, localDemo: 1 });
        }
        return;
      }
      case "call.moved":
        this.presentationClock.cancel(frame.callId);
        if (this.presentations.main()?.meta.callId === frame.callId) this.presentations.clear();
        this.emit("moved", frame.callId);
        return;
      case "banner":
        this.set({ banner: frame.text ? { level: frame.level, text: frame.text } : null });
        return;
      case "ack":
        if (typeof frame.clientId === "string") {
          const callId = typeof frame.callId === "string" && frame.callId.trim() ? frame.callId : null;
          this.onAck(frame.clientId, callId, typeof frame.error === "string" && frame.error ? frame.error : null);
        }
        return;
      case "secret.result":
        if (typeof frame.nonce === "string") this.settleSecret(frame.nonce, frame.ok === true ? null : typeof frame.error === "string" && frame.error ? frame.error : "Not saved. Try again.");
        return;
      case "ping":
        this.rawSend({ t: "pong" });
        return;
    }
  }

  private applySnapshot(agents: AgentView[], messages: Record<string, Message[]>, speechRate: number, sleep: SleepState, inbox: InboxItem[] | null, rejoin: boolean): void {
    const msgs: Record<string, Message[]> = {};
    const calls: Record<string, CallView> = {};
    const prevCalls = this.state.calls;
    for (const [agentId, list] of Object.entries(messages)) {
      const sorted = (list ?? []).slice().sort((a, b) => a.id - b.id);
      msgs[agentId] = sorted;
      for (const m of sorted) {
        if (m.kind !== "call") continue;
        const c = callFromBody(m);
        if (c) calls[c.id] = currentCall(c, prevCalls[c.id], true);
      }
    }
    const wasReady = this.state.ready;
    const known = new Set<number>();
    for (const list of Object.values(this.state.messages)) for (const m of list) known.add(m.id);
    const phases: Record<string, Phase> = {};
    if (!rejoin) for (const [callId, p] of Object.entries(this.state.phases)) {
      const call = calls[callId];
      if (call?.floor?.floorVersion !== prevCalls[callId]?.floor?.floorVersion) continue;
      if (call?.status === "active" || call?.status === "ringing") phases[callId] = p;
    }
    this.set({ ready: true, agents: sortAgents(agents), messages: msgs, calls, phases, speechRate, sleep, inbox });
    const all = Object.values(msgs).flat();
    this.settle(all.filter((m) => typeof m.body?.clientId === "string" || m.kind === "question"));
    for (const c of Object.values(calls)) {
      const prev = prevCalls[c.id];
      if (!prev || prev.status !== c.status || c.floor?.floorVersion !== prev.floor?.floorVersion) this.emit("call", c, prev);
    }
    if (rejoin) this.emit("snapshot");
    if (wasReady) {
      const missed = all.filter((m) => m.role === "agent" && ((m.kind === "question" && m.body?.status === "open") || (m.kind === "secret" && m.body?.status === "pending")) && !known.has(m.id));
      if (missed.length) this.emit("missedQuestions", missed);
    }
  }

  private applyMessage(m: Message): void {
    const { list, isNew } = insertMessage(this.state.messages[m.agentId], m);
    const patch: Partial<State> = { messages: { ...this.state.messages, [m.agentId]: list } };
    const call = m.kind === "call" ? callFromBody(m) : null;
    const callChange = call && this.patchCall(patch, call, true);
    this.set(patch);
    if (isNew || m.kind === "question") this.settle([m]);
    this.emit("message", m, isNew);
    if (callChange) this.emit("call", callChange.c, callChange.prev);
  }

  private patchCall(patch: Partial<State>, incoming: CallView, fromHistory: boolean) {
    const prev = this.state.calls[incoming.id];
    const c = currentCall(incoming, prev, fromHistory);
    if (c === prev) return null;
    patch.calls = { ...this.state.calls, [c.id]: c };
    const changed = c.floor?.floorVersion !== prev?.floor?.floorVersion;
    if (prev?.floor && changed) patch.phases = { ...this.state.phases, [c.id]: "listening" };
    return !prev || prev.status !== c.status || changed ? { c, prev } : null;
  }

  private applyCall(c: CallView): void {
    const patch: Partial<State> = {};
    const change = this.patchCall(patch, c, false);
    if (patch.calls) this.set(patch);
    if (change) this.emit("call", change.c, change.prev);
  }
}

export const client = new CrewClient();
