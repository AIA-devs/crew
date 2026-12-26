import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, describe, test } from "node:test";
import { WebSocket } from "ws";
import { setOwnerName } from "../server/protocol.ts";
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
