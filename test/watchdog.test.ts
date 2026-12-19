import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { parkEndedText, RESUME_TEXT } from "../server/supervisor.ts";
import { boot, makeApp, type TestApp, sentTo, unstamp, userMessages, startSub } from "./helpers.ts";

const MIN = 60_000;

async function sub(app: TestApp, title: string): Promise<string> {
  return await startSub(app, "alpha", { title, brief: "Бриф." });
}

function watchdogMessages(app: TestApp, thread: string): string[] {
  return sentTo(app, thread).filter((m) => m.startsWith("[Watchdog]"));
}

describe("watchdog", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("an active run silent for 40 minutes is reported as possibly stuck, at most once per 3 hours", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const thread = await sub(app, "Долгая задача");
    app.fake.narrate(thread, "Начинаю");
    app.clock.advance(39 * MIN);
    assert.deepEqual(await app.watchdog.pass(), []);
    app.clock.advance(2 * MIN);
    const findings = await app.watchdog.pass();
    assert.deepEqual(findings.map((f) => f.kind), ["stuck"]);
    const sent = watchdogMessages(app, alpha);
    assert.equal(sent.length, 1);
    assert.match(sent[0]!, new RegExp(`^\\[Watchdog\\]\\n- Sub-agent ${thread} «Долгая задача»: its run is active but it has written nothing for 41 min`));
    assert.equal(app.store.send(app.fake.runs(alpha).at(-1)!.runId)?.source, "watchdog");
    app.fake.reply(alpha, "(silent)");
    app.clock.advance(60 * MIN);
    assert.deepEqual(await app.watchdog.pass(), []);
    app.clock.advance(2 * 60 * MIN);
    assert.deepEqual((await app.watchdog.pass()).map((f) => f.kind), ["stuck"]);
  });

  test("a repeated finding backs off: 3 h, then 12 h, then 24 h, and starts over once it clears", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const thread = await sub(app, "Молчит");
    app.fake.narrate(thread, "Начинаю");
    const HOUR = 60 * MIN;
    const kinds = async () => (await app.watchdog.pass()).map((f) => f.kind);
    app.clock.advance(41 * MIN);
    assert.deepEqual(await kinds(), ["stuck"]);
    app.clock.advance(3 * HOUR);
    assert.deepEqual(await kinds(), ["stuck"], "second report after 3 h");
    app.clock.advance(3 * HOUR);
    assert.deepEqual(await kinds(), [], "third waits 12 h");
    app.clock.advance(9 * HOUR);
    assert.deepEqual(await kinds(), ["stuck"]);
    app.clock.advance(12 * HOUR);
    assert.deepEqual(await kinds(), [], "then 24 h");
    app.clock.advance(12 * HOUR);
    assert.deepEqual(await kinds(), ["stuck"]);
    app.fake.narrate(thread, "Живой");
    assert.deepEqual(await kinds(), []);
    assert.equal(JSON.parse(app.store.sub(thread)!.watchdog_json!).found.stuck, undefined, "cleared when the condition is gone");
    app.clock.advance(41 * MIN);
    assert.deepEqual(await kinds(), ["stuck"], "starts again at the first step");
    app.clock.advance(3 * HOUR);
    assert.deepEqual(await kinds(), ["stuck"]);
    assert.equal(sentTo(app, alpha).length, 1, "later findings wait while the agent is busy with the first");
    assert.equal(app.store.events("forwarded").filter((e) => (e.detail as { source: string }).source === "watchdog").length, 6);
  });

  test("a sub-agent idle for 60 minutes and not done is reported; done ones and ones whose background helpers still run are not", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const idle = await sub(app, "Ждёт");
    const done = await sub(app, "Закрыта");
    const helpers = await sub(app, "Ждёт помощников");
    app.fake.reply(idle, "Жду ответа");
    app.fake.reply(done, "Готово");
    app.fake.reply(helpers, "Запустил трёх помощников в фоне, жду их");
    app.fake.background.set(helpers, 3);
    app.subs.mark("alpha", done, "done");
    await app.supervisor.poll();
    app.fake.reply(alpha, "(silent)");
    app.clock.advance(61 * MIN);
    const findings = await app.watchdog.pass();
    assert.deepEqual(findings.map((f) => [f.kind, f.threadId]), [["idle", idle]]);
    assert.match(sentTo(app, alpha).join("\n"), /\[Watchdog\]\n- Sub-agent \S+ «Ждёт»: idle for 61 min and not marked done/);
    assert.doesNotMatch(sentTo(app, alpha).join("\n"), /«Ждёт помощников»: idle/);
    app.fake.background.set(helpers, 0);
    assert.deepEqual((await app.watchdog.pass()).map((f) => [f.kind, f.threadId]), [["idle", helpers]], "once its background work is gone without a new turn, it is idle");
  });

  test("a parked sub-agent is not reported idle until it starts a new turn; a stuck or failed run of it still is, and forgotten ones are reported as before", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const lead = await sub(app, "Лид конвейера");
    const forgotten = await sub(app, "Забытая");
    app.fake.reply(lead, "Жду задачу от конвейера");
    app.fake.reply(forgotten, "Жду");
    await app.supervisor.poll();
    app.fake.reply(alpha, "(silent)");
    app.subs.park("alpha", lead, "ждёт задач от конвейера");
    assert.equal(app.subs.statusOf(app.store.sub(lead)!), "idle, parked: ждёт задач от конвейера");
    const idleFor = async (thread: string) => (await app.watchdog.pass()).filter((f) => f.threadId === thread).map((f) => f.kind);
    app.clock.advance(61 * MIN);
    assert.deepEqual((await app.watchdog.pass()).map((f) => [f.kind, f.threadId]), [["idle", forgotten]]);
    app.clock.advance(30 * 60 * MIN);
    assert.deepEqual(await idleFor(lead), [], "still quiet a day later");

    await app.fake.send(lead, "Задача от конвейера: упал шаг сборки");
    assert.equal(app.subs.statusOf(app.store.sub(lead)!), "running");
    app.fake.narrate(lead, "Смотрю");
    app.clock.advance(41 * MIN);
    assert.deepEqual(await idleFor(lead), ["stuck"], "a stuck run of a parked sub-agent is reported");
    app.fake.reply(lead, "Починил, жду дальше");
    await app.supervisor.poll();
    while (app.fake.activeRun(alpha)) {
      app.fake.reply(alpha, "(silent)");
      await app.supervisor.poll();
    }
    assert.ok(sentTo(app, alpha).some((m) => m.includes(`[Sub-agent ${lead} «Лид конвейера» · turn ended · completed]\nПочинил, жду дальше\n${parkEndedText(lead)}`)), sentTo(app, alpha).join("\n---\n"));
    assert.equal(app.store.sub(lead)!.parked_json, null);
    assert.equal(app.subs.statusOf(app.store.sub(lead)!), "idle, waits for a message");
    app.clock.advance(61 * MIN);
    assert.deepEqual(await idleFor(lead), ["idle"], "after its new turn it is reported idle again");

    app.subs.park("alpha", lead, null);
    assert.equal(app.subs.statusOf(app.store.sub(lead)!), "idle, parked");
    await app.fake.send(lead, "Ещё задача");
    app.fake.reply(lead, null, "failed");
    assert.deepEqual(await idleFor(lead), ["failed"], "a failed run is reported, parked or not");
  });

  test("a linked thread is never resumed or reported idle; a failed or long-interrupted run of it is reported", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const link = (title: string) => {
      const id = app.fake.createThread({ title, projectRoot: app.agents.config("alpha").projectRoot, launchedBy: "orchestrator" });
      app.subs.link("alpha", id);
      return id;
    };
    const waiting = link("vw-1 · Ждёт Андрея");
    const broken = link("vw-2 · Падает");
    const cut = link("vw-3 · Прервали");
    for (const id of [waiting, broken, cut]) await app.fake.send(id, "/ticket");
    app.fake.reply(waiting, "Жду ок на спек");
    app.fake.reply(broken, null, "failed");
    app.fake.interrupt(cut);
    await app.supervisor.poll();
    while (app.fake.activeRun(alpha)) {
      app.fake.reply(alpha, "(silent)");
      await app.supervisor.poll();
    }
    app.clock.advance(9 * MIN);
    assert.deepEqual((await app.watchdog.pass()).map((f) => [f.kind, f.threadId]), [["failed", broken]]);
    app.clock.advance(61 * MIN);
    assert.deepEqual((await app.watchdog.pass()).map((f) => [f.kind, f.threadId]), [["interrupted", cut]]);
    const sent = watchdogMessages(app, alpha);
    assert.match(sent[0]!, new RegExp(`^\\[Watchdog\\]\\n- Linked thread ${broken} «vw-2 · Падает»: its last run failed 9 min ago\\. Crew does not restart threads it did not start`));
    assert.deepEqual(userMessages(app, cut), ["/ticket"]);
    assert.ok(!sent.join("\n").includes(waiting));
  });

  test("a failed last run is reported to the super agent", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const thread = await sub(app, "Падает");
    app.fake.reply(thread, null, "failed");
    const findings = await app.watchdog.pass();
    assert.deepEqual(findings.map((f) => f.kind), ["failed"]);
    assert.match(watchdogMessages(app, alpha)[0]!, /«Падает»: its last run failed/);
  });

  test("an interrupted run that was never resumed is resumed by the watchdog", async () => {
    app = makeApp();
    await boot(app);
    const thread = await sub(app, "Прервана");
    app.fake.interrupt(thread);
    for (const run of app.fake.runs(thread)) app.store.markProcessed(run.runId, thread);
    const findings = await app.watchdog.pass();
    assert.deepEqual(findings.map((f) => f.kind), ["resumed"]);
    assert.deepEqual(sentTo(app, thread), [RESUME_TEXT]);
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, thread), [RESUME_TEXT]);
  });

  test("findings for one agent go in a single [Watchdog] message", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const a = await sub(app, "Первая");
    const b = await sub(app, "Вторая");
    app.fake.reply(a, null, "failed");
    app.fake.reply(b, null, "failed");
    await app.watchdog.pass();
    const sent = watchdogMessages(app, alpha);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.split("\n").length, 3);
  });

  test("two failed runs of a super agent drop its context from the watchdog", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.fake.send(alpha, "[Andrei · text]\nодин");
    app.fake.reply(alpha, null, "failed");
    await app.fake.send(alpha, "[Andrei · text]\nдва");
    app.fake.reply(alpha, null, "failed");
    assert.equal((await app.watchdog.pass()).some((f) => f.kind === "agent-stale"), false, "not before both runs are processed");
    for (const run of app.fake.runs(alpha)) app.store.markProcessed(run.runId, alpha);
    const findings = await app.watchdog.pass();
    assert.ok(findings.some((f) => f.kind === "agent-stale" && f.agentId === "alpha"));
    assert.equal(app.store.agent("alpha")!.stale, 1);
  });

  test("an unreadable T3 database raises a banner and logs the pass", async () => {
    app = makeApp();
    await boot(app);
    app.fake.dbError = "unable to open database file";
    const findings = await app.watchdog.pass();
    assert.deepEqual(findings.map((f) => f.kind), ["t3-db"]);
    assert.equal(app.hub.bannerFrame().text, "Crew can’t read T3 data, agent statuses may lag behind.");
    const logged = app.store.events("watchdog")[0]!.detail as { findings: { kind: string }[] };
    assert.equal(logged.findings[0]!.kind, "t3-db");
    app.fake.dbError = null;
    await app.watchdog.pass();
    assert.equal(app.hub.bannerFrame().text, "");
  });

  test("a recently failing T3 CLI raises a banner", async () => {
    app = makeApp();
    await boot(app);
    app.fake.cliError = "spawn t3 ENOENT";
    const findings = await app.watchdog.pass();
    assert.ok(findings.some((f) => f.kind === "t3-cli"));
    assert.equal(app.hub.bannerFrame().text, "T3 isn’t answering Crew’s commands.");
  });

  test("every pass writes an events row", async () => {
    app = makeApp();
    await boot(app);
    await app.watchdog.pass();
    await app.watchdog.pass();
    assert.equal(app.store.events("watchdog").length, 2);
  });
});
