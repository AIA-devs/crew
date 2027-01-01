import assert from "node:assert/strict";
import { createServer, type AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { renderChatLine } from "../server/agents.ts";
import { CallManager, type CallView } from "../server/voice/call.ts";
import { boot, fakeVoice, makeApp, sentTo, waitFor } from "./helpers.ts";

type Bird = "alpha" | "beta";

async function freePort(): Promise<number> {
  const net = createServer();
  await new Promise<void>((ok) => net.listen(0, "127.0.0.1", ok));
  const { port } = net.address() as AddressInfo;
  await new Promise<void>((ok) => net.close(() => ok()));
  return port;
}

function liveTranscription() {
  const parts: Buffer[] = [];
  return { push: (pcm: Buffer) => void parts.push(pcm), commit: async () => ({ text: Buffer.concat(parts).toString("utf8").trim(), language: "ru" }), close: () => {} };
}

async function oneServer(t: TestContext, delay?: () => Promise<void>) {
  const port = await freePort();
  const app = makeApp({ env: { CREW_PORT: String(port) }, overrides: { calls: (deps) => new CallManager({ ...deps, voice: { ...fakeVoice, liveTranscription, async transcribe(audio, mime) {
    if (audio.toString().includes("медленно")) await delay?.();
    return fakeVoice.transcribe(audio, mime);
  } } }) } });
  t.after(() => app.cleanup());
  await app.listen();
  const threads = await boot(app);
  const calls = app.calls as CallManager;
  const connect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    t.after(() => socket.terminate());
    const frames: any[] = [];
    socket.on("message", (chunk, binary) => {
      if (binary) return;
      const frame = JSON.parse(chunk.toString());
      frames.push(frame);
      if (frame.t === "ping") socket.send(JSON.stringify({ t: "pong" }));
    });
    await waitFor(() => frames.some((frame) => frame.t === "snapshot"));
    const send = (frame: object) => socket.send(JSON.stringify(frame));
    const phrase = (callId: string, stream: string, text: string, floorVersion = 1) => {
      send({ t: "call.utterance", callId, stream, floorVersion });
      socket.send(Buffer.from(`FAKE:${text}`));
    };
    const live = (callId: string, stream: string, text: string, floorVersion = 1) => {
      send({ t: "call.stream", callId, stream, floorVersion });
      socket.send(Buffer.from(text));
    };
    return { socket, frames, send, phrase, live };
  };
  const { socket, frames, send, phrase, live } = await connect();
  send({ t: "call.start", agentId: "alpha", meeting: true, clientId: "start" });
  const { id } = await waitFor(() => frames.find((frame) => frame.t === "call" && frame.call.floor)?.call as CallView | undefined);
  const floor = () => calls.get(id)!.floor!;
  let made = 0;
  const speak = (text: string, floorVersion = floor().floorVersion, callId = id) => {
    phrase(callId, `phrase-${(made += 1)}`, text, floorVersion);
  };
  const press = async (agentId: Bird, callId = id) => {
    const clientId = `press-${(made += 1)}`;
    send({ t: "call.switch", callId, to: { agentId }, clientId });
    return waitFor(() => frames.find((frame) => frame.t === "ack" && frame.clientId === clientId));
  };
  const messages = (bird: Bird) => sentTo(app, threads[bird]).join("\n");
  const row = (bird: Bird) => app.store.recentMessages(bird, 50).find((message) => message.kind === "call");
  const part = (bird: Bird) => ((row(bird)?.body.transcript ?? []) as { text: string }[]).map((line) => line.text);
  const remembered = (bird: Bird) => {
    const message = row(bird);
    return message ? renderChatLine(message, (iso) => iso, new Set()) : null;
  };
  return { app, calls, threads, id, floor, frames, speak, press, messages, part, remembered, send, connect, socket, phrase, live };
}

test("one bird on the line: every ordinary phrase reaches it whole, also one that names another bird, and nobody asks him to repeat", async (t) => {
  const { app, speak, messages, floor, part } = await oneServer(t);
  const phrases = ["Давай сделаем так.", "Переведи на английский этот текст.", "Подключи базу к проекту.", "Бета сказала, что всё готово.", "Бета опять тупит.", "Бета.", "Говори."];
  for (const text of phrases) {
    speak(text);
    await waitFor(() => messages("alpha").includes(text));
  }
  assert.equal(floor().floorVersion, 1);
  assert.equal(floor().activeSpeaker.agentId, "alpha");
  assert.deepEqual(app.store.eventsOfKinds(["floor-error"], 10), []);
  assert.deepEqual(part("alpha").filter((text) => phrases.includes(text)), phrases);
});

test("a move Crew has to refuse: the phrase goes to the bird on the line, which hears why", async (t) => {
  const { app, calls, speak, messages, floor } = await oneServer(t);
  calls.start("beta");
  speak("Переключи меня на Бету.");
  await waitFor(() => messages("alpha").includes("Переключи меня на Бету."));
  assert.match(messages("alpha"), /he asked to move the call, and Crew could not: .*already in a call\. He is still with you/);
  assert.equal(floor().floorVersion, 1);
  assert.equal(floor().pendingSpeaker, null);
  assert.deepEqual(app.store.eventsOfKinds(["floor-error"], 10), []);
});

test("a call that went through two birds: each keeps its own part of it in its chat and in its next context", async (t) => {
  const { app, calls, threads, id, speak, messages, part, remembered, floor } = await oneServer(t);
  speak("Вопрос для альфы 101.");
  await waitFor(() => messages("alpha").includes("альфы 101"));
  app.fake.reply(threads.alpha, "Ответ альфы 102.");
  await app.supervisor.pollCalls();
  await waitFor(() => part("alpha").includes("Ответ альфы 102."));
  speak("Бета, проверь сборку 201.");
  await waitFor(() => messages("beta").includes("проверь сборку 201"));
  assert.equal(floor().activeSpeaker.agentId, "beta");
  app.fake.reply(threads.beta, "Ответ беты 202.");
  await app.supervisor.pollCalls();
  await waitFor(() => part("beta").includes("Ответ беты 202."));
  speak("Переключи меня на Альфу.");
  await waitFor(() => floor().activeSpeaker.agentId === "alpha");
  speak("Последнее для альфы 103.");
  await waitFor(() => messages("alpha").includes("альфы 103"));
  calls.end(id);
  await waitFor(() => calls.get(id)?.status === "ended");
  const first = remembered("alpha")!, second = remembered("beta")!;
  for (const words of ["альфы 101", "альфы 102", "альфы 103"]) assert.ok(first.includes(words), words);
  for (const words of ["сборку 201", "беты 202"]) assert.ok(second.includes(words), words);
  assert.doesNotMatch(first, /сборку|беты/);
  assert.doesNotMatch(second, /альфы/);
  assert.equal(app.store.recentMessages("beta", 50).filter((message) => message.kind === "call").length, 1);
  assert.equal(app.store.recentMessages("beta", 50).find((message) => message.kind === "call")!.body.status, "ended");
});

test("he asks for another bird and goes on talking: what he said next goes to that bird, without a request to repeat", async (t) => {
  const { app, speak, messages, floor } = await oneServer(t);
  const from = floor().floorVersion;
  speak("Переключи меня на Бету.");
  speak("Как там сборка 401?");
  await waitFor(() => messages("beta").includes("сборка 401"));
  assert.equal(floor().activeSpeaker.agentId, "beta");
  speak("И тесты 402 тоже.", from);
  await waitFor(() => messages("beta").includes("тесты 402"));
  assert.doesNotMatch(messages("alpha"), /401|402/);
  assert.deepEqual(app.store.eventsOfKinds(["floor-error"], 10), []);
});

test("a live transcription opened during consecutive spoken switches stays with the last requested bird", async (t) => {
  const { calls, id, floor, messages } = await oneServer(t);
  const say = (text: string, stream: string) => calls.utterance(id, Buffer.from("FAKE:" + text), "audio/wav", stream, null, { version: 1 });
  const first = say("Connect me to bird Beta.", "first");
  const second = say("Switch back.", "second");
  calls.streamAudio(id, "live", Buffer.from("Only Alpha 8571."), 1);
  await Promise.all([first, second]);
  assert.equal(floor().floorVersion, 3);
  await say("fallback", "live");
  assert.equal(calls.get(id)?.transcript.find((line) => line.text.includes("8571"))?.floorVersion, 3);
  assert.doesNotMatch(messages("beta"), /8571/);
});

test("a phrase he had not finished goes to the bird he said it to, when he switches and when he hangs up", async (t) => {
  const { app, calls, id, speak, press, messages, part, floor } = await oneServer(t);
  const held = async (text: string) => {
    const last = app.store.lastEvent("alpha", "call-speech")?.id ?? 0;
    speak(`${text} и`);
    await waitFor(() => app.store.eventsOfKinds(["call-speech"], 5, { callId: id }).some(
      (row) => row.id > last && (row.detail as { kind: string }).kind === "held-unfinished",
    ));
  };
  await held("Начало для альфы 301");
  assert.equal((await press("beta")).error, undefined);
  await waitFor(() => messages("alpha").includes("альфы 301"));
  assert.equal(floor().activeSpeaker.agentId, "beta");
  await held("Начало для беты 302");
  calls.end(id);
  await waitFor(() => messages("beta").includes("беты 302"));
  assert.doesNotMatch(messages("alpha"), /302/);
  assert.doesNotMatch(messages("beta"), /301/);
  assert.ok(part("alpha").some((text) => text.includes("301")));
  assert.ok(part("beta").some((text) => text.includes("302")));
});

test("he can hang up from another device, and what he says or ends right after his connection came back counts", async (t) => {
  const { calls, id, connect, socket, send, frames, messages } = await oneServer(t);
  const other = await connect();
  other.send({ t: "call.end", callId: id });
  await waitFor(() => calls.get(id)?.status === "ended");
  send({ t: "call.start", agentId: "alpha", meeting: true, clientId: "again" });
  const again = await waitFor(() => frames.find((frame) => frame.t === "call" && frame.call.floor && frame.call.id !== id)?.call.id as string | undefined);
  socket.close();
  await waitFor(() => calls.quiet("alpha") === false && socket.readyState === WebSocket.CLOSED);
  const back = await connect();
  back.send({ t: "call.utterance", callId: again, stream: "back", floorVersion: 1 });
  back.socket.send(Buffer.from("FAKE:Сказано сразу после обрыва."));
  await waitFor(() => messages("alpha").includes("сразу после обрыва"));
  back.send({ t: "call.end", callId: again });
  await waitFor(() => calls.get(again)?.status === "ended");
});

test("the connection breaks in the middle of a phrase: the bird gets all of it, whether the app comes back before or after Crew noticed", async (t) => {
  const { app, id, calls, connect, socket, send, live, messages } = await oneServer(t);
  const whole = (text: string) => messages("alpha").split(text).length - 1;
  send({ t: "call.hearing", callId: id, stream: "one" });
  live(id, "one", "Проверь сборку ");
  await waitFor(() => calls.hearingNow(id));
  const early = await connect();
  early.phrase(id, "one", "Проверь сборку 501 и релиз 502.");
  await waitFor(() => whole("Проверь сборку 501 и релиз 502.") === 1);
  early.send({ t: "call.accept", callId: id, meeting: true });
  await waitFor(() => app.hub.callSocket(id) !== null && early.frames.some((frame) => frame.t === "call"));
  socket.terminate();
  early.send({ t: "call.hearing", callId: id, stream: "two" });
  early.live(id, "two", "Потом посмотри ");
  await waitFor(() => calls.hearingNow(id));
  early.socket.terminate();
  await waitFor(() => app.hub.callSocket(id) === null);
  const late = await connect();
  late.send({ t: "call.accept", callId: id, meeting: true });
  late.live(id, "two", "503.");
  late.phrase(id, "two", "Потом посмотри отчёт 503.");
  await waitFor(() => whole("Потом посмотри отчёт 503.") === 1);
  late.live(id, "three", "конец 504.");
  late.phrase(id, "three", "Весь третий до конца 504.");
  await waitFor(() => whole("Весь третий до конца 504.") === 1);
  late.send({ t: "call.hearing", callId: id, stream: "four" });
  late.live(id, "four", "Живая фраза 505.");
  late.phrase(id, "four", "запись 505");
  await waitFor(() => whole("Живая фраза 505.") === 1);
  assert.deepEqual(app.store.eventsOfKinds(["floor-error"], 10), []);
});

test("Crew had already sent the first part of a stalled phrase when the connection broke: the rest still arrives", async (t) => {
  const { app, id, connect, socket, send, live, messages } = await oneServer(t);
  send({ t: "call.hearing", callId: id, stream: "stalled" });
  live(id, "stalled", "Первая часть 551");
  await waitFor(() => messages("alpha").includes("Первая часть 551"), 8000);
  socket.terminate();
  await waitFor(() => app.hub.callSocket(id) === null);
  const back = await connect();
  back.send({ t: "call.accept", callId: id, meeting: true });
  back.phrase(id, "stalled", "Первая часть 551 и вторая 552.");
  await waitFor(() => messages("alpha").includes("и вторая 552."));
});

test("he taps another bird while he still speaks to the first: the phrase goes to the first, and its answer to that chat", async (t) => {
  const { app, threads, id, press, send, live, phrase, messages, part, floor } = await oneServer(t);
  send({ t: "call.hearing", callId: id, stream: "tail" });
  live(id, "tail", "Альфа, закрой ");
  assert.equal((await press("beta")).error, undefined);
  live(id, "tail", "задачу 601.");
  phrase(id, "tail", "Альфа, закрой задачу 601.");
  await waitFor(() => messages("alpha").includes("закрой задачу 601."));
  assert.match(messages("alpha"), /just before the call moved on to .*He no longer hears you/);
  assert.equal(floor().activeSpeaker.agentId, "beta");
  assert.doesNotMatch(messages("beta"), /601/);
  assert.ok(part("alpha").some((text) => text.includes("601")));
  app.fake.reply(threads.alpha, "Закрыл 602.");
  await app.supervisor.pollCalls();
  await app.supervisor.poll();
  await waitFor(() => app.store.recentMessages("alpha", 50).some((message) => message.kind === "text" && String(message.body.text).includes("602")));
  assert.deepEqual(app.store.eventsOfKinds(["floor-error"], 10), []);
});

test("he hangs up while his last phrase is still being recognised: the bird he said it to gets it, also the one he had just left", async (t) => {
  const pending: (() => void)[] = [];
  const { app, calls, threads, id, speak, press, send, messages, floor } = await oneServer(t, () => new Promise<void>((ok) => pending.push(ok)));
  const finish = async (...birds: Bird[]) => {
    for (const bird of birds) app.fake.reply(threads[bird], "Понял.");
    await app.supervisor.poll();
  };
  await press("beta");
  const from = floor().floorVersion;
  speak("Бете медленно 651.");
  await press("alpha");
  speak("Альфе медленно 652.");
  send({ t: "call.end", callId: id });
  await waitFor(() => calls.get(id)?.status === "ended");
  assert.ok(from < floor().floorVersion);
  assert.doesNotMatch(messages("alpha") + messages("beta"), /65[12]/);
  assert.equal(pending.length, 2);
  for (const release of pending.splice(0)) release();
  await waitFor(() => messages("beta").includes("651"));
  await finish("alpha", "beta");
  await waitFor(() => messages("alpha").includes("652"));
  assert.doesNotMatch(messages("alpha"), /651/);
  assert.doesNotMatch(messages("beta"), /652/);
  assert.match(messages("alpha"), /His last words before the call ended, unanswered: «Альфе медленно 652\.»\n.*The call is over/);
  await finish("alpha", "beta");
  send({ t: "call.start", agentId: "alpha", meeting: true, clientId: "next" });
  const next = await waitFor(() => [...app.store.recentMessages("alpha", 50)].reverse().find((message) => message.kind === "call" && message.body.status === "active")?.body.callId as string | undefined);
  await waitFor(() => calls.get(next)?.floor);
  await press("beta", next);
  speak("Бете медленно 653.", 2, next);
  await waitFor(() => pending.length === 1);
  send({ t: "call.end", callId: next });
  await waitFor(() => calls.get(next)?.status === "ended");
  pending.shift()!();
  await calls.settled(next);
  await finish("beta");
  await waitFor(() => messages("beta").includes("653"));
  assert.match(messages("beta"), /His last words before the call ended, unanswered: «Бете медленно 653\.»/);
  assert.doesNotMatch(messages("alpha"), /653/);
});

test("the second bird says goodbye: the whole call ends, and each bird that was on the line is told once", async (t) => {
  const { app, calls, threads, id, speak, messages } = await oneServer(t);
  speak("Бета, проверь сборку 701.");
  await waitFor(() => messages("beta").includes("сборку 701"));
  app.fake.reply(threads.beta, "Готово, пока.\n[[hangup]]");
  await app.supervisor.pollCalls();
  await waitFor(() => calls.get(id)?.status === "ended", 8000);
  await waitFor(() => messages("beta").includes("The call is over."));
  for (const bird of ["alpha", "beta"] as const) assert.equal(messages(bird).split("The call is over.").length, 2, bird);
  assert.deepEqual(app.store.eventsOfKinds(["floor-error"], 10), []);
});

test("a bird that is not on the line calls him during a meeting: its reason is in its chat, not only a raised hand", async (t) => {
  const { app, calls, press } = await oneServer(t);
  await press("beta");
  calls.ring("alpha", "Сборка 801 упала");
  await waitFor(() => app.store.recentMessages("alpha", 50).some((message) => message.kind === "text" && String(message.body.text).includes("Сборка 801 упала")));
});
