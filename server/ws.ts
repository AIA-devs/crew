import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { Actions } from "./actions.ts";
import type { Chat } from "./chat.ts";
import { ACKED_FRAMES, CallSockets, CATCH_UP_OVERLAP_MS, catchUpFrom, HISTORY_LIMIT, historySum, type HistorySum, Liveness, LOOKING_PING_MS, movedFrame, RecentKeys } from "./delivery.ts";
import { errorText } from "./errors.ts";
import type { InboxItem } from "./inbox.ts";
import type { Memory } from "./memory.ts";
import { type ClientState, parseDeviceFrame, parsePresence, type Presence } from "./push/policy.ts";
import type { SecretAnswerInput, SecretResult } from "./prompts.ts";
import { AGENT_FRAMES, type AgentCommand, type AgentResult, type ArchivedAgent, type NewAgentInfo, NONCE_MAX, parseAgentCommand } from "./roster.ts";
import type { SleepState } from "./sleep.ts";
import { AGENT_ERRORS, humanError, INTAKE_ERRORS, TEXT } from "./texts.ts";
import type { DeviceRow, Message, Store } from "./store.ts";
import type { AgentView } from "./supervisor.ts";
import type { Subscriptions } from "./subscriptions.ts";
import { type TodoChange, type TodoItem, validTitle } from "./todos.ts";
import { type CrewTree, TREE_POLL_MS, treeKey } from "./tree.ts";
import type { UsageMeter } from "./usage.ts";
import { type PhraseSound, readSound } from "./voice/stray.ts";
import type { SwitchTarget } from "./voice/call.ts";
import type { VoiceView } from "./voice/voices.ts";
import { CallSwitches } from "./wsSwitch.ts";
import { PresentationStream } from "./presentation/stream.ts";
import { validSelection } from "./presentation/selection.ts";
import { validDemoInput, validLocalData } from "./presentation/protocol.ts";

export type Level = "info" | "error";

export class Hub {
  readonly presentationStream = new PresentationStream();
  readonly clients = new Set<WebSocket>();
  private readonly banners = new Map<string, { level: Level; text: string }>();
  readonly callSockets = new CallSockets<WebSocket>();
  readonly presence = new Map<WebSocket, Presence>();
  readonly heardAt = new Map<WebSocket, number>();
  readonly ios = new Set<WebSocket>();
  leftAt: number | null = null;

  presences(): Presence[] {
    return [...this.presence.entries()].filter(([client]) => this.clients.has(client)).map(([, presence]) => presence);
  }

  heard(client: WebSocket, at: number): void {
    if (this.clients.has(client)) this.heardAt.set(client, at);
  }

  setPresence(client: WebSocket, presence: Presence, at: number): void {
    if (!this.clients.has(client)) return;
    const before = this.presence.get(client);
    this.presence.set(client, presence);
    if (before?.visible && !presence.visible && presence.why !== "idle") this.left(at);
  }

  private left(at: number): void {
    this.leftAt = Math.max(this.leftAt ?? 0, at);
  }

  looking(): WebSocket[] {
    return [...this.clients].filter((client) => this.presence.get(client)?.visible === true);
  }

  forget(client: WebSocket): void {
    if (this.presence.get(client)?.visible) this.left(this.heardAt.get(client) ?? 0);
    this.clients.delete(client);
    this.presence.delete(client);
    this.heardAt.delete(client);
    this.ios.delete(client);
  }

  clientStates(): ClientState[] {
    return [...this.clients].map((client) => ({ kind: this.ios.has(client) ? "ios" : "web", heardAt: this.heardAt.get(client) ?? 0, presence: this.presence.get(client) ?? null }));
  }

  broadcast(msg: object): void {
    const data = JSON.stringify(msg);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(data);
    }
  }

  bindCall(callId: string, client: WebSocket): WebSocket | null {
    if (this.callSockets.get(callId) !== client) this.presentationStream.clear(callId);
    return this.callSockets.bind(callId, client);
  }

  callSocket(callId: string): WebSocket | null {
    return this.callSockets.get(callId);
  }

  unbindSocket(client: WebSocket): string[] {
    return this.callSockets.release(client);
  }

  moveCall(fromCallId: string, toCallId: string): void {
    const displaced = this.callSockets.move(fromCallId, toCallId);
    if (displaced && displaced.readyState === WebSocket.OPEN) displaced.send(JSON.stringify(movedFrame(toCallId)));
  }

  sendPresentation(callId: string, frame: object): boolean {
    const socket = this.callSockets.get(callId);
    return !!socket && this.presentationStream.send(callId, socket, frame, () => this.callSockets.get(callId) === socket);
  }

  sendAudio(callId: string, header: object, bytes: Buffer): number {
    const bound = this.callSockets.get(callId);
    const targets = bound && bound.readyState === WebSocket.OPEN ? [bound] : [...this.clients];
    const json = JSON.stringify(header);
    let buffered = 0;
    for (const client of targets) {
      if (client.readyState !== WebSocket.OPEN) continue;
      client.send(json);
      client.send(bytes, { binary: true, compress: false });
      buffered = Math.max(buffered, client.bufferedAmount);
    }
    return buffered;
  }

  bannerFrame(): { t: "banner"; level: Level; text: string } {
    const entries = [...this.banners.values()];
    const errors = entries.filter((entry) => entry.level === "error");
    const shown = errors.length > 0 ? errors : entries;
    return { t: "banner", level: errors.length > 0 ? "error" : "info", text: shown.map((entry) => entry.text).join(" · ") };
  }

  setBanner(key: string, level: Level, text: string | null): void {
    const before = JSON.stringify(this.bannerFrame());
    if (text) this.banners.set(key, { level, text });
    else this.banners.delete(key);
    const after = this.bannerFrame();
    if (JSON.stringify(after) !== before) this.broadcast(after);
  }

  hasBanner(): boolean {
    return this.banners.size > 0;
  }
}

export type CallActions = {
  start(agentId: string): unknown;
  accept(callId: string): Promise<void>;
  decline(callId: string): void;
  end(callId: string): void;
  utterance(callId: string, audio: Buffer, mime: string, streamId?: string | null, sound?: PhraseSound | null, said?: { version?: number; elsewhere?: boolean; source?: symbol }): Promise<void>;
  streamAudio?(callId: string, streamId: string, pcm: Buffer, floorVersion?: number, source?: symbol): void;
  bargeIn(callId: string, via?: "bargein" | "hearing", stream?: string): void;
  hearing?(callId: string, stream?: string): void;
  quietInput?(callId: string, stream?: string): void;
  muted?(callId: string): void;
  get(callId: string): { agentId: string } | null;
  clientBound?(callId: string, moved?: boolean): void;
  noteSource?(callId: string, source: symbol): void;
  clientGone?(callId: string): void;
  follow?(callId: string): { id: string } | null;
  switchTo?(callId: string, to: SwitchTarget): Promise<void>;
};

export type WsDeps = {
  meeting?: import("./voice/meeting.ts").Meetings;
  hub: Hub;
  store: Store;
  chat: Chat;
  actions: Actions;
  calls: () => CallActions;
  present?(callId: string, frame: Record<string, unknown>): void;
  views(): AgentView[];
  agentIds(): string[];
  log(kind: string, agentId: string | null, detail: unknown): void;
  webVersion?(): string | null;
  voices?(): VoiceView[];
  speechRate?(): number;
  setSpeechRate?(rate: unknown): void;
  setVoice?(agentId: string, voiceId: string): void;
  setProfile?(agentId: string, alias: string | null, persona: string | null): "changed" | "same" | "too-long";
  agendaDone?(agentId: string, itemId: string): void;
  scheduleCancel?(agentId: string, itemId: string): void;
  setPinned?(agentId: string, pinned: boolean): void;
  sleep?(): SleepState;
  setSleep?(on: boolean): void;
  todos?(): TodoItem[];
  todoAdd?(title: string): void;
  todoSet?(id: string, change: TodoChange): void;
  todoRemove?(id: string): void;
  deviceRegistered?(device: DeviceRow): void;
  answerSecret?(input: SecretAnswerInput): Promise<SecretResult>;
  inbox?(): InboxItem[];
  refreshInbox?(): void;
  usage?(): UsageMeter[];
  refreshUsage?(): void;
  subscriptions?: Subscriptions;
  memory?: Memory;
  archived?(): ArchivedAgent[];
  newAgent?(): NewAgentInfo;
  agentCommand?(command: AgentCommand): Promise<AgentResult>;
  memoryPollMs?: number;
  tree?(): CrewTree;
  treePollMs?: number;
  now?(): number;
  pingMs?: number;
  deadMs?: number;
  lookingPingMs?: number;
};

type Frame = Record<string, unknown> & { t?: unknown };
type Probe = { socket: WebSocket; done(answer: boolean): void; timer: ReturnType<typeof setTimeout> };

const ONLINE_WAIT_MS = 1500;

export const COMPRESS_FROM = 1024;

const FROM_ANY_SOCKET = new Set(["call.accept", "call.end", "call.utterance", "call.text"]);
const BINARY_FRAMES = new Set(["voice.message", "call.utterance", "call.stream"]);

const APP_DIAG_LIMIT = 600;
const APP_DIAG_WINDOW_MS = 10 * 60 * 1000;
const APP_DIAG_SEEN = 5000;
const APP_DIAG_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const APP_DIAG_PAST_MS = 40 * 24 * 60 * 60 * 1000;
const APP_DIAG_AHEAD_MS = 24 * 60 * 60 * 1000;
const APP_DIAG_PRUNE_MS = 60 * 60 * 1000;
const APP_DIAG_DROPPED = `more than ${APP_DIAG_LIMIT} app diagnostics in 10 minutes from this app; the rest of this window is dropped`;

export type AppDiag = { app: "mac" | "iphone"; build: string; launch: string; seq: number; clientAt: string; event: string; detail: string };

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nullableText(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

export function parseProfileFrame(frame: Record<string, unknown>, agentIds: readonly string[]): { agentId: string; alias: string | null; persona: string | null } | null {
  const agentId = str(frame.agentId);
  const alias = nullableText(frame.alias);
  const persona = nullableText(frame.persona);
  if (!agentIds.includes(agentId) || alias === undefined || persona === undefined) return null;
  return { agentId, alias, persona };
}

export function parseAgendaDone(frame: Record<string, unknown>, agentIds: readonly string[]): { agentId: string; itemId: string } | null {
  const agentId = str(frame.agentId);
  const itemId = str(frame.itemId);
  if (!agentIds.includes(agentId) || !/^a\d+$/.test(itemId)) return null;
  return { agentId, itemId };
}

export function parseScheduleCancel(frame: Record<string, unknown>, agentIds: readonly string[]): { agentId: string; itemId: string } | null {
  const agentId = str(frame.agentId);
  const itemId = str(frame.itemId);
  if (!agentIds.includes(agentId) || !/^[rw]\d+$/.test(itemId)) return null;
  return { agentId, itemId };
}

export function parsePin(frame: Record<string, unknown>, agentIds: readonly string[]): { agentId: string; pinned: boolean } | null {
  const agentId = str(frame.agentId);
  if (!agentIds.includes(agentId) || typeof frame.pinned !== "boolean") return null;
  return { agentId, pinned: frame.pinned };
}

export function parseTodoAdd(frame: Record<string, unknown>): { title: string } | null {
  const title = validTitle(frame.title);
  return title === null ? null : { title };
}

export function parseTodoSet(frame: Record<string, unknown>): { id: string; change: TodoChange } | null {
  const id = str(frame.id);
  const done = frame.done ?? undefined;
  const raw = frame.title ?? undefined;
  if (!/^t\d+$/.test(id) || (done === undefined && raw === undefined)) return null;
  if (done !== undefined && typeof done !== "boolean") return null;
  const title = raw === undefined ? undefined : validTitle(raw);
  if (title === null) return null;
  return { id, change: { ...(done === undefined ? {} : { done }), ...(title === undefined ? {} : { title }) } };
}

export function parseTodoRemove(frame: Record<string, unknown>): { id: string } | null {
  const id = str(frame.id);
  return /^t\d+$/.test(id) ? { id } : null;
}

export function parseAppDiag(frame: Record<string, unknown>, now: number): AppDiag | null {
  const app = frame.app === "mac" || frame.app === "iphone" ? frame.app : null;
  const event = str(frame.event).trim().slice(0, 40);
  if (!app || !event) return null;
  const seq = typeof frame.seq === "number" && Number.isSafeInteger(frame.seq) && frame.seq >= 0 ? frame.seq : 0;
  const at = typeof frame.at === "number" && Number.isFinite(frame.at) && frame.at >= now - APP_DIAG_PAST_MS && frame.at <= now + APP_DIAG_AHEAD_MS ? frame.at : now;
  return { app, build: str(frame.build).slice(0, 40), launch: str(frame.launch).slice(0, 16), seq, clientAt: new Date(at).toISOString(), event, detail: str(frame.detail).slice(0, 8000) };
}

type SnapshotDeps = Pick<WsDeps, "store" | "views" | "agentIds" | "speechRate" | "sleep" | "inbox" | "todos" | "usage" | "archived" | "newAgent">;

export type Snapshot = {
  t: "snapshot";
  at: string;
  agents: AgentView[];
  messages: Record<string, Message[]>;
  speechRate?: number;
  sleep: SleepState;
  inbox: InboxItem[];
  todos: TodoItem[];
  usage: UsageMeter[];
  archived: ArchivedAgent[];
  newAgent?: NewAgentInfo;
};

export type CatchUp = Omit<Snapshot, "t"> & { t: "resume"; since: string; sums: Record<string, HistorySum> };

export function snapshot(deps: SnapshotDeps, list = (agentId: string): Message[] => deps.store.recentMessages(agentId, HISTORY_LIMIT)): Snapshot {
  const messages: Record<string, Message[]> = {};
  for (const agentId of deps.agentIds()) messages[agentId] = list(agentId);
  const rate = deps.speechRate?.();
  const newAgent = deps.newAgent?.();
  return { t: "snapshot", at: deps.store.now(), agents: deps.views(), messages, ...(rate === undefined ? {} : { speechRate: rate }), sleep: deps.sleep?.() ?? null, inbox: deps.inbox?.() ?? [], todos: deps.todos?.() ?? [], usage: deps.usage?.() ?? [], archived: deps.archived?.() ?? [], ...(newAgent ? { newAgent } : {}) };
}

export function catchUp(deps: SnapshotDeps, since: string): CatchUp {
  const from = new Date(Date.parse(since) - CATCH_UP_OVERLAP_MS).toISOString();
  const sums: Record<string, HistorySum> = {};
  const changed = snapshot(deps, (agentId) => {
    const stamps = deps.store.recentStamps(agentId, HISTORY_LIMIT);
    sums[agentId] = historySum(stamps);
    return stamps.filter((stamp) => stamp.at >= from).map((stamp) => deps.store.message(stamp.id)!);
  });
  return { ...changed, t: "resume", since, sums };
}

type MemoryWatch = { agentId: string; sig: string; json: string };

export class WsServer {
  readonly wss: WebSocketServer;
  readonly liveness: Liveness<WebSocket>;
  private readonly deps: WsDeps;
  private readonly pinger: ReturnType<typeof setInterval>;
  private readonly memoryTimer: ReturnType<typeof setInterval>;
  readonly memoryWatch = new Map<WebSocket, MemoryWatch>();
  private readonly treeTimer: ReturnType<typeof setInterval>;
  readonly treeWatch = new Map<WebSocket, string>();
  private readonly lookingPinger: ReturnType<typeof setInterval>;
  private readonly appDiagSeen = new RecentKeys(APP_DIAG_SEEN);
  private readonly appDiagWindows = new Map<WebSocket, { start: number; count: number }>();
  private appDiagPrunedAt = 0;
  private probes: Probe[] = [];
  private readonly switches: CallSwitches<WebSocket>;
  private readonly inFlight = new Set<Promise<void>>();
  private readonly speechSources = new WeakMap<WebSocket, symbol>();
  private closing = false;

  constructor(deps: WsDeps) {
    this.deps = deps;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024, perMessageDeflate: { threshold: COMPRESS_FROM } });
    this.wss.on("connection", (socket: WebSocket, req?: IncomingMessage) => this.connect(socket, catchUpFrom(req?.url, deps.store.now())));
    this.liveness = new Liveness<WebSocket>({ clock: deps.now, pingMs: deps.pingMs, deadMs: deps.deadMs });
    this.pinger = setInterval(() => this.sweep(), this.liveness.pingMs);
    this.pinger.unref?.();
    this.memoryTimer = setInterval(() => this.memoryTick(), deps.memoryPollMs ?? 1500);
    this.memoryTimer.unref?.();
    this.treeTimer = setInterval(() => this.treeTick(), deps.treePollMs ?? TREE_POLL_MS);
    this.treeTimer.unref?.();
    this.lookingPinger = setInterval(() => this.pingLooking(), deps.lookingPingMs ?? LOOKING_PING_MS);
    this.lookingPinger.unref?.();
    this.switches = new CallSwitches<WebSocket>({ calls: () => this.deps.calls(), sockets: deps.hub.callSockets, frames: deps.actions.frames, send: (socket, frame) => this.sendJson(socket, frame), log: (kind, agentId, detail) => this.deps.log(kind, agentId, detail), now: () => this.now() });
  }

  pingLooking(): number {
    const sockets = this.deps.hub.looking();
    for (const socket of sockets) this.ping(socket);
    return sockets.length;
  }

  memoryTick(): void {
    const sigs = new Map<string, string>();
    for (const [socket, watch] of this.memoryWatch) {
      if (!this.deps.hub.clients.has(socket)) {
        this.memoryWatch.delete(socket);
        continue;
      }
      let sig = sigs.get(watch.agentId);
      if (sig === undefined) {
        try {
          sig = this.deps.memory?.signature(watch.agentId) ?? "";
        } catch {
          sig = "";
        }
        sigs.set(watch.agentId, sig);
      }
      if (sig !== watch.sig) this.sendMemory(socket, watch.agentId);
    }
  }

  treeTick(): number {
    for (const socket of this.treeWatch.keys()) if (!this.deps.hub.clients.has(socket)) this.treeWatch.delete(socket);
    if (this.treeWatch.size === 0 || !this.deps.tree) return 0;
    const tree = this.buildTree();
    if (!tree) return 0;
    const key = treeKey(tree);
    let sent = 0;
    for (const [socket, last] of this.treeWatch) {
      if (last === key) continue;
      this.treeWatch.set(socket, key);
      this.sendJson(socket, { t: "tree", tree });
      sent += 1;
    }
    return sent;
  }

  private buildTree(): CrewTree | null {
    try {
      return this.deps.tree?.() ?? null;
    } catch (error) {
      this.deps.log("tree-error", null, { error: errorText(error) });
      return null;
    }
  }

  private watchTree(socket: WebSocket, on: boolean): void {
    if (!on) {
      this.treeWatch.delete(socket);
      return;
    }
    if (!this.deps.hub.clients.has(socket) || !this.deps.tree) return;
    const tree = this.buildTree();
    this.treeWatch.set(socket, tree ? treeKey(tree) : "");
    if (tree) this.sendJson(socket, { t: "tree", tree });
  }

  broadcastSnapshot(): number {
    const data = JSON.stringify(snapshot(this.deps));
    let sent = 0;
    for (const client of this.deps.hub.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      client.send(data);
      sent += 1;
    }
    return sent;
  }

  memoryChanged(agentId: string): void {
    for (const [socket, watch] of this.memoryWatch) if (watch.agentId === agentId) this.sendMemory(socket, agentId);
  }

  private sendMemory(socket: WebSocket, agentId: string, force = false): void {
    const memory = this.deps.memory;
    if (!memory) {
      this.sendJson(socket, { t: "memory", agentId, memory: null });
      return;
    }
    let sig = "";
    let view = null;
    try {
      sig = memory.signature(agentId);
      view = memory.view(agentId);
    } catch (error) {
      this.deps.log("memory-error", agentId, { error: errorText(error) });
    }
    const json = JSON.stringify(view);
    const watch = this.memoryWatch.get(socket);
    if (watch && watch.agentId === agentId) {
      watch.sig = sig;
      if (!force && watch.json === json) return;
      watch.json = json;
    }
    this.sendJson(socket, view ? { t: "memory", memory: view } : { t: "memory", agentId, memory: null });
  }

  private watchMemory(socket: WebSocket, raw: unknown): void {
    if (raw === null) {
      this.memoryWatch.delete(socket);
      return;
    }
    const agentId = str(raw);
    if (!this.deps.agentIds().includes(agentId)) {
      this.memoryWatch.delete(socket);
      this.sendJson(socket, { t: "memory", agentId, memory: null });
      return;
    }
    if (this.deps.hub.clients.has(socket)) this.memoryWatch.set(socket, { agentId, sig: "", json: "" });
    this.sendMemory(socket, agentId, true);
  }

  sweep(): { pinged: number; dropped: number } {
    const { ping, drop } = this.liveness.sweep();
    for (const socket of drop) {
      this.deps.log("ws-dropped", null, { reason: "no answer to ping" });
      socket.terminate();
    }
    for (const socket of ping) this.ping(socket);
    return { pinged: ping.length, dropped: drop.length };
  }

  private ping(socket: WebSocket): void {
    this.sendJson(socket, { t: "ping", at: this.deps.store.now() });
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private sendJson(socket: WebSocket, frame: object): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (this.closing) {
      socket.destroy();
      return;
    }
    if (this.deps.meeting?.wire.upgrade(req, socket, head)) return;
    this.wss.handleUpgrade(req, socket, head, (client) => this.wss.emit("connection", client, req));
  }

  async close(): Promise<void> {
    this.closing = true;
    clearInterval(this.pinger);
    clearInterval(this.memoryTimer);
    clearInterval(this.treeTimer);
    clearInterval(this.lookingPinger);
    for (const client of this.wss.clients) client.terminate();
    this.wss.close();
    await Promise.allSettled(this.inFlight);
  }

  private connect(socket: WebSocket, since: string | null): void {
    const hub = this.deps.hub;
    hub.clients.add(socket);
    this.speechSources.set(socket, Symbol());
    hub.heard(socket, this.now());
    this.liveness.track(socket);
    try {
      socket.send(JSON.stringify(since === null ? snapshot(this.deps) : catchUp(this.deps, since)));
      const voices = this.deps.voices?.();
      if (voices) socket.send(JSON.stringify({ t: "voices", voices }));
      const web = this.deps.webVersion?.() ?? null;
      if (web) socket.send(JSON.stringify({ t: "version", web }));
      socket.send(JSON.stringify(hub.bannerFrame()));
      for (const frame of this.deps.actions.staleCallFrames?.() ?? []) socket.send(JSON.stringify(frame));
    } catch (error) {
      this.deps.log("ws-error", null, { error: errorText(error) });
    }
    let pending: Frame | null = null;
    socket.on("message", (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      this.liveness.touch(socket);
      if (isBinary) {
        hub.heard(socket, this.now());
        const frame = pending;
        pending = null;
        if (!frame) return;
        const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
        this.receive(socket, frame, bytes);
        return;
      }
      let frame: Frame;
      try {
        frame = JSON.parse(data.toString()) as Frame;
      } catch {
        return;
      }
      if (frame?.t === "alive") return;
      hub.heard(socket, this.now());
      if (!frame || typeof frame !== "object") return;
      if (frame.t === "pong") {
        this.answered(socket, true);
        return;
      }
      if (BINARY_FRAMES.has(str(frame.t))) {
        pending = frame;
        return;
      }
      this.receive(socket, frame, null);
    });
    socket.on("close", () => this.disconnect(socket));
    socket.on("error", () => this.disconnect(socket));
  }

  online(callId: string): Promise<boolean> {
    const socket = this.deps.hub.callSocket(callId);
    if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.resolve(false);
    return new Promise((resolve) => {
      const probe: Probe = { socket, done: resolve, timer: setTimeout(() => this.answered(socket, false), ONLINE_WAIT_MS) };
      this.probes.push(probe);
      this.ping(socket);
    });
  }

  private answered(socket: WebSocket, answer: boolean): void {
    const probes = this.probes.filter((probe) => probe.socket === socket);
    if (probes.length === 0) return;
    this.probes = this.probes.filter((probe) => probe.socket !== socket);
    for (const probe of probes) {
      clearTimeout(probe.timer);
      probe.done(answer);
    }
  }

  private disconnect(socket: WebSocket): void {
    this.answered(socket, false);
    this.deps.hub.forget(socket);
    this.liveness.forget(socket);
    this.memoryWatch.delete(socket);
    this.treeWatch.delete(socket);
    this.appDiagWindows.delete(socket);
    for (const callId of this.deps.hub.unbindSocket(socket)) {
      this.deps.hub.presentationStream.clear(callId);
      try {
        if (this.deps.meeting?.has(callId)) this.deps.present?.(callId, { action: "disconnect" });
        this.deps.calls().clientGone?.(callId);
      } catch (error) {
        this.deps.log("ws-error", null, { frame: "close", error: errorText(error) });
      }
    }
  }

  private bind(callId: string, socket: WebSocket): void {
    if (!callId || this.heldElsewhere(callId, socket) || socket.readyState !== WebSocket.OPEN) return;
    this.take(callId, socket);
  }

  private heldElsewhere(callId: string, socket: WebSocket): boolean {
    const holder = this.deps.meeting?.has(callId) ? this.deps.hub.callSockets.get(callId) : null;
    return !!holder && holder !== socket;
  }

  private take(callId: string, socket: WebSocket): void {
    const source = this.speechSources.get(socket);
    if (source && this.deps.hub.callSocket(callId) !== socket) this.deps.calls().noteSource?.(callId, source);
    const previous = this.deps.hub.bindCall(callId, socket);
    if (previous) {
      if (this.deps.meeting?.has(callId)) this.deps.present?.(callId, { action: "disconnect" });
      this.sendJson(previous, movedFrame(callId));
    }
    this.deps.calls().clientBound?.(callId, previous !== null);
  }

  private async intake(socket: WebSocket, frame: Frame, bytes: Buffer | null): Promise<void> {
    const intake = this.deps.actions.intake(frame, bytes, this.deps.meeting);
    if (intake.ack) this.sendJson(socket, intake.ack);
    if (frame.t === "call.start" && intake.callId) this.take(intake.callId, socket);
    if (frame.t === "call.text" && intake.callId) this.bind(intake.callId, socket);
    if (frame.t === "call.start" && frame.meeting === true && !frame.ticket && intake.callId && this.deps.meeting) {
      this.deps.meeting.start(intake.callId);
      if (intake.guests?.length) {
        const missing = await this.deps.meeting.gather(intake.callId, intake.guests);
        const owner = this.deps.hub.callSocket(intake.callId);
        if (missing.length && owner) this.sendJson(owner, { t: "banner", level: "error", text: "Could not add " + missing.join(", ") + " to the meeting." });
      }
    }
    if (intake.error) {
      const agentId = str(frame.agentId);
      this.deps.log("ws-rejected", agentId || null, { frame: frame.t, error: intake.error });
      if (!intake.ack) {
        if (this.deps.agentIds().includes(agentId)) this.deps.chat.notice(agentId, intake.error);
        else this.sendJson(socket, { t: "banner", level: "error", text: intake.error });
      }
    }
    await intake.run();
  }

  private receive(socket: WebSocket, frame: Frame, bytes: Buffer | null): void {
    if (this.closing) return;
    const work = this.run(socket, frame, bytes).finally(() => this.inFlight.delete(work));
    this.inFlight.add(work);
  }

  private async run(socket: WebSocket, frame: Frame, bytes: Buffer | null): Promise<void> {
    try {
      await this.handle(socket, frame, bytes);
    } catch (error) {
      const agentId = str(frame.agentId) || this.deps.calls().get(str(frame.callId))?.agentId || null;
      const message = errorText(error);
      this.deps.log("ws-error", agentId, { frame: frame.t, error: message });
      if (agentId && this.deps.agentIds().includes(agentId)) this.deps.chat.notice(agentId, humanError(message));
      else if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "banner", level: "error", text: humanError(message) }));
    }
  }

  private todoAdd(socket: WebSocket, frame: Frame): void {
    const frames = this.deps.actions.frames;
    const clientId = str(frame.clientId) || null;
    const known = frames.seen(clientId);
    if (known) {
      this.sendJson(socket, known);
      return;
    }
    const input = parseTodoAdd(frame);
    if (!input) this.deps.log("ws-rejected", null, { frame: frame.t, error: "bad todo frame" });
    const ack = frames.accept(clientId, "todo.add", null, input ? {} : { error: INTAKE_ERRORS.todoTitle });
    if (ack) this.sendJson(socket, ack);
    if (input) this.deps.todoAdd?.(input.title);
  }

  private async secretAnswer(socket: WebSocket, frame: Frame, agentId: string): Promise<void> {
    const nonce = str(frame.nonce).slice(0, 100);
    const messageId = typeof frame.messageId === "number" && Number.isInteger(frame.messageId) ? frame.messageId : null;
    const answer = frame.answer === "save" || frame.answer === "decline" ? frame.answer : null;
    let result: SecretResult;
    if (!this.deps.answerSecret || messageId === null || answer === null) {
      this.deps.log("ws-rejected", this.deps.agentIds().includes(agentId) ? agentId : null, { frame: "secret.answer", error: "bad secret frame" });
      result = { ok: false, error: TEXT.secretNotFound };
    } else {
      try {
        result = await this.deps.answerSecret({ agentId, messageId, answer, secret: frame.secret });
      } catch (error) {
        this.deps.log("ws-error", this.deps.agentIds().includes(agentId) ? agentId : null, { frame: "secret.answer", error: errorText(error) });
        result = { ok: false, error: TEXT.actionFailed };
      }
    }
    this.sendJson(socket, { t: "secret.result", nonce, messageId, ...result });
  }

  private async agentFrame(socket: WebSocket, frame: Frame): Promise<void> {
    const nonce = str(frame.nonce).slice(0, NONCE_MAX);
    const command = parseAgentCommand(frame);
    let result: AgentResult;
    if (!command || !this.deps.agentCommand) {
      this.deps.log("ws-rejected", null, { frame: frame.t, error: "bad agent frame" });
      result = { ok: false, error: AGENT_ERRORS.unreadable };
    } else {
      try {
        result = await this.deps.agentCommand(command);
      } catch (error) {
        this.deps.log("ws-error", null, { frame: frame.t, error: errorText(error) });
        result = { ok: false, error: TEXT.actionFailed };
      }
    }
    this.sendJson(socket, { t: "agent.result", nonce, ...result });
  }

  private appDiag(socket: WebSocket, frame: Frame): void {
    const now = this.now();
    const diag = parseAppDiag(frame, now);
    if (!diag) return;
    const key = `${diag.launch}:${diag.seq}`;
    if (this.appDiagSeen.has(key)) return;
    let window = this.appDiagWindows.get(socket);
    if (!window || now - window.start >= APP_DIAG_WINDOW_MS) {
      window = { start: now, count: 0 };
      this.appDiagWindows.set(socket, window);
    }
    window.count += 1;
    if (window.count > APP_DIAG_LIMIT) {
      if (window.count === APP_DIAG_LIMIT + 1) this.deps.log("app-diag", null, { ...diag, seq: -1, clientAt: new Date(now).toISOString(), event: "dropped", detail: APP_DIAG_DROPPED });
      return;
    }
    this.appDiagSeen.add(key);
    this.deps.log("app-diag", null, diag);
    this.pruneAppDiag(now);
  }

  private pruneAppDiag(now: number): void {
    if (now - this.appDiagPrunedAt < APP_DIAG_PRUNE_MS) return;
    this.appDiagPrunedAt = now;
    try {
      this.deps.store.pruneEvents("app-diag", new Date(now - APP_DIAG_KEEP_MS).toISOString());
    } catch (error) {
      this.deps.log("ws-error", null, { frame: "app.diag", error: errorText(error) });
    }
  }

  private async handle(socket: WebSocket, frame: Frame, bytes: Buffer | null): Promise<void> {
    const actions = this.deps.actions;
    const agentId = str(frame.agentId);
    const callId = str(frame.callId);
    if (callId && this.deps.meeting?.guest(callId)) return;
    if (this.heldElsewhere(callId, socket) && str(frame.t).startsWith("call.") && !FROM_ANY_SOCKET.has(str(frame.t))) return;
    if (ACKED_FRAMES.has(str(frame.t))) {
      await this.intake(socket, frame, bytes);
      return;
    }
    if (AGENT_FRAMES.has(str(frame.t))) {
      await this.agentFrame(socket, frame);
      return;
    }
    switch (frame.t) {
      case "read":
        actions.markRead(agentId);
        return;
      case "snapshot.get":
        this.deps.log("ws-full", null, { why: str(frame.why).slice(0, 200) });
        this.sendJson(socket, snapshot(this.deps));
        return;
      case "device.register": {
        if (this.deps.hub.clients.has(socket)) this.deps.hub.ios.add(socket);
        const input = parseDeviceFrame(frame);
        if (!input) {
          this.deps.log("ws-rejected", null, { frame: frame.t, error: "bad device frame" });
          return;
        }
        const device = this.deps.store.registerDevice(input);
        this.deps.log("device-registered", null, { device: device.deviceId, env: device.env, bundleId: device.bundleId, appVersion: device.appVersion, apns: device.apnsToken !== null, voip: device.voipToken !== null, liveActivity: device.liveActivityToken !== null, liveActivities: device.liveActivities });
        this.deps.deviceRegistered?.(device);
        return;
      }
      case "presence": {
        const presence = parsePresence(frame);
        if (presence) this.deps.hub.setPresence(socket, presence, this.now());
        return;
      }
      case "agent.voice":
        this.deps.setVoice?.(agentId, str(frame.voiceId));
        return;
      case "secret.answer":
        await this.secretAnswer(socket, frame, agentId);
        return;
      case "inbox.refresh":
        this.deps.refreshInbox?.();
        return;
      case "usage.refresh":
        this.deps.refreshUsage?.();
        return;
      case "subscriptions.get":
      case "subscriptions.set": {
        const nonce = str(frame.nonce).slice(0, NONCE_MAX);
        const reply = (result: object) => this.sendJson(socket, { t: "subscriptions.result", nonce, ...result });
        if (!nonce || nonce !== frame.nonce || !this.deps.subscriptions) {
          reply({ ok: false, error: "Crew could not read this request." });
          return;
        }
        try {
          reply(await this.deps.subscriptions.request(frame));
        } catch {
          this.deps.log("ws-error", null, { frame: frame.t, error: "settings unavailable" });
          reply({ ok: false, error: "Crew could not confirm the settings. Refresh to check." });
        }
        return;
      }
      case "memory.get":
        this.watchMemory(socket, frame.agentId === null ? null : frame.agentId);
        return;
      case "tree.watch":
        if (typeof frame.on !== "boolean") {
          this.deps.log("ws-rejected", null, { frame: frame.t, error: "bad tree frame" });
          return;
        }
        this.watchTree(socket, frame.on);
        return;
      case "settings.speechRate":
        this.deps.setSpeechRate?.(frame.rate);
        return;
      case "agent.profile": {
        const input = parseProfileFrame(frame, this.deps.agentIds());
        if (!input || !this.deps.setProfile) {
          this.deps.log("ws-rejected", agentId || null, { frame: frame.t, error: "bad profile frame" });
          return;
        }
        if (this.deps.setProfile(input.agentId, input.alias, input.persona) === "too-long") {
          this.deps.log("ws-rejected", input.agentId, { frame: frame.t, error: "profile too long", alias: input.alias?.length ?? 0, persona: input.persona?.length ?? 0 });
          this.deps.chat.notice(input.agentId, TEXT.profileTooLong);
        }
        return;
      }
      case "agenda.done": {
        const input = parseAgendaDone(frame, this.deps.agentIds());
        if (!input) {
          this.deps.log("ws-rejected", agentId || null, { frame: frame.t, error: "bad agenda frame" });
          return;
        }
        this.deps.agendaDone?.(input.agentId, input.itemId);
        return;
      }
      case "schedule.cancel": {
        const input = parseScheduleCancel(frame, this.deps.agentIds());
        if (!input) {
          this.deps.log("ws-rejected", agentId || null, { frame: frame.t, error: "bad schedule frame" });
          return;
        }
        this.deps.scheduleCancel?.(input.agentId, input.itemId);
        return;
      }
      case "agent.pin": {
        const input = parsePin(frame, this.deps.agentIds());
        if (!input) {
          this.deps.log("ws-rejected", agentId || null, { frame: frame.t, error: "bad pin frame" });
          return;
        }
        this.deps.setPinned?.(input.agentId, input.pinned);
        return;
      }
      case "sleep.set":
        if (typeof frame.on !== "boolean") {
          this.deps.log("ws-rejected", null, { frame: frame.t, error: "bad sleep frame" });
          return;
        }
        this.deps.setSleep?.(frame.on);
        return;
      case "todo.add":
        this.todoAdd(socket, frame);
        return;
      case "todo.set": {
        const input = parseTodoSet(frame);
        if (!input) {
          this.deps.log("ws-rejected", null, { frame: frame.t, error: "bad todo frame" });
          return;
        }
        this.deps.todoSet?.(input.id, input.change);
        return;
      }
      case "todo.remove": {
        const input = parseTodoRemove(frame);
        if (!input) {
          this.deps.log("ws-rejected", null, { frame: frame.t, error: "bad todo frame" });
          return;
        }
        this.deps.todoRemove?.(input.id);
        return;
      }
      case "call.accept":
        if (callId) this.take(callId, socket);
        await this.deps.calls().accept(callId);
        if (frame.meeting === true) this.deps.meeting?.start(callId);
        if (this.deps.meeting?.has(callId)) this.sendJson(socket, { t: "call", call: this.deps.calls().get(callId) });
        return;
      case "call.decline":
        this.deps.calls().decline(callId);
        return;
      case "call.end":
        this.deps.calls().end(callId);
        return;
      case "call.utterance": {
        const version = typeof frame.floorVersion === "number" && Number.isSafeInteger(frame.floorVersion) ? frame.floorVersion : undefined;
        const pending = this.deps.meeting?.pendingInput(callId, version);
        if (pending) await pending;
        if (this.deps.meeting?.stale(callId, version, str(frame.stream))) return;
        if (bytes) {
          const elsewhere = this.heldElsewhere(callId, socket);
          this.bind(callId, socket);
          await this.deps.calls().utterance(callId, bytes, str(frame.mime) || "audio/wav", str(frame.stream) || null, readSound(frame.sound), { version: version ?? (this.deps.meeting?.has(callId) ? 1 : undefined), elsewhere, source: this.speechSources.get(socket) });
        }
        return;
      }
      case "call.stream":
        if (bytes) {
          this.bind(callId, socket);
          this.deps.calls().streamAudio?.(callId, str(frame.stream), bytes, typeof frame.floorVersion === "number" && Number.isSafeInteger(frame.floorVersion) ? frame.floorVersion : undefined, this.speechSources.get(socket));
        }
        return;
      case "call.bargein":
        this.bind(callId, socket);
        this.deps.calls().bargeIn(callId, "bargein", str(frame.stream) || undefined);
        return;
      case "call.quiet":
        if (this.deps.hub.callSockets.get(callId) === socket) this.deps.calls().quietInput?.(callId, str(frame.stream));
        return;
      case "call.hearing":
        this.bind(callId, socket);
        this.deps.calls().hearing?.(callId, str(frame.stream) || undefined);
        return;
      case "call.present":
        if (frame.action === "local") {
          if (this.deps.hub.callSockets.get(callId) === socket && Number.isSafeInteger(frame.floorVersion) &&
              typeof frame.id === "string" && frame.id.length <= 64 && validLocalData(frame.data)) {
            this.deps.present?.(callId, { action: "local", floorVersion: frame.floorVersion, id: frame.id, data: frame.data });
          }
          return;
        }
        if (frame.action === "demo") {
          if (this.deps.hub.callSockets.get(callId) === socket && Number.isSafeInteger(frame.floorVersion) &&
              typeof frame.id === "string" && frame.id.length <= 64 && validDemoInput(frame.input)) {
            this.deps.present?.(callId, { action: "demo", floorVersion: frame.floorVersion, id: frame.id, input: frame.input });
          }
          return;
        }
        if (this.deps.hub.callSockets.get(callId) === socket && Number.isSafeInteger(frame.floorVersion) &&
            ["sync", "pause", "resume", "stop"].includes(str(frame.action))) {
          this.deps.present?.(callId, { action: frame.action, floorVersion: frame.floorVersion, id: str(frame.id).slice(0, 64),
            ...(frame.action === "sync" && frame.localDemo === 1 ? { localDemo: 1 } : {}),
            ...(frame.action === "resume" && frame.interactive === true ? { interactive: true } : {}) });
        }
        if (this.deps.hub.callSockets.get(callId) === socket && validSelection(frame)) {
          const { action, floorVersion, id, rev, layer, object } = frame;
          this.deps.present?.(callId, { action, floorVersion, id, rev, layer, object });
        }
        return;
      case "call.switch":
        await this.switches.handle(socket, frame);
        return;
      case "call.muted":
        this.bind(callId, socket);
        this.deps.calls().muted?.(callId);
        return;
      case "call.diag": {
        const owner = agentId || this.deps.calls().get(callId)?.agentId || null;
        this.deps.log("call-diag", owner, { callId: callId || null, event: str(frame.event).slice(0, 60), detail: str(frame.detail).slice(0, 600) });
        return;
      }
      case "diag":
        this.deps.log("client-diag", this.deps.agentIds().includes(agentId) ? agentId : null, { event: str(frame.event).slice(0, 60), detail: str(frame.detail).slice(0, 4000) });
        return;
      case "app.diag":
        this.appDiag(socket, frame);
        return;
      default:
        return;
    }
  }
}
