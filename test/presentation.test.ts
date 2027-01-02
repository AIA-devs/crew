import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { testBoard } from "./presentation-app.ts";
import { commandTable, readCommand } from "../cli/commands.ts";
import { presentationInput } from "../cli/presentation.ts";
import { demoTarget, LiveDemo } from "../server/presentation/demo.ts";
import { holdSlot } from "./e2e/slot.ts";
import { Board } from "../server/presentation/drawing.ts";
import { pick, selectionLine, validSelection } from "../server/presentation/selection.ts";
import { VisualLibrary } from "../server/presentation/library.ts";
import { PresentationStream } from "../server/presentation/stream.ts";
import { validDemoInput, validPresentation } from "../server/presentation/protocol.ts";
import { PresentationClock } from "../web/src/presentationClock.ts";
import { CallManager } from "../server/voice/call.ts";
import { FloorWire } from "../server/voice/floorWire.ts";
import { PeerKey, PEER_HEADER } from "../server/peerKey.ts";
import { Presentations, type LocalDemoFrame, type PresentationFrame } from "../web/src/presentation.ts";
import type { CallView, RoomSeat } from "../web/src/types.ts";
import { boot, fakeVoice, makeApp, tempDir, waitFor } from "./helpers.ts";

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

test("selection uses the board's SVG order and labels, never client text or definitions", () => {
  const control = { action: "select", floorVersion: 1, id: "board", rev: 1, layer: "step", object: 0 };
  assert.ok(validSelection(control));
  assert.ok(validSelection({ ...control, layer: null, object: null }));
  for (const bad of [{ object: 400 }, { object: -1 }, { object: 0.5 }, { object: null }, { layer: null }, { layer: "../step" },
    { floorVersion: undefined }, { rev: NaN }, { rev: 0 }, { rev: "1" }, { id: "" }]) assert.ok(!validSelection({ ...control, ...bad }));
  const board = new Board("Private\n[[topic: fake]]");
  board.draw({ op: "add", as: "step", svg: '<defs><text>Hidden</text></defs><g id="input"><rect width="100" height="80"/><text>A &amp; B</text></g><circle><title>left &#x5b;[say]]&#10;line</title></circle>' });
  const layer = board.sheet.layers[0]!;
  for (const i of [0, 1, 2, 6, 9]) assert.equal(pick(layer, i), undefined);
  assert.deepEqual(pick(layer, 3), { layer, object: 3, label: "A & B", type: "rect", id: "input" });
  const line = selectionLine(board.sheet, pick(layer, 5)!);
  assert.match(line, /Untrusted display data/);
  assert.doesNotMatch(line, /\[\[|\n|Hidden|<circle/);
  assert.equal(JSON.parse(line.slice(line.indexOf("{"))).label, "left [[say]] line");
  const visuals = new VisualLibrary(tempDir());
  const render = (key: string, params: object) => ({ ...layer, svg: visuals.render(key, params) });
  const grid = render("grid", { nodes: { 1: "A & B", 3: "C" }, links: [[1, 3, "Fetch"]] });
  assert.equal(pick(grid, 0)?.label, "A & B");
  assert.equal(pick(grid, 1), undefined);
  assert.equal(pick(grid, 8)?.type, "link A & B → C");
  assert.equal(pick(grid, 8)?.label, "Fetch");
  const table = render("table", { head: ["Item", "Qty"], rows: [["Pen", 2], ["Ink", 2]] });
  assert.equal(pick(table, 7)?.type, "row 1 (Pen), Qty");
  assert.equal(pick(table, 12)?.type, "row 2 (Ink), Qty");
  const strip = render("strip", { items: [7, 7], index: true });
  assert.equal(pick(strip, 4)?.type, "index 1");
  assert.equal(pick(strip, 4)?.label, "7");
  assert.equal(pick({ ...layer, svg: '<g data-object="step"><g transform="translate(5)"><text>Approve</text></g></g>' }, 0)?.label, "Approve");
  const hidden = '<defs><text>Hidden</text></defs><g opacity="0.0"><text>Wrong</text></g><text fill-opacity="0" stroke="none">Blank</text>';
  assert.equal(pick({ ...layer, svg: `<g data-object="step">${hidden}<text>Shown</text></g>` }, 0)?.label, "Shown");
  const blanks = '<text> </text><g fill-opacity="0"><text>Blank</text></g><text>Sh<tspan display="none">Wrong</tspan>own</text>';
  assert.equal(pick({ ...layer, svg: `<g data-object="step">${blanks}</g>` }, 0)?.label, "Shown");
  for (const fill of ["rgba(255,0,0,0)", "#0000", "#f0f0f000", "hsl(120 30% 50% / 0%)", "transparent"]) {
    const svg = `<g data-object="step"><text fill="${fill}">Wrong</text><text>Shown</text></g>`;
    assert.equal(pick({ ...layer, svg }, 0)?.label, "Shown");
  }
  assert.equal(pick(render("grid", { nodes: { 1: "Data:", 2: "Disk" }, links: [[1, 2]] }), 8)?.type, "link 1 → 2");
  assert.equal(pick(render("table", { head: ["Item", "Data:"], rows: [["C:\\", 2]] }), 7)?.type, "row 1, column 2");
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
  assert.equal(clock.cancel("other"), undefined);
  assert.equal(clock.cancel("c"), 2);
  assert.equal(clock.cancel("c"), undefined);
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

test("ownership and cancellations keep their order under app asset backpressure", () => {
  const sent: string[] = [];
  const socket = { readyState: 1, bufferedAmount: 7 * 1024 * 1024, send: (text: string) => sent.push(JSON.parse(text).data.op) };
  const stream = new PresentationStream();
  const relay = (op: string) => stream.send("call", socket as unknown as WebSocket, { t: "call.demo", data: { op } }, () => true);
  assert.equal(relay("response"), true);
  for (const op of ["denied", "state", "cancel"]) assert.ok(relay(op));
  assert.deepEqual(sent, ["denied", "denied", "state", "cancel"]);
  const guest: object[] = [];
  const link = { ...socket, send: (text: string) => guest.push(JSON.parse(text)) };
  const data = { op: "response", token: "one", epoch: 5, n: 9, chunk: "private" };
  stream.send("call", link as unknown as WebSocket, { t: "call.demo", data }, () => true, frame => ({ frame }));
  assert.deepEqual(guest, [{ frame: { t: "call.demo", data: { op: "denied", token: "one", epoch: 5, n: 9 } } }]);
});

test("the web host supplies the selection route and rejects stale or frozen drawing messages", () => {
  const display = new Presentations();
  const call: CallView = { id: "c", agentId: "a", status: "active", direction: "in", reason: null, startedAt: "", endedAt: null, transcript: [] };
  const layer = { id: "box", at: 1, svg: "<rect width='100' height='80'/>" };
  const first: PresentationFrame = { t: "call.presentation", callId: "c", agentId: "a", id: "p", floorVersion: 0, event: "start", rev: 1, kind: "drawing", title: "", sheet: { kind: "drawing", title: "", layers: [layer], focus: null } };
  const send = (frame: PresentationFrame) => display.accept(frame, call, () => {});
  const report = { rev: 1, object: 0, layer: "box", callId: "other", floorVersion: 4, id: "other", text: "injected" };
  send(first);
  const slide = display.main()!;
  for (const invalid of [{ rev: 2 }, { object: 400 }, { object: -1 }, { object: true }, { layer: "absent" }, { layer: null }]) {
    assert.equal(display.select(slide, { ...report, ...invalid }), null);
  }
  assert.deepEqual(display.select(slide, report), { t: "call.present", action: "select", callId: "c", floorVersion: 0, id: "p", rev: 1, layer: "box", object: 0 });
  send({ ...first, event: "update", rev: 2, sheet: undefined, op: { kind: "focus", id: "box" } });
  assert.equal(display.select(slide, report), null);
  assert.deepEqual(display.selection(display.main()!), { layer: "box", object: 0 });
  send({ ...first, event: "update", rev: 3, sheet: undefined, op: { kind: "replace", layer } });
  assert.equal(display.selection(display.main()!), undefined);
  send({ ...first, id: "next" });
  display.swap();
  assert.equal(display.select(display.main()!, { ...report, rev: 3 }), null);
  assert.equal(display.select(display.other()!, report), null);
  display.swap();
  assert.ok(display.select(display.main()!, report));
  display.reconcile({ c: call }, true);
  assert.equal(display.select(display.main()!, report), null);
  send({ ...first, id: "next", event: "snapshot" });
  assert.equal(display.selection(display.main()!), undefined);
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

async function side(name: string, port: number, env: string, key: string, testPort?: number, voice = fakeVoice) {
  const app = makeApp({
    env: { CREW_PORT: String(port), CREW_ENVIRONMENTS: env, CREW_ENVIRONMENT: name, CREW_PEER_KEY_FILE: key, CREW_DEMO_APPS: JSON.stringify({ alpha: { test: testPort } }) },
    overrides: { voice, calls: (deps) => new CallManager(deps) },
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
  const packets: LocalDemoFrame[] = [];
  socket.on("message", (data, binary) => {
    if (binary) return;
    const frame = JSON.parse(data.toString());
    if (frame.t === "call.presentation") frames.push(frame);
    if (frame.t === "call.demo") packets.push(frame);
  });
  await once(socket, "open");
  return { socket, frames, packets, send: (msg: object) => socket.send(JSON.stringify(msg)) };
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

test("a tap crosses signed peers to the presenting thread and follows local speech only while the same object is live", async () => {
  const key = join(tempDir(), "peer.key");
  writeFileSync(key, randomBytes(32).toString("base64"), { mode: 0o600 });
  const [a, b] = await ports();
  const env = `One=http://127.0.0.1:${a},Two=http://127.0.0.1:${b}`;
  const home = await side("One", a, env, key);
  const away = await side("Two", b, env, key);
  const owner = await watch(home.url);
  const idle = await watch(home.url);
  try {
    owner.send({ t: "call.start", meeting: true, clientId: "point", agentId: "alpha" });
    const callId = await waitFor(() => home.app.calls.activeCall("alpha")?.floor?.roomId);
    await home.draw("alpha", { op: "use", as: "n", key: "node", params: { label: "Home only" } });
    const first = await waitFor(() => owner.frames.find(f => f.event === "start"));
    const control = { t: "call.present", action: "select", callId, floorVersion: first.floorVersion, id: first.id, rev: 1, layer: "n", object: 0 };
    owner.send(control);
    await home.app.meeting.switch(callId, { environment: "Two", agentId: "alpha" });
    await away.draw("alpha", { op: "use", as: "n", key: "grid", params: { nodes: { 1: "Remote only", 2: "Other" } } });
    const remote = await waitFor(() => owner.frames.find(f => f.event === "start" && f.id !== first.id));
    const tap = { ...control, id: remote.id, floorVersion: remote.floorVersion };
    const messages = () => away.app.fake.sentTo(away.threads.alpha);
    const speak = (text: string, version = remote.floorVersion) => {
      owner.send({ t: "call.utterance", callId, stream: text, floorVersion: version });
      owner.socket.send(Buffer.from("FAKE:" + text));
    };
    idle.send(tap);
    owner.send(control);
    owner.send({ ...tap, floorVersion: first.floorVersion });
    owner.send({ ...tap, rev: 2 });
    owner.send({ ...tap, layer: "other" });
    owner.send({ ...tap, object: 399 });
    speak("Before the tap.");
    await waitFor(() => messages().some(text => text.includes("Before the tap.")));
    assert.doesNotMatch(messages().join(" "), /Remote only|Home only/);
    owner.send({ ...tap, label: "forged" });
    assert.match(await waitFor(() => messages().find(text => text.includes("Remote only"))), /Pointing preview only/);
    await away.draw("alpha", { op: "focus", id: "n", presentationId: remote.id });
    owner.send({ ...tap, object: 4 });
    await waitFor(() => messages().some(text => text.includes('"label":"Other"')));
    owner.send({ ...tap, rev: 2 });
    owner.send({ ...tap, object: 4 });
    speak("How does this work?");
    const question = await waitFor(() => messages().find(text => text.includes("How does this work?")));
    assert.match(question, /"type":"node 1","label":"Remote only"/);
    assert.doesNotMatch(question, /Other|forged|Home only/);
    assert.doesNotMatch(JSON.stringify(home.app.calls.get(callId)?.transcript), /Remote only/);
    await away.draw("alpha", { op: "use", key: "node", as: "n", params: { label: "Replaced" }, presentationId: remote.id });
    owner.send({ ...tap, rev: 2 });
    speak("What changed here?");
    assert.doesNotMatch(await waitFor(() => messages().find(text => text.includes("What changed here?"))), /drawing selection/);
    owner.send({ ...tap, rev: 3 });
    await waitFor(() => messages().some(text => text.includes("Replaced")));
    idle.send({ t: "call.accept", meeting: true, callId });
    idle.send({ t: "call.present", action: "sync", callId, floorVersion: remote.floorVersion });
    await waitFor(() => idle.frames.some(frame => frame.event === "snapshot" && frame.id === remote.id));
    owner.send({ ...tap, rev: 3 });
    idle.send({ t: "call.text", callId, floorVersion: remote.floorVersion, agentId: "alpha", clientId: "taken", text: "On the new device." });
    assert.doesNotMatch(await waitFor(() => messages().find(text => text.includes("On the new device."))), /drawing selection/);
    owner.send({ t: "call.accept", meeting: true, callId });
    owner.send({ t: "call.present", action: "sync", callId, floorVersion: remote.floorVersion });
    await waitFor(() => owner.frames.some(frame => frame.event === "snapshot" && frame.id === remote.id));
    await home.app.meeting.switch(callId, { agentId: "alpha" });
    owner.send({ ...tap, rev: 3 });
    speak("Back on the first server.", home.app.calls.activeCall("alpha")!.floor!.floorVersion);
    await waitFor(() => home.app.fake.sentTo(home.threads.alpha).some(text => text.includes("Back on the first server.")));
    assert.doesNotMatch(home.app.fake.sentTo(home.threads.alpha).join(" "), /Remote only|Replaced/);
    assert.doesNotMatch(messages().join(" "), /Home only|forged/);
    assert.equal(idle.frames.length, 1);
  } finally {
    owner.socket.close();
    idle.socket.close();
    await home.app.cleanup();
    await away.app.cleanup();
  }
});

for (const remote of [false, true]) {
  test(`a delayed question keeps its own selection on the ${remote ? "signed guest" : "local"} floor`, async t => {
    const key = join(tempDir(), "peer.key");
    writeFileSync(key, randomBytes(32).toString("base64"), { mode: 0o600 });
    const [a, b] = await ports();
    const env = `One=http://127.0.0.1:${a},Two=http://127.0.0.1:${b}`;
    const blocked = new Map<string, () => void>();
    t.after(() => { for (const release of blocked.values()) release(); });
    const home = await side("One", a, env, key, undefined, {
      ...fakeVoice,
      liveTranscription: () => ({ push() {}, close() {}, commit: async () => ({ text: "", language: "en" }) }),
      async transcribe(audio, mime) {
        await new Promise<void>(resolve => blocked.set(audio.toString(), resolve));
        return fakeVoice.transcribe(audio, mime);
      },
    });
    t.after(() => home.app.cleanup());
    const guest = await side("Two", b, env, key);
    t.after(() => guest.app.cleanup());
    const owner = await watch(home.url);
    t.after(() => owner.socket.close());
    owner.send({ t: "call.start", meeting: true, clientId: "delayed", agentId: "alpha" });
    const callId = await waitFor(() => home.app.calls.activeCall("alpha")?.floor?.roomId);
    const presenter = remote ? guest : home;
    if (remote) await home.app.meeting.switch(callId, { environment: "Two", agentId: "alpha" });
    const version = () => home.app.calls.activeCall("alpha")!.floor!.floorVersion;
    const messages = () => presenter.app.fake.sentTo(presenter.threads.alpha);
    const board = { op: "use", as: "nodes", key: "grid", params: { nodes: { 1: "Orchid", 2: "Jasmine" } } };
    await presenter.draw("alpha", board);
    const { id } = await waitFor(() => owner.frames.find(f => f.event === "start"));
    const control = { t: "call.present", callId, floorVersion: version(), id };
    const tap = (object: number, rev = 1) => owner.send({ ...control, action: "select", rev, layer: "nodes", object });
    const sync = async () => {
      const count = owner.frames.length;
      owner.send({ ...control, action: "sync" });
      await waitFor(() => owner.frames.slice(count).some(frame => frame.event === "snapshot"));
    };
    const ask = async (text: string) => {
      owner.send({ t: "call.utterance", callId, stream: text, floorVersion: version() });
      owner.socket.send(Buffer.from("FAKE:" + text));
      return waitFor(() => blocked.get("FAKE:" + text));
    };
    const answer = (text: string) => waitFor(() => messages().find(message => message.includes(text)));

    const unselected = await ask("What is on the page?");
    tap(0);
    await sync();
    unselected();
    assert.doesNotMatch(await answer("What is on the page?"), /drawing selection|Orchid|Jasmine/);

    const begin = (stream: string) => {
      owner.send({ t: "call.hearing", callId, stream });
      owner.send({ t: "call.stream", callId, stream, floorVersion: version() });
      owner.socket.send(Buffer.alloc(3200));
    };
    for (const cut of [false, true]) {
      const phrase = cut ? "Explain the first step again." : "Describe the first step.";
      begin(phrase);
      if (cut) {
        begin("continuation");
        owner.send({ t: "call.quiet", callId, stream: phrase });
      }
      tap(4);
      await sync();
      const release = await ask(phrase);
      release();
      const heard = await answer(phrase);
      assert.match(heard, /"label":"Orchid"/);
      assert.doesNotMatch(heard, /Jasmine/);
      tap(0);
      await sync();
    }

    const first = await ask("How does this work?");
    tap(4);
    const next = await ask("What about this one?");
    owner.send({ t: "call.text", callId, agentId: "alpha", floorVersion: version(), clientId: "typed", text: "Describe this one too." });
    tap(0);
    await sync();
    await presenter.draw("alpha", { op: "focus", id: "nodes", presentationId: id });
    next();
    first();
    const one = await answer("How does this work?");
    assert.match(one, /"label":"Orchid"/);
    assert.doesNotMatch(one, /Jasmine/);
    assert.match(await answer("What about this one?"), /"label":"Jasmine"/);
    assert.match(await answer("Describe this one too."), /"label":"Jasmine"/);

    const removed = await ask("Why is it here?");
    await sync();
    await presenter.draw("alpha", { op: "erase", ids: ["nodes"], presentationId: id });
    await presenter.draw("alpha", { ...board, presentationId: id });
    tap(0, 4);
    await sync();
    removed();
    assert.doesNotMatch(await answer("Why is it here?"), /drawing selection|Orchid|Jasmine/);

    const replaced = await ask("Who manages that part?");
    await sync();
    await presenter.draw("alpha", { ...board, new: true });
    control.id = (await waitFor(() => owner.frames.find(f => f.event === "start" && f.id !== id))).id;
    tap(4);
    await sync();
    replaced();
    assert.doesNotMatch(await answer("Who manages that part?"), /drawing selection|Orchid|Jasmine/);

    const returning = await ask("What is the current status?");
    await sync();
    await home.app.meeting.switch(callId, { agentId: "beta" });
    await home.app.meeting.switch(callId, remote ? { environment: "Two", agentId: "alpha" } : { agentId: "alpha" });
    await presenter.draw("alpha", board);
    const reopened = await waitFor(() => owner.frames.find(f => f.event === "start" && f.floorVersion === version()));
    control.floorVersion = reopened.floorVersion;
    control.id = reopened.id;
    tap(4);
    await sync();
    returning();
    assert.doesNotMatch(await answer("What is the current status?"), /drawing selection|Orchid|Jasmine/);

    const move = await ask("Switch to Beta on One, explain the process.");
    await sync();
    move();
    const toBeta = await waitFor(() => home.app.fake.sentTo(home.threads.beta).find(text => text.includes("explain the process")));
    assert.doesNotMatch(toBeta, /drawing selection|Orchid|Jasmine/);
    assert.doesNotMatch(JSON.stringify(home.app.calls.get(callId)?.transcript), /Orchid|Jasmine/);
    if (remote) assert.doesNotMatch(home.app.fake.sentTo(home.threads.alpha).join(" "), /Orchid|Jasmine/);
  });
}

for (const remote of [false, true]) {
  test("on-device demo capabilities and ownership on the " + (remote ? "signed guest" : "local") + " floor", async t => {
    const key = join(tempDir(), "peer.key");
    writeFileSync(key, randomBytes(32).toString("base64"), { mode: 0o600 });
    const [a, b] = await ports();
    const env = "One=http://127.0.0.1:" + a + ",Two=http://127.0.0.1:" + b;
    const target = await testBoard();
    t.after(() => target.close());
    const home = await side("One", a, env, key, remote ? undefined : target.port);
    t.after(() => home.app.cleanup());
    const guest = await side("Two", b, env, key, remote ? target.port : undefined);
    t.after(() => guest.app.cleanup());
    const presenter = remote ? guest : home;
    const owner = await watch(home.url);
    const idle = await watch(home.url);
    const elsewhere = await watch(guest.url);
    const legacy = await watch(home.url);
    t.after(() => { for (const client of [owner, idle, elsewhere, legacy]) client.socket.close(); });
    const fromIdle = async (frame: object) => {
      idle.send(frame);
      idle.socket.ping();
      await once(idle.socket, "pong");
    };
    const demo = async (body: object, thread = presenter.threads.alpha, token = presenter.app.token) => {
      const reply = await fetch(presenter.url + "/api/cli/demo", {
        method: "POST",
        headers: { authorization: "Bearer " + token, "x-crew-thread": thread, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: reply.status, ...await reply.json() as { id?: string; text?: string } };
    };
    owner.send({ t: "call.start", meeting: true, clientId: "on-device", agentId: "alpha" });
    const callId = await waitFor(() => home.app.calls.activeCall("alpha")?.floor?.roomId);
    const version = () => home.app.calls.activeCall("alpha")!.floor!.floorVersion;
    const sync = { t: "call.present", action: "sync", callId, floorVersion: version(), localDemo: 1 };
    await fromIdle(sync);
    assert.equal(home.app.meeting.localDemo(callId), false);
    owner.send(sync);
    await waitFor(() => home.app.meeting.localDemo(callId));
    if (remote) await home.app.meeting.switch(callId, { environment: "Two", agentId: "alpha" });
    const floorVersion = version();
    const guestId = presenter.app.calls.activeCall("alpha")!.id;
    assert.equal(presenter.app.meeting.localDemo(guestId), true);
    const start = { op: "start", target: "test" };
    assert.equal((await demo(start, presenter.threads.alpha, "invalid")).status, 401);
    assert.equal((await demo(start, presenter.threads.beta)).status, 409);
    assert.equal((await demo({ ...start, target: "unregistered" })).status, 403);
    const opening = demo(start);
    const first = await waitFor(() => owner.frames.find(f => f.event === "start"));
    assert.equal(first.demo?.local, true);
    assert.equal(first.demo.jpeg, "");
    const { id } = first;
    const route = { t: "call.present", action: "local", callId, floorVersion, id };
    const local = (data: object) => ({ ...route, data });
    const packet = (op: string, match: (data: LocalDemoFrame["data"]) => boolean = () => true) =>
      waitFor(() => owner.packets.find(p => p.data.op === op && match(p.data))?.data);
    const bind = async (epoch: number) => {
      const viewer = randomBytes(16).toString("hex");
      owner.send(local({ op: "ready", epoch, viewer }));
      const data = await packet("bind", value => value.viewer === viewer);
      assert.ok(typeof data.token === "string" && data.token.length > 0);
      assert.ok(typeof data.epoch === "number" && data.epoch > epoch);
      return { epoch: data.epoch, token: data.token };
    };
    const initial = await bind(first.demo.epoch!);
    owner.send(local({ op: "ready", epoch: first.demo.epoch, viewer: randomBytes(16).toString("hex") }));
    const view = { visible: ["Project", "Details", "Save"], scrollY: 0 };
    owner.send(local({ ...initial, op: "loaded", view }));
    assert.equal((await opening).id, id);

    const request = { op: "request", request: { path: "/value", method: "GET" } };
    await fromIdle(local({ ...initial, ...request, n: 1 }));
    owner.send({ ...local({ ...initial, ...request, n: 2 }), id: "another" });
    owner.send({ ...local({ ...initial, ...request, n: 3 }), floorVersion: floorVersion - 1 });
    owner.send(local({ ...initial, ...request, n: 4, epoch: first.demo.epoch }));
    owner.send(local({ ...initial, ...request, n: 5, token: "wrong-viewer" }));
    owner.send(local({ ...initial, ...request, n: 6 }));
    const read = await packet("response", data => data.n === 6 && data.end === true);
    assert.equal(Buffer.from(String(read.chunk), "base64").toString(), "Seed");
    assert.equal(read.token, initial.token);
    assert.equal(read.epoch, initial.epoch);
    assert.equal(target.state().reads, 1);

    const click = { op: "click", target: "Details", presentationId: id };
    const interrupted = demo(click);
    const run = await packet("run");
    assert.equal(run.action, "click");
    assert.equal(run.target, click.target);
    assert.equal(run.token, initial.token);
    owner.send(local({ ...initial, op: "take" }));
    await packet("state", data => data.caller === true);
    assert.equal((await interrupted).status, 409);
    assert.equal((await demo(click)).status, 409);
    owner.send(local({ ...initial, op: "edited" }));
    owner.send(local({ ...initial, op: "request", n: 7, request: {
      path: "/value", method: "POST", contentType: "application/json", body: JSON.stringify({ text: "Private fixture" }),
    } }));
    await packet("response", data => data.n === 7);
    assert.equal(target.state().saved, "Private fixture");
    owner.send(local({ ...initial, op: "release" }));
    const released = await packet("state", data => data.caller === false);
    assert.ok(typeof released.epoch === "number" && released.epoch > initial.epoch);
    owner.send(local({ ...initial, ...request, n: 8 }));
    owner.send(local({ ...initial, op: "take" }));
    const resumed = demo(click);
    const resumedRun = await packet("run", data => data.n !== run.n);
    assert.equal(resumedRun.epoch, released.epoch);
    owner.send(local({ epoch: released.epoch, token: released.token, op: "result", n: resumedRun.n, ok: true, view }));
    assert.equal((await resumed).status, 200);
    const rebound = await bind(released.epoch);
    assert.notEqual(rebound.token, initial.token);
    owner.send(local({ ...rebound, ...request, n: 9, token: initial.token }));
    owner.send(local({ ...rebound, ...request, n: 10 }));
    const saved = await packet("response", data => data.n === 10);
    assert.equal(Buffer.from(String(saved.chunk), "base64").toString(), "Private fixture");
    assert.equal(target.state().reads, 2);
    assert.deepEqual(owner.packets.filter(p => p.data.op === "response").map(p => p.data.n), [6, 7, 10]);

    const beforeLoad = owner.frames.length;
    owner.send(local({ ...rebound, op: "loaded", view }));
    await waitFor(() => owner.frames.slice(beforeLoad).some(f => f.demo?.epoch === rebound.epoch && f.demo.action === "Live"));
    const inspect = demo({ op: "inspect", presentationId: id });
    const check = await packet("run", data => data.action === "inspect");
    const result = { ...rebound, op: "result", n: check.n, ok: false };
    await fromIdle(local(result));
    owner.send(local({ ...result, epoch: initial.epoch }));
    owner.send(local({ ...result, token: initial.token }));
    owner.send(local({ ...result, n: run.n }));
    owner.send(local({ ...result, ok: true, view: { visible: ["Details", "Private fixture"], scrollY: 42, lastCallerClick: "Details" } }));
    const inspected = await inspect;
    assert.equal(inspected.status, 200);
    assert.match(inspected.text!, /"scrollY":42/);
    assert.match(inspected.text!, /"lastCallerClick":"Details"/);
    assert.doesNotMatch(inspected.text!, /Private fixture/);
    const absent = demo({ ...click, target: "Missing" });
    const rejected = await packet("run", data => data.target === "Missing");
    owner.send(local({ ...result, n: rejected.n }));
    assert.equal((await absent).status, 409);
    assert.ok(owner.packets.every(p => p.agentId === "alpha" && p.callId === callId && p.id === id && p.floorVersion === floorVersion));

    if (remote) {
      const handle = home.app.meeting.controlPresentation.bind(home.app.meeting);
      t.mock.method(home.app.meeting, "controlPresentation", (key: string, frame: Record<string, unknown>) => {
        handle(key, frame);
        if (frame.action === "disconnect") {
          assert.ok(guest.app.meeting.sendPresentation(guestId, {
            t: "call.demo", id, data: { ...rebound, op: "response", n: 99, chunk: "old device" },
          }));
        }
      });
    }
    legacy.send({ t: "call.accept", meeting: true, callId });
    legacy.send({ t: "call.present", action: "sync", callId, floorVersion });
    await waitFor(() => legacy.frames.some(f => f.id === id && f.event === "end"));
    assert.equal(presenter.app.meeting.localDemo(guestId), false);
    assert.equal((await demo(click)).status, 409);
    assert.equal(legacy.frames.some(f => f.event === "snapshot" && f.id === id), false);
    assert.deepEqual(legacy.packets, []);
    assert.deepEqual(idle.packets, []);
    assert.deepEqual(elsewhere.packets, []);
    assert.deepEqual(idle.frames, []);
    assert.deepEqual(elsewhere.frames, []);
    home.app.calls.end(callId);
  });
}

test("remote demo controls follow the bound owner, with pause on disconnect and no replay after return", async (t) => {
  await holdSlot(20 * 60_000);
  const key = join(tempDir(), "peer.key");
  writeFileSync(key, randomBytes(32).toString("base64"), { mode: 0o600 });
  const [a, b] = await ports();
  const env = `One=http://127.0.0.1:${a},Two=http://127.0.0.1:${b}`;
  const target = await testBoard();
  const home = await side("One", a, env, key);
  const remote = await side("Two", b, env, key, target.port);
  let owner = await watch(home.url);
  const second = await watch(home.url);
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
    const epoch = await waitFor(() => owner.frames.find((f) => f.id === id && f.demo?.jpeg)?.demo?.epoch);
    const save = { ...controls, action: "demo", input: { epoch, op: "click", x: 545, y: 225 } };
    const activity = t.mock.method(home.app.calls as CallManager, "presentationActivity");
    second.send(save);
    owner.send({ ...save, id: "another" });
    owner.send({ ...save, floorVersion: floorVersion - 1 });
    await demo({ op: "fill", target: "Name", value: "Only Two", presentationId: id });
    owner.send({ ...save, input: { epoch, op: "click", x: 290, y: 225 } });
    const field = await waitFor(() => owner.frames.at(-1)?.demo?.field);
    await waitFor(() => activity.mock.callCount() > 0);
    assert.deepEqual(activity.mock.calls.map(call => call.arguments), [[callId, floorVersion]]);
    await demo({ op: "click", target: "Save", presentationId: id }, 409);
    owner.socket.terminate();
    await waitFor(() => !home.app.hub.callSockets.get(callId));
    owner = await watch(home.url);
    owner.send({ t: "call.accept", meeting: true, callId });
    owner.send({ ...controls, action: "sync" });
    await waitFor(() => owner.frames.some((f) => f.id === id && f.event === "snapshot" && f.demo?.paused));
    await demo({ op: "click", target: "Save", presentationId: id }, 409);
    owner.send({ ...controls, action: "pause" });
    owner.send({ ...controls, action: "sync" });
    await waitFor(() => owner.frames.filter(f => f.event === "snapshot" && f.demo?.paused).length >= 2);
    assert.equal(activity.mock.callCount(), 1);
    owner.send({ ...controls, action: "resume", interactive: true });
    const resumed = await waitFor(() => owner.frames.find((f) => f.id === id && f.demo && !f.demo.paused)?.demo);
    assert.ok(resumed.caller && resumed.epoch !== epoch && !resumed.field);
    owner.send(save);
    owner.send({ ...save, input: { epoch: resumed.epoch, op: "fill", field, value: "stale edit" } });
    owner.send({ ...save, input: { epoch: resumed.epoch, op: "release" } });
    await waitFor(() => owner.frames.at(-1)?.demo?.caller === false);
    await demo({ op: "click", target: "Save", presentationId: id });
    await waitFor(() => owner.frames.some((f) => f.id === id && f.demo?.action === "Click" && f.demo.cursor));
    await waitFor(() => target.state().saved === "Only Two");
    assert.equal(target.state().clicks, 1);
    const turn = owner.frames.at(-1)!.demo!.epoch;
    owner.send({ ...save, input: { epoch: turn, op: "click", x: 290, y: 225 } });
    const next = await waitFor(() => owner.frames.at(-1)?.demo?.field);
    const focused = owner.frames.at(-1)!.demo!;
    assert.ok("fieldRules" in focused);
    assert.deepEqual(focused.fieldRules, { maxLength: 256, numeric: false });
    owner.send({ ...save, input: { epoch: turn, op: "fill", field: next, value: "Local caller" } });
    owner.send({ ...save, input: { ...save.input, epoch: turn } });
    await waitFor(() => target.state().saved === "Local caller");
    assert.equal(target.state().clicks, 2);
    assert.equal(second.frames.length, 0);
    second.send({ t: "call.accept", meeting: true, callId });
    second.send({ ...controls, action: "sync" });
    await waitFor(() => second.frames.some(f => f.event === "snapshot" && f.demo?.paused));
    second.send({ ...controls, action: "resume" });
    await waitFor(() => second.frames.at(-1)?.demo?.caller === false);
    await demo({ op: "fill", target: "Name", value: "Legacy resume", presentationId: id });
    second.send({ ...controls, action: "stop" });
    await waitFor(() => second.frames.some((f) => f.id === id && f.event === "end"));
    second.send({ ...controls, action: "sync" });
    await waitFor(() => second.frames.some((f) => !f.id && !f.agentId && f.event === "end"));
    await home.app.meeting.switch(callId, { agentId: "alpha" });
    await waitFor(() => !remote.app.calls.activeCall("alpha"));
    await demo({ op: "click", target: "Save", presentationId: id }, 409);
    assert.equal(target.state().clicks, 2);
    assert.equal(idle.frames.length, 0);
    home.app.calls.end(callId);
  } finally {
    owner.socket.close();
    second.socket.close();
    idle.socket.close();
    await home.app.cleanup();
    await remote.app.cleanup();
    target.close();
  }
});

test("demo inputs are bounded and strictly typed and legacy frames remain viewable", () => {
  const click = { epoch: 1, op: "click", x: 959, y: 599 };
  const fill = { epoch: 1, op: "fill", field: 1, value: "" };
  const scroll = { ...click, op: "scroll", dy: -1200 };
  for (const valid of [click, fill, scroll, { epoch: 1, op: "back" }]) assert.ok(validDemoInput(valid));
  for (const bad of [null, {}, { ...click, x: -1 }, { ...click, y: 600 }, { ...click, x: 1.5 },
    { ...click, epoch: 0 }, { ...click, url: "file:///" }, { ...fill, value: "x".repeat(257) },
    { ...fill, field: 0 }, { ...fill, target: "Secret" }, { ...scroll, dy: 1201 }, { ...scroll, dy: 0 },
    { epoch: 1, op: "evaluate" }, { epoch: 1, op: "take", value: "unsolicited" }]) assert.ok(!validDemoInput(bad));
  const frame = { t: "call.presentation", id: "one", rev: 1, kind: "demo", title: "", event: "start" };
  const legacy = { paused: false, action: "Live", jpeg: "/9j/" };
  const current = { ...legacy, caller: true, epoch: 1, field: 2 };
  const fieldRules = { maxLength: 3, numeric: false };
  assert.ok(validPresentation({ ...frame, demo: legacy }));
  assert.ok(validPresentation({ ...frame, demo: current }));
  assert.ok(validPresentation({ ...frame, demo: { ...current, fieldRules } }));
  assert.ok(!validPresentation({ ...frame, demo: { ...current, field: undefined, fieldRules } }));
  for (const bad of [null, {}, { ...fieldRules, value: "private" }, { ...fieldRules, numeric: 1 },
    ...[-1, 0.5, 257].map(maxLength => ({ ...fieldRules, maxLength }))]) {
    assert.ok(!validPresentation({ ...frame, demo: { ...current, fieldRules: bad } }));
  }
  assert.ok(!validPresentation({ ...frame, demo: { ...current, caller: false } }));
  assert.ok(!validPresentation({ ...frame, demo: { ...current, paused: true } }));
  assert.ok(!validPresentation({ ...frame, demo: { ...current, value: "private" } }));
});

test("a signed legacy home receives only the demo properties it can validate", async () => {
  const peer = new PeerKey(randomBytes(32));
  const server = httpServer();
  const legacy = { paused: false, action: "Live", jpeg: "/9j/" };
  const interactive = { ...legacy, caller: true, epoch: 5, field: 1 };
  const current = { ...interactive, fieldRules: { maxLength: 3, numeric: false } };
  const wire = new FloorWire({
    own: "Two", peer, simulated: false, servers: [{ name: "One", url: "http://127.0.0.1" }],
    open: (agentId, send) => ({
      seat: { agentId, name: "Alpha", state: "here", environment: null, task: null, look: null, leftAt: null },
      async request(version) {
        send(version, { type: "presentation", frame: { event: "start", demo: current } });
      },
      close() {},
    }),
  });
  server.on("upgrade", (req, socket, head) => wire.upgrade(req, socket, head));
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  try {
    for (const [options, expected] of [["", legacy], ["&demo=1", interactive], ["&demo=1&demoFields=1", current]] as const) {
      const value = "id=One&id=alpha" + options;
      const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`, {
        headers: { "x-crew-floor": value, [PEER_HEADER]: peer.sign("GET", "/ws", "Two", value) },
      });
      try {
        await once(socket, "message");
        socket.send(JSON.stringify({ n: 1, version: 3, input: { type: "reserve" } }));
        const [frame] = await once(socket, "message");
        assert.deepEqual(JSON.parse(frame.toString()).output.frame.demo, expected);
      } finally {
        socket.terminate();
      }
    }
  } finally {
    wire.close();
    server.close();
  }
});

test("refused demo edits stay correctable only on the same safe, focused field", async () => {
  await holdSlot(20 * 60_000);
  const writes: string[] = [];
  let relax: (() => void) | undefined;
  let replace: (() => void) | undefined;
  const server = httpServer(async (req, res) => {
    if (req.url === "/relax") {
      relax = () => res.end();
      return;
    }
    if (req.url === "/replace") {
      replace = () => res.end();
      return;
    }
    if (req.method === "POST") {
      let text = "";
      for await (const chunk of req) text += chunk;
      writes.push(text);
      return res.end();
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><style>input{display:block;width:200px;height:50px}</style>
      <input maxlength="3" aria-label="Initials">
      <input type="number" aria-label="Count">
      <input maxlength="3" aria-label="Removed"><h1>Original</h1>
      <script>
        document.oninput = e => fetch('/', {method:'POST', body:e.target.value});
        const old = document.querySelectorAll('input')[2];
        old.onfocus = async () => {
          await fetch('/relax');
          old.maxLength = 6;
          await fetch('/replace');
          Object.defineProperty(document.querySelector('h1'), 'innerText', { get() { throw new Error('View unavailable'); } });
          const next = old.cloneNode();
          old.replaceWith(next);
          next.focus();
        };
      </script>`);
  });
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  const live = new LiveDemo("http://127.0.0.1:" + (server.address() as AddressInfo).port, () => {}, () => {});
  const allowed = () => true;
  const select = async (y: number) => {
    const previous = live.state.field;
    assert.ok(live.input({ epoch: live.state.epoch, op: "click", x: 50, y }, allowed));
    return waitFor(() => live.state.field !== previous && live.state.field);
  };
  const fill = (field: number, value: string) => live.input({ epoch: live.state.epoch, op: "fill", field, value }, allowed);
  try {
    await live.open();
    const first = await select(30);
    assert.deepEqual(live.state.fieldRules, { maxLength: 3, numeric: false });
    assert.ok(fill(first, "abcd"));
    await waitFor(() => live.state.action === "Use at most 3 characters");
    assert.equal(live.state.field, first);
    assert.doesNotMatch(JSON.stringify(live.state.fieldRules), /abcd/);
    assert.ok(fill(first, "A🐦"));
    await waitFor(() => !live.state.field && writes.length > 0);
    assert.equal(live.state.fieldRules, undefined);
    assert.deepEqual(writes, ["A🐦"]);
    const second = await select(90);
    assert.deepEqual(live.state.fieldRules, { maxLength: 256, numeric: true });
    assert.ok(!fill(first, "old"));
    assert.ok(fill(second, "+12"));
    await waitFor(() => live.state.action === "Enter a valid number");
    assert.equal(live.state.field, second);
    assert.ok(fill(second, "12"));
    await waitFor(() => !live.state.field && writes.length > 1);
    assert.deepEqual(writes, ["A🐦", "12"]);
    const third = await select(140);
    assert.ok(fill(third, "abcd"));
    await waitFor(() => live.state.action === "Use at most 3 characters");
    (await waitFor(() => relax))();
    await waitFor(() => live.state.fieldRules?.maxLength === 6);
    assert.equal(live.state.field, third);
    assert.ok(fill(third, "abcdefg"));
    await waitFor(() => live.state.action === "Use at most 6 characters");
    (await waitFor(() => replace))();
    await waitFor(() => live.state.action === "Tap the field again");
    assert.ok(!fill(third, "stale"));
    assert.equal(live.state.field, undefined);
    assert.equal(live.state.fieldRules, undefined);
    assert.deepEqual(writes, ["A🐦", "12"]);
    const fourth = await select(30);
    live.pause(true, true);
    live.pause(false, true);
    assert.ok(!fill(fourth, "stale"));
    assert.equal(live.state.fieldRules, undefined);
  } finally {
    await live.close();
    server.close();
    server.closeAllConnections();
  }
});

test("pending bird clicks and fills cannot follow their labels into another project", async () => {
  await holdSlot(20 * 60_000);
  let advance: (() => void) | undefined;
  const writes: string[] = [];
  const server = httpServer((req, res) => {
    if (req.url === "/advance") {
      advance = () => { advance = undefined; res.end(); };
      return;
    }
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/b" });
      return res.end();
    }
    if (req.method === "POST") {
      writes.push(req.url!);
      return res.end();
    }
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    if (req.url === "/") {
      return res.end(`<h1>Project A</h1><script>fetch('/advance').then(() => location.replace('/redirect'))</script>`);
    }
    res.end(`<h1>Project B</h1><a href="/">Return</a>
      <button onclick="recordChange('click')">Save</button>
      <input aria-label="Name" oninput="recordChange('fill')">
      <script>function recordChange(kind) {
        document.querySelector('h1').textContent = 'Changed';
        history.pushState(null, '', '/changed/' + kind);
        fetch('/' + kind, {method:'POST', body:kind});
      }</script>`);
  });
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  const live = new LiveDemo("http://127.0.0.1:" + (server.address() as AddressInfo).port, () => {}, () => {});
  let cues = 0;
  const act = (body: Record<string, unknown>) => live.act(body, () => true, () => { cues++; });
  try {
    await live.open();
    for (const body of [{ op: "click", target: "Save" }, { op: "fill", target: "Name", value: "Sample" }]) {
      const move = await waitFor(() => advance);
      const before = cues;
      const epoch = live.state.epoch;
      const pending = assert.rejects(act(body), { status: 409, message: /page changed/i });
      move();
      await pending;
      await waitFor(() => live.state.epoch > epoch);
      assert.match(await act({ op: "inspect" }), /Project B/);
      assert.equal(cues, before);
      assert.deepEqual(writes, []);
      if (body.op === "click") await act({ op: "click", target: "Return" });
    }
    await act({ op: "fill", target: "Name", value: "Sample" });
    await waitFor(() => writes.length === 1);
    await act({ op: "click", target: "Save" });
    await waitFor(() => writes.length === 2);
    assert.deepEqual(writes, ["/fill", "/click"]);
  } finally {
    advance?.();
    await live.close();
    server.close();
    server.closeAllConnections();
  }
});

test("a caller interrupts a pending bird target and can hand back without replaying it", async () => {
  await holdSlot(20 * 60_000);
  const target = await testBoard();
  const live = new LiveDemo("http://127.0.0.1:" + target.port, () => {}, () => {});
  const allowed = () => true;
  const act = (body: object) => live.act({ ...body }, allowed, () => {});
  try {
    await live.open();
    for (const name of ["Code", "API key", "Verification", "Billing", "External name"]) {
      await assert.rejects(act({ op: "fill", target: name, value: "123" }), /unobstructed/);
    }
    await assert.rejects(act({ op: "fill", target: "Quantity", value: "+12" }), /unobstructed/);
    await assert.rejects(act({ op: "fill", target: "Quantity", value: "e" }), /unobstructed/);
    assert.doesNotMatch(await act({ op: "inspect" }), /Quantity changed/);
    await act({ op: "fill", target: "Quantity", value: "12" });
    const first = live.state.epoch;
    await act({ op: "click", target: "Details" });
    await waitFor(() => live.state.epoch > first && live.context().includes("Project details"));
    const pending = assert.rejects(act({ op: "click", target: "Late save" }), /interrupted/);
    const epoch = live.state.epoch;
    assert.ok(live.input({ epoch, op: "click", x: 80, y: 108 }, allowed));
    assert.ok(live.input({ epoch, op: "release" }, allowed));
    await Promise.all([pending, waitFor(() => !live.state.caller)]);
    assert.match(await act({ op: "inspect" }), /Late save/);
    assert.ok(!live.input({ epoch, op: "click", x: 20, y: 15 }, allowed));
    assert.equal(target.state().clicks, 0);
    const turn = live.state.epoch;
    assert.ok(live.input({ epoch: turn, op: "back" }, allowed));
    assert.ok(live.input({ epoch: turn, op: "click", x: 545, y: 225 }, allowed));
    assert.ok(live.input({ epoch: turn, op: "release" }, allowed));
    await waitFor(() => !live.state.caller && live.context().includes("Save"));
    assert.ok(!live.input({ epoch: turn, op: "click", x: 545, y: 225 }, allowed));
    assert.equal(target.state().clicks, 0);
    await act({ op: "fill", target: "Name", value: "!  #" });
    await act({ op: "click", target: "Save" });
    await waitFor(() => target.state().saved === "!  #");
    await waitFor(() => live.context().includes("Write complete 1"));
    const readback = await act({ op: "inspect" });
    assert.match(readback, /Save/);
    assert.doesNotMatch(readback, /!\s*#/);
    await act({ op: "click", target: "Submit form" });
    await waitFor(() => live.context().includes("Project details"));
    await act({ op: "click", target: "Reveal" });
    await act({ op: "click", target: "Late save" });
    await waitFor(() => target.state().clicks === 2);
    assert.equal(target.state().blocked, 0);
  } finally {
    await live.close();
    target.close();
  }
});
