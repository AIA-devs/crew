import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { RESUME_TEXT } from "../server/supervisor.ts";
import { FakeT3 } from "../server/t3/fake.ts";
import { boot, Clock, fixture, makeApp, type TestApp, sentTo, unstamp, userMessages, startSub } from "./helpers.ts";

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

async function sub(app: TestApp, agentId = "alpha", title = "Сделать рассылку"): Promise<string> {
  return startSub(app, agentId, { title, brief: "Сделай рассылку." });
}

describe("supervisor", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("final text of a completed run becomes an agent message; narration and (silent) do not", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Что нового?");
    app.fake.narrate(alpha, "Смотрю память…");
    app.fake.reply(alpha, "Всё по плану.");
    await app.supervisor.poll();
    assert.deepEqual(texts(app, "alpha"), ["Всё по плану."]);
    await app.actions.andreiText("alpha", "ок");
    app.fake.reply(alpha, "  (silent)\n");
    await app.supervisor.poll();
    assert.deepEqual(texts(app, "alpha"), ["Всё по плану."]);
  });

  test("a message Andrei types straight into the agent's T3 thread is shown in his chat once and answered there", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.clock.ms += 5 * 60_000;
    await app.fake.send(alpha, "Как там рассылка?");
    await app.supervisor.poll();
    await app.supervisor.poll();
    const andrei = app.store.recentMessages("alpha", 100).filter((m) => m.role === "andrei" && m.kind === "text");
    assert.equal(andrei.filter((m) => m.body.text === "Как там рассылка?").length, 1);
    assert.equal(app.store.agent("alpha")!.last_andrei_at, app.clock.now().toISOString());
    app.fake.reply(alpha, "[[topic: mailing]]\nИдёт.");
    await app.supervisor.poll();
    assert.deepEqual(texts(app, "alpha").slice(-1), ["Идёт."]);
    const shown = app.store.recentMessages("alpha", 100).filter((m) => m.body.text === "Как там рассылка?" || m.body.text === "Идёт.");
    assert.deepEqual(shown.map((m) => m.topic), ["mailing", "mailing"]);
    await app.fake.send(alpha, "/compact");
    await app.supervisor.poll();
    assert.equal(app.store.recentMessages("alpha", 100).filter((m) => m.body.text === "/compact").length, 0);
  });

  test("each run is handled once even across repeated polls", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Привет");
    app.fake.reply(alpha, "Привет!");
    await app.supervisor.poll();
    await app.supervisor.poll();
    await app.supervisor.poll();
    assert.deepEqual(texts(app, "alpha"), ["Привет!"]);
  });

  test("a run started by a call utterance is handed to the CallManager and shown with via call", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("Что сейчас происходит?"), "audio/wav");
    const sent = sentTo(app, alpha);
    assert.match(sent[sent.length - 1]!, /^\[Andrei · call\]\nЧто сейчас происходит\?\n\(Live call\. Answer in one short spoken sentence, two at most/);
    app.fake.reply(alpha, "Сейчас два саб-агента работают.");
    await app.supervisor.poll();
    assert.deepEqual(app.stub.replies.at(-1), { callId: call.id, text: "Сейчас два саб-агента работают." });
    const shown = app.store.recentMessages("alpha", 50).filter((m) => m.kind === "text" && m.role === "agent");
    assert.equal(shown.at(-1)!.body.via, "call");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nспасибо"), "audio/wav");
    app.fake.reply(alpha, "(silent)");
    await app.supervisor.poll();
    assert.deepEqual(app.stub.replies.at(-1), { callId: call.id, text: "(silent)" });
  });

  test("failed super agent run: a notice, never an agent message", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Сделай что-нибудь");
    app.fake.reply(alpha, "частичный текст", "failed");
    await app.supervisor.poll();
    assert.deepEqual(texts(app, "alpha"), []);
    assert.ok(notices(app, "alpha").some((t) => /turn failed/.test(t)));
  });

  test("interrupted run after a restart re-sends Andrei's message once; a deliberate stop does not", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Важное сообщение");
    app.fake.interrupt(alpha);
    await app.supervisor.poll();
    const sent = sentTo(app, alpha);
    assert.deepEqual(sent.slice(-2), ["[Andrei · text]\nВажное сообщение", "[Andrei · text]\nВажное сообщение"]);
    app.fake.interrupt(alpha);
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).length, sent.length, "only once");
    await app.actions.andreiText("alpha", "Ещё одно");
    app.fake.interrupt(alpha, "Stopped by user");
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).length, sent.length + 1);
    assert.ok(notices(app, "alpha").some((t) => t === "The agent’s turn was stopped by hand in T3."));
  });

  test("sub-agent turn end is forwarded to its super agent with the header", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const thread = await sub(app);
    app.fake.narrate(thread, "Читаю код рассылки");
    await app.supervisor.poll();
    const view = app.supervisor.agentView("alpha");
    assert.equal(view.subagents[0]!.activity, "Читаю код рассылки");
    assert.equal(view.subagents[0]!.runStatus, "running");
    assert.equal(view.status, "working");
    app.fake.reply(thread, "План: три шага. Вопрос: слать по пятницам?");
    await app.supervisor.poll();
    const sent = sentTo(app, alpha);
    assert.equal(sent.at(-1), `[Sub-agent ${thread} «Сделать рассылку» · turn ended · completed]\nПлан: три шага. Вопрос: слать по пятницам?`);
    const runs = app.fake.runs(alpha);
    assert.equal(app.store.send(runs.at(-1)!.runId)?.source, "subagent-event");
    assert.equal(app.store.sub(thread)!.last_run_status, "completed");
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).length, sent.length, "forwarded once");
  });

  test("failed sub-agent run is forwarded with (no text)", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const thread = await sub(app);
    app.fake.reply(thread, null, "failed");
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).at(-1), `[Sub-agent ${thread} «Сделать рассылку» · turn ended · failed]\n(no text)`);
  });

  test("interrupted sub-agent is resumed once per run and the super agent is not bothered", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const thread = await sub(app);
    app.fake.interrupt(thread);
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, thread), [RESUME_TEXT]);
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, thread), [RESUME_TEXT]);
    assert.equal(sentTo(app, alpha).length, 0);
    assert.ok(app.store.events("resume").length === 1);
  });

  test("a deliberately interrupted sub-agent is reported, not resumed", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const thread = await sub(app);
    app.fake.interrupt(thread, "Stopped by user");
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, thread), []);
    assert.equal(sentTo(app, alpha).at(-1), `[Sub-agent ${thread} «Сделать рассылку» · turn ended · interrupted]\n(Stopped by user)`);
  });

  test("resuming gives up after three interruptions in a row", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const thread = await sub(app);
    for (let i = 0; i < 4; i += 1) {
      app.fake.interrupt(thread);
      await app.supervisor.poll();
    }
    assert.equal(sentTo(app, thread).length, 3);
    assert.match(sentTo(app, alpha).at(-1)!, /Interrupted 4 times in a row; Crew stopped resuming it/);
  });

  test("pending T3 prompts on a sub-agent are forwarded once per request", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const thread = await sub(app);
    app.fake.addRequest(thread, "user_input", { questions: ["Какой цвет?"] });
    await app.supervisor.poll();
    await app.supervisor.poll();
    const blocked = sentTo(app, alpha).filter((m) => m.includes("blocked on a T3 prompt"));
    assert.equal(blocked.length, 1);
    assert.match(blocked[0]!, new RegExp(`^\\[Sub-agent ${thread} «Сделать рассылку» · blocked on a T3 prompt\\]\\nKind: user_input\\nPayload: .*Какой цвет`));
  });

  test("done sub-agents are no longer forwarded", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const thread = await sub(app);
    app.subs.mark("alpha", thread, "done");
    app.fake.reply(thread, "Готово");
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).length, 0);
  });

  test("an unreadable T3 database becomes a banner and an event, and polling recovers", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const frames: { t: string; text?: string }[] = [];
    const original = app.hub.broadcast.bind(app.hub);
    app.hub.broadcast = (msg: object) => {
      frames.push(msg as { t: string });
      original(msg);
    };
    app.fake.dbError = "database is locked";
    await app.supervisor.poll();
    assert.ok(frames.some((f) => f.t === "banner" && f.text === "Crew can’t read T3 data, agent statuses may lag behind."));
    assert.equal(app.store.events("t3-db-error").length, 1);
    await app.supervisor.poll();
    assert.equal(app.store.events("t3-db-error").length, 1);
    app.fake.dbError = null;
    await app.actions.andreiText("alpha", "ты жив?");
    app.fake.reply(alpha, "Да.");
    await app.supervisor.poll();
    assert.deepEqual(texts(app, "alpha"), ["Да."]);
    assert.equal(app.hub.bannerFrame().text, "");
  });

  test("a failing T3 CLI send becomes a notice and the message is retried later", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.fake.failNextSend = "t3 thread send failed (exit 1): connection refused";
    const { result } = await app.actions.andreiText("alpha", "Проверка");
    assert.deepEqual(result, { ok: true, runId: null, queued: true }, "a message waiting for a retry counts as queued");
    assert.ok(notices(app, "alpha").includes("The message hasn’t reached the agent yet. Crew will send it again."));
    assert.equal(notices(app, "alpha").some((t) => /connection refused|exit 1/.test(t)), false);
    assert.ok(app.store.events("send-failed").some((e) => /connection refused/.test(JSON.stringify(e.detail))));
    assert.equal(app.store.outbox("alpha").length, 1);
    assert.equal(app.hub.bannerFrame().text, "T3 isn’t accepting messages right now. Crew will retry.");
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).length, 1, "the failed attempt only");
    const second = await app.actions.andreiText("alpha", "Второе");
    assert.equal(second.result.ok && second.result.queued, true, "a later message waits behind the failed one");
    assert.equal(sentTo(app, alpha).length, 1);
    app.clock.advance(31_000);
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, alpha).slice(-2), ["[Andrei · text]\nПроверка", "[Andrei · text]\nВторое"]);
    assert.equal(app.store.outbox("alpha").length, 0);
    assert.equal(app.hub.bannerFrame().text, "");
  });

  test("restart: history is not replayed, runs that ended while Crew was down are handled", async () => {
    const clock = new Clock("2026-12-01T10:00:00.000Z");
    const fake = new FakeT3({ now: clock.now });
    const fx = fixture();
    const first = makeApp({ fx, clock, fake });
    const { alpha } = await boot(first);
    first.supervisor.start();
    first.supervisor.stop();
    await first.actions.andreiText("alpha", "до рестарта");
    fake.reply(alpha, "ответ до рестарта");
    await first.supervisor.poll();
    await first.stop();

    clock.advance(30_000);
    await fake.send(alpha, "[Andrei · text]\nпока Crew лежал");
    fake.reply(alpha, "ответ, пока Crew лежал");

    app = makeApp({ fx, clock, fake });
    await app.supervisor.poll();
    assert.deepEqual(texts(app, "alpha"), ["ответ до рестарта", "ответ, пока Crew лежал"]);
    await app.supervisor.poll();
    assert.deepEqual(texts(app, "alpha"), ["ответ до рестарта", "ответ, пока Crew лежал"]);
  });

  test("restart: terminal runs before the last heartbeat that were never processed are skipped", async () => {
    const clock = new Clock("2026-12-01T10:00:00.000Z");
    const fake = new FakeT3({ now: clock.now });
    const fx = fixture();
    const first = makeApp({ fx, clock, fake });
    const { alpha } = await boot(first);
    await fake.send(alpha, "[Andrei · text]\nстарое");
    fake.reply(alpha, "старый ответ из истории");
    clock.advance(10_000);
    first.store.heartbeat();
    await first.stop();
    clock.advance(10_000);
    app = makeApp({ fx, clock, fake });
    await app.supervisor.poll();
    assert.deepEqual(texts(app, "alpha"), []);
    const startup = app.store.events("startup")[0]!.detail as { skipped: number };
    assert.equal(startup.skipped, 1);
  });

  test("fake mode: a fresh fake T3 after a restart gives an agent a new thread with its next input and stops unknown sub-agents", async () => {
    const clock = new Clock();
    const fx = fixture();
    const first = makeApp({ fx, clock });
    const { alpha } = await boot(first);
    const thread = await startSub(first, "alpha", { title: "Старый", brief: "b" });
    await first.stop();
    first.fake.close();
    app = makeApp({ fx, clock });
    assert.equal(app.store.agent("alpha")!.current_thread_id, null);
    assert.equal(app.store.sub(thread)!.state, "stopped");
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.current_thread_id, null, "no context without an input");
    await app.actions.andreiText("alpha", "снова здесь");
    const fresh = app.store.agent("alpha")!.current_thread_id;
    assert.ok(fresh && fresh !== alpha && app.fake.threads.has(fresh));
  });

  test("agent status: waiting-for-you with open questions, working during a run, idle otherwise", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    assert.equal(app.supervisor.agentView("alpha").status, "idle");
    await app.actions.andreiText("alpha", "работай");
    assert.equal(app.supervisor.agentView("alpha").status, "working");
    app.actions.ask("alpha", { task: "Рассылка", context: "", question: "Слать?", recommendation: "Да", ifNoAnswer: "Жду" });
    assert.equal(app.supervisor.agentView("alpha").status, "waiting-for-you");
    assert.equal(app.supervisor.agentView("alpha").openQuestions, 1);
    app.fake.reply(alpha, "ok");
    await app.supervisor.poll();
    const view = app.supervisor.agentView("alpha");
    assert.equal(view.unread, 2);
    assert.equal(view.link, app.fake.link(alpha));
    assert.equal(view.model, "claude-opus-5-5");
  });
});

describe("threads another thread launches (linked)", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  const LINK_ALPHA = (defaults: Record<string, unknown>[]) => defaults.map((agent) => (agent.id === "alpha" ? { ...agent, linkLaunched: true } : agent));

  function linkedEvents(app: TestApp, thread: string, lead: string): string[] {
    return sentTo(app, thread).filter((m) => m.startsWith(`[Linked thread ${lead}`));
  }

  test("a lead the orchestrator launches is followed: listed as linked, its turn ends reach the super agent, and Crew never writes to it or resumes it", async () => {
    app = makeApp({ agents: LINK_ALPHA });
    const { alpha } = await boot(app);
    const root = app.agents.config("alpha").projectRoot;
    const lead = app.fake.createThread({ title: "vw-311 · Turn by turn", projectRoot: root, launchedBy: "orchestrator" });
    await app.fake.send(lead, "/ticket https://github.com/o/r/issues/311 lead");
    const plain = app.fake.createThread({ title: "Started by hand", projectRoot: root });
    await app.fake.send(plain, "hello");
    const elsewhere = app.fake.createThread({ title: "bw-1 · Other area", projectRoot: app.agents.config("beta").projectRoot, launchedBy: "orchestrator" });
    await app.fake.send(elsewhere, "/ticket");
    await app.supervisor.poll();

    const row = app.store.sub(lead)!;
    assert.deepEqual([row.agent_id, row.state, row.linked, row.task, row.title], ["alpha", "active", 1, "vw-311", "vw-311 · Turn by turn"]);
    assert.equal(app.store.sub(plain), null);
    assert.equal(app.store.sub(elsewhere), null);
    assert.ok(notices(app, "alpha").includes("Following “vw-311 · Turn by turn”, started outside Crew"));
    assert.deepEqual(linkedEvents(app, alpha, lead), []);
    const view = app.supervisor.agentView("alpha");
    assert.equal(view.status, "working");
    assert.deepEqual(view.subagents.map((s) => [s.id, s.linked]), [[lead, true]]);
    assert.match(app.subs.bootstrapLines("alpha")[0]!, new RegExp(`^${lead} · vw-311 · Turn by turn · active · linked · running · task vw-311 · `));

    app.fake.reply(lead, "vw-311: спек готов, нужен ок и 2 вопроса");
    await app.supervisor.poll();
    assert.deepEqual(linkedEvents(app, alpha, lead), [`[Linked thread ${lead} «vw-311 · Turn by turn» · turn ended · completed]\nvw-311: спек готов, нужен ок и 2 вопроса`]);
    assert.equal(app.supervisor.agentView("alpha").subagents[0]!.activity, "vw-311: спек готов, нужен ок и 2 вопроса");
    app.fake.reply(alpha, "[[topic: vw-311]]\nПо спеку нужна твоя помощь");
    await app.supervisor.poll();
    assert.equal(app.supervisor.agentView("alpha").status, "idle");

    await assert.rejects(app.subs.send("alpha", lead, "Делай"), /linked thread: Crew only follows it/);
    assert.deepEqual(userMessages(app, lead), ["/ticket https://github.com/o/r/issues/311 lead"]);

    await app.fake.send(lead, "Andrei, relayed by the orchestrator: ок");
    app.fake.interrupt(lead);
    await app.supervisor.poll();
    await app.watchdog.pass();
    assert.equal(userMessages(app, lead).filter((text) => text === RESUME_TEXT).length, 0);
    assert.deepEqual(linkedEvents(app, alpha, lead).length, 1);
  });

  test("a lead found after its turn ended is announced once with its last final text; older turns, settled, old and unlinked agents' threads are left out", async () => {
    app = makeApp({ agents: LINK_ALPHA });
    const { alpha } = await boot(app);
    const root = app.agents.config("alpha").projectRoot;
    const old = app.fake.createThread({ title: "vw-1 · Old", projectRoot: root, launchedBy: "orchestrator" });
    await app.fake.send(old, "/ticket");
    app.fake.reply(old, "старое");
    app.clock.advance(25 * 60 * 60_000);
    const lead = app.fake.createThread({ title: "bw-3096 · Gallery dots", projectRoot: root, launchedBy: "orchestrator" });
    await app.fake.send(lead, "/ticket");
    app.fake.reply(lead, "Карта кода готова.");
    await app.fake.send(lead, "дальше");
    const closing = `${"Спек: ".padEnd(5000, "x")}\nЖду ок Андрея на спек и 2 вопроса.`;
    app.fake.reply(lead, closing);
    const done = app.fake.createThread({ title: "web-87 · Done", projectRoot: root, launchedBy: "orchestrator" });
    await app.fake.send(done, "/ticket");
    await app.fake.settle(done, app.fake.reply(done, "слито"));
    await app.supervisor.poll();
    await app.supervisor.poll();

    assert.equal(app.store.sub(old), null);
    assert.equal(app.store.sub(done), null);
    const events = linkedEvents(app, alpha, lead);
    assert.equal(events.length, 1);
    const [head, ...rest] = events[0]!.split("\n");
    assert.equal(head, `[Linked thread ${lead} «bw-3096 · Gallery dots» · linked · last turn ended · completed]`);
    const body = rest.join("\n");
    assert.ok(body.startsWith("Спек: xxx"));
    assert.ok(body.includes(`[… ${closing.length - 2800} characters cut here; the whole text: crew sub show ${lead} …]`));
    assert.ok(body.endsWith("Жду ок Андрея на спек и 2 вопроса.\n(Another thread started this one outside Crew. Crew follows it from now on: its next turn ends reach you like this.)"));
    assert.ok(!body.includes("Карта кода готова."));
    assert.equal(app.store.sub(lead)!.task, "bw-3096");
    assert.ok(app.store.events("forwarded").some((e) => (e.detail as { line: string }).line.startsWith(`linked thread ${lead} «bw-3096 · Gallery dots», last turn (completed): Спек:`)));
  });
});
