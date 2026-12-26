import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { RELEASE_RETRY_MS } from "../server/held.ts";
import { RESENDS_AFTER_RESTART } from "../server/supervisor.ts";
import { TEXT } from "../server/texts.ts";
import { boot, makeApp, sentTo, startSub, type TestApp } from "./helpers.ts";

const MINUTE = 60_000;

describe("over a restart of T3 nothing is lost and nothing is done twice", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  const polls = async (times = 2) => {
    for (let i = 0; i < times; i += 1) await app.supervisor.poll();
  };
  const step = () => app.clock.advance(1000);
  const ask = async (text: string, agentId = "alpha") => {
    await app.actions.andreiText(agentId, text);
    step();
  };
  const shown = (from = 0) => app.store.recentMessages("alpha", 100).filter((m) => m.kind === "text").map((m) => [m.body.text, m.topic]).slice(from);
  const notices = () => app.store.recentMessages("alpha", 100).filter((m) => m.kind === "notice").map((m) => m.body.text).filter((text) => text !== TEXT.notDeliveredYet && !text.startsWith("Context refreshed"));
  const words = (threadId: string, text: string) => app.fake.userMessages(threadId).filter((message) => message.endsWith(text)).length;
  const events = (kind: string) => app.store.events(kind).length;
  const stop = async () => {
    app.fake.stopServer();
    step();
    await polls();
  };
  const queued = async (threadId: string, text: string) => {
    const request = app.fake.addRequest(threadId, "command", {});
    await ask(text);
    app.fake.resolveRequest(request);
    assert.equal(app.fake.runs(threadId).at(-1)!.status, "queued");
    return app.fake.runs(threadId).at(-1)!.runId;
  };
  const restartCrew = async () => {
    await app.stop();
    app.clock.advance(2 * MINUTE);
    app = makeApp({ fx: app.fx, clock: app.clock, fake: app.fake });
  };

  test("the turn T3 goes on with by itself is not sent again, and its answer counts as the answer to his message", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await ask("Выложи сайт");
    await stop();
    assert.equal(events("t3-continuation-due"), 1);
    app.fake.startServer(null);
    await polls();
    assert.deepEqual([words(alpha, "Выложи сайт"), notices()], [1, []], "nothing happens before T3 has decided");
    app.fake.decideCut(true);
    await polls();
    assert.equal(app.supervisor.agentView("alpha").status, "working");
    app.fake.reply(alpha, "[[topic: site]]\nВыложил.");
    await polls();
    assert.equal(words(alpha, "Выложи сайт"), 1);
    assert.deepEqual(shown(), [["Выложи сайт", "site"], ["Выложил.", "site"]]);
    assert.deepEqual([notices(), events("resend"), events("t3-injected"), events("t3-continued")], [[], 0, 0, 1]);
  });

  test("the turn T3 does not go on with is sent again, after each of several restarts, and in the end he is told", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await ask("Выложи сайт");
    for (let round = 1; round <= RESENDS_AFTER_RESTART; round += 1) {
      await stop();
      assert.equal(words(alpha, "Выложи сайт"), round);
      app.fake.startServer(false);
      await polls();
      assert.equal(words(alpha, "Выложи сайт"), round + 1);
      assert.equal(notices().filter((text) => text === TEXT.resent(true)).length, round);
    }
    await stop();
    app.fake.startServer(false);
    await polls();
    assert.equal(words(alpha, "Выложи сайт"), RESENDS_AFTER_RESTART + 1);
    assert.equal(notices().at(-1), TEXT.runInterrupted);
  });

  test("a continuation that is cut off as well goes on in the next one, or his message is sent again", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await ask("Выложи сайт");
    await stop();
    app.fake.startServer(true);
    await polls();
    await stop();
    app.fake.startServer(true);
    await polls();
    assert.equal(events("t3-continued"), 2);
    await stop();
    app.fake.startServer(false);
    await polls();
    assert.equal(words(alpha, "Выложи сайт"), 2);
    app.fake.reply(alpha, "[[topic: site]]\nВыложил.");
    await polls();
    assert.deepEqual(shown().map(([text]) => text), ["Выложи сайт", "Выложил."]);
  });

  test("the decision may fall while Crew is down or has just been started again", async () => {
    for (const continues of [true, false]) {
      app = makeApp();
      const { alpha } = await boot(app);
      await ask("Выложи сайт");
      app.fake.narrate(alpha, "Начинаю.");
      await ask("И проверь ссылки");
      await stop();
      await restartCrew();
      await polls();
      app.fake.startServer(continues);
      await polls(3);
      assert.deepEqual([words(alpha, "Выложи сайт"), words(alpha, "И проверь ссылки")], continues ? [1, 1] : [2, 2]);
      while (app.fake.activeRun(alpha)) app.fake.reply(alpha, "[[topic: site]]\nСделал.");
      await polls();
      assert.deepEqual(shown().slice(0, 3), [["Выложи сайт", "site"], ["И проверь ссылки", "site"], ["Сделал.", "site"]]);
      if (continues) await app.cleanup();
    }
  });

  test("a message added to the cut turn that Claude had not read: T3 drops it and Crew sends it again, or T3 holds it and Crew lets it go on", async () => {
    for (const holds of [false, true]) {
      app = makeApp();
      const { alpha } = await boot(app);
      app.fake.answersFinish = holds;
      app.fake.steersUnread = true;
      await ask("Выложи сайт");
      await ask("И проверь ссылки");
      assert.equal(app.fake.steered.length, 1);
      await stop();
      app.fake.steersUnread = false;
      app.fake.startServer(true);
      await polls(3);
      assert.equal(words(alpha, "Выложи сайт"), 1);
      assert.equal(words(alpha, "И проверь ссылки"), holds ? 1 : 2);
      app.fake.reply(alpha, "[[topic: site]]\nВыложил.");
      await polls(3);
      if (holds) {
        assert.deepEqual([app.fake.releases, events("held-released"), events("steer-own-run")], [[alpha], 1, 1]);
        app.fake.reply(alpha, "[[topic: links]]\nСсылки целы.");
        await polls();
        assert.deepEqual(shown(), [["Выложи сайт", "site"], ["И проверь ссылки", "links"], ["Выложил.", "site"], ["Ссылки целы.", "links"]]);
      } else assert.deepEqual(shown(), [["Выложи сайт", "site"], ["И проверь ссылки", "site"], ["Выложил.", "site"]]);
      assert.equal(app.fake.activeRun(alpha), null, "nothing is left over");
      if (!holds) await app.cleanup();
    }
  });

  test("nothing new goes into the thread in the seconds before T3 goes on with the cut turn", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await ask("Выложи сайт");
    await stop();
    app.fake.startServer(null);
    await ask("Ну как?");
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «Тесты» · turn ended · completed]\nзелёные", "subagent-event");
    await polls();
    assert.equal(app.fake.runs(alpha).at(-1)!.status, "cancelled", "a newer turn would keep T3 from going on");
    app.fake.decideCut(true);
    await polls();
    assert.equal(words(alpha, "Ну как?"), 1);
    app.fake.reply(alpha, "[[topic: site]]\nВыложил.");
    await polls();
    assert.equal(words(alpha, "зелёные"), 1);
    assert.equal(words(alpha, "Выложи сайт"), 1);
  });

  test("a cut turn of a call goes on in that call, and a cut checkpoint keeps its context until it has ended", async () => {
    app = makeApp();
    const { alpha, beta } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("Что с сайтом?"), "audio/wav");
    app.store.updateAgent("beta", { prepare_run_id: null });
    const checkpoint = (await app.fake.send(beta, "checkpoint")).runId;
    app.store.addSend({ run_id: checkpoint, agent_id: "beta", thread_id: beta, source: "checkpoint", call_id: null, payload: { text: "checkpoint", reason: "cold and large" } });
    app.store.updateAgent("beta", { prepare_run_id: checkpoint, reset_reason: "cold and large" });
    await stop();
    app.fake.startServer(true);
    await polls();
    assert.equal(app.stub.replies.length, 0);
    assert.equal(app.store.agent("beta")!.stale, 0);
    app.fake.reply(alpha, "[[topic: site]]\nСайт работает.");
    app.fake.reply(beta, "(silent)");
    await polls();
    assert.deepEqual(app.stub.replies.map((reply) => reply.text), ["Сайт работает."]);
    assert.equal(app.store.agent("beta")!.stale, 1, "dropped once the checkpoint is written");
  });

  test("a message held by the restart goes on once the cut turn has ended, each once and in order", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await ask("Выложи сайт");
    const first = await queued(alpha, "Потом почту");
    const second = await queued(alpha, "Потом отчёт");
    await stop();
    app.fake.startServer(null);
    await polls();
    assert.deepEqual(app.fake.releases, [], "not before T3 has gone on with the cut turn");
    app.fake.decideCut(true);
    await polls();
    assert.deepEqual(app.fake.releases, []);
    for (const [answer, runId] of [["Сайт готов.", null], ["Почта готова.", first], ["Отчёт готов.", second]] as const) {
      const ran = app.fake.reply(alpha, `[[topic: work]]\n${answer}`);
      if (runId) assert.equal(ran, runId);
      await polls();
    }
    assert.deepEqual(shown(3).map(([text]) => text), ["Сайт готов.", "Почта готова.", "Отчёт готов."]);
    assert.deepEqual([app.fake.releases, events("held-released")], [[alpha], 1]);
    assert.deepEqual(app.store.lastEvent("alpha", "held-released")!.detail, { threadId: alpha, runIds: [first, second] });
  });

  test("a message held although no turn was cut off goes on as soon as T3 is back; a refused try is repeated later", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await ask("Выложи сайт");
    await queued(alpha, "Потом почту");
    app.fake.stopServer();
    app.fake.startServer(true);
    app.fake.reply(alpha, "[[topic: site]]\nВыложил.");
    app.fake.stopServer();
    await polls(3);
    assert.equal(events("held-release-failed"), 0, "no try while T3 is down");
    app.fake.startServer(true);
    app.fake.failNextRelease = "queue.resume: not now";
    await polls(3);
    assert.deepEqual([app.fake.releases, events("held-release-failed"), events("held-released")], [[], 1, 0]);
    app.clock.advance(RELEASE_RETRY_MS[0]!);
    await polls();
    assert.deepEqual([app.fake.releases, events("held-released")], [[alpha], 1]);
  });

  test("what a usage limit or a lost login holds stays held until the turn after it has completed", async () => {
    for (const cause of ["limit", "login"] as const) {
      app = makeApp({ env: { CREW_USAGE: "off" } });
      const { alpha } = await boot(app);
      await ask("Выложи сайт");
      const held = await queued(alpha, "Потом почту");
      if (cause === "limit") app.fake.hitLimit(alpha, new Date(app.clock.ms + 60 * MINUTE).toISOString());
      else app.fake.loseLogin(alpha);
      await polls(3);
      app.fake.stopServer();
      app.fake.startServer(true);
      await polls(3);
      assert.deepEqual(app.fake.heldRuns(alpha).map((run) => run.runId), [held], cause);
      assert.deepEqual(app.fake.releases, [], cause);
      if (cause === "limit") {
        app.clock.advance(70 * MINUTE);
        await polls(3);
        assert.deepEqual([app.fake.activeRun(alpha) !== null, app.fake.releases], [true, []], "the resumed turn first");
        app.fake.reply(alpha, "[[topic: site]]\nВыложил.");
        await polls(3);
        assert.deepEqual(app.fake.releases, [alpha]);
        assert.equal(app.fake.activeRun(alpha)!.runId, held);
        await app.cleanup();
      }
    }
  });

  test("what an error or a stop by hand holds waits for a later turn that completes; reports still arrive meanwhile and can be that turn", async () => {
    for (const end of ["failed", "stopped"] as const) {
      app = makeApp();
      const { alpha } = await boot(app);
      app.fake.answersFinish = true;
      await ask("Выложи сайт");
      const held = await queued(alpha, "Потом почту");
      if (end === "failed") app.fake.reply(alpha, "API Error: overloaded", "failed");
      else app.fake.interrupt(alpha, "Stopped by user");
      await polls(3);
      app.clock.advance(10 * MINUTE);
      await polls(3);
      assert.deepEqual([app.fake.releases, app.fake.activeRun(alpha)!.runId], [[], held], end);
      await app.agents.sendToAgent("alpha", "[Sub-agent s1 «Тесты» · turn ended · completed]\nзелёные", "subagent-event");
      assert.equal(app.fake.runs(alpha).at(-1)!.status, "running", "the report is not kept behind the held message");
      await polls();
      assert.deepEqual(app.fake.releases, []);
      app.fake.reply(alpha, "(silent)");
      await polls(3);
      assert.deepEqual([app.fake.releases, app.fake.activeRun(alpha)!.runId, events("held-released")], [[alpha], held, 1]);
      if (end === "failed") await app.cleanup();
    }
  });

  test("an unread message that T3 holds because he stopped the turn is not let go at once", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.fake.answersFinish = true;
    app.fake.steersUnread = true;
    await ask("Выложи сайт");
    await ask("И проверь ссылки");
    app.fake.interrupt(alpha, "Stopped by user");
    step();
    const { runId } = app.fake.ownRun(alpha, "И проверь ссылки");
    await polls(3);
    assert.deepEqual([app.fake.releases, app.fake.heldRuns(alpha).map((run) => run.runId)], [[], [runId]]);
  });

  test("held messages of Crew's own sub-agents and background jobs go on too, those of a linked thread do not", async () => {
    app = makeApp();
    const { beta } = await boot(app);
    const own = await startSub(app, "alpha", { title: "Рассылка", brief: "Сделай рассылку." });
    const job = (await (await app.subs.background("beta", "Прогони e2e")).started)!;
    const linked = app.fake.createThread({ title: "Чужой", launchedBy: "someone" });
    app.store.addSub({ thread_id: linked, agent_id: "beta", title: "Чужой", project_root: "/p", branch: null, link: "", model: "claude-opus-5-6", state: "active", linked: 1 });
    await app.fake.send(linked, "работай");
    for (const threadId of [own, job, linked]) await app.fake.send(threadId, "и ещё");
    await stop();
    app.fake.startServer(true);
    await polls();
    for (const threadId of [own, job, linked]) app.fake.reply(threadId, "готово");
    await polls(3);
    assert.deepEqual(new Set(app.fake.releases), new Set([own, job]));
    assert.equal(app.store.sub(job)!.state, "active", "a background job is not closed over a message that waits in it");
    app.fake.reply(job, "и это готово");
    await polls();
    assert.equal(app.store.sub(job)!.state, "done");
    assert.equal(app.fake.heldRuns(linked).length, 1);
    assert.equal(app.fake.heldRuns(beta).length, 0);
  });

  test("a message to a sub-agent that T3 dropped unread is sent to it again", async () => {
    app = makeApp();
    await boot(app);
    const thread = await startSub(app, "alpha", { title: "Рассылка", brief: "Сделай рассылку." });
    app.fake.steersUnread = true;
    await app.subs.send("alpha", thread, "Добавь тему письма");
    assert.equal(words(thread, "Добавь тему письма"), 1);
    await stop();
    app.fake.startServer(true);
    await polls(3);
    assert.equal(words(thread, "Добавь тему письма"), 2);
    app.fake.steersUnread = false;
    assert.equal(events("subagent-resend"), 1);
    app.fake.reply(thread, "Готово.");
    await polls(3);
    assert.equal(words(thread, "Добавь тему письма"), 2);
  });
});
