import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, describe, test } from "node:test";
import { renderChatLine, tickOf } from "../server/agents.ts";
import { CallSockets, Liveness, movedFrame, RecentKeys } from "../server/delivery.ts";
import { FakeT3 } from "../server/t3/fake.ts";
import { AUDIO_MAX_BYTES } from "../server/files.ts";
import { CREW_MESSAGES } from "../server/protocol.ts";
import { boot, Clock, fakeVoice, fixture, m4a, makeApp, png, type TestApp, sentTo, unstamp, userMessages } from "./helpers.ts";

describe("Liveness and call sockets", () => {
  test("sweep pings live sockets and drops those silent for 60 s", () => {
    let now = 0;
    const live = new Liveness<string>({ clock: () => now });
    live.track("a");
    live.track("b");
    now = 30_000;
    live.touch("a");
    now = 61_000;
    assert.deepEqual(live.sweep(), { ping: ["a"], drop: ["b"] });
    assert.equal(live.size, 1);
    live.touch("b");
    assert.equal(live.size, 1, "a dropped socket is not revived by touch");
    now = 200_000;
    assert.deepEqual(live.sweep(), { ping: [], drop: ["a"] });
  });

  test("recent keys remember the last ones up to their bound and forget the oldest first", () => {
    const keys = new RecentKeys(3);
    for (const key of ["a1b2c3d4:0", "a1b2c3d4:1", "a1b2c3d4:2"]) keys.add(key);
    assert.deepEqual(["a1b2c3d4:0", "a1b2c3d4:1", "a1b2c3d4:2", "e5f6a7b8:0"].map((key) => keys.has(key)), [true, true, true, false]);
    keys.add("e5f6a7b8:0");
    assert.deepEqual(["a1b2c3d4:0", "a1b2c3d4:1", "a1b2c3d4:2", "e5f6a7b8:0"].map((key) => keys.has(key)), [false, true, true, true]);
  });

  test("binding a call to another socket returns the previous one for call.moved", () => {
    const sockets = new CallSockets<string>();
    assert.equal(sockets.bind("c1", "tab1"), null);
    assert.equal(sockets.bind("c1", "tab1"), null);
    assert.equal(sockets.bind("c1", "tab2"), "tab1");
    assert.deepEqual(movedFrame("c1"), { t: "call.moved", callId: "c1" });
    sockets.bind("c2", "tab2");
    assert.deepEqual(sockets.release("tab2").sort(), ["c1", "c2"]);
    assert.equal(sockets.get("c1"), null);
  });
});

describe("intake: acks and duplicate frames", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("send is acked before the work runs; a re-sent frame is acked again and ignored", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const first = app.actions.intake({ t: "send", agentId: "alpha", text: "Привет", clientId: "c-1" });
    assert.deepEqual(first.ack, { t: "ack", clientId: "c-1" });
    assert.equal(sentTo(app, alpha).length, 0, "nothing happens before run()");
    await first.run();
    const again = app.actions.intake({ t: "send", agentId: "alpha", text: "Привет", clientId: "c-1" });
    assert.deepEqual(again.ack, { t: "ack", clientId: "c-1" });
    assert.equal(again.duplicate, true);
    await again.run();
    const mine = app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei");
    assert.equal(mine.length, 1);
    assert.equal(mine[0]!.body.clientId, "c-1");
    assert.deepEqual(sentTo(app, alpha), ["[Andrei · text]\nПривет"]);
  });

  test("a reply carries a quote of the original in the chat and to the agent; a reply to another agent's message is sent as plain text", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const agentText = app.chat.post("alpha", "agent", "text", { text: "**План** готов:\n\n- шаг `один`\n- шаг два", via: "text" });
    const other = app.chat.post("beta", "agent", "text", { text: "чужое", via: "text" });
    await app.actions.intake({ t: "send", agentId: "alpha", text: "Делай второй шаг", clientId: "r-1", replyTo: agentText.id }).run();
    const mine = app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei");
    assert.deepEqual(mine[0]!.body.replyTo, { id: agentText.id, role: "agent", text: "План готов: - шаг один - шаг два" });
    const sent = sentTo(app, alpha).at(-1)!;
    assert.equal(renderChatLine(mine[0]!, () => "T"), "T · Andrei (in reply to «План готов: - шаг один - шаг два»): Делай второй шаг");
    assert.match(sent, /^\[Andrei · text\]\n\(he replies to your message of \w{3} \d{4}-\d{2}-\d{2} \d{2}:\d{2}: «План готов: - шаг один - шаг два»\)\nДелай второй шаг$/);
    app.fake.reply(alpha, "[[topic: t]]\nок");
    await app.actions.intake({ t: "voice.message", agentId: "alpha", mime: "audio/webm", clientId: "r-2", replyTo: mine[0]!.id }, Buffer.from("FAKE:и третий")).run();
    const voice = app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei").at(-1)!;
    assert.deepEqual(voice.body.replyTo, { id: mine[0]!.id, role: "andrei", text: "Делай второй шаг" });
    assert.match(sentTo(app, alpha).at(-1)!, /^\[Andrei · voice message\]\n\(he replies to his own message of [^:]+:\d{2}: «Делай второй шаг»\)\nи третий$/);
    app.fake.reply(alpha, "[[topic: t]]\nок");
    await app.actions.intake({ t: "send", agentId: "alpha", text: "мимо", clientId: "r-3", replyTo: other.id }).run();
    const plain = app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei").at(-1)!;
    assert.equal(plain.body.replyTo, undefined);
    assert.equal(sentTo(app, alpha).at(-1), "[Andrei · text]\nмимо");
    const long = app.chat.post("alpha", "agent", "text", { text: "а".repeat(400), via: "text" });
    assert.equal(app.actions.replyRef("alpha", long.id)!.text.length, 280);
    assert.equal(app.actions.replyRef("alpha", "nope"), null);
  });

  test("attachments: shown in the chat, listed to the agent by path, images handed to T3; text may be empty; another agent's upload is refused", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const shot = app.files.save("alpha", "shot.png", "image/png", png(1600, 900));
    const log = app.files.save("alpha", "build.log", "text/plain", Buffer.from("error: boom"));
    const theirs = app.files.save("beta", "x.png", "image/png", png(10, 10));
    assert.deepEqual(app.actions.intake({ t: "send", agentId: "alpha", text: "смотри", clientId: "f-0", attachments: [theirs.id] }).ack, { t: "ack", clientId: "f-0", error: "An attachment wasn’t found. Attach it again." });
    const intake = app.actions.intake({ t: "send", agentId: "alpha", text: "Вот что падает", clientId: "f-1", attachments: [shot.id, log.id] });
    assert.deepEqual(intake.ack, { t: "ack", clientId: "f-1" });
    await intake.run();
    const message = app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei").at(-1)!;
    assert.deepEqual(message.body.attachments, [
      { id: shot.id, name: "shot.png", mime: "image/png", size: 33, width: 1600, height: 900 },
      { id: log.id, name: "build.log", mime: "text/plain", size: 11 },
    ]);
    assert.equal(app.files.get(shot.id)!.messageId, message.id);
    const shotPath = app.files.pathOf(shot);
    const logPath = app.files.pathOf(log);
    assert.equal(sentTo(app, alpha).at(-1), `[Andrei · text]\n(attached: ${shotPath})\n(attached: ${logPath})\nВот что падает`);
    assert.deepEqual(app.fake.images.at(-1)!.images.map((image) => image.path), [shotPath], "only the picture goes to T3 as an image");
    assert.equal(app.store.events("images-attached").length, 1);
    assert.equal(renderChatLine(message, () => "T", new Set(), app.agents.filesDir()), `T · Andrei: Вот что падает (attached: ${shotPath}, ${logPath})`);
    app.fake.reply(alpha, "[[topic: t]]\nок");
    await app.actions.intake({ t: "send", agentId: "alpha", text: "", clientId: "f-2", attachments: [log.id] }).run();
    assert.equal(sentTo(app, alpha).at(-1), `[Andrei · text]\n(attached: ${logPath})`);
    const bare = app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei").at(-1)!;
    assert.equal(bare.body.text, "");
    assert.equal(app.actions.replyRef("alpha", bare.id)!.text, "build.log");
    app.fake.imagesRefused = "sent through the T3 CLI, which takes no attachments";
    await app.actions.intake({ t: "send", agentId: "alpha", text: "ещё раз", clientId: "f-3", attachments: [shot.id] }).run();
    assert.match(sentTo(app, alpha).at(-1)!, /\(attached: .*shot\.png\)\nещё раз$/);
    assert.equal(app.store.events("images-path-only").length, 1);
    assert.deepEqual(app.fake.steered, [], "a message with a picture is never steered into the running turn: a steer cannot hand T3 an image");
  });

  test("a recording waits for its transcript, Andrei's later words wait behind it, reports do not; the agent gets the recording and the transcript by path", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const upload = async (name: string, bytes: Buffer) => {
      const saved = await app.files.saveStream("alpha", name, "audio/x-m4a", (async function* () {
        yield bytes;
      })(), AUDIO_MAX_BYTES);
      assert.ok(typeof saved === "object");
      return saved;
    };
    const memo = await upload("Новая запись 12.m4a", m4a(125.4, "[wait 200] Привет, это планёрка. Решили выпускать в пятницу. | Хорошо, я беру тесты."));
    assert.equal(memo.duration, 125.4);
    const before = sentTo(app, alpha).length;
    await app.actions.intake({ t: "send", agentId: "alpha", text: "Разбери запись", clientId: "a-1", attachments: [memo.id] }).run();
    const posted = app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei").at(-1)!;
    assert.deepEqual(posted.body.attachments[0].transcript, { state: "pending" });
    await app.actions.intake({ t: "send", agentId: "alpha", text: "И ещё: тесты важнее", clientId: "a-2" }).run();
    await app.agents.sendToAgent("alpha", "[Sub-agent t-9 «tests» · turn ended · completed]\nготово", "subagent-event");
    assert.deepEqual(sentTo(app, alpha).slice(before), ["[Sub-agent t-9 «tests» · turn ended · completed]\nготово"], "only the report goes while the transcript is being made");
    assert.equal(app.store.agent("alpha")!.delivered_up_to ?? null, null);
    await app.transcripts.idle();
    await app.agents.kick("alpha");
    const done = app.store.message(posted.id)!.body.attachments[0];
    assert.equal(done.transcript.state, "done");
    assert.equal(done.transcript.name, "Новая запись 12.transcript.md");
    assert.deepEqual({ ...done.transcript, id: "" }, { state: "done", id: "", name: "Новая запись 12.transcript.md", words: 11, language: "ru", speakers: 2, duration: 5.5 });
    const transcriptPath = app.files.pathOf({ id: done.transcript.id, name: done.transcript.name });
    assert.equal(app.files.get(done.transcript.id)!.messageId, posted.id);
    assert.equal(
      readFileSync(transcriptPath, "utf8"),
      "# Transcript of Новая запись 12.m4a\n\n- Length: 00:05\n- Language: Russian\n- Speakers: 2 (told apart by the transcriber, who may mix them up)\n- Words: 11\n\n[00:00] Speaker 1: Привет, это планёрка. Решили выпускать в пятницу.\n\n[00:03] Speaker 2: Хорошо, я беру тесты.\n",
    );
    assert.deepEqual(sentTo(app, alpha).slice(before + 1), [
      `[Andrei · text]\n${CREW_MESSAGES.steered}\n(attached: ${app.files.pathOf(memo)})\n(transcript of Новая запись 12.m4a: ${transcriptPath} · 2 min · Russian · 2 speakers · 11 words)\nРазбери запись`,
      `[Andrei · text]\n${CREW_MESSAGES.steered}\nИ ещё: тесты важнее`,
    ], "both reach the report's running turn at once");
    assert.equal(renderChatLine(app.store.message(posted.id)!, () => "T", new Set(), app.agents.filesDir()), `T · Andrei: Разбери запись (attached: ${app.files.pathOf(memo)} with its transcript ${transcriptPath})`);
    assert.equal(app.store.events("transcribed").length, 1);

    app.fake.reply(alpha, "[[topic: t]]\nок");
    const broken = await upload("broken.m4a", m4a(60, "[fail]"));
    await app.actions.intake({ t: "send", agentId: "alpha", text: "", clientId: "a-3", attachments: [broken.id] }).run();
    await app.transcripts.idle();
    await app.agents.kick("alpha");
    assert.equal(sentTo(app, alpha).at(-1), `[Andrei · text]\n(attached: ${app.files.pathOf(broken)})\n(no transcript of broken.m4a: Transcription failed.)`);
    assert.equal(app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei").at(-1)!.body.attachments[0].transcript.state, "failed");
    assert.equal(app.store.events("transcribe-file-failed").length, 1);

    app.fake.reply(alpha, "[[topic: t]]\nок");
    const saveText = app.files.saveText.bind(app.files);
    app.files.saveText = () => {
      throw new Error("ENOSPC: no space left on device");
    };
    const unsaved = await upload("full-disk.m4a", m4a(60, "слова есть, места нет"));
    await app.actions.intake({ t: "send", agentId: "alpha", text: "", clientId: "a-3b", attachments: [unsaved.id] }).run();
    await app.transcripts.idle();
    await app.agents.kick("alpha");
    app.files.saveText = saveText;
    assert.equal(sentTo(app, alpha).at(-1), `[Andrei · text]\n(attached: ${app.files.pathOf(unsaved)})\n(no transcript of full-disk.m4a: Transcription failed.)`, "an error after the transcriber answered still lets the message go");
    assert.equal(app.files.get(unsaved.id)!.transcript?.state, "failed");

    app.fake.reply(alpha, "[[topic: t]]\nок");
    const marathon = await upload("conference.m4a", m4a(5 * 3600, "не должно расшифроваться"));
    await app.actions.intake({ t: "send", agentId: "alpha", text: "это просто сохрани", clientId: "a-4", attachments: [marathon.id] }).run();
    assert.equal(sentTo(app, alpha).at(-1), `[Andrei · text]\n(attached: ${app.files.pathOf(marathon)})\n(no transcript of conference.m4a: Longer than 4 hours: not transcribed.)\nэто просто сохрани`);
    assert.equal(app.store.events("transcribed").length, 1);
  });

  test("a transcript still being made when Crew stops is made again on the next start, and the held message then goes", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const saved = await app.files.saveStream("alpha", "memo.m4a", "audio/mp4", (async function* () {
      yield m4a(30, "[wait 60000] не дождёмся");
    })(), AUDIO_MAX_BYTES);
    assert.ok(typeof saved === "object");
    const before = sentTo(app, alpha).length;
    await app.actions.intake({ t: "send", agentId: "alpha", text: "вот", clientId: "r-1", attachments: [saved.id] }).run();
    await app.transcripts.stop();
    assert.equal(app.files.get(saved.id)!.transcript?.state, "pending");
    writeFileSync(app.files.pathOf(saved), m4a(30, "теперь дождались"));
    app.transcripts.resume();
    await app.transcripts.idle();
    await app.agents.kick("alpha");
    assert.equal(sentTo(app, alpha).length, before + 1);
    assert.match(sentTo(app, alpha).at(-1)!, /^\[Andrei · text\]\n\(attached: .*memo\.m4a\)\n\(transcript of memo\.m4a: .*memo\.transcript\.md · 30 s · Russian · 2 words\)\nвот$/);
  });

  test("a voice message carries the attachments; when the voice is not recognized the attachments still go", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const shot = app.files.save("alpha", "shot.png", "image/png", png(800, 600));
    await app.actions.intake({ t: "voice.message", agentId: "alpha", mime: "audio/webm", clientId: "v-1", attachments: [shot.id] }, Buffer.from("FAKE:вот тут кнопка съехала")).run();
    const voice = app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei").at(-1)!;
    assert.equal(voice.body.via, "voice");
    assert.equal(voice.body.attachments[0].id, shot.id);
    assert.equal(sentTo(app, alpha).at(-1), `[Andrei · voice message]\n(attached: ${app.files.pathOf(shot)})\nвот тут кнопка съехала`);
    const second = app.files.save("alpha", "second.png", "image/png", png(800, 600));
    await app.actions.intake({ t: "voice.message", agentId: "alpha", mime: "audio/webm", clientId: "v-2", attachments: [second.id] }, Buffer.from("FAKE:")).run();
    const kept = app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei").at(-1)!;
    assert.equal(kept.body.clientId, "v-2", "the page's pending bubble is settled by the message with the attachments");
    assert.equal(kept.body.attachments[0].id, second.id);
    assert.equal(sentTo(app, alpha).at(-1), `[Andrei · text]\n(attached: ${app.files.pathOf(second)})`);
    assert.ok(app.store.recentMessages("alpha", 50).some((m) => m.kind === "notice" && m.body.text === "No speech in the voice message." && m.body.clientId === undefined));
  });

  test("frames without a clientId still work but get no ack; invalid frames are acked with an error", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const plain = app.actions.intake({ t: "send", agentId: "alpha", text: "без id" });
    assert.equal(plain.ack, null);
    await plain.run();
    assert.equal(sentTo(app, alpha).length, 1);
    assert.deepEqual(app.actions.intake({ t: "send", agentId: "nobody", text: "x", clientId: "c-2" }).ack, { t: "ack", clientId: "c-2", error: "No such agent." });
    assert.deepEqual(app.actions.intake({ t: "send", agentId: "alpha", text: "  ", clientId: "c-3" }).ack, { t: "ack", clientId: "c-3", error: "The message is empty." });
  });

  test("an answer to an already answered card is acked and ignored", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const card = app.actions.ask("alpha", { task: "Рассылка", context: "", question: "Шлём?", recommendation: "Да, в пятницу", ifNoAnswer: "" });
    const qid = card.body.questionId;
    const first = app.actions.intake({ t: "answer", agentId: "alpha", questionId: qid, value: "yes", clientId: "a-1" });
    await first.run();
    const other = app.actions.intake({ t: "answer", agentId: "alpha", questionId: qid, value: "Нет", clientId: "a-2" });
    assert.deepEqual(other.ack, { t: "ack", clientId: "a-2" });
    await other.run();
    await app.actions.answer("alpha", qid, "Ещё раз нет");
    const answered = app.store.findQuestion("alpha", qid)!;
    assert.equal(answered.body.answer, "Да — принимаю рекомендацию: Да, в пятницу");
    assert.equal(answered.body.clientId, "a-1");
    assert.equal(sentTo(app, alpha).length, 1);
    assert.equal(app.store.events("answer-ignored").length, 2);
  });

  test("voice.message is acked before transcription; a failed transcription leaves a notice with the clientId", async () => {
    let release!: () => void;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    let fail = false;
    app = makeApp({
      overrides: {
        voice: {
          async transcribe(audio: Buffer) {
            await slow;
            if (fail) throw new Error("stt unavailable");
            return fakeVoice.transcribe(audio, "audio/webm");
          },
          speak: fakeVoice.speak,
        },
      },
    });
    const { alpha } = await boot(app);
    const intake = app.actions.intake({ t: "voice.message", agentId: "alpha", mime: "audio/webm", clientId: "v-1" }, Buffer.from("FAKE:голосом"));
    assert.deepEqual(intake.ack, { t: "ack", clientId: "v-1" });
    const work = intake.run();
    release();
    await work;
    const mine = app.store.recentMessages("alpha", 50).find((m) => m.role === "andrei")!;
    assert.deepEqual(mine.body, { text: "голосом", via: "voice", clientId: "v-1", language: "ru" });
    assert.equal(sentTo(app, alpha).at(-1), "[Andrei · voice message]\nголосом");
    fail = true;
    await app.actions.intake({ t: "voice.message", agentId: "alpha", mime: "audio/webm", clientId: "v-2" }, Buffer.from("FAKE:x")).run();
    const notice = app.store.recentMessages("alpha", 50).filter((m) => m.kind === "notice").at(-1)!;
    assert.equal(notice.body.clientId, "v-2");
    assert.equal(notice.body.text, "Couldn’t recognize the voice message. Try again.");
    assert.ok(app.store.events("transcribe-failed").some((e) => /stt unavailable/.test(JSON.stringify(e.detail))), "the detail stays in events");
    const dup = app.actions.intake({ t: "voice.message", agentId: "alpha", mime: "audio/webm", clientId: "v-1" }, Buffer.from("FAKE:голосом"));
    assert.equal(dup.duplicate, true);
    assert.deepEqual(app.actions.intake({ t: "voice.message", agentId: "alpha", mime: "audio/webm", clientId: "v-3" }, null).ack, { t: "ack", clientId: "v-3", error: "The recording is empty." });
  });

  test("a voice answer to an already answered card becomes a normal voice message", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const card = app.actions.ask("alpha", { task: "T", context: "", question: "Q?", recommendation: "R", ifNoAnswer: "" });
    await app.actions.answer("alpha", card.body.questionId, "yes");
    app.fake.reply(alpha, "[[topic: t]]\nок");
    await app.actions.intake({ t: "voice.message", agentId: "alpha", mime: "audio/webm", clientId: "v-9", questionId: card.body.questionId }, Buffer.from("FAKE:и ещё")).run();
    assert.equal(sentTo(app, alpha).at(-1), "[Andrei · voice message]\nи ещё");
  });

  test("call.start is acked with the call id it created or joined", async () => {
    app = makeApp();
    await boot(app);
    const first = app.actions.intake({ t: "call.start", agentId: "alpha", clientId: "s-1" });
    assert.ok(first.callId);
    assert.deepEqual(first.ack, { t: "ack", clientId: "s-1", callId: first.callId });
    const again = app.actions.intake({ t: "call.start", agentId: "alpha", clientId: "s-1" });
    assert.equal(again.duplicate, true);
    assert.deepEqual(again.ack, { t: "ack", clientId: "s-1", callId: first.callId });
    assert.equal(app.stub.log.filter((line) => line === "start alpha").length, 1);
  });

  test("accepted client ids survive a restart", async () => {
    const fx = fixture();
    const clock = new Clock();
    const fake = new FakeT3({ now: clock.now });
    const first = makeApp({ fx, clock, fake });
    await boot(first);
    await first.actions.intake({ t: "send", agentId: "alpha", text: "один", clientId: "r-1" }).run();
    await first.stop();
    app = makeApp({ fx, clock, fake });
    assert.equal(app.actions.intake({ t: "send", agentId: "alpha", text: "один", clientId: "r-1" }).duplicate, true);
  });
});

describe("crew close and stale calls", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("closeQuestion marks the card answered in conversation; an answered or unknown card is an error", async () => {
    app = makeApp();
    await boot(app);
    const card = app.actions.ask("alpha", { task: "T", context: "", question: "Q?", recommendation: "R", ifNoAnswer: "" });
    const closed = app.actions.closeQuestion("alpha", card.body.questionId, "Андрей ответил голосом: да");
    assert.equal(closed.body.status, "answered");
    assert.equal(closed.body.answer, "Андрей ответил голосом: да");
    assert.equal(closed.body.closedBy, "chat");
    assert.ok(closed.body.answeredAt);
    assert.equal(app.supervisor.agentView("alpha").openQuestions, 0);
    assert.throws(() => app.actions.closeQuestion("alpha", card.body.questionId, "ещё"), /is already answered/);
    assert.throws(() => app.actions.closeQuestion("alpha", "q99999", "x"), /no question q99999/);
    const other = app.actions.ask("alpha", { task: "T2", context: "", question: "Q2?", recommendation: "R", ifNoAnswer: "" });
    assert.throws(() => app.actions.closeQuestion("alpha", other.body.questionId, " "), /--answer <text> is required/);
    await app.actions.answer("alpha", other.body.questionId, "yes");
    assert.equal(app.store.findQuestion("alpha", other.body.questionId)!.body.closedBy, "card");
  });

  test("calls left ringing or active by a restart are closed and the agent is told", async () => {
    const fx = fixture();
    const clock = new Clock();
    const fake = new FakeT3({ now: clock.now });
    const first = makeApp({ fx, clock, fake });
    const { alpha } = await boot(first);
    first.store.addMessage("alpha", "agent", "call", { callId: "cR", direction: "out", status: "ringing", reason: "Нужен логин", startedAt: clock.now().toISOString(), transcript: [] });
    first.store.addMessage("alpha", "andrei", "call", { callId: "cA", direction: "in", status: "active", reason: null, startedAt: clock.now().toISOString(), transcript: [] });
    await first.stop();
    app = makeApp({ fx, clock, fake });
    await app.agents.kick("alpha");
    assert.equal(app.store.findCall("cR")!.body.status, "missed");
    assert.equal(app.store.findCall("cA")!.body.status, "ended");
    const missedReason = app.store.recentMessages("alpha", 50).find((m) => m.kind === "text" && m.body.urgent === true);
    assert.match(missedReason!.body.text, /Нужен логин/);
    assert.equal(sentTo(app, alpha).length, 1, "the call end waits until the thread is free");
    app.fake.reply(alpha, "(silent)");
    await app.supervisor.poll();
    const told = sentTo(app, alpha);
    assert.match(told[0]!, /^\[Andrei · missed the call\]\nCall reason: Нужен логин/);
    assert.equal(told[1]!.replace(/^\[Andrei · call ended[^\]]*\]/, ""), `\nThe call is over (Crew restarted during it). ${CREW_MESSAGES.afterCall}`);
    assert.equal(app.store.send(app.fake.runs(alpha).at(-1)!.runId)?.source, "call-control");
  });
});

describe("delivery ticks: deliveredUpTo and readUpTo", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  const ticks = (agentId = "alpha") => {
    const view = app.supervisor.agentView(agentId);
    return [view.deliveredUpTo, view.readUpTo];
  };

  test("a send carries the newest of his messages in it: texts, voice messages and card answers; events and call words carry none", () => {
    const card = (questionId: string) => (questionId === "q7" ? 7 : null);
    const batch = [
      { source: "andrei-text", payload: { messageId: 5 } },
      { source: "subagent-event", payload: { messageId: 50 } },
      { source: "answer", payload: { questionId: "q7" } },
      { source: "andrei-voice", payload: { messageId: 9 } },
      { source: "andrei-call", payload: { messageId: 99 } },
    ];
    assert.equal(tickOf(batch, card), 9);
    assert.equal(tickOf(batch.slice(0, 3), card), 7);
    assert.equal(tickOf([{ source: "answer", payload: { questionId: "q404" } }], card), null);
    assert.equal(tickOf([{ source: "watchdog", payload: {} }, { source: "andrei-call", payload: { text: "x" } }], card), null);
  });

  test("a text is delivered once T3 accepts the send and read once its run starts; a voice message the same", async () => {
    app = makeApp();
    await boot(app);
    assert.deepEqual(ticks(), [null, null], "no message from him yet");
    const { message } = await app.actions.andreiText("alpha", "Привет");
    assert.deepEqual(ticks(), [message.id, null]);
    await app.supervisor.poll();
    assert.deepEqual(ticks(), [message.id, message.id]);
    assert.deepEqual(ticks("beta"), [null, null]);
    app.fake.reply(app.store.agent("alpha")!.current_thread_id!, "Привет!");
    await app.supervisor.poll();
    const voice = (await app.actions.andreiVoice("alpha", Buffer.from("FAKE:и голосом"), "audio/webm"))!;
    assert.deepEqual(ticks(), [voice.id, message.id]);
    await app.supervisor.poll();
    assert.deepEqual(ticks(), [voice.id, voice.id]);
  });

  test("messages T3 refused stay sent; when T3 takes them, the waiting ones move together", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.fake.failNextSend = "t3 thread send failed (exit 1): connection refused";
    const first = (await app.actions.andreiText("alpha", "первое")).message;
    const second = (await app.actions.andreiText("alpha", "второе")).message;
    assert.equal(app.store.outbox("alpha").length, 2);
    assert.deepEqual(ticks(), [null, null]);
    app.clock.advance(31_000);
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, alpha).slice(-2), ["[Andrei · text]\nпервое", `[Andrei · text]\n${CREW_MESSAGES.steered}\nвторое`]);
    assert.deepEqual(ticks(), [second.id, second.id], "the second went into the first one's running turn, so the agent has both");
    app.fake.reply(alpha, "ответ");
    await app.supervisor.poll();
    assert.deepEqual(ticks(), [second.id, second.id]);
  });

  test("a card answer moves the watermarks to the card; an answer to an older card never moves them back", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const older = app.actions.ask("alpha", { task: "Старое", context: "", question: "Ну?", recommendation: "Да", ifNoAnswer: "" });
    const card = app.actions.ask("alpha", { task: "Рассылка", context: "", question: "Шлём?", recommendation: "Да, в пятницу", ifNoAnswer: "" });
    await app.actions.answer("alpha", card.body.questionId, "yes");
    assert.deepEqual(ticks(), [card.id, null]);
    await app.supervisor.poll();
    assert.deepEqual(ticks(), [card.id, card.id]);
    app.fake.reply(alpha, "ок");
    await app.supervisor.poll();
    const { message } = await app.actions.andreiText("alpha", "и ещё");
    await app.actions.answer("alpha", older.body.questionId, "Нет");
    assert.equal(sentTo(app, alpha).at(-1), `[Andrei · answer · question ${older.body.questionId} · task «Старое»]\n${CREW_MESSAGES.steered}\nНет`);
    assert.deepEqual(ticks(), [message.id, card.id]);
    await app.supervisor.poll();
    assert.deepEqual(ticks(), [message.id, message.id]);
    app.fake.reply(alpha, "понял");
    await app.supervisor.poll();
    assert.deepEqual(ticks(), [message.id, message.id]);
  });

  test("a message sent while the context is being replaced stays sent until the new context carries it", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.fake.setTokens(alpha, 300_000);
    await app.supervisor.poll();
    assert.match(sentTo(app, alpha).at(-1)!, /^\[Crew · prepare for context refresh\]/);
    const { message } = await app.actions.andreiText("alpha", "пока ты записываешь");
    await app.supervisor.poll();
    assert.deepEqual(ticks(), [null, null]);
    app.fake.reply(alpha, "[[topic: general]]\n(silent)");
    await app.supervisor.poll();
    const fresh = app.store.agent("alpha")!.current_thread_id!;
    assert.notEqual(fresh, alpha);
    assert.match(userMessages(app, fresh)[0]!, /\[Andrei · text\]\nпока ты записываешь$/);
    assert.deepEqual(ticks(), [message.id, null]);
    await app.supervisor.poll();
    assert.deepEqual(ticks(), [message.id, message.id]);
  });

  test("a message steered into the running turn is delivered and read at once; words said in a call move nothing", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nпервое"), "audio/wav");
    await app.supervisor.poll();
    assert.deepEqual(ticks(), [null, null], "call words get no ticks");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nи второе"), "audio/wav");
    assert.equal(app.fake.steered.length, 1);
    assert.deepEqual(ticks(), [null, null]);
    app.fake.reply(alpha, "Да.");
    app.stub.finish(call.id, "ended");
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «Тесты» · turn ended · completed]\nготово", "subagent-event");
    await app.supervisor.poll();
    const merged = app.chat.post("alpha", "andrei", "text", { text: "ссылку кидаю текстом", via: "text" });
    const result = await app.agents.sendToAgent("alpha", "[Andrei · text]\nссылку кидаю текстом", "andrei-text", { payload: { messageId: merged.id } });
    assert.deepEqual(result, { ok: true, runId: null, queued: false, merged: true, into: app.fake.activeRun(alpha)!.runId });
    assert.deepEqual(ticks(), [merged.id, merged.id]);
    app.fake.steerPlaceholder = true;
    const placeholder = app.chat.post("alpha", "andrei", "text", { text: "и ещё одно", via: "text" });
    const second = await app.agents.sendToAgent("alpha", "[Andrei · text]\nи ещё одно", "andrei-text", { payload: { messageId: placeholder.id } });
    assert.ok(second.ok && second.runId, "T3 recorded a placeholder run");
    assert.equal(app.fake.steered.length, 3);
    assert.deepEqual(ticks(), [placeholder.id, placeholder.id]);
  });
});
