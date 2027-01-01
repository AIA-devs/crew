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

async function pair(t: TestContext, delay?: () => Promise<void>, project = false, front = "alpha") {
  const a = await freePort(), b = await freePort();
  const peerFile = join(tempDir(), "peer.key");
  writeFileSync(peerFile, randomBytes(32).toString("base64"), { mode: 0o600 });
  const env = "Studio1=http://127.0.0.1:" + a + ",Helios=http://127.0.0.1:" + b;
  const side = async (server: string, port: number) => {
    const app = makeApp({
      env: { CREW_PEER_KEY_FILE: peerFile, CREW_PORT: String(port), CREW_ENVIRONMENTS: env, CREW_ENVIRONMENT: server, CREW_FRONT_AGENT: server === "Helios" ? front : "alpha", CREW_PROJECT_ORCHESTRATORS: project && server === "Helios" ? "Orbit=beta" : "" },
      ...(project && server === "Helios" ? { agents: (items: Record<string, unknown>[]) => items.map((item) => ({ ...item, projectRoot: join(String(item.projectRoot), "..", "Orbit") })) } : {}),
      overrides: { calls: (deps) => new CallManager({ ...deps, voice: {
        ...fakeVoice,
        async transcribe(audio, mime) {
          if (audio.toString().startsWith("FAKE:late")) await delay?.();
          return fakeVoice.transcribe(audio, mime);
        },
        async speak(text) { return Buffer.from(server + "/" + text); },
      } }) },
    });
    t.after(() => app.cleanup());
    await app.listen();
    const threads = await boot(app);
    return { port, app, calls: app.calls as CallManager, threads, messages: (id: "alpha" | "beta") => sentTo(app, threads[id]).join("\n") };
  };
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
  return { home, away, frames, sound, id, first, floor, view, speak, press, send };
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

test("a name on its own, or in a sentence about that bird, leaves the call where it is; a request or an address moves it", () => {
  const servers = [{ name: "Helios", url: "http://127.0.0.1" }];
  const scope = { kind: "project" as const, name: "Orbit", environment: "Helios", agentId: "beta", agentName: "Beta" };
  const route = (text: string) => voiceRoute(text, [], [], servers, null, [scope]);
  for (const text of ["Helios.", "Orbit", "Project Orbit.", "We should check Orbit."]) assert.equal(route(text), null, text);
  assert.deepEqual(route("Switch to Helios."), { to: { environment: "Helios" }, question: "" });
  assert.deepEqual(route("Switch to project Orbit."), { to: { environment: "Helios", agentId: "beta" }, question: "" });
  const oleg = { name: "Олег", agentId: "oleg", environment: null };
  const birds = [oleg, { name: "Мегачел", agentId: "megachel", environment: null }, { name: "Владислав", agentId: "server", environment: null }, { name: "Анатолий", agentId: "rvn", environment: null }, { name: "RECAPP", agentId: "recapp", environment: null }];
  const said = (text: string, seats: RoomSeat[] = []) => voiceRoute(text, seats, birds, [], null);
  for (const text of [
    "Олег сказал, что всё готово.", "Мегачел опять тупит.", "Владислав там переезжает.", "Олег.", "Олег, он вчера всё сломал.", "Анатолий, кстати, тоже так думает.",
    "Давай сделаем так.", "Давай Олега подключим потом.", "Давай, Олег уже закончил.", "Переведи на английский этот текст.", "Подключи базу к серверу.", "Позови меня, когда закончишь.",
    "Переключи на тёмную тему.", "Дай слово в конце всем.", "Передай Олегу, что всё готово.", "Говори.", "Давай.", "Слушаю.", "Call me back later.", "Share with me the numbers.",
  ]) assert.equal(said(text), null, text);
  for (const [text, agentId, question] of [
    ["Переключи меня на Олега.", "oleg", ""], ["Давай переключи на Мегачела.", "megachel", ""], ["Хочу поговорить с Анатолием.", "rvn", ""], ["Соедини с Владиславом.", "server", ""],
    ["Олег, проверь сборку.", "oleg", "проверь сборку."], ["Владислав, как дела?", "server", "как дела?"], ["RECAPP, что ты сейчас делаешь?", "recapp", "что ты сейчас делаешь?"], ["Олег, говори.", "oleg", ""],
  ] as const) assert.deepEqual(said(text), { to: { agentId }, question }, text);
  const raised: RoomSeat = { ...oleg, look: null, task: null, state: "left", leftAt: null, handRaised: true, handOrder: 1 };
  for (const text of ["Давай, Олег.", "Говори.", "Go ahead."]) assert.deepEqual(said(text, [raised]), { to: { agentId: "oleg" }, question: "" }, text);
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
