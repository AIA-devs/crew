import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { isLoginText, LOGIN_RESUME_HEAD, LOGIN_RESUME_LINE, type LoginAccount } from "../server/logins.ts";
import { loginCommand, loginMessage, loginSpeech } from "../server/loginAlarm.ts";
import { CREW_MESSAGES } from "../server/protocol.ts";
import { TEXT } from "../server/texts.ts";
import { cachePath } from "../server/voice/cache.ts";
import { boot, fakeVoice, makeApp, sentTo, startSub, type TestApp } from "./helpers.ts";

const MINUTE = 60_000;
const OWNER = { home: "", name: "Claude", own: false };
const signedIn = (token: string, expiresAt: number | null = null) => JSON.stringify({ claudeAiOauth: { accessToken: token, refreshToken: "refresh", expiresAt } });
const EMPTIED = JSON.stringify({ claudeAiOauth: { accessToken: "", refreshToken: "", expiresAt: 0 } });

class Logged {
  readonly files = new Map<string, string | null>();
  status = 200;
  asked = 0;
  own = signedIn("good");

  read = (path: string): string | null => (this.files.has(path) ? this.files.get(path)! : this.own);

  fetch = async (): Promise<Response> => {
    this.asked += 1;
    return new Response(JSON.stringify({ limits: [{ kind: "weekly_all", percent: 10, resets_at: null, scope: null, is_active: true }] }), { status: this.status });
  };
}

describe("a lost Claude login", () => {
  let app: TestApp;
  let login: Logged;
  afterEach(async () => {
    await app?.cleanup();
  });

  const open = (env: Record<string, string> = {}) => {
    login = new Logged();
    app = makeApp({ env: { CREW_USAGE: "on", ...env }, overrides: { usageFetch: login.fetch, readCredentials: login.read } });
    return app;
  };
  const settle = async (rounds = 2) => {
    for (let round = 0; round < rounds; round += 1) {
      await app.supervisor.poll();
      await app.logins.settled();
      await app.supervisor.idle();
    }
    for (const agent of app.agents.list) await app.agents.kick(agent.id);
    for (const agent of app.agents.list) await app.subs.idle(agent.id);
  };
  const events = (kind: string) => app.store.db.prepare("SELECT agent_id, detail_json FROM events WHERE kind = ? ORDER BY id").all(kind).map((row) => ({ agentId: row.agent_id, detail: JSON.parse(String(row.detail_json)) }));
  const chat = (agentId: string, role: string) => app.store.recentMessages(agentId, 200).filter((m) => m.role === role && (m.kind === "text" || m.kind === "notice")).map((m) => String(m.body.text));
  const alarms = () => ["alpha", "beta"].flatMap((id) => chat(id, "agent")).filter((text) => text.includes("auth login"));
  const sub = (agentId: string, title: string, instance: string | null = null) => startSub(app, agentId, { title, brief: `${title}: сделай.`, noWorktree: true, instance });

  test("the incident: turns of several threads fail one after another, twice in a row on one super agent, and no context is dropped, nothing is lost, he hears of it once, and everything goes on after his login", async () => {
    open();
    const { alpha, beta } = await boot(app);
    const thread = await sub("alpha", "Сделать рассылку");
    const job = (await (await app.subs.background("beta", "Прогони e2e и скажи итог.")).started)!;
    await app.actions.andreiText("alpha", "Сделай отчёт");
    await app.actions.andreiText("alpha", "И добавь цифры за ноябрь");
    await app.fake.send(alpha, "[Agent beta · message]\nпосмотри логи");
    app.clock.advance(1000);
    await app.actions.andreiText("beta", "Что с релизом?");
    login.own = EMPTIED;
    app.fake.loseLogin(alpha);
    await app.fake.releaseHeld(alpha);
    app.fake.loseLogin(alpha);
    app.fake.loseLogin(beta);
    app.fake.loseLogin(thread);
    app.fake.loseLogin(job);
    await settle(3);
    for (let minute = 0; minute < 4; minute += 1) {
      app.clock.advance(MINUTE);
      for (const threadId of [alpha, beta]) if (app.fake.latestRun(threadId)!.status === "running") app.fake.loseLogin(threadId);
      await app.watchdog.pass();
      await settle();
    }
    assert.deepEqual(events("context-dropped"), []);
    assert.equal(app.store.agent("alpha")!.current_thread_id, alpha);
    assert.equal(app.store.agent("alpha")!.stale, 0);
    assert.deepEqual(["alpha", "beta"].flatMap((id) => chat(id, "system")).filter((text) => /failed/.test(text)), []);
    assert.equal(app.store.sub(job)!.state, "active");
    assert.equal(alarms().length, 1, "one message for five failed turns");
    assert.equal(app.stub.announced.length, 1, "and one call");
    assert.equal(chat("beta", "agent").at(-1), loginMessage({ ...OWNER, home: app.logins.lost()[0]!.home }, "ru"), "in the chat he used last");
    assert.equal(app.stub.announced[0]!.text, loginSpeech(OWNER, "ru"));
    assert.match(String(app.hub.bannerFrame().text), /^The Claude login is lost/);

    const sent = app.fake.calls.length;
    await app.actions.andreiText("alpha", "И ещё проверь почту");
    await app.actions.andreiText("alpha", "Ау?");
    await app.subs.send("alpha", thread, "Добавь тему письма");
    const later = await app.subs.start("alpha", { title: "Новый саб", brief: "Начни.", noWorktree: true });
    app.clock.advance(40 * MINUTE);
    await app.watchdog.pass();
    await settle(3);
    assert.equal(app.fake.calls.length, sent, "nothing goes to T3 while a turn could only fail");
    assert.equal(chat("alpha", "system").filter((text) => text === TEXT.loginLater).length, 1);
    assert.equal(app.store.sub(later.threadId)!.state, "queued");

    login.own = signedIn("new");
    await settle(3);
    const resumed = sentTo(app, alpha).filter((text) => text.startsWith(LOGIN_RESUME_HEAD));
    assert.equal(resumed.length, 1);
    assert.match(resumed[0]!, /\[Andrei · text\]\nСделай отчёт\n\n\[Andrei · text\]\nИ добавь цифры за ноябрь\n\n\[Agent beta · message\]\nпосмотри логи/);
    assert.match(sentTo(app, beta).find((text) => text.startsWith(LOGIN_RESUME_HEAD))!, /Что с релизом\?/);
    assert.ok(sentTo(app, thread)[0]!.startsWith(`[Crew] ${LOGIN_RESUME_LINE}`));
    assert.ok(sentTo(app, job)[0]!.startsWith(`[Crew] ${LOGIN_RESUME_LINE}`));
    app.fake.reply(alpha, "Отчёт готов.");
    await settle(3);
    const all = sentTo(app, alpha).join("\n\n");
    assert.match(all, /И ещё проверь почту/);
    assert.match(all, /Ау\?/);
    assert.match(sentTo(app, thread).join("\n\n"), /Добавь тему письма/);
    assert.equal(app.store.subByAlias(later.threadId)!.state, "active");
    assert.equal(app.hub.bannerFrame().text, "");
    assert.equal(chat("beta", "system").at(-1), TEXT.loginBack);
    assert.equal(alarms().length, 1);
    assert.equal(app.stub.announced.length, 1);
    app.fake.reply(job, "e2e зелёные.");
    await settle();
    assert.equal(app.store.sub(job)!.state, "done");
  });

  test("one odd failure while the sign-in still works raises no alarm: the turn goes on at once; the second time Crew waits a minute, and the third time it is a lost login", async () => {
    open();
    const { alpha } = await boot(app);
    const resumes = () => sentTo(app, alpha).filter((text) => text.startsWith(LOGIN_RESUME_HEAD)).length;
    await app.actions.andreiText("alpha", "Сделай отчёт");
    app.fake.loseLogin(alpha);
    await settle();
    assert.equal(resumes(), 1);
    app.clock.advance(MINUTE);
    app.fake.reply(alpha, "Отчёт готов.");
    await settle();
    assert.deepEqual([alarms(), app.stub.announced, app.limits.list()], [[], [], []]);

    await app.actions.andreiText("alpha", "Ещё раз");
    app.clock.advance(1000);
    app.fake.loseLogin(alpha);
    await settle(3);
    assert.equal(resumes(), 1, "now it waits first");
    app.clock.advance(MINUTE);
    await settle(3);
    assert.equal(resumes(), 2);
    assert.deepEqual(alarms(), []);
    app.clock.advance(1000);
    app.fake.reply(alpha, "Сделал.");
    await settle();
    await app.actions.andreiText("alpha", "И ещё");
    app.clock.advance(1000);
    app.fake.loseLogin(alpha);
    await settle(3);
    assert.equal(alarms().length, 1);
    assert.equal(app.logins.lost()[0]!.why, "repeated");
    assert.deepEqual(events("context-dropped"), []);
  });

  test("a thread whose turns keep failing while the sign-in looks fine is not sent turn after turn: he is told, once", async () => {
    open();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Сделай отчёт");
    let failed = 0;
    for (let step = 0; step < 30; step += 1) {
      app.clock.advance(MINUTE);
      if (app.fake.latestRun(alpha)!.status === "running") {
        app.fake.loseLogin(alpha);
        failed += 1;
      }
      await settle(1);
    }
    assert.ok(failed >= 3 && failed <= 10, `${failed} turns in half an hour`);
    assert.deepEqual([alarms().length, events("context-dropped").length], [1, 0]);
    app.clock.advance(30 * MINUTE);
    await settle(3);
    app.clock.advance(1000);
    app.fake.reply(alpha, "Отчёт готов.");
    await settle(3);
    assert.deepEqual([app.logins.lost(), app.limits.list()], [[], []]);
  });

  test("another profile's login is its own: only its threads pause and nothing moves to another subscription; the super agent whose login works hears of its sub-agent once", async () => {
    open({ CREW_SUB_PROVIDER_FALLBACK: "claudeMicro" });
    const micro = join(app.fx.dir, "claude-micro");
    app.fake.instanceList = [
      { id: "claudeAgent", driver: "claudeAgent", name: "Claude", home: null },
      { id: "claudeMicro", driver: "claudeAgent", name: "Claude · work", home: micro },
    ];
    const { alpha } = await boot(app);
    const mine = await sub("alpha", "Моё");
    const theirs = await sub("alpha", "Рабочее", "claudeMicro");
    login.files.set(join(micro, ".credentials.json"), EMPTIED);
    app.fake.loseLogin(theirs);
    await settle(3);
    app.fake.reply(alpha, "(silent)");
    await settle();
    const told = sentTo(app, alpha).filter((text) => text.includes("paused: Claude login lost"));
    assert.equal(told.length, 1);
    assert.match(told[0]!, /The Claude login of Claude · work is lost/);
    assert.equal(alarms().length, 1);
    assert.match(alarms()[0]!, new RegExp(`CLAUDE_CONFIG_DIR=${micro} claude auth login`));
    assert.match(app.stub.announced[0]!.text, /Claude work/);
    await app.actions.andreiText("alpha", "Как дела?");
    assert.equal(sentTo(app, alpha).at(-1), "[Andrei · text]\nКак дела?", "the other subscription goes on");
    assert.equal(app.fake.latestRun(mine)!.status, "running");
    app.clock.advance(24 * 60 * MINUTE);
    await settle(3);
    assert.deepEqual(app.fake.selectionSets, [], "nothing moves, not after a day either");
    assert.deepEqual(sentTo(app, theirs), []);
    assert.match(app.subs.statusOf(app.store.sub(theirs)!), /^paused: the Claude login is lost/);
    login.files.set(join(micro, ".credentials.json"), signedIn("new"));
    await settle(3);
    assert.equal(sentTo(app, theirs).length, 1);
    assert.equal(app.fake.thread(theirs)!.selection!.instanceId, "claudeMicro");
  });

  test("when a login is lost on the main subscription, the fallback subscription stays out of it", async () => {
    open({ CREW_PROVIDER_FALLBACK: "claudeMicro", CREW_SUB_PROVIDER_FALLBACK: "claudeMicro" });
    app.fake.instanceList = [
      { id: "claudeAgent", driver: "claudeAgent", name: "Claude", home: null },
      { id: "claudeMicro", driver: "claudeAgent", name: "Claude · work", home: join(app.fx.dir, "claude-micro") },
    ];
    const { alpha } = await boot(app);
    const thread = await sub("alpha", "Моё");
    await app.actions.andreiText("alpha", "Сделай отчёт");
    login.own = EMPTIED;
    app.fake.loseLogin(alpha);
    app.fake.loseLogin(thread);
    await settle(3);
    const calls = app.fake.calls.length;
    app.clock.advance(12 * 60 * MINUTE);
    await settle(3);
    assert.deepEqual([app.fake.calls.length - calls, app.fake.selectionSets, app.store.agent("alpha")!.current_thread_id], [0, [], alpha]);
    assert.deepEqual([...events("agent-moved"), ...events("subagent-switched"), ...events("account-limit")], []);
  });

  test("when the sign-in cannot be checked, one paused thread tries first, alone: only its second failure is a lost login, and its first success lets all of them go on", async () => {
    open();
    const { alpha, beta } = await boot(app);
    const resumes = (threadId: string) => sentTo(app, threadId).filter((text) => text.startsWith(LOGIN_RESUME_HEAD)).length;
    login.status = 503;
    await app.actions.andreiText("alpha", "Сделай отчёт");
    await app.actions.andreiText("beta", "Что с релизом?");
    app.fake.loseLogin(alpha);
    app.fake.loseLogin(beta);
    await settle(3);
    assert.deepEqual([resumes(alpha), resumes(beta), alarms().length], [0, 0, 0]);
    app.clock.advance(30_000);
    await settle(3);
    assert.deepEqual([resumes(alpha) + resumes(beta), alarms().length], [1, 0]);
    const first = resumes(alpha) === 1 ? alpha : beta;
    app.clock.advance(2000);
    app.fake.loseLogin(first);
    await settle(3);
    assert.deepEqual([alarms().length, app.stub.announced.length, app.logins.lost()[0]!.why], [1, 1, "trial"]);
    app.clock.advance(MINUTE);
    await settle(3);
    assert.equal(resumes(alpha) + resumes(beta), 2);
    app.fake.narrate(resumes(alpha) === 2 ? alpha : beta, "Продолжаю отчёт.");
    app.clock.advance(1000);
    await settle(3);
    assert.deepEqual([resumes(alpha), resumes(beta)].sort(), [1, 2], "the turn that writes again proves the login works");
    assert.deepEqual(app.logins.lost(), []);
  });

  test("a turn that background work started and in which Claude did nothing shows nothing about the login: it wakes no super agent, ends no pause and no loss", async () => {
    open();
    await boot(app);
    const thread = await sub("alpha", "Сделать рассылку");
    const other = await sub("beta", "Проверить тесты");
    const [suite, first, second] = [app.fake.addBackgroundTask(thread, { description: "suite" }), app.fake.addBackgroundTask(other, { description: "first" }), app.fake.addBackgroundTask(other, { description: "second" })];
    app.fake.reply(other, "(silent)");
    login.status = 503;
    app.fake.loseLogin(thread);
    await settle(3);
    app.fake.backgroundEnds(thread, suite, { empty: true });
    await settle(3);
    assert.deepEqual(events("forward"), []);
    assert.deepEqual(app.limits.list().map((pause) => [pause.threadId, pause.resumedAt]), [[thread, null]]);
    app.clock.advance(30_000);
    await settle(3);
    assert.equal(sentTo(app, thread).filter((text) => text.startsWith(`[Crew] ${LOGIN_RESUME_LINE}`)).length, 1);
    app.clock.advance(2000);
    app.fake.loseLogin(thread);
    await settle(3);
    app.subs.mark("alpha", thread, "done");
    app.clock.advance(MINUTE);
    await settle(3);
    assert.deepEqual([app.limits.list(), app.logins.lost().map((entry) => entry.openedAt !== null)], [[], [true]], "nobody is paused, so the next turn of anyone tries the login");
    app.clock.advance(1000);
    app.fake.backgroundEnds(other, first, { empty: true });
    await settle(3);
    assert.equal(app.logins.lost().length, 1);
    app.clock.advance(1000);
    app.fake.backgroundEnds(other, second);
    app.fake.reply(other, "Тесты зелёные.");
    await settle(3);
    assert.deepEqual(app.logins.lost(), []);
  });

  test("a sign-in due for renewal is renewed by one turn, not by all paused threads at once", async () => {
    open();
    const { alpha, beta } = await boot(app);
    login.own = signedIn("old", app.clock.ms + 2 * MINUTE);
    await app.actions.andreiText("alpha", "Сделай отчёт");
    await app.actions.andreiText("beta", "Что с релизом?");
    const thread = await sub("alpha", "Сделать рассылку");
    const threads = [alpha, beta, thread];
    for (const threadId of threads) app.fake.loseLogin(threadId);
    await settle(3);
    app.clock.advance(30_000);
    await settle(3);
    const running = () => threads.filter((threadId) => app.fake.latestRun(threadId)!.status === "running");
    assert.equal(running().length, 1);
    app.clock.advance(1000);
    app.fake.narrate(running()[0]!, "Продолжаю.");
    await settle(3);
    assert.deepEqual([running().length, alarms()], [3, []]);
  });

  test("a sign-in that is refused twice is lost, one that expired and was not renewed is tried by a turn, and a logout without a failed turn alarms nobody", async () => {
    open();
    const { alpha } = await boot(app);
    login.own = EMPTIED;
    app.clock.advance(10 * MINUTE);
    await settle(3);
    assert.deepEqual([alarms(), app.logins.list()], [[], []]);
    login.own = signedIn("revoked");
    login.status = 401;
    await app.actions.andreiText("alpha", "Сделай отчёт");
    app.fake.loseLogin(alpha);
    await settle(3);
    assert.deepEqual(alarms(), []);
    app.clock.advance(15_000);
    await settle(3);
    assert.deepEqual([alarms().length, app.logins.lost()[0]!.why], [1, "refused"]);
    login.own = signedIn("old", app.clock.ms - MINUTE);
    await settle(3);
    assert.equal(app.logins.lost().length, 1);
    assert.equal(sentTo(app, alpha).filter((text) => text.startsWith(LOGIN_RESUME_HEAD)).length, 1, "the changed sign-in is tried at once");
    app.clock.advance(1000);
    app.fake.reply(alpha, "Отчёт готов.");
    await settle();
    assert.deepEqual([app.logins.lost(), app.limits.list()], [[], []]);
  });

  test("a restart of Crew keeps the pauses and tells him nothing twice; a missed call rings once more after five minutes, a declined one does not", async () => {
    open();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Сделай отчёт");
    login.own = EMPTIED;
    app.fake.loseLogin(alpha);
    await settle(3);
    assert.equal(app.stub.announced.length, 1);
    const { fx, clock, fake } = app;
    await app.stop();
    app = makeApp({ fx, clock, fake, overrides: { usageFetch: login.fetch, readCredentials: login.read } });
    await settle(3);
    assert.deepEqual([alarms().length, app.stub.announced.length], [1, 0]);
    assert.equal(app.store.outbox("alpha").length, 0, "the agent is not told of a missed call it never made");
    assert.deepEqual(chat("alpha", "agent").filter((text) => text.startsWith("Missed call")), []);
    clock.advance(5 * MINUTE);
    await settle(3);
    assert.equal(app.stub.announced.length, 1);
    app.stub.finish(app.stub.announced[0]!.callId, "missed");
    clock.advance(10 * MINUTE);
    await settle(3);
    assert.equal(app.stub.announced.length, 1, "twice in all");
    login.own = signedIn("new");
    await settle(3);
    assert.equal(sentTo(app, alpha).filter((text) => text.startsWith(LOGIN_RESUME_HEAD)).length, 1);
    app.clock.advance(1000);
    app.fake.reply(alpha, "Готово.");
    await settle();

    await app.actions.andreiText("alpha", "Ещё");
    clock.advance(MINUTE);
    login.own = EMPTIED;
    app.fake.loseLogin(alpha);
    await settle(3);
    assert.equal(app.stub.announced.length, 2, "a new loss is a new call");
    app.stub.decline(app.stub.announced[1]!.callId);
    clock.advance(10 * MINUTE);
    await settle(3);
    assert.equal(app.stub.announced.length, 2);
  });

  test("the call waits while another one rings, and stops ringing when the login is back", async () => {
    open();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Сделай отчёт");
    app.stub.announceBusy = true;
    login.own = EMPTIED;
    app.fake.loseLogin(alpha);
    await settle(3);
    assert.deepEqual([alarms().length, app.stub.announced.length], [1, 0]);
    app.stub.announceBusy = false;
    await settle(1);
    assert.equal(app.stub.announced.length, 1);
    login.own = signedIn("new");
    await settle(3);
    assert.equal(app.stub.get(app.stub.announced[0]!.callId)!.status, "ended");
  });

  test("a call to an agent whose login is lost gets the prepared words, and Crew's own agents get no turn for it", async () => {
    open();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Сделай отчёт");
    assert.equal(app.stub.deps.noticeFor!("alpha"), null);
    login.own = EMPTIED;
    app.fake.loseLogin(alpha);
    await settle(3);
    assert.deepEqual(app.stub.deps.noticeFor!("alpha"), { text: loginSpeech(OWNER, "ru"), language: "ru" });
    const calls = app.fake.calls.length;
    assert.equal(await app.agents.prepareCall("alpha", "c1"), "kept");
    assert.equal(app.fake.calls.length, calls);
    login.own = signedIn("new");
    await settle(3);
    assert.equal(app.stub.deps.noticeFor!("alpha"), null);
  });

  test("a linked thread that lost its login is reported with a line on how it goes on; a memory pass waits without counting a try; an interrupted sub-agent waits for the login", async () => {
    open();
    const { alpha } = await boot(app);
    const linked = app.fake.createThread({ title: "vw-1 · Чужой", projectRoot: "/fake/alpha" });
    await app.fake.setSelection(linked, { instanceId: "claudeAgent", model: "claude-opus-5-6" });
    app.fake.inject(linked, "Сделай", "user");
    app.subs.link("alpha", linked);
    const thread = await sub("alpha", "Моё");
    app.store.addMemoryPass("beta", "2026-11-30T00:00:00.000Z", "2026-12-01T09:59:00.000Z");
    app.store.addMessage("beta", "andrei", "text", { text: "Кнопки зелёные", via: "text" });
    app.store.db.prepare("UPDATE messages SET created_at = '2026-12-01T09:00:00.000Z' WHERE agent_id = 'beta' AND role = 'andrei'").run();
    await app.keeper.tick();
    const pass = app.store.openMemoryPasses("beta")[0]!;
    assert.equal(pass.state, "running");
    login.own = EMPTIED;
    app.fake.loseLogin(linked);
    app.fake.loseLogin(pass.threadId!);
    await app.keeper.tick();
    await settle(3);
    app.fake.interrupt(thread);
    await settle(3);
    app.clock.advance(20 * MINUTE);
    await app.keeper.tick();
    await app.watchdog.pass();
    const waiting = app.store.openMemoryPasses("beta")[0]!;
    assert.deepEqual([waiting.state, waiting.tries, waiting.threadId], ["queued", 0, null]);
    assert.deepEqual(sentTo(app, thread), []);
    assert.equal(alarms().length, 1);
    login.own = signedIn("new");
    await settle(3);
    await app.keeper.tick();
    assert.equal(app.store.openMemoryPasses("beta")[0]!.state, "running");
    assert.ok(sentTo(app, thread)[0]!.startsWith(`[Crew] ${LOGIN_RESUME_LINE}`));
    assert.match(sentTo(app, alpha).join("\n\n"), /Crew never writes to a linked thread/);
    assert.deepEqual(sentTo(app, linked), []);
  });

  test("a turn after the login that was cut off by a restart is sent again with everything that still waits", async () => {
    open();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Сделай отчёт");
    login.own = EMPTIED;
    app.fake.loseLogin(alpha);
    await settle(3);
    login.own = signedIn("new");
    await settle(3);
    app.clock.advance(1000);
    app.fake.interrupt(alpha);
    await settle();
    app.clock.advance(2 * MINUTE);
    await settle(3);
    const resumed = sentTo(app, alpha).filter((text) => text.startsWith(LOGIN_RESUME_HEAD));
    assert.equal(resumed.length, 2);
    assert.match(resumed[1]!, /Сделай отчёт/);
    app.clock.advance(1000);
    app.fake.reply(alpha, "Готово.");
    await settle();
    assert.deepEqual(app.limits.list(), []);
  });

  test("a context that was being saved when the login was lost is dropped only after the saving was finished", async () => {
    open();
    const { alpha } = await boot(app);
    app.fake.setTokens(alpha, 900_000);
    app.clock.advance(20 * MINUTE);
    await settle(3);
    assert.equal(sentTo(app, alpha).at(-1), CREW_MESSAGES.prepare);
    login.own = EMPTIED;
    app.fake.loseLogin(alpha);
    await settle(3);
    app.clock.advance(20 * MINUTE);
    await settle(3);
    assert.deepEqual([app.store.agent("alpha")!.stale, alarms().length], [0, 1]);
    login.own = signedIn("new");
    await settle(3);
    assert.ok(sentTo(app, alpha).at(-1)!.startsWith(LOGIN_RESUME_HEAD));
    assert.equal(app.store.agent("alpha")!.stale, 0);
    app.clock.advance(1000);
    app.fake.reply(alpha, "(silent)");
    await settle(3);
    assert.equal(app.store.agent("alpha")!.stale, 1);
  });

  test("what the call says is made before anything is lost, for every Claude profile, in the language he writes in", async () => {
    open();
    app.fake.instanceList = [
      { id: "claudeAgent", driver: "claudeAgent", name: "Claude", home: null },
      { id: "claudeMicro", driver: "claudeAgent", name: "Claude · work", home: join(app.fx.dir, "claude-micro") },
      { id: "codex", driver: "codex", name: "Codex", home: null },
    ];
    await boot(app);
    const made = (account: LoginAccount, language: "ru" | "en") => existsSync(cachePath(app.fx.cfg.home, fakeVoice, loginSpeech(account, language), language));
    const work = { home: "", name: "Claude · work", own: true };
    await app.loginAlarm.prepare();
    assert.deepEqual([made(OWNER, "en"), made(work, "en"), made(OWNER, "ru")], [true, true, false]);
    await app.actions.andreiText("alpha", "Привет");
    await app.loginAlarm.prepare();
    assert.deepEqual([made(OWNER, "ru"), made(work, "ru")], [true, true]);
  });

  test("a sub-agent he wants elsewhere can still be moved by hand, in words that fit", async () => {
    open();
    app.fake.instanceList = [
      { id: "claudeAgent", driver: "claudeAgent", name: "Claude", home: null },
      { id: "claudeMicro", driver: "claudeAgent", name: "Claude · work", home: join(app.fx.dir, "claude-micro") },
    ];
    await boot(app);
    const thread = await sub("alpha", "Моё");
    login.own = EMPTIED;
    app.fake.loseLogin(thread);
    await settle(3);
    const moved = await app.subs.switchInstance("alpha", thread, "claudeMicro");
    assert.equal(moved.outcome, "resumed");
    assert.match(sentTo(app, thread)[0]!, /^\[Crew\] The Claude login of claudeAgent \(Claude\) is lost, which stopped your previous turn\. Crew moved this thread to claudeMicro \(Claude · work\)/);
  });
});

test("what Claude Code writes when it has no login is told from other failures", () => {
  for (const text of ["Failed to authenticate: OAuth session expired and could not be refreshed", "OAuth token revoked · Please run /login", "Not logged in · Please run /login", "Failed to authenticate. API Error: 401 {}"]) assert.ok(isLoginText(text), text);
  for (const text of ["", "You've hit your limit · resets 7am (UTC)", "API Error: 529 Overloaded", `Готово. ${"а".repeat(700)} Please run /login`, "Поправил экран входа: Failed to authenticate больше не показывается."]) assert.equal(isLoginText(text), false, text);
});
