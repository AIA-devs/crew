import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { CallManager } from "../server/voice/call.ts";
import { boot, makeApp, sentTo, tempDir, type TestApp, waitFor } from "./helpers.ts";

async function port() {
  const server = createServer();
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

async function side(t: TestContext, env: Record<string, string> = {}) {
  const app = makeApp({ env, overrides: { calls: (deps) => new CallManager(deps) } });
  t.after(() => app.cleanup());
  const port = await app.listen();
  const threads = await boot(app);
  const url = `http://127.0.0.1:${port}`;
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  t.after(() => socket.terminate());
  const frames: { t: string; clientId?: string; callId?: string; error?: string; text?: string }[] = [];
  socket.on("message", (data, binary) => {
    if (!binary) frames.push(JSON.parse(data.toString()));
  });
  await waitFor(() => frames.some((f) => f.t === "snapshot"));
  const send = (frame: object) => socket.send(JSON.stringify(frame));
  const start = async (clientId: string, participants: unknown, extra: object = {}) => {
    const cursor = frames.length;
    send({ t: "call.start", clientId, agentId: "alpha", meeting: true, participants, ...extra });
    return waitFor(() => frames.slice(cursor).find((f) => f.t === "ack" && f.clientId === clientId));
  };
  return { app, url, send, start, frames, socket, threads, calls: app.calls as CallManager };
}

async function pair(t: TestContext) {
  const [a, b] = await Promise.all([port(), port()]);
  const peerFile = join(tempDir(), "peers.key");
  writeFileSync(peerFile, randomBytes(32).toString("base64"), { mode: 0o600 });
  const env = { CREW_ENVIRONMENTS: `Home=http://127.0.0.1:${a},Away=http://127.0.0.1:${b}`, CREW_PEER_KEY_FILE: peerFile };
  const away = await side(t, { ...env, CREW_ENVIRONMENT: "Away", CREW_PORT: String(b) });
  const home = await side(t, { ...env, CREW_ENVIRONMENT: "Home", CREW_PORT: String(a) });
  return { home, away };
}

const alpha = { agentId: "alpha" }, beta = { agentId: "beta" };
const remote = { agentId: "alpha", environment: "Away" };

async function taskChat(app: TestApp) {
  const thread = app.fake.createThread({ title: "Private task", projectRoot: app.fx.dir });
  await app.fake.send(thread, "What is left?");
  app.fake.reply(thread, "Two tests.");
  return app.roster.voiceChatFor("alpha", thread);
}

test("meeting directory filters tasks and private fields, rejects cross-origin reads and works without peers", async (t) => {
  const { app, url, start } = await side(t);
  const task = await taskChat(app);
  const endpoint = `${url}/api/meetings`;
  assert.equal((await fetch(endpoint, { headers: { origin: "https://elsewhere.example" } })).status, 403);
  assert.equal((await fetch(endpoint, { method: "POST" })).status, 405);
  const directory = await fetch(endpoint);
  assert.equal(directory.headers.get("cache-control"), "no-store");
  assert.deepEqual(await directory.json(), { servers: [{ name: "This server", url: "", local: true, agents: [
    { id: "alpha", name: "Alpha", inCall: false }, { id: "beta", name: "Beta", inCall: false },
  ] }] });
  assert.ok((await start("with-task", [alpha, { agentId: task.agentId }])).error);
  assert.equal(app.calls.activeCall("alpha"), null);
});

test("a malformed, unconfigured or stale selection never dials a default or takes over an existing call", async (t) => {
  const { start, calls, app } = await side(t);
  let n = 0;
  for (const participants of [null, [], [alpha], [beta], [alpha, alpha], [alpha, remote], [alpha, { agentId: "gone" }],
    [alpha, { threadId: "t1" }], [alpha, { ...beta, environment: null }], [alpha, { ...beta, text: "task" }],
    Array(13).fill(beta)]) {
    assert.ok((await start(`bad-${n++}`, participants)).error, JSON.stringify(participants));
  }
  assert.ok((await start("ticket", [alpha, beta], { ticket: "other" })).error);
  assert.ok((await start("old", [alpha, beta], { meeting: false })).error);
  assert.equal(calls.activeCall("alpha"), null);
  const existing = calls.start("alpha");
  assert.ok((await start("busy", [alpha, beta])).error);
  assert.equal(calls.activeCall("alpha")?.floor, undefined);
  assert.equal(app.hub.callSocket(existing.id), null);
});

test("direct group start and redial seat duplicate names by server, keep one speaker and never repeat an invitation on retry", async (t) => {
  const { home, away } = await pair(t);
  const directory = await (await fetch(home.url + "/api/meetings")).json();
  assert.deepEqual(directory.servers.map((s: { name: string; url: string; local: boolean }) => [s.name, s.url, s.local]), [
    ["Home", home.url, true], ["Away", away.url, false],
  ]);
  assert.deepEqual(directory.servers[1].agents, directory.servers[0].agents);
  assert.ok((await home.start("missing-host", [beta, remote])).error);
  assert.ok((await home.start("duplicate", [alpha, remote, { ...remote, environment: "away" }])).error);
  const group = [alpha, remote, beta];
  const first = await home.start("group", group);
  assert.equal(first.error, undefined);
  const id = first.callId!;
  const floor = () => home.calls.get(id)!.floor!;
  await waitFor(() => floor().participants.length === 3);
  const seats = () => floor().participants.map((p) => [p.environment?.name ?? "Home", p.agentId, p.state]);
  assert.deepEqual(seats(), [["Home", "alpha", "here"], ["Home", "beta", "left"], ["Away", "alpha", "left"]]);
  assert.equal(floor().floorVersion, 1);
  assert.equal(floor().pendingSpeaker, null);
  assert.equal(home.calls.activeCall("beta"), null);
  assert.equal(away.calls.activeCall("alpha"), null);
  assert.deepEqual(await home.start("group", [alpha, { ...beta, environment: "Away" }]), first);
  assert.equal(floor().participants.length, 3);
  assert.equal(away.app.meeting.ready("beta"), false);
  home.send({ t: "call.utterance", callId: id, stream: "u1", floorVersion: 1 });
  home.socket.send(Buffer.from("FAKE:This is private 771."));
  await waitFor(() => sentTo(home.app, home.threads.alpha).join().includes("771"));
  assert.doesNotMatch(sentTo(home.app, home.threads.beta).join() + sentTo(away.app, away.threads.alpha).join(), /771|meeting assignment/);
  home.send({ t: "call.switch", clientId: "switch", callId: id, to: remote });
  await waitFor(() => floor().activeSpeaker.environment?.name === "Away");
  assert.equal(floor().participants.length, 3);
  home.send({ t: "call.end", callId: id });
  await waitFor(() => home.calls.get(id)?.status === "ended" && !away.calls.activeCall("alpha"));
  const next = await home.start("again", group);
  assert.notEqual(next.callId, id);
  await waitFor(() => home.calls.get(next.callId!)?.floor?.participants.length === 3);
});

test("missing, busy or task-only remote birds are reported to the caller and never appear in the confirmed group", async (t) => {
  const { home, away } = await pair(t);
  const task = await taskChat(away.app);
  const busy = away.calls.start("alpha");
  const endpoint = home.url + "/api/meetings";
  const list = async () => (await (await fetch(endpoint)).json()).servers[1].agents;
  assert.deepEqual(await list(), [{ id: "alpha", name: "Alpha", inCall: true }, { id: "beta", name: "Beta", inCall: false }]);
  const result = await home.start("partial", [alpha, beta, remote, { ...remote, agentId: task.agentId }, { ...remote, agentId: "gone" }]);
  assert.equal(result.error, undefined);
  const warning = await waitFor(() => home.frames.find((f) => f.t === "banner" && f.text?.includes("Could not add")));
  assert.match(warning.text!, /Away\/alpha.*Away\/private-task.*Away\/gone/);
  const floor = home.calls.get(result.callId!)!.floor!;
  assert.deepEqual(floor.participants.map((p) => [p.environment, p.agentId]), [[null, "alpha"], [null, "beta"]]);
  assert.equal(floor.floorVersion, 1);
  assert.equal(away.calls.activeCall("alpha")?.id, busy.id);
  assert.equal(away.app.meeting.ready(task.agentId), false);
  away.calls.end(busy.id);
  await waitFor(() => away.calls.activeCall("alpha") == null);
  assert.equal((await list())[0].inCall, false);
});

test("an explicit remote task switch marks a non-redialable seat without sharing its thread", async (t) => {
  const { home, away } = await pair(t);
  const task = await taskChat(away.app);
  const { callId } = await home.start("local", [alpha, beta]);
  home.send({ t: "call.switch", clientId: "task", callId, to: { environment: "Away", agentId: task.agentId } });
  const floor = () => home.calls.get(callId!)?.floor;
  await waitFor(() => floor()?.activeSpeaker.agentId === task.agentId);
  const seat = floor()!.activeSpeaker;
  assert.equal(seat.environment?.name, "Away");
  assert.equal(seat.taskOnly, true);
  assert.equal(seat.task, null);
  assert.equal(floor()!.participants.find((p) => p.agentId === task.agentId)?.taskOnly, true);
});
