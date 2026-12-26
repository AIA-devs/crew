import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { CREW_MESSAGES } from "../server/protocol.ts";
import { steeredSubText } from "../server/subagents.ts";
import { RESUME_TEXT } from "../server/supervisor.ts";
import { type SendOptions, T3ReadError } from "../server/t3/types.ts";
import { TEXT } from "../server/texts.ts";
import { boot, makeApp, type TestApp, sentTo, unstamp, userMessages, startSub } from "./helpers.ts";

function texts(app: TestApp, agentId: string): string[] {
  return app.store
    .recentMessages(agentId, 100)
    .filter((m) => m.kind === "text" && m.role === "agent")
    .map((m) => m.body.text);
}

function notices(app: TestApp, agentId: string): string[] {
  return app.store
    .recentMessages(agentId, 100)
    .filter((m) => m.kind === "notice")
    .map((m) => m.body.text);
}

function gate(): { wait: Promise<void>; open(): void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

describe("run handling", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("a read error inside a handler leaves the run unprocessed until the next poll", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Привет");
    app.fake.reply(alpha, "Ответ");
    const original = app.fake.finalAnswers.bind(app.fake);
    let failures = 1;
    app.fake.finalAnswers = (runId: string) => {
      if (failures-- > 0) throw new T3ReadError("T3 database: database is locked");
      return original(runId);
    };
    await app.supervisor.poll();
    const run = app.fake.runs(alpha).at(-1)!;
    assert.equal(app.store.isProcessed(run.runId), false);
    assert.deepEqual(texts(app, "alpha"), []);
    assert.equal(app.hub.bannerFrame().text, TEXT.t3Unreadable);
    await app.supervisor.poll();
    assert.equal(app.store.isProcessed(run.runId), true);
    assert.deepEqual(texts(app, "alpha"), ["Ответ"]);
    assert.equal(app.hub.bannerFrame().text, "");
  });

  test("during a call only the caller's thread is polled fast, and a send process is kept warm for it", async () => {
    app = makeApp();
    const { alpha, beta } = await boot(app);
    await app.supervisor.poll();
    assert.deepEqual([...app.fake.warm], [], "no warm process without a call");
    await app.supervisor.pollCalls();
    const call = app.stub.start("alpha");
    await app.supervisor.pollCalls();
    assert.deepEqual([...app.fake.warm], [alpha], "the caller's thread gets a warm send process");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nкак дела?"), "audio/wav");
    assert.deepEqual([...app.fake.warm], [alpha], "a new one replaces the process the send used");
    await app.actions.andreiText("beta", "текст");
    app.fake.reply(beta, "ответ бете");
    app.fake.reply(alpha, "Всё хорошо.");
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.replies, [{ callId: call.id, text: "Всё хорошо." }], "the call reply is handed over by the fast poll");
    assert.deepEqual(texts(app, "beta"), [], "other agents wait for the normal poll");
    app.stub.end(call.id);
    await app.supervisor.poll();
    assert.deepEqual([...app.fake.warm], [], "the warm process is dropped when the call ends");
    assert.deepEqual(texts(app, "beta"), ["ответ бете"]);
  });

  test("in a call, text the agent writes before its tools is spoken during the turn, and not again at its end", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nзапусти проверку"), "audio/wav");
    app.fake.narrate(alpha, "[[topic: checks]]\nДа, запускаю в фоне.");
    await app.supervisor.pollCalls();
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims, [{ callId: call.id, text: "[[topic: checks]]\nДа, запускаю в фоне." }], "spoken once while the turn runs");
    app.fake.reply(alpha, "Запустил, скажу, когда будет готово.");
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.replies, [{ callId: call.id, text: "Запустил, скажу, когда будет готово." }]);
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nок"), "audio/wav");
    app.fake.narrate(alpha, "Хорошо.");
    await app.supervisor.pollCalls();
    app.fake.reply(alpha, null);
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.replies.at(-1), { callId: call.id, text: "(silent)" }, "a final text already spoken is not said twice");
    assert.deepEqual(texts(app, "alpha").at(-1), "Хорошо.");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nа тесты?"), "audio/wav");
    app.fake.narrate(alpha, "The user asks about the tests, I should check", { thinking: true });
    const streamed = app.fake.narrate(alpha, "[[topic: checks]]\nТесты зелёные. Осталось", { streaming: true });
    await app.supervisor.pollCalls();
    app.fake.stream(alpha, streamed, "[[topic: checks]]\nТесты зелёные. Осталось два упавших. Чи");
    await app.supervisor.pollCalls();
    await app.supervisor.pollCalls();
    app.fake.stream(alpha, streamed, "[[topic: checks]]\nТесты зелёные. Осталось два упавших. Чиню.", false);
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.slice(2).map((entry) => entry.text), ["[[topic: checks]]\nТесты зелёные.", " Осталось два упавших.", " Чиню."], "finished sentences are spoken while the text is still being written; thinking never is");
    app.fake.reply(alpha, null);
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.replies.at(-1), { callId: call.id, text: "(silent)" });
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nи?"), "audio/wav");
    const last = app.fake.narrate(alpha, "Проверил. Всё в поря", { streaming: true });
    await app.supervisor.pollCalls();
    app.fake.stream(alpha, last, "Проверил. Всё в порядке, пока!\n[[hangup]]", false);
    app.fake.reply(alpha, null);
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.at(-1)!.text, "Проверил.");
    assert.deepEqual(app.stub.replies.at(-1), { callId: call.id, text: "Всё в порядке, пока!\n[[hangup]]" }, "a run that ends mid-message hands over only the rest");
    assert.deepEqual(texts(app, "alpha").slice(-2), ["Тесты зелёные. Осталось два упавших. Чиню.", "Проверил. Всё в порядке, пока!"]);
    const heard = app.stub.interims.length;
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nугу"), "audio/wav");
    const thought = app.fake.narrate(alpha, "[[topic: general]]\nОн просто соглашается.\n\n(sil", { streaming: true });
    await app.supervisor.pollCalls();
    app.fake.stream(alpha, thought, "[[topic: general]]\nОн просто соглашается.\n\n(silent)", false);
    await app.supervisor.pollCalls();
    app.fake.reply(alpha, null);
    await app.supervisor.pollCalls();
    assert.equal(app.stub.interims.length, heard, "a sentence followed by (silent) is not spoken while it is written");
    assert.deepEqual(app.stub.replies.at(-1), { callId: call.id, text: "(silent)" });
    assert.deepEqual(texts(app, "alpha").at(-1), "Проверил. Всё в порядке, пока!");
  });

  test("in a call, the rest of a message cut short between two polls is still spoken when the run ends", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nчто там?"), "audio/wav");
    const first = app.fake.narrate(alpha, "Смотрю. Сейчас про", { streaming: true });
    await app.supervisor.pollCalls();
    app.fake.stream(alpha, first, "Смотрю. Сейчас проверю логи.", false);
    app.fake.reply(alpha, "Всё чисто.");
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.map((entry) => entry.text), ["Смотрю.", " Сейчас проверю логи."]);
    assert.deepEqual(app.stub.replies, [{ callId: call.id, text: "Всё чисто." }]);
  });

  test("in a call turn his new words cut short, the cut-off text is not spoken when the agent starts the same sentence again", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nоборот через Юлю"), "audio/wav");
    const cut = app.fake.narrate(alpha, "[[topic: tax]]\nЯсно: основной оборот, больше 60 миллионов в", { streaming: true });
    await app.supervisor.pollCalls();
    await app.agents.sendToAgent("alpha", "[Andrei · call]\nсверху НДС", "andrei-call", { callId: call.id, payload: { steer: true } });
    app.fake.stream(alpha, cut, "[[topic: tax]]\nЯсно: основной оборот, больше 60 миллионов в год, идёт через ИП Юли, она", false);
    await app.supervisor.pollCalls();
    assert.equal(app.stub.interims.length, 0, "the cut-off text waits for what comes next");
    const again = app.fake.narrate(alpha, "[[topic: tax]]\nЯсно: основной оборот, больше 60 миллионов в год, идёт через ИП Юли, она на упрощёнке и сверху платит НДС. То есть", { streaming: true });
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.map((entry) => entry.text), ["[[topic: tax]]\nЯсно: основной оборот, больше 60 миллионов в год, идёт через ИП Юли, она на упрощёнке и сверху платит НДС."]);
    app.fake.stream(alpha, again, "[[topic: tax]]\nЯсно: основной оборот, больше 60 миллионов в год, идёт через ИП Юли, она на упрощёнке и сверху платит НДС. То есть Юля наш клиент.", false);
    app.fake.reply(alpha, null);
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.length, 1);
    assert.deepEqual(app.stub.replies, [{ callId: call.id, text: "То есть Юля наш клиент." }]);
  });

  test("in a steered call turn, the part of a cut-off text already spoken is not said again by the retold text", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nчто с оборотом?"), "audio/wav");
    const cut = app.fake.narrate(alpha, "Ясно. Основной оборот идёт через", { streaming: true });
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.map((entry) => entry.text), ["Ясно."]);
    await app.agents.sendToAgent("alpha", "[Andrei · call]\nи НДС", "andrei-call", { callId: call.id, payload: { steer: true } });
    app.fake.stream(alpha, cut, "Ясно. Основной оборот идёт через ИП Юли, она", false);
    const again = app.fake.narrate(alpha, "Ясно. Основной", { streaming: true });
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.length, 1, "too little of the new text to tell yet");
    app.fake.stream(alpha, again, "Ясно. Основной оборот идёт через ИП Юли, и сверху она платит НДС. Дальше.", false);
    app.fake.reply(alpha, null);
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.map((entry) => entry.text), ["Ясно."]);
    assert.deepEqual(app.stub.replies, [{ callId: call.id, text: "Основной оборот идёт через ИП Юли, и сверху она платит НДС. Дальше." }]);
  });

  test("in a steered call turn, a lead-in ending in a colon is spoken at once, a cut-off text followed by a different one is spoken before it, and one with nothing after it is spoken after a pause", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nпосмотри логи"), "audio/wav");
    await app.agents.sendToAgent("alpha", "[Andrei · call]\nи базу", "andrei-call", { callId: call.id, payload: { steer: true } });
    app.fake.narrate(alpha, "Смотрю логи:");
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.map((entry) => entry.text), ["Смотрю логи:"]);
    app.fake.narrate(alpha, "В логах пусто, а база");
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.length, 1);
    app.fake.narrate(alpha, "Базу тоже открою.");
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.map((entry) => entry.text).slice(1), ["В логах пусто, а база", "Базу тоже открою."]);
    app.fake.narrate(alpha, "И ещё проверю очередь");
    await app.supervisor.pollCalls();
    app.clock.advance(2000);
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.length, 3, "held while the agent may still go on");
    app.clock.advance(600);
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.at(-1)!.text, "И ещё проверю очередь");
  });

  test("a cut-off text still held when the steered call turn ends is dropped if the final text retells it, and the final text is spoken once", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nпервое"), "audio/wav");
    await app.agents.sendToAgent("alpha", "[Andrei · call]\nвторое", "andrei-call", { callId: call.id, payload: { steer: true } });
    app.fake.narrate(alpha, "[[topic: x]]\nОтвечаю сразу на оба, первое");
    await app.supervisor.pollCalls();
    app.fake.reply(alpha, "[[topic: x]]\nОтвечаю сразу на оба: первое сделаю, второе тоже.");
    await app.supervisor.pollCalls();
    assert.equal(app.stub.interims.length, 0);
    assert.deepEqual(app.stub.replies, [{ callId: call.id, text: "Отвечаю сразу на оба: первое сделаю, второе тоже." }]);
  });

  test("in a call, both answers of one turn are said once and posted once, in order; what was spoken while it was written is not said again", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    const say = (text: string, steer = false) => app.agents.sendToAgent("alpha", `[Andrei · call]\n${text}`, "andrei-call", { callId: call.id, ...(steer ? { payload: { steer: true } } : {}) });
    const heard = () => [...app.stub.interims.splice(0), ...app.stub.replies.splice(0)].map((entry) => entry.text);
    const shown = () => app.store.recentMessages("alpha", 100).filter((m) => m.kind === "text" && m.role === "agent").map((m) => [m.body.text, m.body.via]);

    await say("что с пекарней?");
    const first = app.fake.narrate(alpha, "[[topic: bakery]]\nОткрывается в мае. Ремонт почти", { streaming: true });
    await app.supervisor.pollCalls();
    await say("а сколько 7 на 8?", true);
    app.fake.stream(alpha, first, "[[topic: bakery]]\nОткрывается в мае. Ремонт почти готов", false);
    app.fake.finals.add(first);
    await app.supervisor.pollCalls();
    assert.deepEqual(heard(), ["[[topic: bakery]]\nОткрывается в мае.", " Ремонт почти готов"], "a whole answer is no cut-off text, whatever its ending");
    await app.supervisor.poll();
    app.fake.reply(alpha, "Пятьдесят шесть.");
    await app.supervisor.pollCalls();
    assert.deepEqual(heard(), ["Пятьдесят шесть."]);
    assert.deepEqual(shown(), [["Открывается в мае. Ремонт почти готов", "call"], ["Пятьдесят шесть.", "call"]]);

    await say("раз");
    await say("два", true);
    app.fake.answer(alpha, "Первый.");
    app.fake.reply(alpha, "Второй.");
    await app.supervisor.pollCalls();
    assert.deepEqual(heard(), ["Первый.", "Второй."], "nothing of the turn was heard before it ended");

    await say("три");
    app.fake.answer(alpha, "Третий.");
    app.fake.reply(alpha, null, "failed");
    await app.supervisor.pollCalls();
    assert.deepEqual(heard()[0], "Третий.", "also when the turn failed after it");
    assert.deepEqual(shown().slice(2), [["Первый.", "call"], ["Второй.", "call"], ["Третий.", "call"]]);
  });

  test("a goodbye in a call turn that goes on ends the call only when nothing more is said after it", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    const say = (text: string, steer = false) => app.agents.sendToAgent("alpha", `[Andrei · call]\n${text}`, "andrei-call", { callId: call.id, ...(steer ? { payload: { steer: true } } : {}) });
    const heard = () => [...app.stub.interims.splice(0), ...app.stub.replies.splice(0)].map((entry) => entry.text);
    for (const seen of [true, false]) {
      await say("пока");
      await say("ой, а сколько 7 на 8?", true);
      app.fake.answer(alpha, "До связи!\n[[hangup]]");
      if (seen) await app.supervisor.pollCalls();
      app.fake.reply(alpha, "Пятьдесят шесть.");
      await app.supervisor.pollCalls();
      assert.deepEqual(heard(), ["До связи!", "Пятьдесят шесть."], `spoken before the end: ${seen}`);
      await say("всё, пока");
      await say("ага", true);
      app.fake.answer(alpha, "До связи!\n[[hangup]]");
      if (seen) await app.supervisor.pollCalls();
      app.fake.reply(alpha, "(silent)");
      await app.supervisor.pollCalls();
      assert.deepEqual(heard(), ["До связи!", "[[hangup]]"], `spoken before the end: ${seen}`);
      await say("всё, пока");
      await say("ага", true);
      app.fake.narrate(alpha, "До связи!\n[[hangup]]");
      if (seen) await app.supervisor.pollCalls();
      app.fake.reply(alpha, null);
      await app.supervisor.pollCalls();
      assert.deepEqual(heard(), seen ? ["До связи!", "[[hangup]]"] : ["До связи!\n[[hangup]]"]);
    }
  });

  test("in a call turn nobody steered, text without an ending is spoken as soon as it is written", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nчто там?"), "audio/wav");
    app.fake.narrate(alpha, "Смотрю логи");
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.interims.map((entry) => entry.text), ["Смотрю логи"]);
  });

  test("words steered into a running call turn are not sent again, and the agent answers them once in that turn", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nОкей. Во-первых, баг"), "audio/wav");
    const first = app.fake.activeRun(alpha)!.runId;
    const result = await app.agents.sendToAgent("alpha", "[Andrei · call]\nты мне отвечаешь два раза", "andrei-call", { callId: call.id, payload: { steer: true } });
    assert.deepEqual(result, { ok: true, runId: null, queued: false, merged: true });
    assert.equal(app.fake.runs(alpha).length, app.fake.runs(alpha).findIndex((run) => run.runId === first) + 1, "no new run for the steered words");
    assert.equal(app.fake.sentTo(alpha).filter((text) => text.includes("два раза")).length, 1, "sent once");
    assert.equal(app.store.events("steer-failed").length, 0);
    app.fake.reply(alpha, "Записал.");
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.replies, [{ callId: call.id, text: "Записал." }]);
  });

  test("his words during a running call turn are steered into it; T3's placeholder run is closed quietly", async () => {
    app = makeApp();
    app.fake.steerPlaceholder = true;
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nпервое"), "audio/wav");
    const first = app.fake.activeRun(alpha)!.runId;
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nи второе"), "audio/wav", null, { steer: true });
    assert.deepEqual(app.fake.steered.map((s) => s.into), [first]);
    assert.match(app.fake.steered[0]!.message, /^\[Andrei · call · [^\]]+\]\nи второе$/);
    assert.equal(app.fake.activeRun(alpha)!.runId, first, "the running turn goes on with his new words");
    assert.equal(app.store.events("steer").length, 1);
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.replies, [{ callId: call.id, text: "(silent)" }], "the placeholder answers nothing");
    app.fake.reply(alpha, "Отвечаю на оба.");
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.replies.at(-1), { callId: call.id, text: "Отвечаю на оба." });
    assert.ok(!notices(app, "alpha").some((text) => /прерван|остановлен|повтор|resent|interrupted/i.test(text)), "no notice and no resend for the placeholder");
    assert.equal(app.fake.sentTo(alpha).length, 2, "each of his words was sent once");
    assert.equal(app.store.events("resend").length, 0);
  });

  test("steer words after the turn already ended are an ordinary send", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nпервое"), "audio/wav");
    app.fake.reply(alpha, "Ответ.");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nвторое"), "audio/wav", null, { steer: true });
    assert.equal(app.store.events("steer").length, 0);
    assert.deepEqual(app.fake.steered, []);
  });

  test("his chat message while the agent works on a sub-agent report goes into that running turn: no run of its own, read at once, answered by that turn and filed under its topic", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «Тесты» · turn ended · completed]\nпрогон идёт", "subagent-event");
    const report = app.fake.activeRun(alpha)!.runId;
    const runs = app.fake.runs(alpha).length;
    const { message, result } = await app.actions.andreiText("alpha", "а что с тестами?");
    assert.ok(result.ok && !result.queued);
    assert.equal(app.fake.runs(alpha).length, runs, "no queued run of its own");
    assert.deepEqual(app.fake.steered.map((s) => s.into), [report]);
    assert.equal(unstamp(app.fake.steered[0]!.message), `[Andrei · text]\n${CREW_MESSAGES.steered}\nа что с тестами?`);
    const view = app.supervisor.agentView("alpha");
    assert.deepEqual([view.deliveredUpTo, view.readUpTo], [message.id, message.id]);
    assert.equal(view.activity?.kind, "thinking");
    app.fake.reply(alpha, "[[topic: tests]]\nТесты ещё идут, минут пять.");
    await app.supervisor.poll();
    const agent = app.store.recentMessages("alpha", 50).filter((m) => m.role === "agent" && m.kind === "text");
    assert.equal(agent.at(-1)!.body.text, "Тесты ещё идут, минут пять.");
    assert.equal(app.store.message(message.id)!.topic, "tests", "his message is filed with the turn that answered it");
    assert.equal(app.fake.runs(alpha).length, runs);
    app.fake.answersFinish = true;
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «Тесты» · turn ended · completed]\nготово", "subagent-event");
    await app.actions.andreiText("alpha", "и со сборкой?");
    assert.match(app.fake.steered.at(-1)!.message, /answer it in this turn's final text\. An answer that stands finished above has reached him: do not repeat it\. Tool calls just above/, "where T3 lets an answer finish, he has it already");
  });

  test("his chat message is queued as before during a call, behind a call-ended turn and behind a turn waiting on a T3 prompt", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «Проверка» · turn ended · completed]\nвсё зелёное", "subagent-event");
    app.stub.quietNow = true;
    await app.supervisor.pollCalls();
    assert.equal(app.store.send(app.fake.activeRun(alpha)!.runId)?.source, "subagent-event");
    await app.actions.andreiText("alpha", "ссылку кидаю текстом");
    assert.deepEqual(app.fake.steered, [], "a call has its own steering, also while the agent tells him a report");
    assert.equal(app.fake.runs(alpha).at(-1)!.status, "queued");
    app.fake.reply(alpha, "[[topic: checks]]\nКстати, всё зелёное.");
    app.fake.reply(alpha, "[[topic: general]]\nВижу.");
    app.stub.end(call.id);
    await app.agents.kick("alpha");
    assert.match(sentTo(app, alpha).at(-1)!, /^\[Andrei · call ended/);
    await app.actions.andreiText("alpha", "после звонка");
    assert.deepEqual(app.fake.steered, [], "the call-ended turn writes memory and answers (silent)");
    assert.equal(app.fake.runs(alpha).at(-1)!.status, "queued");
    app.fake.reply(alpha, "[[topic: general]]\n(silent)");
    app.fake.reply(alpha, "[[topic: general]]\nДа.");
    await app.supervisor.poll();
    await app.actions.andreiText("alpha", "подключи ключ");
    app.fake.requestSecret(alpha, { label: "API key" });
    await app.actions.andreiText("alpha", "ну что там?");
    assert.deepEqual(app.fake.steered, [], "a turn that waits on a T3 prompt takes nothing in");
    assert.equal(app.fake.runs(alpha).at(-1)!.status, "queued");
  });

  test("when the turn his message was steered into is cancelled or cut off, Crew sends it again", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «Тесты» · turn ended · completed]\nпрогон идёт", "subagent-event");
    await app.actions.andreiText("alpha", "а что с тестами?");
    assert.equal(app.fake.steered.length, 1);
    const sent = sentTo(app, alpha).length;
    app.fake.interrupt(alpha);
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, alpha).slice(sent), ["[Andrei · text]\nа что с тестами?"]);
    assert.ok(notices(app, "alpha").includes(TEXT.resent(false)));
    assert.equal(app.store.events("resend").length, 1);
    app.fake.reply(alpha, "[[topic: tests]]\nИдут.");
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).length, sent + 1, "sent again once");
  });

  test("a sub-agent result during a call is told as soon as the call is quiet, and spoken", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «Проверка» · turn ended · completed]\nвсё зелёное", "subagent-event", { summary: "s1 done" });
    assert.equal(app.fake.sentTo(alpha).length, 0, "held while he may be talking");
    app.stub.quietNow = true;
    await app.supervisor.pollCalls();
    const sent = app.fake.sentTo(alpha);
    assert.equal(sent.length, 1);
    assert.match(sent[0]!, /^\[Crew · during the call, he is on the line and silent\][^\n]*\n\n\[Sub-agent s1 «Проверка»/);
    const run = app.fake.activeRun(alpha)!;
    assert.deepEqual([app.store.send(run.runId)?.source, app.store.send(run.runId)?.call_id], ["subagent-event", call.id]);
    app.fake.reply(alpha, "[[topic: checks]]\nКстати, проверка прошла, всё зелёное.");
    await app.supervisor.pollCalls();
    assert.deepEqual(app.stub.says, [{ callId: call.id, text: "Кстати, проверка прошла, всё зелёное." }]);
    assert.deepEqual(app.stub.replies, []);
    await app.agents.sendToAgent("alpha", "[Watchdog]\n- Sub-agent s2 «Сайт»: its run is active but it has written nothing for 55 min.", "watchdog", { summary: "s2 quiet" });
    await app.supervisor.pollCalls();
    assert.equal(app.fake.sentTo(alpha).length, 2);
    const thought = app.fake.narrate(alpha, "[[topic: website]]\nФайлы меняются. Значит, работает. Не завис", { streaming: true });
    await app.supervisor.pollCalls();
    app.fake.stream(alpha, thought, "[[topic: website]]\nФайлы меняются. Значит, работает. Не завис.\n\n(sil");
    await app.supervisor.pollCalls();
    app.fake.stream(alpha, thought, "[[topic: website]]\nФайлы меняются. Значит, работает. Не завис.\n\n(silent)", false);
    await app.supervisor.pollCalls();
    app.fake.reply(alpha, null);
    await app.supervisor.pollCalls();
    assert.equal(app.stub.says.length, 1, "a thought the agent wrote before (silent) is never spoken, also while it was being written");
    assert.deepEqual(app.stub.interims, []);
    assert.deepEqual(texts(app, "alpha"), ["Кстати, проверка прошла, всё зелёное."]);
  });

  test("a goodbye marker stays out of the chat but reaches the call", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nвсё, пока"), "audio/wav");
    app.fake.reply(alpha, "[[topic: general]]\nПока, удачи!\n[[hangup]]");
    await app.supervisor.pollCalls();
    assert.deepEqual(texts(app, "alpha").at(-1), "Пока, удачи!");
    assert.deepEqual(app.stub.replies, [{ callId: call.id, text: "Пока, удачи!\n[[hangup]]" }]);
  });

  test("every message sets the model and effort: the chat at xhigh, a call at medium, Fable the same, and the turn after the call at the chat's effort again", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const selection = (words: string) => app.fake.selections.find((entry) => entry.threadId === alpha && entry.message.includes(words))?.modelSelection;
    await app.actions.andreiText("alpha", "что нового?");
    assert.deepEqual(selection("что нового?"), { instanceId: "claudeAgent", model: "claude-opus-5-6", options: [{ id: "effort", value: "xhigh" }] });
    app.fake.reply(alpha, "ничего");
    await app.supervisor.poll();
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nкак дела?"), "audio/wav");
    assert.deepEqual(selection("как дела?"), { instanceId: "claudeAgent", model: "claude-opus-5-6", options: [{ id: "effort", value: "medium" }] });
    app.fake.reply(alpha, "ок");
    app.stub.end(call.id);
    await app.agents.kick("alpha");
    assert.equal(selection("[Andrei · call ended")?.options?.[0]?.value, "xhigh", "the memory write after the call has nobody waiting on it");
    app.fake.reply(alpha, "(silent)");
    app.store.updateAgent("alpha", { model: "claude-fable-5-2" });
    await app.actions.andreiText("alpha", "на фейбле");
    assert.deepEqual(selection("на фейбле"), { instanceId: "claudeAgent", model: "claude-fable-5-2", options: [{ id: "effort", value: "xhigh" }] }, "crew model fable switches the current thread from the next message on");
    app.fake.reply(alpha, "да");
    await app.supervisor.poll();
    const second = app.stub.start("alpha");
    await app.stub.utterance(second.id, Buffer.from("[Andrei · call]\nа на фейбле в звонке?"), "audio/wav");
    assert.deepEqual(selection("а на фейбле в звонке?"), { instanceId: "claudeAgent", model: "claude-fable-5-2", options: [{ id: "effort", value: "medium" }] });
  });

  test("a call keeps the agent's context whatever its size and sends it nothing before his words; a busy one is kept too", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.fake.setTokens(alpha, 900_000);
    app.fake.setCacheExpiry(alpha, new Date(app.clock.now().getTime() + 30 * 60_000).toISOString());
    const sent = app.fake.sentTo(alpha).length;
    const starts = app.fake.calls.filter((c) => c.kind === "start").length;
    const call = app.stub.start("alpha");
    assert.equal(await app.agents.prepareCall("alpha", call.id), "kept");
    assert.equal(app.store.agent("alpha")!.current_thread_id, alpha);
    assert.equal(app.store.agent("alpha")!.stale, 0);
    assert.equal(app.fake.sentTo(alpha).length, sent, "no call-start or checkpoint message");
    assert.equal(app.fake.calls.filter((c) => c.kind === "start").length, starts, "no new context");
    assert.deepEqual([app.store.events("context-dropped").length, app.store.events("call-fresh-context").length, app.store.events("checkpoint").length], [0, 0, 0]);
    await app.actions.andreiText("alpha", "занят?");
    assert.equal(await app.agents.prepareCall("alpha", "call-2"), "busy", "an agent in the middle of a turn is not interrupted");
  });

  test("a call to an agent whose context was already dropped starts the new one first, with the reports that came before the call, and resolves when it is up", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "собери сборку");
    app.fake.reply(alpha, "[[topic: general]]\nсобираю");
    await app.supervisor.poll();
    app.clock.advance(60_000);
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «Сборка» · turn ended · completed]\nсборка уже в TestFlight", "subagent-event", { summary: "sub-agent s1 «Сборка» ended a turn: сборка уже в TestFlight" });
    app.fake.reply(alpha, "[[topic: general]]\n(silent)");
    await app.supervisor.poll();
    app.clock.advance(60_000);
    app.agents.dropContext("alpha", "cold and large, cache already expired");
    const call = app.stub.start("alpha");
    let settled = false;
    const prepared = app.agents.prepareCall("alpha", call.id, 5_000).then((result) => {
      settled = true;
      return result;
    });
    for (let waited = 0; app.store.agent("alpha")!.current_thread_id === alpha && waited < 2000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    const fresh = app.store.agent("alpha")!.current_thread_id!;
    assert.notEqual(fresh, alpha, "a new context was started");
    const first = app.fake.userMessages(fresh)[0]!;
    assert.match(first, /^\[Crew · new context/);
    assert.match(first, /Now handle this message in this same turn:\n\n\[Crew · call starting\]/);
    assert.match(first, /## What reached you since Andrei's last message\n\S+ \S+ 10:01 · sub-agent s1 «Сборка» ended a turn: сборка уже в TestFlight\n## /, "a report that came before the call reaches the new context");
    assert.ok(first.includes(CREW_MESSAGES.archivePrevious(alpha)), "the new context archives the idle old one");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(settled, false, "the call waits while the new context loads");
    app.fake.reply(fresh, "(silent)");
    assert.equal(await prepared, "fresh");
    assert.deepEqual(app.store.events("call-fresh-context").map((event) => event.detail), [{ from: alpha, to: fresh }]);
    assert.equal(app.store.events("checkpoint").length, 0);
  });

  test("a call stops waiting for the new context once it turns to his words, so the greeting never comes after its answer", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.agents.dropContext("alpha", "already dropped before the call");
    const call = app.stub.start("alpha");
    let settled = false;
    const prepared = app.agents.prepareCall("alpha", call.id, 5_000).then((result) => {
      settled = true;
      return result;
    });
    for (let waited = 0; app.store.agent("alpha")!.current_thread_id === alpha && waited < 2000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    const fresh = app.store.agent("alpha")!.current_thread_id!;
    assert.notEqual(fresh, alpha);
    const words = app.agents.sendToAgent("alpha", "[Andrei · call]\nАлло", "andrei-call", { callId: call.id });
    app.fake.reply(fresh, "(silent)");
    await app.supervisor.poll();
    await words;
    for (let waited = 0; !settled && waited < 2000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(settled, true, "the call no longer waits once the context answers his words");
    assert.equal(await prepared, "fresh");
    assert.equal(app.fake.latestRun(fresh)!.status, "running", "his words are still being answered");
    assert.match(app.fake.userMessages(fresh).at(-1)!, /Алло/);
  });

  test("a poll lets waiting requests in between agents instead of holding the server for the whole pass", async () => {
    app = makeApp();
    await boot(app);
    const order: string[] = [];
    const polling = app.supervisor.poll().then(() => order.push("poll done"));
    setImmediate(() => order.push("request served"));
    await polling;
    assert.deepEqual(order, ["request served", "poll done"]);
  });

  test("a non-read error in one agent does not stop the others and raises no T3 banner", async () => {
    app = makeApp();
    const { beta } = await boot(app);
    const original = app.agents.checkTriggers.bind(app.agents);
    app.agents.checkTriggers = async (agentId: string) => {
      if (agentId === "alpha") throw new Error("boom");
      return original(agentId);
    };
    await app.actions.andreiText("beta", "Привет");
    app.fake.reply(beta, "Бета отвечает");
    await app.supervisor.poll();
    assert.deepEqual(texts(app, "beta"), ["Бета отвечает"]);
    assert.equal(app.hub.bannerFrame().text, "");
    assert.ok(app.store.events("poll-error").some((e) => e.agentId === "alpha" && /boom/.test(JSON.stringify(e.detail))));
  });

  test("T3's own /compact runs are ignored for super agents and sub-agents", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const sub = await startSub(app, "alpha", { title: "Саб", brief: "b" });
    app.fake.reply(sub, "отчёт");
    await app.supervisor.poll();
    app.fake.reply(alpha, "(silent)");
    const before = sentTo(app, alpha).length;
    const compactAgent = app.fake.compact(alpha);
    const compactSub = app.fake.compact(sub);
    const skipped = app.fake.compact(alpha, "interrupted", "Skipped compaction to send a queued message");
    await app.supervisor.poll();
    for (const runId of [compactAgent, compactSub, skipped]) assert.equal(app.store.isProcessed(runId), true);
    assert.equal(sentTo(app, alpha).length, before, "nothing forwarded");
    assert.deepEqual(notices(app, "alpha").filter((t) => /interrupted|failed/.test(t)), []);
    assert.equal(app.store.events("compact-ignored").length, 3);
  });

  test("a cancelled run of Andrei's message: a notice and his message re-queued once", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Сделай отчёт");
    app.fake.reply(alpha, null, "cancelled");
    await app.supervisor.poll();
    assert.ok(notices(app, "alpha").includes("The agent’s turn was cancelled. Crew sent the last message again."));
    assert.deepEqual(sentTo(app, alpha), ["[Andrei · text]\nСделай отчёт", "[Andrei · text]\nСделай отчёт"]);
    app.fake.reply(alpha, null, "cancelled");
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).length, 2, "only once");
  });

  test("the activity line is the newest reasoning or assistant text of the active run", async () => {
    app = makeApp();
    await boot(app);
    const sub = await startSub(app, "alpha", { title: "Думает", brief: "b" });
    app.fake.think(sub, "Checking the mailing templates first\nthen the scheduler");
    await app.supervisor.poll();
    assert.equal(app.supervisor.agentView("alpha").subagents[0]!.activity, "Checking the mailing templates first");
    app.clock.advance(1_000);
    app.fake.narrate(sub, "**Пишу** тесты для рассылки");
    await app.supervisor.poll();
    assert.equal(app.supervisor.agentView("alpha").subagents[0]!.activity, "Пишу тесты для рассылки");
    app.clock.advance(1_000);
    app.fake.think(sub, "x".repeat(400));
    await app.supervisor.poll();
    assert.equal(app.supervisor.agentView("alpha").subagents[0]!.activity!.length, 140);
  });
});

describe("delivery order", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("messages to a super agent go one at a time and in order", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const original = app.fake.send.bind(app.fake);
    const originalSteer = app.fake.steer.bind(app.fake);
    let inFlight = 0;
    let maxInFlight = 0;
    const serial = async <T>(go: () => Promise<T>): Promise<T> => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      try {
        return await go();
      } finally {
        inFlight -= 1;
      }
    };
    app.fake.send = (threadId: string, message: string) => serial(() => original(threadId, message));
    app.fake.steer = (threadId: string, message: string) => serial(() => originalSteer(threadId, message));
    await Promise.all([
      app.actions.andreiText("alpha", "1"),
      app.actions.andreiText("alpha", "2"),
      app.agents.sendToAgent("alpha", "[Watchdog]\n- 3", "watchdog"),
      app.actions.andreiText("alpha", "4"),
    ]);
    assert.equal(maxInFlight, 1);
    assert.deepEqual(sentTo(app, alpha), ["[Andrei · text]\n1", `[Andrei · text]\n${CREW_MESSAGES.steered}\n2`, `[Andrei · text]\n${CREW_MESSAGES.steered}\n4`], "Andrei's messages in order, the later ones into the running turn; the watchdog line waits while the thread is busy");
    app.fake.reply(alpha, "[[topic: general]]\nок");
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, alpha).at(-1), "[Watchdog]\n- 3");
  });

  test("sends to one sub-agent thread are serialized as well", async () => {
    app = makeApp();
    await boot(app);
    const sub = await startSub(app, "alpha", { title: "Саб", brief: "b" });
    const original = app.fake.send.bind(app.fake);
    let inFlight = 0;
    let maxInFlight = 0;
    app.fake.send = async (threadId: string, message: string, opts?: SendOptions) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      try {
        return await original(threadId, message, opts);
      } finally {
        inFlight -= 1;
      }
    };
    await Promise.all([app.subs.send("alpha", sub, "a"), app.subs.send("alpha", sub, "b"), app.subs.send("alpha", sub, "c")]);
    assert.equal(maxInFlight, 1);
    assert.deepEqual(sentTo(app, sub), ["a", "b", "c"].map((text) => steeredSubText(text)));
  });

  test("an interrupted sub-agent run is resumed once even when the supervisor and the watchdog race", async () => {
    app = makeApp();
    await boot(app);
    const sub = await startSub(app, "alpha", { title: "Гонка", brief: "b" });
    const interrupted = app.fake.interrupt(sub);
    const slow = gate();
    const original = app.fake.send.bind(app.fake);
    app.fake.send = async (threadId: string, message: string) => {
      await slow.wait;
      return original(threadId, message);
    };
    const row = app.store.sub(sub)!;
    const run = app.fake.runs(sub).find((r) => r.runId === interrupted)!;
    const first = app.supervisor.handleInterruptedSub(row, run);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(JSON.parse(app.store.sub(sub)!.watchdog_json!).resumedRun, interrupted, "recorded before the send finishes");
    const second = app.supervisor.handleInterruptedSub(app.store.sub(sub)!, run);
    const third = app.watchdog.pass();
    slow.open();
    assert.deepEqual(await Promise.all([first, second]), [true, false]);
    await third;
    assert.deepEqual(sentTo(app, sub), [RESUME_TEXT]);
  });

  test("a failed resume is retried later, and a resume that reached T3 despite a CLI error is not repeated", async () => {
    app = makeApp();
    await boot(app);
    const sub = await startSub(app, "alpha", { title: "Повтор", brief: "b" });
    app.fake.interrupt(sub);
    app.fake.failNextSend = "connection refused";
    await app.supervisor.poll();
    assert.equal(userMessages(app, sub).filter((m) => m === RESUME_TEXT).length, 0);
    assert.equal(JSON.parse(app.store.sub(sub)!.watchdog_json ?? "{}").resumedRun, undefined, "the record is rolled back");
    app.fake.failAfterSend = "timeout";
    await app.watchdog.pass();
    assert.equal(userMessages(app, sub).filter((m) => m === RESUME_TEXT).length, 1);
    await app.watchdog.pass();
    await app.supervisor.poll();
    assert.equal(userMessages(app, sub).filter((m) => m === RESUME_TEXT).length, 1);
  });

  test("a forward waiting for a retry is not forwarded twice", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const sub = await startSub(app, "alpha", { title: "Спрашивает", brief: "b" });
    app.fake.addRequest(sub, "user_input", { questions: ["Да?"] });
    app.fake.cliError = "connection refused";
    await app.supervisor.poll();
    await app.supervisor.poll();
    app.fake.cliError = null;
    app.clock.advance(31_000);
    await app.supervisor.poll();
    app.clock.advance(31_000);
    await app.supervisor.poll();
    const delivered = userMessages(app, alpha).filter((m) => m.includes("blocked on a T3 prompt"));
    assert.equal(delivered.length, 1);
  });
});
