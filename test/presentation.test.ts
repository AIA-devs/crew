import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { testBoard } from "./presentation-app.ts";
import { commandTable, readCommand } from "../cli/commands.ts";
import { presentationInput } from "../cli/presentation.ts";
import { demoTarget } from "../server/presentation/demo.ts";
import { Board } from "../server/presentation/drawing.ts";
import { VisualLibrary } from "../server/presentation/library.ts";
import { PresentationStream } from "../server/presentation/stream.ts";
import { validPresentation } from "../server/presentation/protocol.ts";
import { PresentationClock } from "../web/src/presentationClock.ts";
import { CallManager } from "../server/voice/call.ts";
import { Presentations, type PresentationFrame } from "../web/src/presentation.ts";
import type { CallView, RoomSeat } from "../web/src/types.ts";
import { boot, makeApp, tempDir, waitFor } from "./helpers.ts";

test("commands for one spoken drawing step, generic reuse and demos keep arguments separate", async () => {
  const parse = async (args: string[], command: "draw" | "demo" = "draw") => {
    const input = readCommand(commandTable("Owner"), [command, ...args]);
    assert.ok("parsed" in input);
    return presentationInput(command, input.parsed, async () => "<circle/>");
  };
  assert.deepEqual(await parse(["--new", "Search", "--as", "a", "--say", "Start.", "-"]), { op: "add", new: true, title: "Search", as: "a", say: "Start.", svg: "<circle/>" });
  assert.deepEqual(await parse(["--new", "use", "node", '{"x":2}']), { op: "use", new: true, key: "node", params: { x: 2 } });
  assert.deepEqual(await parse(["--focus", "a"]), { op: "focus", id: "a" });
  assert.deepEqual(await parse(["--on", "board", "--focus", "a"]), { op: "focus", id: "a", presentationId: "board" });
  assert.deepEqual(await parse(["--focus", "off"]), { op: "focus", id: null });
  assert.deepEqual(await parse(["fill", "Name", "A B", "--say", "Try it."], "demo"), { op: "fill", target: "Name", value: "A B", say: "Try it." });
  await assert.rejects(parse(["--erase", "a", "--clear"]));
  await assert.rejects(parse(["--bad"]));
  await assert.rejects(parse(["--new", "Title", "a", "b"]));
  const config = JSON.stringify({ alpha: { test: 4901 } });
  assert.equal(demoTarget(config, "alpha", "test", 0), "http://127.0.0.1:4901");
  assert.throws(() => demoTarget(config, "beta", "test", 0));
  assert.throws(() => demoTarget(config, "alpha", "http://127.0.0.1:4901", 0));
  assert.throws(() => demoTarget(config, "alpha", "test", 4901));
});

test("draw validates before mutating, preserves focus on replace and enforces caps", () => {
  const b = new Board("Title");
  const add = (as: string, svg = "<circle/>") => b.draw({ op: "add", as, svg });
  add("a");
  b.draw({ op: "focus", id: "a" });
  assert.equal(add("a").kind, "replace");
  assert.equal(b.sheet.focus, "a");
  for (const bad of ['<image href="https://invalid"/>', "<script/>", "<circle/>".repeat(401), " ".repeat(16384) + "<rect/>"]) assert.throws(() => add("b", bad));
  assert.equal(b.sheet.layers.length, 1);
  add("b");
  assert.equal(b.sheet.focus, null);
  b.draw({ op: "erase", ids: ["a"] });
  for (let n = 1; n < 120; n++) add("a" + n);
  assert.throws(() => add("extra"));
  b.draw({ op: "clear" });
  assert.equal(b.sheet.layers.length, 0);
});

test("malformed remote presentations cannot be rendered or relayed", () => {
  const frame = { t: "call.presentation", id: "one", rev: 2, kind: "drawing", title: "", event: "update" };
  assert.ok(validPresentation({ ...frame, op: { kind: "clear" } }));
  assert.ok(!validPresentation({ ...frame, op: { kind: "add" } }));
  assert.ok(!validPresentation({ ...frame, op: { kind: "erase", ids: "x" } }));
  assert.ok(!validPresentation({ ...frame, op: { kind: "replace", layer: { id: "a", svg: "<script/>", at: 1 } } }));
  assert.ok(!validPresentation({ ...frame, event: "snapshot", sheet: { kind: "drawing", title: "", focus: null, layers: Array(121).fill({ id: "a", at: 1, svg: "<circle/>" }) } }));
  assert.ok(!validPresentation({ ...frame, kind: "demo", demo: { paused: false, action: "", jpeg: "x".repeat(700001) } }));
});

test("a narrated step follows its own floor's playback and cancels on interruption", () => {
  const clock = new PresentationClock();
  const frame = { callId: "c", floorVersion: 2, item: 1, kind: "drawing", event: "update" } as PresentationFrame;
  let painted = 0;
  clock.enqueue(frame, () => painted++);
  clock.schedule({ ...frame, floorVersion: 1 }, performance.now());
  assert.equal(painted, 0);
  clock.schedule(frame, performance.now());
  assert.equal(painted, 1);
  clock.enqueue({ ...frame, item: 2 }, () => painted++);
  clock.cancel("c");
  clock.schedule({ ...frame, item: 2 }, performance.now());
  assert.equal(painted, 1);
});

test("slow demo connections keep the final frame and cancel stale work", async () => {
  const output: number[] = [];
  const fake = { readyState: 1, bufferedAmount: 250000, send: (text: string) => output.push(JSON.parse(text).rev) };
  const stream = new PresentationStream();
  let active = true;
  const send = (rev: number) => stream.send("c", fake as unknown as WebSocket, { event: "update", rev, demo: {} }, () => active);
  for (let i = 0; i < 10; i++) send(i);
  fake.bufferedAmount = 0;
  await waitFor(() => output.length === 1);
  assert.deepEqual(output, [9]);
  fake.bufferedAmount = 250000;
  send(10);
  active = false;
  fake.bufferedAmount = 0;
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(output, [9]);
});

test("owner can review one previous share, ignore stale messages and repair a missing revision or end", () => {
  const view = new Presentations();
  const controls: object[] = [];
  const speaker: RoomSeat = { agentId: "a", name: "One", environment: null, task: null, look: null, state: "here", leftAt: null };
  const call: CallView = { id: "c", agentId: "a", status: "active", direction: "in", reason: null, startedAt: "", endedAt: null, transcript: [], floor: { roomId: "c", floorVersion: 1, revision: 1, activeSpeaker: speaker, pendingSpeaker: null, participants: [speaker] } };
  const first: PresentationFrame = { t: "call.presentation", callId: "c", agentId: "a", id: "first", floorVersion: 1, event: "start", rev: 1, kind: "drawing", title: "First", sheet: { kind: "drawing", title: "First", layers: [], focus: null } };
  const send = (frame: PresentationFrame) => view.accept(frame, call, (c) => controls.push(c));
  send(first);
  send({ ...first, event: "update", rev: 3, sheet: undefined, op: { kind: "clear" } });
  assert.equal(controls.length, 1);
  send({ ...first, rev: 3, event: "snapshot" });
  call.floor!.floorVersion++;
  call.floor!.activeSpeaker = { ...speaker, name: "Two", environment: { name: "Remote", url: "http://example.invalid" } };
  view.reconcile({ c: call });
  assert.equal(view.main()?.meta.frozen, true);
  const none: PresentationFrame = { ...first, event: "end", agentId: "", floorVersion: 2, id: "", rev: 0 };
  send(none);
  assert.equal(view.main()?.meta.id, "first");
  const second = { ...first, id: "second", floorVersion: 2 };
  send(second);
  send({ ...first, rev: 9, event: "snapshot" });
  assert.equal(view.main()?.meta.presenter.name, "Two");
  view.swap();
  assert.equal(view.main()?.meta.presenter.name, "One");
  send({ ...second, event: "update", rev: 2, sheet: undefined, op: { kind: "add", layer: { id: "b", at: 1, svg: "<circle/>" } } });
  assert.equal(view.main()?.meta.id, "first");
  assert.equal(view.other()?.rev, 2);
  view.swap();
  view.reconcile({ c: call }, true);
  send(none);
  assert.equal(view.main()?.meta.id, "first");
  view.reconcile({});
  assert.equal(view.main(), null);
  assert.equal(view.other(), null);
});

async function ports(): Promise<number[]> {
  const servers = [createServer(), createServer()];
  await Promise.all(servers.map((server) => new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready))));
  const values = servers.map((server) => (server.address() as AddressInfo).port);
  await Promise.all(servers.map((server) => new Promise<void>((done) => server.close(() => done()))));
  return values;
}

async function side(name: string, port: number, env: string, key: string, testPort?: number) {
  const app = makeApp({
    env: { CREW_PORT: String(port), CREW_ENVIRONMENTS: env, CREW_ENVIRONMENT: name, CREW_PEER_KEY_FILE: key, CREW_DEMO_APPS: JSON.stringify({ alpha: { test: testPort } }) },
    overrides: { calls: (deps) => new CallManager(deps) },
  });
  const url = "http://127.0.0.1:" + await app.listen();
  const threads = await boot(app);
  const draw = async (agent: keyof typeof threads, body: object, status = 200) => {
    const reply = await fetch(url + "/api/cli/draw", {
      method: "POST",
      headers: { authorization: "Bearer " + app.token, "x-crew-thread": threads[agent], "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await reply.json() as { text: string };
    assert.equal(reply.status, status, JSON.stringify(data));
    return data.text;
  };
  return { app, url, draw, threads };
}

async function watch(url: string) {
  const socket = new WebSocket(url.replace("http:", "ws:") + "/ws");
  const frames: PresentationFrame[] = [];
  socket.on("message", (data, binary) => {
    if (binary) return;
    const frame = JSON.parse(data.toString());
    if (frame.t === "call.presentation") frames.push(frame);
  });
  await once(socket, "open");
  return { socket, frames, send: (msg: object) => socket.send(JSON.stringify(msg)) };
}

test("signed test peers share geometry, while only the bound owner sees the current bird's drawing", async () => {
  const key = join(tempDir(), "peer.key");
  writeFileSync(key, randomBytes(32).toString("base64"), { mode: 0o600 });
  const [a, b] = await ports();
  const env = `One=http://127.0.0.1:${a},Two=http://127.0.0.1:${b}`;
  const home = await side("One", a, env, key);
  const remote = await side("Two", b, env, key);
  const owner = await watch(home.url);
  const idle = await watch(home.url);
  try {
    assert.equal((await fetch(home.url + "/api/visuals")).status, 403);
    const definition = { parts: [{ shape: "node", x: 0, y: 0 }, { shape: "arrow", x: 200, y: 50 }] };
    const visual = await home.draw("alpha", { op: "save", definition });
    await home.draw("alpha", { op: "save", definition: { ...definition, label: "Private" } }, 400);
    await home.draw("alpha", { op: "use", key: visual }, 409);
    owner.send({ t: "call.start", meeting: true, clientId: "start-presentation", agentId: "alpha" });
    const callId = await waitFor(() => {
      const call = home.app.calls.activeCall("alpha");
      return call?.floor && call.id;
    });
    await home.draw("alpha", { op: "use", key: visual, params: { x: 50, label: "Only One" }, as: "n" });
    const start = await waitFor(() => owner.frames.find((f) => f.event === "start"));
    assert.match(JSON.stringify(start.sheet), /Only One/);
    await home.draw("alpha", { op: "focus", id: "n", presentationId: start.id });
    await waitFor(() => owner.frames.some((f) => f.op?.kind === "focus"));
    idle.send({ t: "call.present", action: "stop", callId, floorVersion: start.floorVersion, id: start.id });
    await home.draw("alpha", { op: "add", svg: "<circle/>", presentationId: start.id });
    assert.equal(await remote.draw("beta", { op: "pull", server: "One" }), visual);
    assert.match(await remote.draw("alpha", { op: "list", query: "arrow" }), new RegExp(visual));
    const library = new VisualLibrary(remote.app.fx.home);
    assert.doesNotMatch(JSON.stringify(library.exportDefinitions()), /Only One|Private|alpha|beta/);
    await home.app.meeting.switch(callId, { environment: "Two", agentId: "alpha" });
    const floorVersion = home.app.calls.activeCall("alpha")!.floor!.floorVersion;
    await home.draw("alpha", { op: "add", svg: "<circle/>" }, 409);
    await remote.draw("alpha", { op: "use", key: visual, params: { label: "Only Two" } });
    const next = await waitFor(() => owner.frames.find((f) => f.floorVersion === floorVersion && f.event === "start"));
    assert.match(JSON.stringify(next.sheet), /Only Two/);
    assert.doesNotMatch(JSON.stringify(next.sheet), /Only One/);
    owner.send({ t: "call.present", action: "sync", callId, floorVersion });
    await waitFor(() => owner.frames.some((f) => f.event === "snapshot" && f.id === next.id));
    owner.send({ t: "call.present", action: "stop", callId, floorVersion: start.floorVersion, id: next.id });
    await remote.draw("alpha", { op: "focus", id: "l1", presentationId: next.id });
    await home.app.meeting.switch(callId, { agentId: "alpha" });
    await waitFor(() => !remote.app.calls.activeCall("alpha"));
    await remote.draw("alpha", { op: "add", svg: "<circle/>" }, 409);
    await home.draw("alpha", { op: "focus", id: "n", presentationId: start.id }, 409);
    assert.doesNotMatch(remote.app.fake.sentTo(remote.threads.alpha).join(" "), /Only One/);
    assert.doesNotMatch(home.app.fake.sentTo(home.threads.alpha).join(" "), /Only Two/);
    assert.equal(idle.frames.length, 0);
    home.app.calls.end(callId);
  } finally {
    owner.socket.close();
    idle.socket.close();
    await home.app.cleanup();
    await remote.app.cleanup();
  }
});

test("remote demo controls follow the bound owner, with pause on disconnect and no replay after return", async () => {
  const key = join(tempDir(), "peer.key");
  writeFileSync(key, randomBytes(32).toString("base64"), { mode: 0o600 });
  const [a, b] = await ports();
  const env = `One=http://127.0.0.1:${a},Two=http://127.0.0.1:${b}`;
  const target = await testBoard();
  const home = await side("One", a, env, key);
  const remote = await side("Two", b, env, key, target.port);
  let owner = await watch(home.url);
  const idle = await watch(remote.url);
  const demo = async (body: object, status = 200) => {
    const reply = await fetch(remote.url + "/api/cli/demo", {
      method: "POST",
      headers: { authorization: "Bearer " + remote.app.token, "x-crew-thread": remote.threads.alpha, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await reply.json() as { id: string };
    assert.equal(reply.status, status, JSON.stringify(data));
    return data.id;
  };
  try {
    owner.send({ t: "call.start", meeting: true, clientId: "demo", agentId: "alpha" });
    const callId = await waitFor(() => home.app.calls.activeCall("alpha")?.floor?.roomId);
    await home.app.meeting.switch(callId, { environment: "Two", agentId: "alpha" });
    const floorVersion = home.app.calls.activeCall("alpha")!.floor!.floorVersion;
    const id = await demo({ op: "start", target: "test" });
    const controls = { t: "call.present", callId, floorVersion, id };
    await waitFor(() => owner.frames.some((f) => f.id === id && f.demo?.jpeg));
    await demo({ op: "fill", target: "Name", value: "Only Two", presentationId: id });
    owner.socket.terminate();
    await waitFor(() => !home.app.hub.callSockets.get(callId));
    owner = await watch(home.url);
    owner.send({ t: "call.accept", meeting: true, callId });
    owner.send({ ...controls, action: "sync" });
    await waitFor(() => owner.frames.some((f) => f.id === id && f.event === "snapshot" && f.demo?.paused));
    await demo({ op: "click", target: "Save", presentationId: id }, 409);
    owner.send({ ...controls, action: "resume" });
    await waitFor(() => owner.frames.some((f) => f.id === id && f.demo && !f.demo.paused));
    await demo({ op: "click", target: "Save", presentationId: id });
    await waitFor(() => owner.frames.some((f) => f.id === id && f.demo?.action === "Click" && f.demo.cursor));
    await waitFor(() => target.state().saved === "Only Two");
    assert.equal(target.state().clicks, 1);
    owner.send({ ...controls, action: "stop" });
    await waitFor(() => owner.frames.some((f) => f.id === id && f.event === "end"));
    owner.send({ ...controls, action: "sync" });
    await waitFor(() => owner.frames.some((f) => !f.id && !f.agentId && f.event === "end"));
    await home.app.meeting.switch(callId, { agentId: "alpha" });
    await waitFor(() => !remote.app.calls.activeCall("alpha"));
    await demo({ op: "click", target: "Save", presentationId: id }, 409);
    assert.equal(target.state().clicks, 1);
    assert.equal(idle.frames.length, 0);
    home.app.calls.end(callId);
  } finally {
    owner.socket.close();
    idle.socket.close();
    await home.app.cleanup();
    await remote.app.cleanup();
    target.close();
  }
});
