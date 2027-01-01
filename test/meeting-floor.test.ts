import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer, type AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { CallManager, type CallView } from "../server/voice/call.ts";
import { voiceRoute } from "../server/voice/floor.ts";
import type { RoomSeat } from "../server/voice/room.ts";
import { boot, fakeVoice, makeApp, sentTo, tempDir, waitFor } from "./helpers.ts";

async function freePort() {
  const net = createServer();
  await new Promise<void>((ok) => net.listen(0, "127.0.0.1", ok));
  const port = (net.address() as AddressInfo).port;
  await new Promise<void>((ok) => net.close(() => ok()));
  return port;
}

async function pair(t: TestContext, delay?: () => Promise<void>, project: boolean | "Beta" | "Call Center" = false, front = "alpha", thirdServer = false) {
  const a = await freePort(), b = await freePort();
  const c = thirdServer ? await freePort() : 0;
  const peerFile = join(tempDir(), "peer.key");
  writeFileSync(peerFile, randomBytes(32).toString("base64"), { mode: 0o600 });
  const env = "Studio1=http://127.0.0.1:" + a + ",Helios=http://127.0.0.1:" + b;
  const stt: Partial<Pick<typeof fakeVoice, "liveTranscription" | "transcribe">> = {};
  const side = async (server: string, port: number) => {
    const servers = env + (c && server !== "Helios" ? ",Lab=http://127.0.0.1:" + c : "");
    const root = typeof project === "string" ? project : "Orbit";
    const contact = project === "Beta" ? "alpha" : "beta";
    const app = makeApp({
      env: { CREW_PEER_KEY_FILE: peerFile, CREW_PORT: String(port), CREW_ENVIRONMENTS: servers, CREW_ENVIRONMENT: server, CREW_FRONT_AGENT: server === "Helios" ? front : "alpha", CREW_PROJECT_ORCHESTRATORS: project && server === "Helios" ? root + "=" + contact : "" },
      ...(project && server === "Helios" ? { agents: (items: Record<string, unknown>[]) => items.map((item) => ({ ...item, projectRoot: join(String(item.projectRoot), "..", root) })) } : {}),
      overrides: { calls: (deps) => new CallManager({ ...deps, voice: {
        ...fakeVoice,
        liveTranscription: () => stt.liveTranscription?.() ?? null,
        async transcribe(audio, mime) {
          if (/\blate\b/.test(audio.toString())) await delay?.();
          return (stt.transcribe ?? fakeVoice.transcribe)(audio, mime);
        },
        async speak(text) {
          if (text.startsWith("Delayed audio")) await delay?.();
          return Buffer.from(server + "/" + text);
        },
      } }) },
    });
    t.after(() => app.cleanup());
    await app.listen();
    const threads = await boot(app);
    return { port, app, calls: app.calls as CallManager, threads, messages: (id: "alpha" | "beta") => sentTo(app, threads[id]).join("\n") };
  };
  const third = c ? await side("Lab", c) : undefined;
  const away = await side("Helios", b), home = await side("Studio1", a);
  const socket = new WebSocket("ws://127.0.0.1:" + a + "/ws");
  t.after(() => socket.terminate());
  const frames: any[] = [];
  const sound: string[] = [];
  socket.on("message", (chunk, binary) => {
    if (binary) sound.push(chunk.toString());
    else frames.push(JSON.parse(chunk.toString()));
  });
  await waitFor(() => frames.some((x) => x.t === "snapshot"));
  const send = (frame: object) => socket.send(JSON.stringify(frame));
  send({ t: "call.start", agentId: "alpha", meeting: true, clientId: "start" });
  const first = await waitFor(() => frames.find((x) => x.t === "call" && x.call.floor)?.call as CallView);
  const id = first.id;
  const view = () => home.calls.get(id)!;
  const floor = () => view().floor!;
  let n = 0;
  const speak = (text: string, stream = "u" + ++n, version = floor().floorVersion) => {
    send({ t: "call.utterance", callId: id, stream, floorVersion: version });
    socket.send(Buffer.from("FAKE:" + text));
  };
  const press = async (to: object) => {
    const clientId = "s" + ++n;
    send({ t: "call.switch", callId: id, to, clientId });
    return waitFor(() => frames.find((x) => x.t === "ack" && x.clientId === clientId));
  };
  return { stt, socket, home, away, third, frames, sound, id, first, floor, view, speak, press, send };
}

test("explicit floor commands and direct questions only, no mention routing", () => {
  const servers = [{ name: "Helios", url: "http://127.0.0.1" }];
  for (const text of ["Now I want to listen to the Helios agent", "now let me hear Helios", "Теперь я хочу послушать агента Хелиос.", "Позови Хелиоса.", "Позови Гелиос."]) {
    assert.deepEqual(voiceRoute(text, [], [], servers, null), { to: { environment: "Helios" }, question: "" });
  }
  assert.equal(voiceRoute("I told Helios that we are late.", [], [], servers, null), null);
  for (const text of ["Go ahead, Helios", "Helios, go ahead"]) assert.deepEqual(voiceRoute(text, [], [], servers, null), { to: { environment: "Helios" }, question: "" });
  assert.deepEqual(voiceRoute("Helios, fix it", [], [], servers, null), { to: { environment: "Helios" }, question: "fix it" });
  const place = { name: "Studio1", url: "http://127.0.0.1" };
  assert.deepEqual(voiceRoute("Позови Бета на Студио один", [], [{ name: "Beta", agentId: "beta", environment: place }], [place], null), { to: { environment: place.name, agentId: "beta" }, question: "" });
  const ambiguous = voiceRoute("Call on bird Фокс", [], [{ name: "Fox", agentId: "fox", environment: null }, { name: "Фокс", agentId: "foks", environment: place }], [place], null);
  assert.ok(ambiguous && "error" in ambiguous);
});

test("a server qualifier cannot be absorbed into a similar local name", () => {
  const env = { name: "Helios", url: "http://127.0.0.1" };
  const locals = ["helios-beta", "beta-on-helios"].map((agentId) => ({ agentId, name: agentId, environment: null }));
  const remote = { agentId: "beta", name: "Beta", environment: env };
  for (const text of ["Connect me to bird Helios/Beta", "Connect me to bird Beta on Helios"]) {
    assert.equal(voiceRoute(text, [], locals, [env], "Studio1"), null);
    assert.deepEqual(voiceRoute(text, [], [...locals, remote], [env], "Studio1"),
      { to: { environment: "Helios", agentId: "beta" }, question: "" });
  }
});

test("slash-qualified bird ids take precedence over a project with the same name", () => {
  const env = { name: "Helios", url: "http://127.0.0.1" };
  const scope = { kind: "project" as const, name: "Beta", environment: env.name, agentId: "gamma", agentName: "Gamma" };
  const bird = { agentId: "beta", name: "Beta", environment: env };
  const who = (text: string) => voiceRoute("Connect me to " + text + ", check private details.", [], [bird], [env], "Studio1", [scope]);
  assert.deepEqual(who("Helios/Beta"), { to: { environment: "Helios", agentId: "beta" }, question: "check private details." });
  assert.deepEqual(who("project Beta on Helios"), { to: { environment: "Helios", agentId: "gamma" }, question: "check private details." });
});

test("a name on its own, or in a sentence about that bird, leaves the call where it is; a request or an address moves it", () => {
  const servers = [{ name: "Helios", url: "http://127.0.0.1" }];
  const scope = { kind: "project" as const, name: "Orbit", environment: "Helios", agentId: "beta", agentName: "Beta" };
  const route = (text: string) => voiceRoute(text, [], [], servers, null, [scope]);
  for (const text of ["Helios.", "Orbit", "Project Orbit.", "We should check Orbit."]) assert.equal(route(text), null, text);
  assert.deepEqual(route("Switch to Helios."), { to: { environment: "Helios" }, question: "" });
  assert.deepEqual(route("Switch to project Orbit."), { to: { environment: "Helios", agentId: "beta" }, question: "" });
  const igor = { name: "Игорь", agentId: "igor", environment: null };
  const birds = [igor, { name: "Марсель", agentId: "marcel", environment: null }, { name: "Вячеслав", agentId: "slava", environment: null }, { name: "Арсений", agentId: "arsen", environment: null }, { name: "NOTES", agentId: "notes", environment: null }];
  const said = (text: string, seats: RoomSeat[] = []) => voiceRoute(text, seats, birds, [], null);
  for (const text of ["Соедини меня с птицей Игорем.", "Подключи меня к птице Игорю.", "Connect me to bird Igor."]) {
    assert.deepEqual(said(text), { to: { agentId: "igor" }, question: "" }, text);
  }
  for (const text of [
    "Игорь сказал, что всё готово.", "Марсель опять тупит.", "Вячеслав там переезжает.", "Игорь.", "Игорь, он вчера всё сломал.", "Арсений, кстати, тоже так думает.",
    "Давай сделаем так.", "Давай Игоря подключим потом.", "Давай, Игорь уже закончил.", "Переведи на английский этот текст.", "Подключи базу к серверу.", "Позови меня, когда закончишь.",
    "Переключи на тёмную тему.", "Дай слово в конце всем.", "Передай Игорю, что всё готово.", "Говори.", "Давай.", "Слушаю.", "Call me back later.", "Share with me the numbers.",
  ]) assert.equal(said(text), null, text);
  for (const [text, agentId, question] of [
    ["Переключи меня на Игоря.", "igor", ""], ["Давай переключи на Марселя.", "marcel", ""], ["Хочу поговорить с Арсением.", "arsen", ""], ["Соедини с Вячеславом.", "slava", ""],
    ["Игорь, проверь сборку.", "igor", "проверь сборку."], ["Вячеслав, как дела?", "slava", "как дела?"], ["NOTES, что ты сейчас делаешь?", "notes", "что ты сейчас делаешь?"], ["Игорь, говори.", "igor", ""],
  ] as const) assert.deepEqual(said(text), { to: { agentId }, question }, text);
  const raised: RoomSeat = { ...igor, look: null, task: null, state: "left", leftAt: null, handRaised: true, handOrder: 1 };
  for (const text of ["Давай, Игорь.", "Говори.", "Go ahead."]) assert.deepEqual(said(text, [raised]), { to: { agentId: "igor" }, question: "" }, text);
  assert.equal(said("Давай.", [raised]), null);
});

test("calling a named bird with or without a raised hand leaves the other hands in order", async (t) => {
  const { home, away, floor, speak } = await pair(t);
  const room = home.app.meeting;
  await room.invite("alpha", { target: "Helios/alpha" });
  await room.invite("alpha", { target: "Helios/beta" });
  await room.invite("alpha", { target: "beta" });
  assert.ok(away.app.meeting.ready("alpha"));
  assert.ok(away.app.meeting.ready("beta"));
  const hands = () => floor().participants.filter((p) => p.handRaised).sort((a, b) => a.handOrder! - b.handOrder!).map((p) => p.agentId);
  await waitFor(() => hands().length === 2);
  const before = hands();
  speak("Call on bird Beta on Studio1, only local 808.");
  await waitFor(() => home.messages("beta").includes("only local 808"));
  assert.deepEqual(hands(), before);
  const second = before[1]! as "alpha" | "beta";
  speak("Call bird " + second + " on Helios.");
  await waitFor(() => away.messages(second).includes("completed report"));
  assert.deepEqual(hands(), before.slice(0, 1));
  assert.doesNotMatch(away.messages(second), /only local 808/);
  speak("go ahead");
  await waitFor(() => hands().length === 0);
  assert.equal(floor().activeSpeaker.agentId, before[0]);
});

test("noise resumes a guest's interrupted reply once, without the host repeating it on return", async (t) => {
  const { home, away, press, id, sound, view } = await pair(t);
  await press({ environment: "Helios", agentId: "beta" });
  await waitFor(() => away.messages("beta").includes("have the floor"));
  await home.calls.utterance(id, Buffer.from("FAKE:the guest question 999."), "audio/wav", "question");
  await waitFor(() => away.messages("beta").includes("question 999"));
  const guest = away.calls.activeCall("beta")!;
  await away.calls.agentReply(guest.id, "This answer about 1972 is still being spoken.");
  await away.calls.settled(guest.id);
  const spoken = () => sound.filter((chunk) => chunk.includes("1972"));
  await waitFor(() => spoken().length === 1);
  home.calls.bargeIn(id, "bargein", "noise");
  await home.calls.utterance(id, Buffer.from("FAKE:Να στε καλά."), "audio/wav", "noise", { level: null, usual: null, background: 1, voices: 0, voiced: false });
  await waitFor(() => spoken().length === 2 && view().transcript.some((line) => line.text.endsWith("being spoken.")));
  assert.ok(spoken().every((chunk) => chunk.startsWith("Helios/")));
  assert.equal(view().transcript.filter((line) => line.text.includes("1972")).length, 1);
  assert.doesNotMatch(away.messages("beta"), /Να στε/);
  await press({ agentId: "alpha" });
  home.calls.hearing(id, "quiet");
  home.calls.quietInput(id, "quiet");
  await home.calls.settled(id);
  assert.equal(spoken().length, 2);
  assert.doesNotMatch(home.messages("alpha"), /question 999|1972/);
});

test("voice only across two servers, same ids, owner-only transcript, one recipient on return and no navigation", async (t) => {
  const { home, away, id, first, floor, view, speak, frames, sound, send } = await pair(t);
  speak("private bug A867.");
  await waitFor(() => home.messages("alpha").includes("A867"));
  speak("Now I want to listen to the Helios agent.");
  await waitFor(() => floor().activeSpeaker.environment?.name === "Helios");
  await waitFor(() => away.messages("alpha").includes("have the floor"));
  assert.equal(first.firstAt, view().firstAt);
  assert.equal(view().id, id);
  assert.equal(floor().participants.length, 2);
  assert.doesNotMatch(away.messages("alpha"), /A867|I want to listen/);
  assert.doesNotMatch(home.messages("alpha"), /I want to listen/);
  away.app.fake.reply(away.threads.alpha, "Helios own result 6731.");
  await away.app.supervisor.pollCalls();
  await waitFor(() => sound.some((chunk) => chunk.includes("6731")));
  await waitFor(() => view().transcript.some((line) => line.text.includes("6731") && line.speaker?.environment?.name === "Helios"));
  const audio = frames.find((f) => f.t === "call.audio" && f.floorVersion === 2);
  assert.equal(audio.speaker.environment.name, "Helios");
  speak("only on Helios 341.", "one");
  speak("only on Helios 341.", "one");
  await waitFor(() => away.messages("alpha").includes("341"));
  speak("now let me hear Studio1.");
  await waitFor(() => floor().floorVersion === 3);
  assert.equal(floor().activeSpeaker.environment, null);
  assert.equal(away.messages("alpha").split("only on Helios 341").length, 2);
  assert.doesNotMatch(home.messages("alpha"), /6731|only on Helios 341/);
  const saved = home.app.store.findCall(id)!;
  assert.doesNotMatch(JSON.stringify(saved.body), /6731|only on Helios 341/);
  assert.equal(saved.body.floor.floorVersion, 3);
  send({ t: "call.end", callId: id });
  await waitFor(() => view().status === "ended");
  await waitFor(() => !away.calls.activeCall("alpha"));
});

test("a spoken switch commits while the next phrase is already starting, even without punctuation", async (t) => {
  const { home, away, id, floor, sound, frames, view } = await pair(t);
  await waitFor(() => floor().scopes?.some((s) => s.name === "Helios"));
  const version = floor().floorVersion;
  const say = (text: string, stream: string) => home.calls.utterance(id, Buffer.from("FAKE:" + text), "audio/wav", stream, null, { version });
  home.calls.hearing(id, "command");
  const command = say("Connect me to bird Beta on Helios", "command");
  home.calls.hearing(id, "instruction");
  await command;
  assert.equal(floor().activeSpeaker.environment?.name, "Helios");
  assert.equal(floor().activeSpeaker.agentId, "beta");
  assert.equal(floor().utteranceId, "command");
  await waitFor(() => away.messages("beta").includes("have the floor"));
  const guest = away.calls.activeCall("beta")!;
  assert.ok(away.calls.hearingNow(guest.id));
  await say("Check private request 7629.", "instruction");
  await waitFor(() => away.messages("beta").includes("7629"));
  assert.equal(away.messages("beta").split("7629").length, 2);
  assert.doesNotMatch(away.messages("beta"), /Connect me/);
  for (const other of [home.messages("alpha"), home.messages("beta"), away.messages("alpha")]) assert.doesNotMatch(other, /7629|Connect me/);
  assert.equal(away.calls.hearingNow(guest.id), false);
  away.app.fake.reply(away.threads.beta, "Checking 7629 now.");
  await away.app.supervisor.pollCalls();
  await waitFor(() => sound.some((chunk) => chunk.includes("Checking 7629")));
  const audio = frames.find((f) => f.t === "call.audio" && f.kind === "reply");
  assert.equal(audio.callId, id);
  assert.equal(audio.floorVersion, floor().floorVersion);
  assert.equal(audio.speaker.environment.name, "Helios");
  assert.equal(audio.speaker.agentId, "beta");
  await waitFor(() => view().transcript.some((line) => line.text.includes("Checking 7629")));
  assert.deepEqual(view().transcript.filter((line) => line.text.includes("7629")).map((line) =>
    [line.who, line.speaker?.environment?.name, line.speaker?.agentId, line.floorVersion]), [["andrei", "Helios", "beta", 2], ["agent", "Helios", "beta", 2]]);
});

test("a named voice switch waits for the initial roster when the requested bird has not loaded yet", async (t) => {
  const { home, away, id } = await pair(t);
  home.calls.end(id);
  const directory = home.app.directory;
  const original = directory.entry.bind(directory);
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  directory.entry = async (server) => { await gate; return original(server); };
  const call = home.calls.start("alpha");
  home.calls.clientBound(call.id);
  home.app.meeting.start(call.id);
  const move = home.calls.utterance(call.id, Buffer.from("FAKE:Connect me to bird Beta on Helios."), "audio/wav", "cold");
  await new Promise<void>((ok) => setImmediate(ok));
  assert.equal(home.calls.get(call.id)?.floor?.floorVersion, 1);
  release();
  await move;
  assert.equal(home.calls.get(call.id)?.floor?.activeSpeaker.environment?.name, "Helios");
  await waitFor(() => away.messages("beta").includes("have the floor"));
  assert.doesNotMatch(home.messages("alpha"), /Connect me/);
});

for (const invited of [false, true]) test(`a qualified ${invited ? "invited" : "new"} bird need not wait for unrelated directory results`, async (t) => {
  const { home, away, id } = await pair(t);
  home.calls.end(id);
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  t.after(release);
  home.app.directory.all = async () => { await gate; return []; };
  const call = home.calls.start("alpha");
  home.calls.clientBound(call.id);
  home.app.meeting.start(call.id);
  if (invited) await home.app.meeting.invite("alpha", { target: "Helios/beta" });
  const change = home.calls.utterance(call.id, Buffer.from("FAKE:Connect me to bird Beta on Helios."), "audio/wav", "known");
  try { await waitFor(() => away.messages("beta").includes("have the floor")); }
  finally { release(); }
  await change;
  assert.equal(home.calls.get(call.id)?.floor?.activeSpeaker.environment?.name, "Helios");
});

for (const back of [true, false]) test(`a second handoff ${back ? "back" : "to a third bird"} cannot redirect the phrase that followed a spoken switch`, async (t) => {
  const { home, away, id, floor, view } = await pair(t);
  const say = (text: string, stream: string) => home.calls.utterance(id, Buffer.from("FAKE:" + text), "audio/wav", stream, null, { version: 1 });
  const switching = say("Connect me to bird Beta on Studio1", "switch");
  if (back) home.calls.hearing(id, "overlap");
  await switching;
  if (!back) home.calls.hearing(id, "overlap");
  assert.equal(floor().activeSpeaker.agentId, "beta");
  await home.app.transfers.transfer("beta", { target: back ? "back" : "Helios/alpha" });
  assert.equal(floor().activeSpeaker.agentId, "alpha");
  assert.equal(floor().activeSpeaker.environment?.name, back ? undefined : "Helios");
  await say("For Beta alone 6017.", "overlap");
  const line = view().transcript.find((item) => item.text.includes("6017"));
  assert.equal(line?.speaker?.agentId, "beta");
  assert.equal(line?.floorVersion, 2);
  assert.doesNotMatch(home.messages("alpha") + away.messages("alpha"), /6017/);
  assert.doesNotMatch(JSON.stringify(home.app.store.findCall(id)?.body), /6017/);
});

for (const action of ["handback", "disconnect", "remote handback"]) test(`late hearing after a guest ${action} cannot disclose the guest's follow-up to the previous speaker`, async (t) => {
  const remote = action === "remote handback";
  const { home, away, third, id, floor, view, frames, socket, send, speak } = await pair(t, undefined, false, "alpha", remote);
  if (remote) {
    speak("Switch to Lab.");
    await waitFor(() => frames.some((f) => f.t === "call" && f.call.floor?.floorVersion === 2));
    assert.equal(floor().activeSpeaker.environment?.name, "Lab");
  }
  const captured = floor().floorVersion;
  const received = () => frames.filter((f) => f.t === "call" && f.call.floor).at(-1).call.floor.floorVersion;
  const errors = () => home.app.store.eventsOfKinds(["floor-error"], 10, { callId: id }).length;
  socket.pause();
  send({ t: "call.hearing", callId: id, stream: "command" });
  speak("Switch to bird Beta on Helios.", "command", captured);
  await waitFor(() => away.messages("beta").includes("have the floor"));
  const inbound = home.app.hub.callSocket(id)!;
  inbound.pause();
  send({ t: "call.hearing", callId: id, stream: "follow" });
  if (action === "disconnect") away.app.meeting.wire.close();
  else await away.app.transfers.transfer("beta", { target: "back" });
  await waitFor(() => floor().floorVersion === captured + 2);
  assert.equal(received(), captured);
  assert.equal(floor().activeSpeaker.environment?.name, remote ? "Lab" : undefined);
  const before = errors();
  inbound.resume();
  await waitFor(() => home.calls.hearingNow(id));
  socket.resume();
  await waitFor(() => received() === captured + 2);
  speak("Private for the visitor 555880.", "follow", captured);
  await waitFor(() => errors() > before || view().transcript.some((line) => line.text.includes("555880")));
  await home.calls.settled(id);
  assert.doesNotMatch(JSON.stringify(view().transcript) + JSON.stringify(home.app.store.findCall(id)?.body), /555880/);
  for (const server of [home, away, third]) if (server) assert.doesNotMatch(server.messages("alpha") + server.messages("beta"), /555880/);
  assert.equal(errors(), before + 1);
  assert.equal(home.calls.hearingNow(id), false);
});

test("a previous device's late host phrase cannot follow the new device's spoken switches", async (t) => {
  const { home, away, id, floor, speak, send, view } = await pair(t);
  const old = home.app.hub.callSocket(id)!;
  send({ t: "call.hearing", callId: id, stream: "old" });
  await waitFor(() => home.calls.hearingNow(id));
  old.pause();
  speak("For the original host only 8547.", "old", 1);
  const next = new WebSocket("ws://127.0.0.1:" + home.port + "/ws");
  t.after(() => next.terminate());
  await new Promise<void>((ok) => next.once("open", ok));
  next.send(JSON.stringify({ t: "call.accept", meeting: true, callId: id }));
  await waitFor(() => home.app.hub.callSocket(id) !== old);
  for (const [index, bird] of ["Beta", "Alpha"].entries()) {
    const stream = "command-" + index;
    next.send(JSON.stringify({ t: "call.hearing", callId: id, stream }));
    next.send(JSON.stringify({ t: "call.utterance", callId: id, stream, floorVersion: index + 1 }));
    next.send(Buffer.from("FAKE:Switch to bird " + bird + " on Helios."));
    await waitFor(() => floor().floorVersion === index + 2);
  }
  assert.equal(floor().activeSpeaker.environment?.name, "Helios");
  next.send(JSON.stringify({ t: "call.hearing", callId: id, stream: "new" }));
  await waitFor(() => home.calls.hearingNow(id));
  old.resume();
  const late = await waitFor(() => view().transcript.find((line) => line.text.includes("8547")));
  assert.equal(late.floorVersion, 1);
  assert.equal(late.speaker?.environment, null);
  await waitFor(() => home.messages("alpha").includes("8547"));
  assert.doesNotMatch(away.messages("alpha") + away.messages("beta"), /8547/);
  assert.equal(home.app.hub.callSocket(id) === old, false);
  assert.ok(home.calls.hearingNow(id), "late audio did not release the current microphone");
  next.send(JSON.stringify({ t: "call.utterance", callId: id, stream: "new", floorVersion: 3 }));
  next.send(Buffer.from("FAKE:For the new speaker 8548."));
  await waitFor(() => away.messages("alpha").includes("8548"));
  assert.doesNotMatch(home.messages("alpha"), /8548/);
});

for (const early of [false, true]) test(`a reconnect ${early ? "before" : "after"} switch confirmation cannot disclose a buffered follow-up after handback`, async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  let started = false;
  const { home, away, id, floor, speak, socket, view } = await pair(t, () => { started = true; return gate; });
  speak("Connect me to bird Beta on Helios, check late details.", "switch", 1);
  await waitFor(() => started);
  if (!early) {
    release();
    await waitFor(() => away.messages("beta").includes("have the floor"));
  }
  socket.terminate();
  await waitFor(() => home.app.hub.callSocket(id) === null);
  const reconnect = new WebSocket("ws://127.0.0.1:" + home.port + "/ws");
  t.after(() => reconnect.terminate());
  await new Promise<void>((ok) => reconnect.once("open", ok));
  if (early) {
    reconnect.send(JSON.stringify({ t: "call.accept", callId: id, meeting: true }));
    await waitFor(() => home.app.hub.callSocket(id) !== null);
    release();
    await waitFor(() => away.messages("beta").includes("have the floor"));
  }
  await away.app.transfers.transfer("beta", { target: "back" });
  assert.equal(floor().floorVersion, 3);
  reconnect.send(JSON.stringify({ t: "call.utterance", callId: id, stream: "offline", floorVersion: 1 }));
  reconnect.send(Buffer.from("FAKE:Private for the visitor 8592."));
  const errors = () => home.app.store.eventsOfKinds(["floor-error"], 10, { callId: id });
  await waitFor(() => errors().length || view().transcript.some((line) => line.text.includes("8592")));
  assert.doesNotMatch(JSON.stringify(view().transcript) + home.messages("alpha") + away.messages("beta"), /8592/);
  assert.equal(errors().length, 1);
});

test("typed input keeps its explicitly selected speaker when queued behind a voice switch", async (t) => {
  const { home, away, id, floor, view } = await pair(t);
  const moving = home.calls.utterance(id, Buffer.from("FAKE:Connect me to bird Beta on Helios."), "audio/wav", "switch");
  const typed = home.calls.typed(id, "Host-only typed words 6904.");
  await Promise.all([moving, typed]);
  assert.equal(floor().activeSpeaker.environment?.name, "Helios");
  const line = view().transcript.find((item) => item.text.includes("6904"));
  assert.equal(line?.speaker?.agentId, "alpha");
  assert.equal(line?.floorVersion, 1);
  assert.doesNotMatch(away.messages("beta"), /6904/);
});

for (const early of [true, false]) test(`consecutive spoken switches carry a stream announced ${early ? "before" : "after"} both commits to the final speaker`, async (t) => {
  const { home, away, id, floor, view } = await pair(t);
  const say = (text: string, stream: string) => home.calls.utterance(id, Buffer.from("FAKE:" + text), "audio/wav", stream, null, { version: 1 });
  const first = say("Connect me to bird Beta on Studio1.", "first");
  const second = say("Connect me to bird Alpha on Helios.", "second");
  if (early) home.calls.hearing(id, "instruction");
  await Promise.all([first, second]);
  if (!early) home.calls.hearing(id, "instruction");
  assert.equal(floor().floorVersion, 3);
  await say("Private instruction 8096.", "instruction");
  assert.equal(view().transcript.find((line) => line.text.includes("8096"))?.floorVersion, 3);
  assert.match(away.messages("alpha"), /8096/);
  assert.doesNotMatch(home.messages("alpha") + home.messages("beta"), /8096/);
});

for (const [scenario, punctuation, typed] of [
  ["overlapping speech", "", false],
  ["a punctuated pause", ".", false],
  ["a speech cut", "—", false],
  ["an intervening typed host note", ".", true],
] as const) test(`a split project request keeps its explicit destination across ${scenario}`, async (t) => {
  const { home, away, id } = await pair(t, undefined, "Beta");
  home.calls.end(id);
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  if (!punctuation) home.app.directory.all = async () => { await gate; return []; };
  const call = home.calls.start("alpha");
  home.calls.clientBound(call.id);
  home.app.meeting.start(call.id);
  const first = home.calls.utterance(call.id, Buffer.from("FAKE:Connect me to project" + punctuation), "audio/wav", "first");
  if (!punctuation) home.calls.hearing(call.id, "rest");
  await first;
  if (punctuation) home.calls.hearing(call.id, "rest");
  if (typed) await home.calls.typed(call.id, "A separate note for the host 4040.");
  const rest = home.calls.utterance(call.id, Buffer.from("FAKE:Beta on Helios, check private details 4039."), "audio/wav", "rest");
  try { await waitFor(() => home.calls.get(call.id)?.floor?.floorVersion === 2); }
  finally { release(); }
  await rest;
  assert.equal(home.calls.get(call.id)?.floor?.activeSpeaker.agentId, "alpha");
  await waitFor(() => away.messages("alpha").includes("4039"));
  assert.doesNotMatch(away.messages("beta") + home.messages("alpha"), /4039|Connect me to project/);
  if (typed) {
    assert.match(home.messages("alpha"), /4040/);
    assert.doesNotMatch(away.messages("alpha") + away.messages("beta"), /4040/);
  }
});

for (const [command, recipient] of [
  ["Switch to bird Beta on Helios", "beta"],
  ["Connect me to project Beta on Helios", "alpha"],
] as const) test(`an explicit restart supersedes an unfinished address: ${command}`, async (t) => {
  const { home, away, id, floor } = await pair(t, undefined, "Beta");
  await home.calls.utterance(id, Buffer.from("FAKE:Connect me to project—"), "audio/wav", "abandoned");
  await home.calls.utterance(id, Buffer.from("FAKE:" + command + ", check private details 6789."), "audio/wav", "restart");
  assert.equal(floor().activeSpeaker.environment?.name, "Helios");
  assert.equal(floor().activeSpeaker.agentId, recipient);
  await waitFor(() => away.messages(recipient).includes("6789"));
  assert.doesNotMatch(home.messages("alpha") + away.messages(recipient === "beta" ? "alpha" : "beta"), /6789/);
});

for (const typed of [false, true]) test(`a split project name beginning with a command verb stays intact ${typed ? "with" : "without"} a typed note`, async (t) => {
  const { home, away, id, floor, view } = await pair(t, undefined, "Call Center");
  await home.calls.utterance(id, Buffer.from("FAKE:Connect me to project—"), "audio/wav", "prefix");
  if (typed) await home.calls.typed(id, "For the host 6405.");
  await home.calls.utterance(id, Buffer.from("FAKE:Call Center, check private details 6406."), "audio/wav", "name");
  assert.equal(floor().activeSpeaker.environment?.name, "Helios");
  assert.equal(floor().activeSpeaker.agentId, "beta");
  await home.calls.utterance(id, Buffer.from("FAKE:Then handle 6407."), "audio/wav", "next");
  assert.match(away.messages("beta"), /6406[\s\S]*6407/);
  assert.doesNotMatch(away.messages("beta"), /6405/);
  assert.doesNotMatch(home.messages("alpha") + away.messages("alpha"), /6406|6407/);
  assert.deepEqual(view().transcript.filter((line) => /6406|6407/.test(line.text)).map((line) => line.floorVersion), [2, 2]);
});

test("a directed spoken question cannot absorb a private typed note during overlapping speech", async (t) => {
  const { home, away, id, view } = await pair(t);
  const say = (text: string, stream: string) => home.calls.utterance(id, Buffer.from("FAKE:" + text), "audio/wav", stream, null, { version: 1 });
  const command = say("Connect me to bird Beta on Helios, check the build.", "switch");
  const typed = home.calls.typed(id, "Typed for the host 3018.");
  home.calls.hearing(id, "instruction");
  await Promise.all([command, typed]);
  await say("Private follow-up 3019.", "instruction");
  assert.match(away.messages("beta"), /check the build/);
  assert.match(away.messages("beta"), /3019/);
  assert.doesNotMatch(away.messages("beta"), /3018/);
  assert.doesNotMatch(home.messages("alpha"), /3019|check the build/);
  assert.equal(view().transcript.find((line) => line.text.includes("3018"))?.floorVersion, 1);
});

test("a split spoken command resolves the joined name while discovery is still pending", async (t) => {
  const { home, away, id } = await pair(t);
  home.calls.end(id);
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  home.app.directory.all = async () => { await gate; return []; };
  const call = home.calls.start("alpha");
  home.calls.clientBound(call.id);
  home.app.meeting.start(call.id);
  const first = home.calls.utterance(call.id, Buffer.from("FAKE:Connect me to bird"), "audio/wav", "first");
  home.calls.hearing(call.id, "rest");
  await first;
  const rest = home.calls.utterance(call.id, Buffer.from("FAKE:Beta on Helios, private launch 8269 is tomorrow."), "audio/wav", "rest");
  try { await waitFor(() => away.messages("beta").includes("8269")); }
  finally { release(); }
  await rest;
  assert.equal(home.calls.get(call.id)?.floor?.activeSpeaker.environment?.name, "Helios");
  assert.doesNotMatch(home.messages("alpha"), /8269/);
});

test("a refused guest transfer keeps ordinary speech on the committed floor", async (t) => {
  const { home, away, id, floor, view, press } = await pair(t);
  await waitFor(() => floor().scopes?.some((s) => s.name === "Helios"));
  assert.equal((await press({ environment: "Helios", agentId: "beta" })).error, undefined);
  const before = floor().floorVersion;
  let release!: () => void;
  let checking = false;
  const gate = new Promise<void>((ok) => { release = ok; });
  home.app.directory.entry = async (server) => {
    checking = true;
    await gate;
    return { ...server, error: "offline" };
  };
  const refused = assert.rejects(away.app.transfers.transfer("beta", { target: "Helios" }), /unavailable/);
  await waitFor(() => checking);
  const input = home.calls.utterance(id, Buffer.from("FAKE:Still for the visitor 5181."), "audio/wav", "during");
  await new Promise<void>((ok) => setImmediate(ok));
  release();
  await Promise.all([refused, input]);
  assert.equal(floor().floorVersion, before);
  assert.equal(view().transcript.find((line) => line.text.includes("5181"))?.speaker?.environment?.name, "Helios");
  assert.equal(away.messages("beta").split("5181").length, 2);
  assert.doesNotMatch(home.messages("alpha"), /5181/);
});

test("returning by voice can speak before a cancelled synthesis finishes", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  t.after(release);
  let started = false;
  const { home, id, floor, sound, view, speak } = await pair(t, () => { started = true; return gate; });
  await home.calls.agentReply(id, "Delayed audio from before the move.");
  await waitFor(() => started);
  speak("Connect me to bird Beta on Helios.");
  await waitFor(() => floor().activeSpeaker.environment?.name === "Helios");
  speak("Switch back.");
  await waitFor(() => floor().floorVersion === 3 && home.messages("alpha").includes("have the floor"));
  home.app.fake.reply(home.threads.alpha, "Back with you 317.");
  await home.app.supervisor.pollCalls();
  await waitFor(() => sound.some((chunk) => chunk.includes("317")));
  release();
  await home.calls.settled(id);
  assert.ok(!sound.some((chunk) => chunk.includes("Delayed audio")));
  assert.equal(view().transcript.find((line) => line.text.includes("317"))?.floorVersion, 3);
});

test("same-server invitation does not send the old task, stale speech and retries cannot enter another conversation", async (t) => {
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => release = resolve);
  const { home, id, floor, speak, send, frames, press } = await pair(t, () => delayed);
  speak("private A token 101.");
  await waitFor(() => home.messages("alpha").includes("token 101"));
  speak("late private A token 102.");
  const ack = await press({ agentId: "beta" });
  assert.equal(ack.error, undefined);
  release();
  await waitFor(() => home.messages("beta").includes("have the floor"));
  speak("still for A 103.", "stale", 1);
  send({ t: "call.text", callId: id, agentId: "alpha", clientId: "stale-text", floorVersion: 1, text: "private token 104." });
  await waitFor(() => frames.find((f) => f.clientId === "stale-text" && f.error));
  speak("fix it.");
  await waitFor(() => home.messages("beta").includes("fix it."));
  assert.equal(floor().activeSpeaker.agentId, "beta");
  assert.doesNotMatch(home.messages("beta"), /token 10|still for A/);
  assert.doesNotMatch(home.messages("alpha"), /fix it/);
});

test("invitations, assignments and FIFO hands are silent, stable across servers, and consumed one at a time", async (t) => {
  const { home, away, floor, speak, sound, press } = await pair(t);
  const room = home.app.meeting;
  const assign = { target: "Helios/alpha", text: "review target 537", taskId: "audit-5" };
  const result = await fetch("http://127.0.0.1:" + home.port + "/api/cli/meeting", {
    method: "POST",
    headers: { authorization: "Bearer " + home.app.token, "content-type": "application/json", "x-crew-thread": home.threads.alpha },
    body: JSON.stringify(assign),
  });
  assert.equal(result.status, 200);
  await room.invite("alpha", assign);
  await room.invite("alpha", { target: "beta", text: "review target 538", taskId: "audit-6" });
  await waitFor(() => away.messages("alpha").includes("537") && home.messages("beta").includes("538"));
  assert.equal(away.messages("alpha").split("review target 537").length, 2);
  away.app.fake.reply(away.threads.alpha, "Private result 9124");
  await away.app.supervisor.poll();
  await waitFor(() => floor().participants.some((p) => p.handOrder === 1));
  home.app.fake.reply(home.threads.beta, "Private result 9125");
  await home.app.supervisor.poll();
  await waitFor(() => floor().participants.some((p) => p.handOrder === 2));
  assert.equal(floor().floorVersion, 1);
  assert.doesNotMatch(home.messages("alpha"), /review target|Private result/);
  assert.ok(!sound.some((s) => s.includes("Private result")));
  assert.doesNotMatch(JSON.stringify(away.app.store.recentMessages("alpha", 8)), /Private result 9124/);
  speak("go ahead");
  await waitFor(() => floor().floorVersion === 2);
  assert.equal(floor().activeSpeaker.environment?.name, "Helios");
  assert.deepEqual(floor().participants.filter((p) => p.handRaised).map((p) => p.agentId), ["beta"]);
  assert.equal((await press({ agentId: "beta" })).error, undefined);
  assert.equal(floor().participants.filter((p) => p.handRaised).length, 0);
});

test("a refused private question stays out of the host and guest chats and is reported to the caller", async (t) => {
  const { home, away, id, view, floor, sound, press } = await pair(t);
  away.calls.start("beta");
  const ask = async (text: string, stream: string) => {
    home.calls.hearing(id, stream);
    await home.calls.utterance(id, Buffer.from("FAKE:" + text), "audio/wav", stream);
    await home.calls.settled(id);
    assert.doesNotMatch(JSON.stringify(view().transcript) + JSON.stringify(home.app.store.findCall(id)?.body), /55770/);
    for (const server of [home, away]) assert.doesNotMatch(server.messages("alpha") + server.messages("beta"), /55770/);
  };
  await ask("Switch to bird Beta on Helios, check private detail 557701.", "busy");
  assert.equal(floor().floorVersion, 1);
  await waitFor(() => sound.some((chunk) => /повтори/i.test(chunk)));
  assert.equal((await press({ environment: "Helios", agentId: "alpha" })).error, undefined);
  const guestVersion = floor().floorVersion;
  await ask("Beta on Helios, check private detail 557702.", "from-guest");
  await ask("Switch to bird Beta, check private detail 557703.", "ambiguous");
  await ask("Switch to bird Unknown on Helios, check private detail 557704.", "missing");
  assert.equal(home.app.store.eventsOfKinds(["floor-error"], 10, { callId: id }).length, 4);
  assert.equal(floor().floorVersion, guestVersion);
  await waitFor(() => !away.calls.hearingNow(away.calls.activeCall("alpha")!.id));
});

for (const queued of [true, false]) test(`a busy bird's private continuation stays private when ${queued ? "queued" : "still being recorded"}`, async (t) => {
  const { home, away, id, sound, view } = await pair(t);
  away.calls.start("beta");
  const say = (text: string, stream: string) => home.calls.utterance(id, Buffer.from("FAKE:" + text), "audio/wav", stream);
  const asking = say("Switch to bird Beta on Helios, check ticket 56601 and", "request");
  home.calls.hearing(id, "rest");
  if (!queued) await asking;
  await say("private detail 56602.", "rest");
  await asking;
  await home.calls.settled(id);
  assert.doesNotMatch(home.messages("alpha") + JSON.stringify(view().transcript), /5660[12]/);
  await waitFor(() => sound.some((chunk) => /повтори/i.test(chunk)));
  assert.equal(home.calls.hearingNow(id), false);
  home.calls.hearing(id, "new");
  await say("For the current speaker 56603.", "new");
  assert.match(home.messages("alpha"), /56603/);
});

test("a request after a mention of another bird or project stays with the current speaker", async (t) => {
  const { home, id, floor, view } = await pair(t);
  const remarks = [
    "While we wait for the Beta bird, check ticket 865124.",
    "Speaking of the Beta agent, check ticket 865125.",
    "For this project, check ticket 865126.",
  ];
  for (const text of remarks) {
    await home.calls.utterance(id, Buffer.from("FAKE:" + text), "audio/wav");
    assert.ok(home.messages("alpha").includes(text));
  }
  assert.deepEqual(view().transcript.filter((line) => line.who === "andrei").map((line) => line.text), remarks);
  assert.equal(floor().floorVersion, 1);
  assert.equal(home.app.store.eventsOfKinds(["floor-error"], 10, { callId: id }).length, 0);
});

test("missing and server-qualified addresses stay private, even with an unfinished host draft", async (t) => {
  const { home, id, view } = await pair(t);
  const say = (text: string, stream: string) => home.calls.utterance(id, Buffer.from("FAKE:" + text), "audio/wav", stream);
  await say("For Alpha 5740 and", "draft");
  await say("Switch to bird Unknown on Helios, check private details 5741.", "question");
  await say("Unknown on Helios, check private details 5742.", "address");
  await say("Switch to agent Unknown, check private details 5744.", "agent");
  await say("Connect me to server Unknown, check private details 5745.", "server");
  await say("Now I want to listen to the Unknown agent, check private details 5747.", "agent-suffix");
  await say("Connect me to the Unknown bird, check private details 5748.", "bird-suffix");
  await say("The Unknown agent, check private details 5749.", "direct-agent");
  await say("The Unknown bird, check private details 5750.", "direct-bird");
  assert.match(home.messages("alpha"), /5740/);
  assert.doesNotMatch(home.messages("alpha") + JSON.stringify(view().transcript) + JSON.stringify(home.app.store.findCall(id)?.body), /574[1245789]|5750/);
  assert.equal(home.app.store.eventsOfKinds(["floor-error"], 10, { callId: id }).length, 8);
});

for (const action of ["move", "end"]) for (const split of [false, true]) test(`a ${split ? "split" : "queued"} private question cannot fall back to the host after a late ${action}`, async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  const { home, away, id, view, floor } = await pair(t, () => gate);
  await waitFor(() => floor().scopes?.some((s) => s.name === "Helios"));
  away.calls.start("beta");
  if (split) await home.calls.utterance(id, Buffer.from("FAKE:Connect me to bird"), "audio/wav", "prefix");
  const question = split ? "Beta on Helios, private launch 5743 is late." : "Switch to bird Beta on Helios, check late private details 5743.";
  const asking = home.calls.utterance(id, Buffer.from("FAKE:" + question), "audio/wav", "question");
  const more = home.calls.utterance(id, Buffer.from("FAKE:Another private detail 5746."), "audio/wav", "more");
  if (action === "move") await home.app.meeting.switch(id, { agentId: "beta" });
  else home.calls.end(id);
  release();
  await Promise.all([asking, more]);
  await home.calls.settled(id);
  assert.doesNotMatch(JSON.stringify(view().transcript) + home.messages("alpha") + home.messages("beta"), /574[36]/);
  assert.doesNotMatch(JSON.stringify(home.app.store.findCall(id)?.body), /574[36]/);
});

test("switching away cannot flush a combined unknown address into the host chat", async (t) => {
  const { home, id, view } = await pair(t);
  await home.calls.utterance(id, Buffer.from("FAKE:Connect me to bird"), "audio/wav", "prefix");
  await home.calls.utterance(id, Buffer.from("FAKE:Unknown on Helios, private project 5751 and"), "audio/wav", "address");
  await home.app.meeting.switch(id, { agentId: "beta" });
  await home.calls.settled(id);
  assert.doesNotMatch(JSON.stringify(view().transcript) + home.messages("alpha") + home.messages("beta"), /5751/);
  assert.equal(home.app.store.eventsOfKinds(["floor-error"], 10, { callId: id }).length, 1);
});

test("the end of a second meeting cannot change where the first meeting's late speech goes", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  const { home, away, id, floor, view } = await pair(t, () => gate);
  await waitFor(() => floor().scopes?.some((s) => s.name === "Helios"));
  const asking = home.calls.utterance(id, Buffer.from("FAKE:Beta, check late private details 5789."), "audio/wav", "question");
  home.calls.end(id);
  const second = home.calls.start("beta");
  home.app.meeting.start(second.id);
  home.calls.end(second.id);
  release();
  await asking;
  assert.doesNotMatch(JSON.stringify(view().transcript) + home.messages("alpha") + away.messages("beta"), /5789/);
});

test("reconnecting cannot turn a refused continuation into a new message", async (t) => {
  const { home, away, id, view, socket } = await pair(t);
  away.calls.start("beta");
  const request = home.calls.utterance(id, Buffer.from("FAKE:Beta on Helios, check 5831 and"), "audio/wav", "request");
  home.calls.hearing(id, "rest");
  await request;
  assert.ok(home.calls.hearingNow(id));
  socket.terminate();
  await waitFor(() => home.app.hub.callSocket(id) === null);
  const back = new WebSocket("ws://127.0.0.1:" + home.port + "/ws");
  t.after(() => back.terminate());
  await new Promise<void>((ok) => back.once("open", ok));
  back.send(JSON.stringify({ t: "call.utterance", callId: id, stream: "rest", floorVersion: 1 }));
  back.send(Buffer.from("FAKE:private detail 5832."));
  await waitFor(() => !home.calls.hearingNow(id));
  await home.calls.settled(id);
  assert.doesNotMatch(JSON.stringify(view().transcript) + home.messages("alpha"), /583[12]/);
});

for (const reconnect of [true, false]) test(`a delayed refusal protects the original continuation and preserves fresh speech across ${reconnect ? "reconnection" : "device takeover"}`, async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  let started = 0;
  const { home, away, id, view, socket, send, speak } = await pair(t, () => { started++; return gate; });
  away.calls.start("beta");
  speak("Beta on Helios, check late 5921 and", "request", 1);
  await waitFor(() => started === 1);
  if (reconnect) {
    send({ t: "call.hearing", callId: id, stream: "rest" });
    await waitFor(() => home.calls.hearingNow(id));
    socket.terminate();
    await waitFor(() => home.app.hub.callSocket(id) === null);
  }
  const next = new WebSocket("ws://127.0.0.1:" + home.port + "/ws");
  t.after(() => next.terminate());
  await new Promise<void>((ok) => next.once("open", ok));
  const submit = (text: string) => {
    next.send(JSON.stringify({ t: "call.utterance", callId: id, stream: "rest", floorVersion: 1 }));
    next.send(Buffer.from("FAKE:" + text));
  };
  if (reconnect) {
    submit("late private detail 5922.");
    await waitFor(() => started === 2);
  } else {
    next.send(JSON.stringify({ t: "call.accept", meeting: true, callId: id }));
    next.send(JSON.stringify({ t: "call.hearing", callId: id, stream: "rest" }));
    await waitFor(() => home.calls.hearingNow(id));
  }
  release();
  await waitFor(() => home.app.store.eventsOfKinds(["floor-error"], 10, { callId: id }).length);
  if (!reconnect) {
    submit("Fresh request for Alpha 5923.");
    await waitFor(() => home.messages("alpha").includes("5923"));
  }
  await home.calls.settled(id);
  assert.doesNotMatch(home.messages("alpha") + JSON.stringify(view().transcript) + JSON.stringify(home.app.store.findCall(id)?.body), /592[12]/);
  assert.equal(home.calls.hearingNow(id), false);
});

test("an unqualified missing destination keeps its question private while ordinary remarks reach the speaker", async (t) => {
  const { home, id, floor, view } = await pair(t);
  const say = (text: string) => home.calls.utterance(id, Buffer.from("FAKE:" + text), "audio/wav");
  await say("Connect me to Zeta, check private 8125.");
  await say("I mentioned Zeta, check ticket 8124.");
  await say("Go ahead and check ticket 8126, then report back.");
  assert.equal(floor().floorVersion, 1);
  assert.match(home.messages("alpha"), /8124/);
  assert.match(home.messages("alpha"), /8126/);
  assert.doesNotMatch(home.messages("alpha") + JSON.stringify(view().transcript) + JSON.stringify(home.app.store.findCall(id)?.body), /8125/);
  assert.equal(home.app.store.eventsOfKinds(["floor-error"], 10, { callId: id }).length, 1);
});

for (const mode of ["a microphone takeover", "an empty timeout transcript and WAV fallback", "a late quiet frame before WAV fallback"]) {
  test("a refused stream keeps its continuation private across " + mode, async (t) => {
    const takeover = mode === "a microphone takeover";
    const { home, away, id, view, send, speak, socket, stt } = await pair(t);
    away.calls.start("beta");
    let release!: () => void;
    const gate = new Promise<void>((ok) => { release = ok; });
    t.after(release);
    const commits: string[] = [];
    let fallback = false;
    stt.transcribe = (audio, mime) => {
      if (audio.toString().includes("8128")) fallback = true;
      return fakeVoice.transcribe(audio, mime);
    };
    stt.liveTranscription = () => {
      let text = "";
      return {
        push(pcm) { text += pcm.toString().trim(); },
        async commit() {
          commits.push(text);
          if (text) await gate;
          return { text, language: "en" };
        },
        close() {},
      };
    };
    const stream = (name: string, text: string) => {
      send({ t: "call.hearing", callId: id, stream: name });
      send({ t: "call.stream", callId: id, stream: name, floorVersion: 1 });
      socket.send(Buffer.from(text));
    };
    const request = "Switch to bird Beta on Helios, check private 8127 and";
    stream("request", request);
    speak(request, "request");
    await waitFor(() => commits[0] === request);
    stream("rest", " ");
    await waitFor(() => home.app.store.eventsOfKinds(["call-speech"], 10, { callId: id }).filter(
      (event) => (event.detail as { kind: string }).kind.startsWith("hearing"),
    ).length >= 2);

    let holder = socket;
    if (takeover) {
      const old = home.app.hub.callSocket(id);
      holder = new WebSocket("ws://127.0.0.1:" + home.port + "/ws");
      t.after(() => holder.terminate());
      await new Promise<void>((ok) => holder.once("open", ok));
      holder.send(JSON.stringify({ t: "call.accept", meeting: true, callId: id }));
      holder.send(JSON.stringify({ t: "call.hearing", callId: id, stream: "fresh" }));
      await waitFor(() => home.app.hub.callSocket(id) !== old && home.app.store.eventsOfKinds(["call-speech"], 10, { callId: id }).filter(
        (event) => (event.detail as { kind: string }).kind.startsWith("hearing"),
      ).length >= 3);
    } else {
      socket.on("message", (chunk, binary) => {
        if (!binary && JSON.parse(chunk.toString()).t === "ping") send({ t: "pong" });
      });
    }
    release();
    await waitFor(() => home.app.store.eventsOfKinds(["floor-error"], 10, { callId: id }).length === 1);
    if (!takeover) await waitFor(() => commits[1] === "" && !home.calls.hearingNow(id), 8000);
    if (mode === "a late quiet frame before WAV fallback") send({ t: "call.quiet", callId: id, stream: "rest" });
    speak("Private detail 8128.", "rest");
    await waitFor(() => fallback);
    await home.calls.settled(id);
    assert.equal(home.calls.hearingNow(id), takeover);
    holder.send(JSON.stringify({ t: "call.utterance", callId: id, stream: "fresh", floorVersion: 1 }));
    holder.send(Buffer.from("FAKE:Fresh question 8129."));
    await waitFor(() => home.messages("alpha").includes("8129"));
    await home.calls.settled(id);
    assert.doesNotMatch(home.messages("alpha") + JSON.stringify(view().transcript) + JSON.stringify(home.app.store.findCall(id)?.body), /812[78]/);
    assert.equal(home.messages("alpha").split("8129").length, 2);
  });
}

test("a fresh command queued behind a refused question still selects its own bird", async (t) => {
  const { home, away, id, floor } = await pair(t);
  away.calls.start("beta");
  const first = home.calls.utterance(id, Buffer.from("FAKE:Beta on Helios, check 5833."), "audio/wav", "first");
  const second = home.calls.utterance(id, Buffer.from("FAKE:Connect me to bird Beta on Studio1, test 5834."), "audio/wav", "second");
  const third = home.calls.utterance(id, Buffer.from("FAKE:And follow up 5835."), "audio/wav", "third");
  await Promise.all([first, second, third]);
  assert.equal(floor().activeSpeaker.agentId, "beta");
  await waitFor(() => home.messages("beta").includes("5834"));
  assert.match(home.messages("beta"), /5835/);
  assert.doesNotMatch(home.messages("alpha") + home.messages("beta"), /5833/);
});

test("busy target leaves the current speaker in place and releases false speech holds", async (t) => {
  const { home, away, floor, press, sound, send, id } = await pair(t);
  away.calls.start("alpha");
  assert.ok((await press({ environment: "Helios", agentId: "alpha" })).error);
  assert.equal(floor().floorVersion, 1);
  assert.equal(floor().pendingSpeaker, null);
  assert.equal((await press({ agentId: "beta" })).error, undefined);
  await waitFor(() => home.messages("beta").includes("have the floor"));
  send({ t: "call.hearing", callId: id });
  await waitFor(() => home.calls.hearingNow(home.calls.activeCall("beta")!.id));
  home.app.fake.reply(home.threads.beta, "I am ready 004.");
  await home.app.supervisor.pollCalls();
  assert.ok(!sound.some((s) => s.includes("004")));
  send({ t: "call.quiet", callId: id });
  await waitFor(() => sound.some((s) => s.includes("004")));
});

test("speech after a pending target is named goes once to the confirmed bird and late replies never speak on return", async (t) => {
  const { home, away, id, speak, floor, sound, press, send } = await pair(t);
  speak("private old question.");
  await waitFor(() => home.messages("alpha").includes("private old question"));
  const old = home.app.fake.latestRun(home.threads.alpha)!;
  const wire = home.app.meeting.wire;
  const connect = wire.connect.bind(wire);
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  wire.connect = async (...args) => { await gate; return connect(...args); };
  const switching = press({ environment: "Helios", agentId: "beta" });
  await waitFor(() => floor().pendingVersion);
  const version = floor().pendingVersion!;
  send({ t: "call.hearing", callId: id, stream: "follow" });
  speak("check only 923", "follow", version);
  await new Promise((ok) => setTimeout(ok, 30));
  assert.doesNotMatch(home.messages("alpha"), /923/);
  assert.doesNotMatch(away.messages("beta"), /923/);
  release();
  assert.equal((await switching).error, undefined);
  await waitFor(() => away.messages("beta").includes("check only 923"));
  assert.equal(away.messages("beta").split("check only 923").length, 2);
  assert.doesNotMatch(home.messages("alpha"), /923/);
  assert.equal((await press({ agentId: "alpha" })).error, undefined);
  await home.calls.agentReply(id, "late answer 1139", { runId: old.runId, requestedAt: old.requestedAt, completedAt: null });
  await home.calls.settled(id);
  assert.ok(!sound.some((s) => s.includes("1139")));
});

test("cancelled invitation cannot transfer its held instruction, and a later successful move skips its version", async (t) => {
  const { home, away, id, floor, send, speak, press } = await pair(t);
  const wire = home.app.meeting.wire;
  const connect = wire.connect.bind(wire);
  let release!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  wire.connect = async () => { await gate; throw new Error("cancel"); };
  const move = press({ environment: "Helios", agentId: "alpha" });
  await waitFor(() => floor().pendingVersion);
  const version = floor().pendingVersion!;
  send({ t: "call.hearing", callId: id, stream: "during" });
  speak("private during cancelled handoff", "during", version);
  release();
  assert.ok((await move).error);
  assert.equal(floor().floorVersion, 1);
  wire.connect = connect;
  assert.equal((await press({ agentId: "beta" })).error, undefined);
  assert.ok(floor().floorVersion > version);
  speak("private after cancellation", "offline", version);
  await waitFor(() => home.messages("beta").includes("have the floor"));
  for (const history of [home.messages("alpha"), home.messages("beta"), away.messages("alpha")]) assert.doesNotMatch(history, /private during|private after/);
});

test("late quiet cannot release a newer hearing hold and a broken peer returns to the anchor without replay", async (t) => {
  const { home, away, id, floor, send, speak, press } = await pair(t);
  await press({ environment: "Helios", agentId: "alpha" });
  send({ t: "call.hearing", callId: id, stream: "old" });
  send({ t: "call.hearing", callId: id, stream: "new" });
  send({ t: "call.quiet", callId: id, stream: "old" });
  await waitFor(() => home.app.store.eventsOfKinds(["call-speech"], 20).length >= 2);
  assert.ok(home.calls.hearingNow(id));
  send({ t: "call.quiet", callId: id, stream: "new" });
  await waitFor(() => !home.calls.hearingNow(id));
  speak("remote only 0047.");
  await waitFor(() => away.messages("alpha").includes("remote only 0047"));
  away.app.meeting.wire.close();
  await waitFor(() => floor().activeSpeaker.environment === null);
  assert.equal(floor().floorVersion, 3);
  assert.doesNotMatch(home.messages("alpha"), /remote only 0047/);
});


test("Helios always means its server orchestrator, Orbit means its project orchestrator after another speaker, named birds override both", async (t) => {
  const { home, away, floor, speak, press } = await pair(t, undefined, true);
  await waitFor(() => floor().scopes?.some((s) => s.name === "Orbit"));
  const projects = floor().scopes!.filter((s) => s.environment === "Helios");
  assert.deepEqual(projects.map((s) => [s.kind, s.name, s.agentId]), [["server", "Helios", "alpha"], ["project", "Orbit", "beta"]]);
  assert.match((await home.app.directory.report("Helios")).text, /project Orbit · orchestrator beta/);
  assert.equal((await press({ environment: "Helios", agentId: "beta" })).error, undefined);
  speak("Switch to Helios.");
  await waitFor(() => floor().activeSpeaker.agentId === "alpha" && floor().activeSpeaker.environment?.name === "Helios");
  speak("Orbit, review issue 933.");
  await waitFor(() => away.messages("beta").includes("review issue 933"));
  assert.equal(floor().activeSpeaker.agentId, "beta");
  assert.doesNotMatch(away.messages("alpha"), /issue 933/);
  speak("Switch to bird Alpha on Helios.");
  await waitFor(() => floor().activeSpeaker.agentId === "alpha");
  speak("Switch to project Orbit.");
  await waitFor(() => floor().activeSpeaker.agentId === "beta");
  assert.equal(floor().activeSpeaker.environment?.name, "Helios");
});

test("missing server orchestrator refuses the switch, even when a bird there was previously invited", async (t) => {
  const { home, floor, press } = await pair(t, undefined, false, "");
  await home.app.meeting.invite("alpha", { target: "Helios/beta" });
  assert.match((await press({ environment: "Helios" })).error, /designated orchestrator/);
  assert.equal(floor().floorVersion, 1);
  assert.equal(floor().activeSpeaker.environment, null);
  assert.ok(floor().scopes!.find((s) => s.kind === "server" && s.name === "Helios")?.error);
});

test("a fresh address cannot absorb the last bird's unfinished private draft", async (t) => {
  const { home, away, id, speak } = await pair(t);
  await home.calls.utterance(id, Buffer.from("FAKE:my private draft 227 and"), "audio/wav", "draft");
  speak("Helios, check the public issue 229.");
  await waitFor(() => away.messages("alpha").includes("public issue 229"));
  assert.doesNotMatch(away.messages("alpha"), /private draft 227/);
  assert.doesNotMatch(home.messages("alpha"), /public issue 229/);
});

test("a project on two servers needs a qualifier, and duplicate or missing contacts never pick an arbitrary bird", () => {
  const first = { kind: "project" as const, name: "Orbit", environment: "Lab", agentId: "first", agentName: "First" };
  const second = { ...first, environment: "Studio", agentId: "second" };
  const route = (text: string) => voiceRoute(text, [], [], [], "Home", [first, second]);
  assert.match(JSON.stringify(route("Orbit, review it.")), /Several projects/);
  assert.deepEqual(route("Switch to project Orbit on Lab."), { to: { environment: "Lab", agentId: "first" }, question: "" });
  const denied = voiceRoute("Switch to project Orbit", [], [], [], "Lab", [{ ...first, error: "Several possible orchestrators", agentId: null }]);
  assert.deepEqual(denied, { error: "Several possible orchestrators" });
});


test("the visiting server orchestrator can invite a local contact and assign work without disclosing its own conversation", async (t) => {
  const { home, away, floor, press } = await pair(t);
  await waitFor(() => floor().scopes?.some((s) => s.kind === "server" && s.name === "Helios"));
  const switched = await press({ environment: "Helios" });
  assert.equal(switched.error, undefined);
  const api = async (target: string, extra: object = {}) => fetch("http://127.0.0.1:" + away.port + "/api/cli/meeting", {
    method: "POST",
    headers: { authorization: "Bearer " + away.app.token, "content-type": "application/json", "x-crew-thread": away.threads.alpha },
    body: JSON.stringify({ target, ...extra }),
  });
  assert.equal((await api("beta")).status, 200);
  assert.equal((await api("beta", { taskId: "job95", text: "Verify 49537." })).status, 200);
  await waitFor(() => away.messages("beta").includes("Verify 49537"));
  assert.equal((await api("Studio1/beta")).status, 404);
  assert.equal(floor().participants.filter((p) => p.environment?.name === "Helios").length, 2);
  assert.equal(floor().activeSpeaker.agentId, "alpha");
  assert.doesNotMatch(home.messages("alpha"), /49537/);
  away.app.fake.reply(away.threads.beta, "Finished report 49537");
  await away.app.supervisor.poll();
  await waitFor(() => floor().participants.some((p) => p.agentId === "beta" && p.handRaised));
  assert.doesNotMatch(away.messages("alpha"), /Finished report/);
});

test("a visiting speaker can return through the existing meeting connection without any outbound directory lookup", async (t) => {
  const { home, away, id, floor, speak, press, view } = await pair(t);
  const remote = { environment: "Helios", agentId: "beta" };
  assert.equal((await press(remote)).error, undefined);
  const guestId = away.calls.activeCall("beta")!.id;
  await waitFor(() => away.messages("beta").includes("have the floor"));
  assert.match(away.messages("beta"), /hosted by Studio1\/alpha.*crew transfer back/);
  const directory = await fetch("http://127.0.0.1:" + away.port + "/api/cli/directory", {
    method: "POST",
    headers: { authorization: "Bearer " + away.app.token, "content-type": "application/json", "x-crew-thread": away.threads.beta },
    body: "{}",
  });
  assert.match((await directory.json() as { text: string }).text, /hosted by Studio1\/alpha/);
  away.app.directory.entry = async () => { throw new Error("no outbound connections"); };
  away.app.meeting.wire.connect = async () => { throw new Error("no outbound connections"); };
  speak("private guest detail 9401.");
  await waitFor(() => away.messages("beta").includes("9401"));
  const transfer = async (target: string) => {
    const response = await fetch("http://127.0.0.1:" + away.port + "/api/cli/transfer", {
      method: "POST",
      headers: { authorization: "Bearer " + away.app.token, "content-type": "application/json", "x-crew-thread": away.threads.beta },
      body: JSON.stringify({ target, note: "do not copy 8410" }),
    });
    return { status: response.status, result: await response.json() as any };
  };
  const back = await transfer("back");
  assert.equal(back.status, 200, JSON.stringify(back.result));
  assert.equal(back.result.callId, guestId);
  assert.equal(back.result.to.agentId, "alpha");
  assert.equal(back.result.to.environment.name, "Studio1");
  assert.equal(floor().activeSpeaker.environment, null);
  assert.equal(floor().activeSpeaker.agentId, "alpha");
  assert.equal(view().id, id);
  assert.doesNotMatch(home.messages("alpha"), /9401|8410/);
  assert.equal(away.calls.activeCall("beta"), null);
  assert.equal((await transfer("back")).status, 409);
  assert.equal((await press(remote)).error, undefined);
  assert.equal((await transfer("Studio1/beta")).status, 200);
  assert.equal(floor().activeSpeaker.environment, null);
  assert.equal(floor().activeSpeaker.agentId, "beta");
  assert.doesNotMatch(home.messages("beta"), /9401|8410/);
});

test("visiting birds select their own server for local names and can hand off again after a refusal", async (t) => {
  const { away, home, floor, press } = await pair(t);
  assert.equal((await press({ environment: "Helios", agentId: "beta" })).error, undefined);
  const transfer = (target: string) => away.app.transfers.transfer("beta", { target });
  const before = floor().floorVersion;
  await assert.rejects(transfer("NotAServer/the-bird"));
  await assert.rejects(transfer("Studio1/unknown"));
  await assert.rejects(transfer("Helios/beta"));
  assert.equal(floor().floorVersion, before);
  assert.equal(floor().activeSpeaker.agentId, "beta");
  await transfer("alpha");
  assert.equal(floor().activeSpeaker.agentId, "alpha");
  assert.equal(floor().activeSpeaker.environment?.name, "Helios");
  await away.app.transfers.transfer("alpha", { target: "Studio1" });
  assert.equal(floor().activeSpeaker.agentId, "alpha");
  assert.equal(floor().activeSpeaker.environment, null);
  await home.app.transfers.transfer("alpha", { target: "beta" });
  await home.app.transfers.transfer("beta", { target: "back" });
  assert.equal(floor().activeSpeaker.agentId, "alpha");
  assert.equal(floor().activeSpeaker.environment, null);
});

test("the meeting host routes the guest to a third server and back without sharing notes or task context", async (t) => {
  const { home, away, third, press, floor, speak, view, id, sound } = await pair(t, undefined, false, "alpha", true);
  assert.ok(third);
  assert.equal((await press({ environment: "Helios", agentId: "beta" })).error, undefined);
  speak("private visiting details 7721.");
  await waitFor(() => away.messages("beta").includes("7721"));
  away.app.meeting.wire.connect = async () => { throw new Error("no outbound connections"); };
  const moved = await away.app.transfers.transfer("beta", { target: "Lab/alpha", note: "hidden 6821" });
  assert.deepEqual(moved.to.environment, { name: "Lab" });
  await waitFor(() => third.messages("alpha").includes("have the floor"));
  assert.doesNotMatch(third.messages("alpha"), /7721|6821/);
  assert.equal(floor().activeSpeaker.environment?.name, "Lab");
  third.app.fake.reply(third.threads.alpha, "Ready on Lab 6743.");
  await third.app.supervisor.pollCalls();
  await waitFor(() => sound.some((chunk) => chunk.startsWith("Lab/") && chunk.includes("6743")));
  speak("Only Lab should hear 9561.");
  await waitFor(() => third.messages("alpha").includes("9561"));
  assert.doesNotMatch(away.messages("beta") + home.messages("alpha"), /9561|6743/);
  const heard = await waitFor(() => view().transcript.find((line) => line.text.includes("9561")));
  assert.equal(heard.speaker?.environment?.name, "Lab");
  await third.app.transfers.transfer("alpha", { target: "back" });
  assert.equal(floor().activeSpeaker.environment?.name, "Helios");
  assert.equal(floor().activeSpeaker.agentId, "beta");
  await away.app.transfers.transfer("beta", { target: "Studio1/alpha" });
  assert.equal(floor().activeSpeaker.environment, null);
  assert.equal(view().id, id);
  assert.doesNotMatch(home.messages("alpha"), /7721|6821/);
});

test("a visiting speaker cannot switch twice concurrently or complete a handoff after its connection is lost", async (t) => {
  const { home, away, floor, press } = await pair(t);
  await waitFor(() => floor().scopes?.some((s) => s.kind === "server" && s.name === "Helios"));
  await press({ environment: "Helios", agentId: "beta" });
  let release!: () => void;
  let entered = false;
  const gate = new Promise<void>(ok => { release = ok; });
  const dir = home.app.directory;
  const entry = dir.entry.bind(dir);
  dir.entry = async env => { entered = true; await gate; return entry(env); };
  const attempt = away.app.transfers.transfer("beta", { target: "Helios" });
  const failed = assert.rejects(attempt, /no longer on the line|speaker changed/);
  await waitFor(() => entered);
  await assert.rejects(away.app.transfers.transfer("beta", { target: "back" }), /already moving/);
  away.app.meeting.wire.close();
  await waitFor(() => floor().activeSpeaker.environment === null);
  release();
  await failed;
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(floor().activeSpeaker.environment, null);
  assert.equal(floor().pendingSpeaker, null);
});
