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

async function oneServer(t: TestContext) {
  const port = await freePort();
  const app = makeApp({ env: { CREW_PORT: String(port) }, overrides: { calls: (deps) => new CallManager({ ...deps, voice: fakeVoice }) } });
  t.after(() => app.cleanup());
  await app.listen();
  const threads = await boot(app);
  const calls = app.calls as CallManager;
  const connect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    t.after(() => socket.terminate());
    const frames: any[] = [];
    socket.on("message", (chunk, binary) => {
      if (!binary) frames.push(JSON.parse(chunk.toString()));
    });
    await waitFor(() => frames.some((frame) => frame.t === "snapshot"));
    return { socket, frames, send: (frame: object) => socket.send(JSON.stringify(frame)) };
  };
  const { socket, frames, send } = await connect();
  send({ t: "call.start", agentId: "alpha", meeting: true, clientId: "start" });
  const { id } = await waitFor(() => frames.find((frame) => frame.t === "call" && frame.call.floor)?.call as CallView | undefined);
  const floor = () => calls.get(id)!.floor!;
  let made = 0;
  const speak = (text: string, floorVersion = floor().floorVersion) => {
    send({ t: "call.utterance", callId: id, stream: `phrase-${(made += 1)}`, floorVersion });
    socket.send(Buffer.from(`FAKE:${text}`));
  };
  const press = async (agentId: Bird) => {
    const clientId = `press-${(made += 1)}`;
    send({ t: "call.switch", callId: id, to: { agentId }, clientId });
    return waitFor(() => frames.find((frame) => frame.t === "ack" && frame.clientId === clientId));
  };
  const messages = (bird: Bird) => sentTo(app, threads[bird]).join("\n");
  const row = (bird: Bird) => app.store.recentMessages(bird, 50).find((message) => message.kind === "call");
  const part = (bird: Bird) => ((row(bird)?.body.transcript ?? []) as { text: string }[]).map((line) => line.text);
  const remembered = (bird: Bird) => {
    const message = row(bird);
    return message ? renderChatLine(message, (iso) => iso, new Set()) : null;
  };
  return { app, calls, threads, id, floor, frames, speak, press, messages, part, remembered, send, connect, socket };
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

test("a phrase he had not finished goes to the bird he said it to, when he switches and when he hangs up", async (t) => {
  const { calls, id, speak, press, messages, part, floor } = await oneServer(t);
  const held = (text: string) => speak(`${text} и`);
  held("Начало для альфы 301");
  await new Promise((ok) => setTimeout(ok, 50));
  assert.equal((await press("beta")).error, undefined);
  await waitFor(() => messages("alpha").includes("альфы 301"));
  assert.equal(floor().activeSpeaker.agentId, "beta");
  held("Начало для беты 302");
  await new Promise((ok) => setTimeout(ok, 50));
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
