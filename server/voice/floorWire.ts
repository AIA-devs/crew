import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { AGENT_ID, type Environment } from "../config.ts";
import { UserError } from "../errors.ts";
import { validDrawingMark } from "../presentation/selection.ts";
import { PresentationStream } from "../presentation/stream.ts";
import { validDemoInput, validLocalData, validPresentation } from "../presentation/protocol.ts";
import { PEER_HEADER, type PeerChecker } from "../peerKey.ts";
import type { GuestRequest, Output } from "./floor.ts";
import type { RoomSeat } from "./room.ts";

export type Sink = (version: number, output: Output) => void;
export type Port = { seat: RoomSeat; request(version: number, input: GuestRequest): Promise<void>; close(): void };
type Open = (id: string, send: Sink, caller: string, group: boolean) => Port;
type Options = { simulated: boolean; own: string | null; servers: readonly Environment[]; peer: PeerChecker | null; open: Open };
const HEADER = "x-crew-floor";
const MAX = 12 * 1024 * 1024;
const WAIT = 5000;
const unavailable = () => new UserError("The bird is unavailable. Please try again.", 503);

function send(socket: WebSocket, payload: object): void {
  if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > MAX) throw unavailable();
  socket.send(JSON.stringify(payload));
}

function loopback(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function valid(input: GuestRequest): boolean {
  if (!input || typeof input !== "object") return false;
  if (input.type === "words" && input.drawing !== undefined && !validDrawingMark(input.drawing)) return false;
  if (input.type === "present" && input.frame?.action === "markDrawing" && !validDrawingMark(input.frame)) return false;
  switch (input.type) {
    case "hear": case "cut": case "quiet": return true;
    case "reserve": return input.anchor === undefined || (typeof input.anchor === "string" && input.anchor.length <= 100 && AGENT_ID.test(input.anchor));
    case "leave": {
      const r = input.receipt;
      return r === undefined || (!!r && typeof r.id === "string" && r.id.length <= 80 && typeof r.agentId === "string" && AGENT_ID.test(r.agentId) &&
        r.agentId.length <= 100 && typeof r.name === "string" && r.name.length <= 100 && (r.server === null || (typeof r.server === "string" && r.server.length <= 24)));
    }
    case "handoff-refused": return typeof input.id === "string" && input.id.length <= 80 && typeof input.error === "string" && input.error.length <= 500;
    case "invited": return typeof input.id === "string" && typeof input.result === "string" && input.result.length <= 500;
    case "assign": return typeof input.text === "string" && input.text.length <= 8000 && typeof input.taskId === "string" && /^[\w-]{1,100}$/.test(input.taskId);
    case "words": return typeof input.id === "string" && input.id.length <= 150 && typeof input.text === "string" && input.text.length < 64000 && (input.language == null || /^[\w-]{1,24}$/.test(input.language)) && typeof input.first === "boolean" && (input.refused === undefined || typeof input.refused === "string" && input.refused.length <= 500);
    case "present": return input.frame?.t === "call.present" && (input.frame.action !== "local" || validLocalData(input.frame.data)) && (input.frame.action !== "demo" || validDemoInput(input.frame.input));
    default: return false;
  }
}

function validOutput(output: Output): boolean {
  if (!output || typeof output !== "object") return false;
  switch (output.type) {
    case "stop": case "left": case "hangup": case "hand": return true;
    case "handoff": return typeof output.id === "string" && output.id.length > 0 && output.id.length <= 80 &&
      typeof output.target === "string" && output.target.length > 0 && output.target.length <= 150 && !/[\x00-\x1f]/.test(output.target);
    case "invite": return typeof output.id === "string" && output.id.length < 80 && typeof output.input?.target === "string" && AGENT_ID.test(output.input.target) &&
      (output.input.text === undefined || typeof output.input.text === "string" && output.input.text.length <= 8000) &&
      (output.input.taskId === undefined || typeof output.input.taskId === "string" && /^[\w-]{1,100}$/.test(output.input.taskId));
    case "phase": return ["speaking", "thinking", "listening"].includes(output.phase);
    case "line": return Number.isSafeInteger(output.index) && typeof output.line?.text === "string" && output.line.text.length <= 64000 && ["andrei", "agent"].includes(output.line.who);
    case "audio": return typeof output.data === "string" && typeof output.mime === "string" && output.mime.startsWith("audio/") && (!output.words || typeof output.words === "string") && Number.isSafeInteger(output.item);
    case "presentation": return validPresentation(output.frame);
    case "error": return typeof output.message === "string" && output.message.length < 500;
    default: return false;
  }
}

export class FloorWire {
  private readonly options: Options;
  private readonly sockets = new Set<WebSocket>();
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: MAX });
  constructor(options: Options) { this.options = options; }

  private track(socket: WebSocket): void {
    this.sockets.add(socket);
    let responsive = true;
    const pulse = setInterval(() => {
      if (!responsive) return socket.terminate();
      if (socket.readyState === WebSocket.OPEN) {
        responsive = false;
        socket.ping();
      }
    }, 10000);
    pulse.unref();
    socket.on("pong", () => { responsive = true; });
    socket.on("error", () => socket.terminate());
    socket.once("close", () => {
      clearInterval(pulse);
      this.sockets.delete(socket);
    });
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const header = req.headers[HEADER];
    if (header === undefined) return false;
    const { own, servers, peer } = this.options;
    const value = typeof header === "string" ? header : "";
    const params = new URLSearchParams(value);
    const [from, agentId] = params.getAll("id");
    const signature = req.headers[PEER_HEADER];
    const signed = peer && own && typeof signature === "string" && peer.verify(signature, "GET", "/ws", own, value) === "ok";
    const simulated = this.options.simulated && !peer && loopback(req.socket.remoteAddress) && !req.headers.forwarded && !req.headers["x-forwarded-for"] && [own, from].every((id) => {
      const match = servers.find((item) => item.name === id);
      return match && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(match.url).hostname);
    });
    if (!own || req.headers.origin || !from || !agentId || from === own || !servers.some((env) => env.name === from) || !AGENT_ID.test(agentId) || !(signed || simulated)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return true;
    }
    this.server.handleUpgrade(req, socket, head, (client) => {
      this.track(client);
      try {
        const stream = new PresentationStream();
        const port = this.options.open(agentId, (version, output) => {
          if (output.type === "presentation") {
            if (output.frame.demo && params.get("demo") !== "1") {
              const { action, paused, cursor, jpeg } = output.frame.demo as Record<string, unknown>;
              output = { ...output, frame: { ...output.frame, demo: { action, paused, cursor, jpeg } } };
            } else if (output.frame.demo && params.get("demoFields") !== "1") {
              const { fieldRules, ...demo } = output.frame.demo as Record<string, unknown>;
              output = { ...output, frame: { ...output.frame, demo } };
            }
            stream.send(agentId, client, output.frame, () => true, frame => ({ version, output: { type: "presentation", frame } }));
            return;
          }
          try { send(client, { version, output }); } catch { client.terminate(); }
        }, from, params.has("group"));
        client.once("close", () => { stream.clear(agentId); port.close(); });
        send(client, { seat: port.seat.task ? { ...port.seat, task: null, taskOnly: true } : port.seat });
        client.on("message", (data) => {
          const handle = async () => {
            const { n, version, input } = JSON.parse(data.toString());
            if (!Number.isSafeInteger(n) || !Number.isSafeInteger(version) || !valid(input)) return client.terminate();
            if (params.get("localDemo") !== "1") {
              if (input.type === "reserve") delete input.localDemo;
              if (input.type === "present") delete input.frame.localDemo;
            }
            if (input.type === "leave" || input.type === "reserve") stream.clear(agentId);
            try {
              await port.request(version, input);
              send(client, { ack: n });
            } catch (error) {
              send(client, { ack: n, error: error instanceof UserError ? error.message : unavailable().message });
            }
          };
          void handle().catch(() => client.terminate());
        });
      } catch {
        client.close();
      }
    });
    return true;
  }

  connect(env: Environment, agentId: string, emit: Sink, onDrop: () => void, group = false): Promise<Port> {
    const { peer, own } = this.options;
    const url = new URL("/ws", env.url);
    if (!own || (!peer && !(this.options.simulated && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw new UserError("Set the Crew peer key on both servers to connect this bird.", 503);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new UserError("Use HTTPS to connect this bird.", 503);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams([["id", own], ["id", agentId], ["demo", "1"]]);
    params.set("demoFields", "1");
    params.set("localDemo", "1");
    if (group) params.set("group", "1");
    const value = params.toString();
    const headers = { [HEADER]: value, ...(peer ? { [PEER_HEADER]: peer.sign("GET", "/ws", env.name, value) } : {}) };
    return new Promise<Port>((resolve, reject) => {
      const socket = new WebSocket(url, { headers, handshakeTimeout: WAIT, maxPayload: MAX, perMessageDeflate: false });
      this.track(socket);
      let active = false;
      let serial = 0;
      const pending = new Map<number, { version: number; done(error?: string): void }>();
      const opening = setTimeout(() => socket.terminate(), WAIT);
      socket.once("close", () => {
        clearTimeout(opening);
        reject(unavailable());
        for (const entry of pending.values()) entry.done(unavailable().message);
        if (active) onDrop();
      });
      socket.on("message", (data) => {
        try {
          const { seat, version, output, ack, error } = JSON.parse(data.toString());
          if (!active && seat?.agentId === agentId && typeof seat.name === "string") {
            const taskOnly = !!seat.task || seat.taskOnly === true;
            if (group && taskOnly) return socket.terminate();
            clearTimeout(opening);
            active = true;
            resolve({
              seat: { agentId, name: seat.name.slice(0, 60), environment: env, task: null, ...(taskOnly && { taskOnly: true }), look: typeof seat.look === "string" ? seat.look.slice(0, 160) : null, state: "left", leftAt: null },
              request: (floor, input) => new Promise<void>((ok, fail) => {
                if (input.type === "leave") for (const entry of pending.values()) {
                  if (entry.version === floor) entry.done();
                }
                const n = ++serial;
                const timer = setTimeout(() => {
                  pending.delete(n);
                  fail(unavailable());
                  socket.terminate();
                }, WAIT);
                const finish = (why?: string) => {
                  clearTimeout(timer);
                  pending.delete(n);
                  if (why) fail(new UserError(why, 409));
                  else ok();
                };
                pending.set(n, { version: floor, done: finish });
                try { send(socket, { n, version: floor, input }); } catch { finish(unavailable().message); }
              }),
              close() { active = false; socket.close(); },
            });
          } else if (active && typeof ack === "number") pending.get(ack)?.done(error);
          else if (active && Number.isSafeInteger(version) && validOutput(output)) emit(version, output);
          else socket.terminate();
        } catch { socket.terminate(); }
      });
    });
  }

  close(): void {
    for (const socket of this.sockets) socket.terminate();
    this.server.close();
  }
}
