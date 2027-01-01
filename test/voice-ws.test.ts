import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, describe, test } from "node:test";
import { WebSocket } from "ws";
import { Actions, type ActionsDeps } from "../server/actions.ts";
import { UserError } from "../server/errors.ts";
import { setOwnerName } from "../server/protocol.ts";
import { Store } from "../server/store.ts";
import { Transfers } from "../server/transfers.ts";
import { CallManager } from "../server/voice/call.ts";
import { createVoiceProvider } from "../server/voice/provider.ts";
import { Hub, WsServer, type WsDeps } from "../server/ws.ts";

setOwnerName("Andrei");

const homes: string[] = [];
const servers: Server[] = [];
const sockets: WebSocket[] = [];

after(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) throw new Error("condition not reached in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function setup(orphanTimeoutMs: number, answersPings = true) {
  const home = mkdtempSync(join(tmpdir(), "crew-voice-ws-"));
  homes.push(home);
  const hub = new Hub();
  const told: string[] = [];
  const calls = new CallManager({
    voice: createVoiceProvider({ mode: "fake", voiceId: "v", ttsModel: "m", sttModel: "s", home }),
    home,
    async sendToAgent(_agentId, text) {
      told.push(text);
    },
    saveCall: (call) => hub.broadcast({ t: "call", call }),
    postMissedReason() {},
    broadcast: (msg) => hub.broadcast(msg),
    sendAudio: (callId, header, bytes) => hub.sendAudio(callId, header, bytes),
    orphanTimeoutMs,
    online: (callId) => ws.online(callId),
  });
  const deps = {
    hub,
    store: { recentMessages: () => [], now: () => new Date().toISOString() },
    chat: {},
    actions: {
      intake: (frame: { t?: unknown; agentId?: unknown }) => ({
        ack: null,
        duplicate: false,
        error: null,
        callId: frame.t === "call.start" ? calls.start(String(frame.agentId)).id : null,
        run: async () => null,
      }),
    },
    calls: () => calls,
    views: () => [],
    agentIds: () => [],
    log() {},
  } as unknown as WsDeps;
  const ws: WsServer = new WsServer(deps);
  const server = createServer();
  server.on("upgrade", (req, socket, head) => ws.handleUpgrade(req, socket, head));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  const open = async () => {
    const socket = new WebSocket(url);
    sockets.push(socket);
    const frames: Record<string, unknown>[] = [];
    socket.on("message", (data, isBinary) => {
      if (isBinary) return;
      const frame = JSON.parse(data.toString()) as Record<string, unknown>;
      frames.push(frame);
      if (frame.t === "ping" && answersPings) socket.send(JSON.stringify({ t: "pong" }));
    });
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    return { socket, frames };
  };
  return { calls, told, open };
}

describe("voice over the WebSocket", () => {
  test("closing the only socket of a call ends it after the grace period", async () => {
    const { calls, told, open } = await setup(150);
    const a = await open();
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "alpha" }));
    await waitFor(() => a.frames.some((frame) => frame.t === "call.audio"));
    const callId = String(a.frames.find((frame) => frame.t === "call.audio")!.callId);
    assert.equal(calls.get(callId)!.status, "active");
    a.socket.close();
    await waitFor(() => calls.get(callId)!.status === "ended");
    assert.ok(told.some((text) => text.startsWith("[Andrei · call ended]")));
    assert.equal(calls.activeCall("alpha"), null);
  });

  test("a new socket that re-binds with call.accept inside the grace period keeps the call", async () => {
    const { calls, open } = await setup(400);
    const a = await open();
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "alpha" }));
    await waitFor(() => a.frames.some((frame) => frame.t === "call.audio"));
    const callId = String(a.frames.find((frame) => frame.t === "call.audio")!.callId);
    a.socket.close();
    const b = await open();
    b.socket.send(JSON.stringify({ t: "call.accept", callId }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(calls.get(callId)!.status, "active");
    const rung = calls.ring("alpha", "Срочный вопрос.");
    assert.equal(rung.id, callId);
    await waitFor(() => b.frames.filter((frame) => frame.t === "call.audio").length >= 1);
  });

  test("a ring while the call's socket is gone rings a new call instead of talking into the void", async () => {
    const { calls, open } = await setup(60_000);
    const a = await open();
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "alpha" }));
    await waitFor(() => a.frames.some((frame) => frame.t === "call.audio"));
    const callId = String(a.frames.find((frame) => frame.t === "call.audio")!.callId);
    a.socket.close();
    await waitFor(() => a.socket.readyState === WebSocket.CLOSED);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const rung = calls.ring("alpha", "Нужен доступ");
    assert.notEqual(rung.id, callId);
    assert.equal(rung.status, "ringing");
    assert.equal(calls.get(callId)!.status, "ended");
  });

  test("muting in the middle of a phrase: an app that says so ends it at once; when only the sound stops, Crew ends it if the app still answers and waits if it does not", async () => {
    const speak = (socket: WebSocket, frame: object, bytes: string) => {
      socket.send(JSON.stringify(frame));
      socket.send(Buffer.from(bytes));
    };
    for (const way of ["frame", "answers", "stalls"]) {
      const { told, open } = await setup(60_000, way !== "stalls");
      const a = await open();
      a.socket.send(JSON.stringify({ t: "call.start", agentId: "alpha" }));
      await waitFor(() => a.frames.some((frame) => frame.t === "call.audio"));
      const callId = String(a.frames.find((frame) => frame.t === "call.audio")!.callId);
      a.socket.send(JSON.stringify({ t: "call.hearing", callId }));
      speak(a.socket, { t: "call.stream", callId, stream: "s1" }, "FAKE:Проверь отчёты и");
      const since = Date.now();
      if (way === "frame") {
        speak(a.socket, { t: "call.utterance", callId, mime: "audio/wav", stream: "s1" }, "FAKE:Проверь отчёты и");
        a.socket.send(JSON.stringify({ t: "call.muted", callId }));
      }
      if (way === "stalls") {
        await new Promise((resolve) => setTimeout(resolve, 3800));
        assert.deepEqual(told, []);
        continue;
      }
      await waitFor(() => told.length === 1);
      assert.match(told[0]!, /\nПроверь отчёты и\n/);
      if (way === "frame") assert.ok(Date.now() - since < 1500, `took ${Date.now() - since} ms`);
    }
  });
});

const AGENTS = ["alpha", "beta", "gamma", "delta", "epsilon"];

async function transferSetup(opts: { orphanTimeoutMs?: number; followTimeoutMs?: number; handoverMaxMs?: number } = {}) {
  const home = mkdtempSync(join(tmpdir(), "crew-voice-ws-transfer-"));
  homes.push(home);
  const hub = new Hub();
  const told: { agentId: string; text: string; callId: string }[] = [];
  const logged: { kind: string; agentId: string | null; detail: Record<string, unknown> }[] = [];
  const store = new Store(join(home, "crew.sqlite"));
  const calls: CallManager = new CallManager({
    voice: createVoiceProvider({ mode: "fake", voiceId: "v", ttsModel: "m", sttModel: "s", home }),
    home,
    async sendToAgent(agentId, text, _source, callId) {
      told.push({ agentId, text, callId });
    },
    saveCall: (call) => hub.broadcast({ t: "call", call }),
    postMissedReason() {},
    broadcast: (msg) => hub.broadcast(msg),
    sendAudio: (callId, header, bytes) => hub.sendAudio(callId, header, bytes),
    agentName: (agentId) => agentId.toUpperCase(),
    moveClient: (fromCallId, toCallId) => hub.moveCall(fromCallId, toCallId),
    orphanTimeoutMs: opts.orphanTimeoutMs ?? 60_000,
    followTimeoutMs: opts.followTimeoutMs ?? 60_000,
    handoverMaxMs: opts.handoverMaxMs ?? 300,
    switchCall: async (callId, to, note, ready) => {
      if ("threadId" in to || "environment" in to) throw new UserError("There is no T3 thread here.", 404);
      calls.assertFree(to.agentId, calls.get(callId)?.agentId ?? null);
      ready();
      return calls.transfer(callId, { agentId: to.agentId, note });
    },
  });
  const transfers = new Transfers({
    environments: [
      { name: "Box", url: "http://box.example:4830" },
      { name: "Mac", url: "http://mac.example:4830" },
    ],
    environmentName: "Box",
    frontAgent: null,
    calls: () => calls,
    agents: { list: AGENTS.map((id) => ({ id, name: id.toUpperCase() })), has: (agentId) => AGENTS.includes(agentId), displayName: (agentId) => agentId.toUpperCase() },
    resolve: (_from, target) => target,
    store: { agent: () => null, agentForThread: () => null },
    t3: { thread: () => null, link: (threadId) => threadId },
    voiceChatFor: async () => {
      throw new Error("no voice chats here");
    },
    post() {},
    log() {},
  });
  const actions = new Actions({
    store,
    files: {},
    chat: {},
    agents: { has: (agentId: string) => AGENTS.includes(agentId) },
    voice: () => createVoiceProvider({ mode: "fake", voiceId: "v", ttsModel: "m", sttModel: "s", home }),
    calls: () => transfers.ticketed(calls),
    clock: () => new Date(),
    onChange() {},
    broadcast() {},
  } as unknown as ActionsDeps);
  const log = (kind: string, agentId: string | null, detail: Record<string, unknown>) => void logged.push({ kind, agentId, detail });
  const deps = { hub, store, chat: {}, actions, calls: () => calls, views: () => [], agentIds: () => AGENTS, log } as unknown as WsDeps;
  const ws = new WsServer(deps);
  const server = createServer();
  server.on("upgrade", (req, socket, head) => ws.handleUpgrade(req, socket, head));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  const open = async () => {
    const socket = new WebSocket(url);
    sockets.push(socket);
    const frames: Record<string, unknown>[] = [];
    socket.on("message", (data, isBinary) => {
      if (!isBinary) frames.push(JSON.parse(data.toString()) as Record<string, unknown>);
    });
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const audio = (callId: string) => frames.filter((frame) => frame.t === "call.audio" && frame.callId === callId);
    const ack = (clientId: string) => frames.find((frame) => frame.t === "ack" && frame.clientId === clientId);
    const call = (callId: string) => frames.find((frame) => frame.t === "call" && (frame.call as { id: string }).id === callId)?.call as { id: string; status: string; from?: { callId?: string; environment?: { name: string } } } | undefined;
    const acks = (clientId: string) => frames.filter((frame) => frame.t === "ack" && frame.clientId === clientId);
    const ended = (callId: string) => frames.some((frame) => frame.t === "call" && (frame.call as { id: string; status: string }).id === callId && (frame.call as { status: string }).status === "ended");
    return { socket, frames, audio, ack, acks, ended, call };
  };
  const arrive = async (agentId: string) => {
    const answer = await transfers.receive({ method: "POST", headers: { host: "127.0.0.1", "x-crew-handoff": "1", "content-type": "application/json" }, body: async () => ({ agentId, from: { environment: "Mac", agentId: "front", name: "Front" }, note: null, lastWords: null, language: "ru" }) });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return { ticket: String(answer.body.ticket), leg: calls.activeCall(agentId)! };
  };
  const outlast = async (agentId: string, target: string) => {
    const control = calls.start(agentId);
    const unfollowed = await calls.transfer(control.id, { agentId: target });
    await waitFor(() => calls.get(unfollowed.id)?.status === "ended");
  };
  return { calls, told, logged, open, arrive, outlast, close: () => store.close() };
}

describe("call transfers over the WebSocket", () => {
  test("a local transfer moves the call's socket to the next leg: its audio goes only there, and frames naming the old call act on it", async () => {
    const { calls, told, open, outlast, close } = await transferSetup({ orphanTimeoutMs: 150, followTimeoutMs: 200 });
    const a = await open();
    const b = await open();
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "alpha" }));
    await waitFor(() => a.frames.some((frame) => frame.t === "call.audio"));
    const oldId = String(a.frames.find((frame) => frame.t === "call.audio")!.callId);
    assert.deepEqual(b.audio(oldId), [], "the bound socket alone gets the call's audio");
    const next = await calls.transfer(oldId, { agentId: "beta" });
    await waitFor(() => a.frames.some((frame) => frame.t === "call" && (frame.call as { id: string }).id === next.id));
    const announced = a.frames.find((frame) => frame.t === "call" && (frame.call as { id: string }).id === next.id)!.call as { from: { callId: string } };
    assert.equal(announced.from.callId, oldId);
    await waitFor(() => a.frames.some((frame) => frame.t === "call" && (frame.call as { id: string; status: string }).id === oldId && (frame.call as { status: string }).status === "ended"));
    await calls.agentReply(next.id, "Бета на связи.");
    await waitFor(() => a.audio(next.id).length > 0);
    await calls.settled(next.id);
    assert.deepEqual(b.audio(next.id), [], "without the move the next leg's audio would go to every client");
    a.socket.send(JSON.stringify({ t: "call.hearing", callId: oldId }));
    await waitFor(() => a.frames.some((frame) => frame.t === "call.phase" && frame.callId === next.id && frame.phase === "listening"));
    await outlast("gamma", "delta");
    assert.equal(calls.get(next.id)!.status, "active", "a frame naming the old call counts as a client that followed: a follow check armed later has fired, this one did not");
    a.socket.close();
    await waitFor(() => calls.get(next.id)!.status === "ended");
    assert.ok(told.some((entry) => entry.agentId === "beta" && entry.callId === next.id && entry.text.startsWith("[Andrei · call ended]\nThe call is over.")));
    close();
  });

  test("a socket already bound to the next leg gets call.moved when the call's own socket is moved onto it", async () => {
    const { calls, open, close } = await transferSetup({ handoverMaxMs: 800 });
    const a = await open();
    const b = await open();
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "alpha" }));
    await waitFor(() => a.frames.some((frame) => frame.t === "call.audio"));
    const oldId = String(a.frames.find((frame) => frame.t === "call.audio")!.callId);
    await calls.agentReply(oldId, "Переключаю тебя на Бету, она ведёт этот релиз и ответит подробно.");
    const next = await calls.transfer(oldId, { agentId: "beta" });
    b.socket.send(JSON.stringify({ t: "call.accept", callId: next.id }));
    await waitFor(() => b.frames.some((frame) => frame.t === "call.moved" && frame.callId === next.id));
    assert.equal(calls.get(oldId)!.status, "ended");
    assert.equal(a.frames.some((frame) => frame.t === "call.moved"), false);
    await calls.agentReply(next.id, "Бета на связи.");
    await waitFor(() => a.audio(next.id).length > 0);
    await calls.settled(next.id);
    assert.deepEqual(b.audio(next.id), [], "the moved socket holds the next leg");
    close();
  });

  test("call.start with a ticket claims the pre-opened leg and binds the socket; an unknown ticket, a call id or another agent's ticket is a plain call.start", async () => {
    const { calls, open, arrive, told, close } = await transferSetup();
    const { ticket, leg } = await arrive("beta");
    assert.notEqual(ticket, leg.id, "a call id is never a ticket");
    await calls.agentReply(leg.id, "Бета на связи.");
    const a = await open();
    const b = await open();
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "beta", clientId: "c-1", ticket }));
    await waitFor(() => a.ack("c-1") !== undefined);
    assert.equal(a.ack("c-1")!.callId, leg.id);
    await waitFor(() => a.audio(leg.id).length > 0);
    await calls.settled(leg.id);
    assert.deepEqual(b.audio(leg.id), [], "the socket is bound to the claimed leg");
    assert.equal(a.call(leg.id)!.from!.environment!.name, "Mac");
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "beta", clientId: "c-1", ticket }));
    await waitFor(() => a.frames.filter((frame) => frame.t === "ack" && frame.clientId === "c-1").length === 2);
    assert.equal(a.frames.filter((frame) => frame.t === "ack" && frame.clientId === "c-1")[1]!.callId, leg.id);

    a.socket.send(JSON.stringify({ t: "call.start", agentId: "alpha", clientId: "c-2", ticket: "nope" }));
    await waitFor(() => a.ack("c-2") !== undefined);
    const plain = String(a.ack("c-2")!.callId);
    assert.equal(calls.get(plain)!.agentId, "alpha");
    await waitFor(() => a.audio(plain).length > 0);

    const gamma = await arrive("gamma");
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "gamma", clientId: "c-3", ticket: gamma.leg.id }));
    await waitFor(() => a.ack("c-3") !== undefined);
    const replaced = String(a.ack("c-3")!.callId);
    assert.notEqual(replaced, gamma.leg.id);
    assert.equal(calls.get(gamma.leg.id), null, "the pre-opened leg is abandoned as replaced");
    await waitFor(() => a.audio(replaced).length > 0);
    assert.ok(told.some((entry) => entry.agentId === "gamma" && entry.text === "[Andrei · call ended]\nThe call Front transferred to you never reached you: his app did not follow. Reply (silent)."));
    assert.equal(a.call(gamma.leg.id), undefined);

    const delta = await arrive("delta");
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "epsilon", clientId: "c-4", ticket: delta.ticket }));
    await waitFor(() => a.ack("c-4") !== undefined);
    assert.equal(calls.get(String(a.ack("c-4")!.callId))!.agentId, "epsilon");
    assert.equal(a.call(delta.leg.id), undefined, "another agent's leg stays hidden");
    b.socket.send(JSON.stringify({ t: "call.start", agentId: "delta", clientId: "c-5", ticket: delta.ticket }));
    await waitFor(() => b.ack("c-5") !== undefined);
    assert.equal(b.ack("c-5")!.callId, delta.leg.id, "the ticket still works for its own agent");
    close();
  });

  test("a plain call.start for an agent whose local pre-opened leg is taking a call is refused with the sentence", async () => {
    const { calls, open, close } = await transferSetup({ handoverMaxMs: 5000 });
    const a = await open();
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "alpha" }));
    await waitFor(() => a.frames.some((frame) => frame.t === "call.audio"));
    const oldId = String(a.frames.find((frame) => frame.t === "call.audio")!.callId);
    await calls.agentReply(oldId, "Переключаю тебя на Бету, она ведёт этот релиз и ответит подробно.");
    const next = await calls.transfer(oldId, { agentId: "beta" });
    const b = await open();
    b.socket.send(JSON.stringify({ t: "call.start", agentId: "beta", clientId: "c-9" }));
    await waitFor(() => b.ack("c-9") !== undefined);
    assert.deepEqual(b.ack("c-9"), { t: "ack", clientId: "c-9", error: "BETA is taking a transferred call: try again in a moment." });
    assert.equal(calls.activeCall("beta")!.id, next.id);
    calls.bargeIn(oldId);
    await waitFor(() => calls.get(oldId)!.status === "ended");
    close();
  });

  test("call.switch from the socket that holds the call moves it and is acked once decided; a refusal is acked with the sentence; a frame for a leg the socket does not hold is ignored", async () => {
    const { calls, logged, open, close } = await transferSetup();
    const a = await open();
    const b = await open();
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "alpha" }));
    await waitFor(() => a.frames.some((frame) => frame.t === "call.audio"));
    const oldId = String(a.frames.find((frame) => frame.t === "call.audio")!.callId);
    b.socket.send(JSON.stringify({ t: "call.switch", callId: oldId, to: { agentId: "beta" }, clientId: "s-0" }));
    await waitFor(() => logged.some((entry) => entry.kind === "ws-rejected"));
    assert.deepEqual(
      logged.filter((entry) => entry.kind === "ws-rejected").map((entry) => [entry.agentId, entry.detail]),
      [["alpha", { frame: "call.switch", callId: oldId, error: "not this socket's call" }]],
    );
    assert.equal(calls.get(oldId)!.status, "active");
    assert.equal(calls.activeCall("beta"), null);
    a.socket.send(JSON.stringify({ t: "call.switch", callId: oldId, to: { agentId: "beta" }, clientId: "s-1" }));
    await waitFor(() => a.ack("s-1") !== undefined);
    assert.deepEqual(a.ack("s-1"), { t: "ack", clientId: "s-1" });
    assert.equal(b.ack("s-0"), undefined, "the ignored frame got no ack");
    await waitFor(() => a.ended(oldId));
    const next = calls.activeCall("beta")!;
    assert.deepEqual(next.from, { agentId: "alpha", name: "ALPHA", callId: oldId, note: "He switched to you himself." });
    a.socket.send(JSON.stringify({ t: "call.switch", callId: oldId, to: { agentId: "beta" }, clientId: "s-1" }));
    await waitFor(() => a.acks("s-1").length === 2);
    assert.deepEqual(a.acks("s-1")[1], { t: "ack", clientId: "s-1" });
    assert.equal(calls.activeCall("beta")!.id, next.id, "a retried frame switches nothing");
    calls.start("gamma");
    a.socket.send(JSON.stringify({ t: "call.switch", callId: oldId, to: { agentId: "gamma" }, clientId: "s-2" }));
    await waitFor(() => a.ack("s-2") !== undefined);
    assert.deepEqual(a.ack("s-2"), { t: "ack", clientId: "s-2", error: "GAMMA is already in a call." });
    assert.equal(calls.get(next.id)!.status, "active");
    a.socket.send(JSON.stringify({ t: "call.switch", callId: next.id, to: { agentId: "beta", threadId: "t-1" }, clientId: "s-3" }));
    await waitFor(() => a.ack("s-3") !== undefined);
    assert.deepEqual(a.ack("s-3"), { t: "ack", clientId: "s-3", error: "That switch could not be read." });
    assert.deepEqual(logged.filter((entry) => entry.kind === "ws-rejected").at(-1)!.detail, { frame: "call.switch", callId: next.id, error: "bad switch frame" });
    assert.equal(calls.get(next.id)!.status, "active");
    close();
  });

  test("a refused call.switch sends no call.stopAudio; a switch that passed its checks sends call.stopAudio before its ack", async () => {
    const { calls, open, close } = await transferSetup();
    const a = await open();
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "alpha" }));
    await waitFor(() => a.frames.some((frame) => frame.t === "call.audio"));
    const oldId = String(a.frames.find((frame) => frame.t === "call.audio")!.callId);
    const stops = () => a.frames.filter((frame) => frame.t === "call.stopAudio" && frame.callId === oldId).length;
    calls.start("gamma");
    a.socket.send(JSON.stringify({ t: "call.switch", callId: oldId, to: { agentId: "gamma" }, clientId: "r-1" }));
    await waitFor(() => a.ack("r-1") !== undefined);
    assert.deepEqual(a.ack("r-1"), { t: "ack", clientId: "r-1", error: "GAMMA is already in a call." });
    assert.equal(stops(), 0, "the refused press cut nothing");
    a.socket.send(JSON.stringify({ t: "call.switch", callId: oldId, to: { agentId: "beta" }, clientId: "r-2" }));
    await waitFor(() => a.ack("r-2") !== undefined);
    const stopAt = a.frames.findIndex((frame) => frame.t === "call.stopAudio" && frame.callId === oldId);
    assert.ok(stopAt >= 0 && stopAt < a.frames.indexOf(a.ack("r-2")!), "the cut comes before the ack");
    close();
  });

  test("a call.switch without clientId is ignored: nothing moves, no ack, one ws-rejected a minute per socket", async () => {
    const { calls, logged, open, close } = await transferSetup();
    const a = await open();
    a.socket.send(JSON.stringify({ t: "call.start", agentId: "alpha" }));
    await waitFor(() => a.frames.some((frame) => frame.t === "call.audio"));
    const oldId = String(a.frames.find((frame) => frame.t === "call.audio")!.callId);
    a.socket.send(JSON.stringify({ t: "call.switch", callId: oldId, to: { agentId: "beta" } }));
    a.socket.send(JSON.stringify({ t: "call.switch", callId: oldId, to: { agentId: "beta" }, clientId: "" }));
    a.socket.send(JSON.stringify({ t: "call.switch", callId: oldId, to: { agentId: "beta", threadId: "t-1" }, clientId: "n-1" }));
    await waitFor(() => a.ack("n-1") !== undefined);
    assert.equal(a.ack("n-1")!.error, "That switch could not be read.");
    assert.deepEqual(
      logged.filter((entry) => entry.kind === "ws-rejected").map((entry) => [entry.agentId, entry.detail]),
      [["alpha", { frame: "call.switch", callId: oldId, error: "no clientId" }]],
      "the unreadable frame after it is not logged again within the minute",
    );
    assert.deepEqual(a.frames.filter((frame) => frame.t === "ack").map((frame) => frame.clientId), ["n-1"]);
    assert.equal(calls.get(oldId)!.status, "active");
    assert.equal(calls.activeCall("beta"), null, "the frame without clientId moved nothing");
    assert.equal(a.frames.some((frame) => frame.t === "call.stopAudio"), false);
    close();
  });
});
