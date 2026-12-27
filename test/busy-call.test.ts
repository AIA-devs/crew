import { strict as assert } from "node:assert";
import { afterEach, describe, test } from "node:test";
import { CallManager } from "../server/voice/call.ts";
import { FakeT3 } from "../server/t3/fake.ts";
import { boot, Clock, makeApp, sentTo, type TestApp, userMessages, waitFor } from "./helpers.ts";

const WAIT = "Секунду, я тут, доделываю одно дело.";
const GREETING = "Да, слушаю.";
const REPORT = "[Sub-agent s1 «Tests» · turn ended · completed]\nall green";

for (const finishes of [false, true]) {
  describe(`a call to an agent that is busy, on a T3 that ${finishes ? "lets an answer finish" : "cuts an answer off"}`, () => {
    let app: TestApp;
    let alpha: string;
    let phase = "";

    async function busy(fillerDelayMs = 0, report = true): Promise<string> {
      const clock = new Clock();
      const fake = new FakeT3({ now: clock.now });
      fake.answersFinish = finishes;
      app = makeApp({ clock, fake, overrides: { calls: (deps) => new CallManager({ ...deps, fillerDelayMs, broadcast }) } });
      const send = app.hub.broadcast.bind(app.hub);
      function broadcast(msg: object): void {
        if ("phase" in msg) phase = String(msg.phase);
        send?.(msg);
      }
      ({ alpha } = await boot(app));
      if (!report) return "";
      await app.agents.sendToAgent("alpha", REPORT, "subagent-event");
      await app.supervisor.poll();
      return app.fake.activeRun(alpha)!.runId;
    }

    const manager = () => app.calls as CallManager;
    const texts = (callId: string, who = "agent") => manager().get(callId)!.transcript.filter((line) => line.who === who).map((line) => line.text);
    const chat = () => app.store.recentMessages("alpha", 100).filter((message) => message.kind === "text" && message.role === "agent").map((message) => message.body.text as string);
    const words = () => app.fake.steered.map((steer) => [steer.message.split("\n").findLast((line) => !line.startsWith("("))!, steer.into]);

    async function call(): Promise<string> {
      const { id } = manager().start("alpha");
      manager().clientBound(id);
      await manager().settled(id);
      return id;
    }

    async function say(callId: string, text: string): Promise<void> {
      manager().hearing(callId);
      await manager().utterance(callId, Buffer.from(`FAKE:${text}`), "audio/wav");
      await app.agents.kick("alpha");
      await poll();
    }

    async function poll(): Promise<void> {
      await app.supervisor.pollCalls();
      await app.supervisor.poll();
    }

    async function answers(text: string, end = false): Promise<void> {
      if (end) app.fake.reply(alpha, text);
      else app.fake.answer(alpha, text);
      await poll();
    }

    afterEach(() => app.cleanup());

    test("two calls in a row during a report: every word reaches the running turn at once, every answer is said in the live call and stands in the chat, both once; the ended call is worked off after the live one", async () => {
      const report = await busy();
      app.fake.narrate(alpha, "Reading the report.");
      const first = await call();
      await say(first, "Алё.");
      await say(first, "Что с тестами?");
      manager().end(first);
      const second = await call();
      await say(second, "Никто не отвечает, что с тестами?");
      assert.deepEqual(words(), [["Алё.", report], ["Что с тестами?", report], ["Никто не отвечает, что с тестами?", report]]);
      assert.equal(app.fake.activeRun(alpha)!.runId, report);
      assert.equal(app.fake.runs(alpha).filter((run) => run.status === "queued").length, 0, "nothing of the ended call waits before him");

      await answers("Тесты зелёные.");
      await manager().settled(second);
      assert.deepEqual(texts(second), [GREETING, "Тесты зелёные."]);
      await say(second, "А релиз?");
      await answers("[[topic: release]]\nРелиз завтра.", true);
      await manager().settled(second);
      await say(second, "Кто его делает?");
      assert.notEqual(app.fake.activeRun(alpha)!.runId, report);
      await answers("[[topic: release]]\nЯ сам.", true);
      await manager().settled(second);
      assert.deepEqual(texts(second), [GREETING, "Тесты зелёные.", "Релиз завтра.", "Я сам."]);
      assert.deepEqual(texts(first), [GREETING], "what it wrote before he called is private");
      assert.deepEqual(chat(), ["Тесты зелёные.", "Релиз завтра.", "Я сам."]);
      assert.equal(app.fake.activeRun(alpha), null);
      assert.equal(app.agents.working("alpha"), false, "nothing that waits for the end of the call keeps it in thinking");
      assert.equal(sentTo(app, alpha).some((text) => text.includes("call ended")), false, "he is still on the line");

      manager().end(second);
      await poll();
      const ended = sentTo(app, alpha).filter((text) => text.includes("call ended"));
      assert.equal(ended.length, 1, "one turn for both");
      assert.equal(ended[0]!.split("[Andrei · call ended]").length, 3);
      assert.equal(ended[0]!.split("He hung up before any answer to his last words was said aloud.").length, 2, "true of the first call only");
    });

    test("the agent is told the truth: what it wrote before his words was not heard, what it wrote after them was", async () => {
      await busy();
      app.fake.narrate(alpha, "Reading the report.");
      const id = await call();
      await say(id, "Алё.");
      const told = () => app.fake.steered.at(-1)!.message;
      assert.match(told(), /In this call he has heard nothing of what you wrote above; from here on everything you write is said aloud to him/);
      await say(id, "Что с тестами?");
      assert.match(told(), /nothing you wrote for his earlier words was said aloud, nor will it be, even where it stands finished above/);
      assert.doesNotMatch(told(), /In this call he has heard nothing/, "said once a call");
      await answers("Зелёные.");
      await manager().settled(id);
      await say(id, "А релиз?");
      assert.match(told(), /\(he heard you up to «Зелёные\.»; nothing you wrote after that was said aloud, nor will it be\. Answer what is still open of his earlier words and these together, in one reply\)\nА релиз\?/);
      assert.doesNotMatch(told(), /kept talking|has heard nothing/);
      manager().end(id);
      const over = app.store.outbox("alpha").filter((item) => item.source === "call-control").map((item) => item.text);
      assert.match(over[0]!, /He hung up before any answer to his last words was said aloud/, "the first ones were answered, the last ones were not");
      const again = await call();
      await say(again, "Ну что с релизом?");
      assert.match(told(), /In this call he has heard nothing of what you wrote above/, "a new call");
    });

    test("his words go into the turn that runs, not into a newer one that waits behind it", async () => {
      const report = await busy();
      const queued = (await app.fake.send(alpha, "typed in T3")).runId;
      const id = await call();
      await say(id, "Алё, что с тестами?");
      assert.deepEqual(words(), [["Алё, что с тестами?", report]]);
      assert.equal((app.store.lastEvent("alpha", "steer")!.detail as { into: string }).into, report);
      await answers("Зелёные.", true);
      await manager().settled(id);
      assert.deepEqual(texts(id), [GREETING, "Зелёные."]);
      await poll();
      assert.equal(app.fake.activeRun(alpha)!.runId, queued);
      await answers("Готово.", true);
      await manager().settled(id);
      assert.deepEqual(texts(id), [GREETING, "Зелёные."], "a turn that got none of his call words stays in the chat");
      assert.deepEqual(chat(), ["Зелёные.", "Готово."]);
    });

    test("the same when T3 first gives his words a turn of their own", async () => {
      const report = await busy();
      app.fake.steerPlaceholder = true;
      const id = await call();
      await say(id, "Алё, что с тестами?");
      await poll();
      assert.deepEqual(words(), [["Алё, что с тестами?", report]]);
      await answers("Зелёные.");
      await answers("[[topic: general]]\n(silent)", true);
      await manager().settled(id);
      assert.deepEqual([texts(id), chat()], [[GREETING, "Зелёные."], ["Зелёные."]]);
    });

    test("what the agent writes before it has read his words is private too", async () => {
      await busy();
      const id = await call();
      app.fake.steersUnread = true;
      await say(id, "Алё, что с тестами?");
      app.clock.advance(1000);
      await answers("Reading the second report.");
      app.clock.advance(1000);
      app.fake.readSteers();
      app.clock.advance(1000);
      await answers("Зелёные.");
      await answers("[[topic: general]]\n(silent)", true);
      await manager().settled(id);
      assert.deepEqual(texts(id), [GREETING, "Зелёные."]);
    });

    for (const heard of [false, true]) {
      test(`two questions, the second while the agent answers the first${heard ? " and has said that it is on it" : ""}: he hears one answer to both, the agent is told what he has not heard, and its first line before a tool is said at once`, async () => {
        await busy(0, false);
        const id = await call();
        await say(id, "Запусти проверку.");
        const line = "Да, запускаю в фоне.";
        const said = heard ? [GREETING, line] : [GREETING];
        if (heard) {
          app.fake.narrate(alpha, line);
          await poll();
          await manager().settled(id);
          assert.deepEqual(texts(id), said);
        }
        app.fake.steersUnread = true;
        app.clock.advance(1000);
        await say(id, "Когда релиз?");
        assert.match(app.fake.steered.at(-1)!.message, heard ? /he heard you up to «Да, запускаю в фоне\.»; nothing you wrote after that was said aloud, nor will it be\. Answer what is still open/ : /nothing you wrote for his earlier words was said aloud, nor will it be, even where it stands finished above\. Answer his earlier words and these together/);
        app.clock.advance(1000);
        if (finishes) await answers("Проверка прошла.");
        else app.fake.narrate(alpha, "Проверка прошла. Ошибок не");
        app.clock.advance(1000);
        app.fake.readSteers();
        app.clock.advance(1000);
        app.fake.narrate(alpha, "Смотрю релиз.");
        await poll();
        await manager().settled(id);
        assert.deepEqual(texts(id), [...said, "Смотрю релиз."]);
        await answers("Проверка прошла, релиз завтра.", true);
        await manager().settled(id);
        assert.deepEqual(texts(id), [...said, "Смотрю релиз.", "Проверка прошла, релиз завтра."]);
        assert.equal(chat().at(-1), "Проверка прошла, релиз завтра.");
        assert.equal(phase, "listening");
      });
    }

    for (const end of [null, "[[topic: general]]\n(silent)"]) test(`an answer after which the agent wrote ${end === null ? "nothing more" : "only (silent)"} is said, though it was written before his last words were read`, async () => {
      await busy(0, false);
      const id = await call();
      await say(id, "Запусти проверку.");
      app.fake.steersUnread = true;
      app.clock.advance(1000);
      await say(id, "Ну что там?");
      app.clock.advance(1000);
      app.fake.answer(alpha, "Проверка прошла.");
      await poll();
      await manager().settled(id);
      assert.deepEqual(texts(id), [GREETING]);
      app.clock.advance(1000);
      app.fake.readSteers();
      app.clock.advance(1000);
      app.fake.reply(alpha, end);
      await poll();
      await manager().settled(id);
      assert.deepEqual([texts(id), phase], [[GREETING, "Проверка прошла."], "listening"]);
    });

    test("without an answer Crew says once that the agent is there; that is no message of the agent", async () => {
      await busy(40);
      const id = await call();
      await say(id, "Что с тестами?");
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.deepEqual(texts(id), [GREETING, WAIT]);
      assert.deepEqual(chat(), []);
      await answers("Зелёные.");
      await manager().settled(id);
      assert.deepEqual(texts(id), [GREETING, WAIT, "Зелёные."]);
    });

    for (const own of [false, true]) {
      test(`words lost with ${own ? "their own turn" : "the turn they were in"} are sent again for the same call, and one answer to them and to what he adds is all he is owed`, async () => {
        await busy(0, !own);
        const id = await call();
        await say(id, "Что с тестами?");
        const lost = app.fake.activeRun(alpha)!.runId;
        app.fake.reply(alpha, null, "cancelled");
        await poll();
        await app.agents.kick("alpha");
        await poll();
        assert.notEqual(app.fake.activeRun(alpha)!.runId, lost);
        assert.match(userMessages(app, alpha).at(-1)!, /Что с тестами\?/);
        await say(id, "И что с релизом?");
        assert.equal(phase, "thinking");
        await answers("Всё готово.", true);
        await manager().settled(id);
        assert.deepEqual([texts(id), chat(), phase], [[GREETING, "Всё готово."], ["Всё готово."], "listening"]);
        await say(id, "Спасибо, а кто делает?");
        assert.doesNotMatch(sentTo(app, alpha).at(-1)!, /nothing you wrote|kept talking/);
      });
    }

    test("call words that take longer than 3 s to reach the agent are logged with what they waited for", async () => {
      await busy();
      const id = await call();
      await say(id, "Что с тестами?");
      assert.equal(app.store.lastEvent("alpha", "call-delivery-slow"), null);
      const steer = app.fake.steer.bind(app.fake);
      app.fake.steer = async (threadId, message) => {
        app.clock.advance(4000);
        return steer(threadId, message);
      };
      await say(id, "И что с релизом?");
      const into = app.fake.activeRun(alpha)!.runId;
      assert.deepEqual(app.store.lastEvent("alpha", "call-delivery-slow")!.detail, { callId: id, runId: into, ms: 4000, queueMs: 0, steerMs: 4000, sendMs: null, attempts: 1, channelError: null });
    });

    test("words that waited in Crew while T3 was down reach one turn, and its answer is said", async () => {
      await busy();
      const id = await call();
      app.fake.stopServer();
      app.fake.down = false;
      await say(id, "Что с тестами?");
      await say(id, "И что с релизом?");
      assert.deepEqual([app.fake.steered.length, phase], [0, "thinking"]);
      app.fake.startServer(true);
      await poll();
      await app.agents.kick("alpha");
      await poll();
      assert.equal(app.fake.steered.length, 2);
      await answers("Всё готово.", true);
      await manager().settled(id);
      assert.deepEqual([texts(id), chat(), phase], [[GREETING, "Всё готово."], ["Всё готово."], "listening"]);
    });

    test("words that had to wait behind the turn and words that got into it are answered by two turns, both said", async () => {
      await busy();
      const id = await call();
      app.fake.failNextSend = "refused";
      await say(id, "Что с тестами?");
      await say(id, "И что с релизом?");
      assert.equal(app.fake.steered.length, 1);
      await answers("Релиз завтра.", true);
      await manager().settled(id);
      assert.equal(phase, "thinking", "the first question is still owed an answer");
      await answers("Зелёные.", true);
      await manager().settled(id);
      assert.deepEqual([texts(id), chat(), phase], [[GREETING, "Релиз завтра.", "Зелёные."], ["Релиз завтра.", "Зелёные."], "listening"]);
    });

    test("words that reach the agent after he hung up do not tell it that he is on the line", async () => {
      await busy();
      const id = await call();
      app.fake.stopServer();
      app.fake.down = false;
      await say(id, "Что с тестами?");
      manager().end(id);
      app.fake.startServer(true);
      await poll();
      await app.agents.kick("alpha");
      await poll();
      assert.match(app.fake.steered.at(-1)!.message, /Что с тестами\?/);
      assert.doesNotMatch(app.fake.steered.at(-1)!.message, /he is on the line/);
      await answers("Зелёные.", true);
      await poll();
      assert.deepEqual(chat(), ["Зелёные."]);
      assert.match(sentTo(app, alpha).at(-1)!, /^\[Andrei · call ended\]\nHe hung up before any answer to his last words was said aloud/);
    });

    test("a report that came during the call and was spoken about is not called unheard when his words join that turn", async () => {
      await busy(0, false);
      const id = await call();
      await waitFor(() => manager().quiet("alpha"));
      await app.agents.sendToAgent("alpha", REPORT, "subagent-event");
      await poll();
      await answers("Тесты закончились, смотрю отчёт:");
      await manager().settled(id);
      assert.deepEqual(texts(id), [GREETING, "Тесты закончились, смотрю отчёт:"]);
      await say(id, "Ну и что там?");
      assert.doesNotMatch(app.fake.steered.at(-1)!.message, /has heard nothing/);
      await answers("Всё зелёное.", true);
      await manager().settled(id);
      assert.deepEqual([texts(id).at(-1), phase], ["Всё зелёное.", "listening"]);
    });

    test("a restart of T3 cuts the turn after it read his words: the answer comes in the turn that goes on, and is said", async () => {
      await busy();
      const id = await call();
      await say(id, "Что с тестами?");
      app.fake.stopServer();
      await poll();
      app.fake.startServer(true);
      await poll();
      await answers("Зелёные.");
      await answers("[[topic: general]]\n(silent)", true);
      await manager().settled(id);
      assert.deepEqual([texts(id), chat()], [[GREETING, "Зелёные."], ["Зелёные."]]);
    });
  });
}
