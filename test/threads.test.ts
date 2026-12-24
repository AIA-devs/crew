import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { boot, makeApp, type TestApp, sentTo, unstamp, userMessages, startSub } from "./helpers.ts";

const MIN = 60_000;

function refreshReasons(app: TestApp): string[] {
  return app.store
    .events("refresh")
    .map((e) => (e.detail as { reason: string }).reason)
    .reverse();
}

describe("archived, deleted and missing threads", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  for (const [how, reason] of [
    ["archive", "thread archived"],
    ["remove", "thread deleted"],
  ] as const) {
    test(`a super agent whose thread is ${reason.split(" ")[1]} gets a new thread that carries the waiting message`, async () => {
      app = makeApp();
      const { alpha } = await boot(app);
      app.fake[how](alpha);
      const { result } = await app.actions.andreiText("alpha", "Ты где?");
      assert.equal(result.ok && result.queued, true);
      await app.supervisor.poll();
      const fresh = app.store.agent("alpha")!.current_thread_id!;
      assert.notEqual(fresh, alpha);
      assert.deepEqual(refreshReasons(app).slice(-1), [reason]);
      const first = userMessages(app, fresh)[0]!;
      assert.match(first, /^\[Crew · new context\]/);
      assert.ok(first.endsWith("Now handle this message in this same turn:\n\n[Andrei · text]\nТы где?"));
      assert.equal(first.split("Ты где?").length, 2, "the message appears once, as the input, not in the chat tail");
      assert.deepEqual(sentTo(app, fresh), []);
      assert.equal(app.store.send(app.fake.runs(fresh)[0]!.runId)?.source, "andrei-text");
      assert.equal(app.store.outbox("alpha").length, 0);
    });
  }

  test("a missing thread counts only after a grace period", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.fake.forget(alpha);
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.current_thread_id, alpha);
    app.clock.advance(3 * MIN);
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.stale, 1);
    assert.equal(app.fake.calls.filter((c) => c.kind === "start").length, 2, "no new context without an input");
    await app.actions.andreiText("alpha", "алло");
    assert.notEqual(app.store.agent("alpha")!.current_thread_id, alpha);
    assert.deepEqual(refreshReasons(app).slice(-1), ["thread missing"]);
  });

  test("the thread state is re-checked after three failed sends in a row", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.fake.archive(alpha);
    await app.actions.andreiText("alpha", "раз");
    for (let i = 0; i < 2; i += 1) {
      app.clock.advance(31_000);
      await app.agents.kick("alpha");
    }
    assert.equal(sentTo(app, alpha).length, 3);
    assert.equal(app.agents.goneReason("alpha"), "thread archived");
    assert.ok(app.store.events("thread-gone").some((e) => (e.detail as { after?: string }).after === "failed sends"));
    app.clock.advance(31_000);
    await app.agents.kick("alpha");
    assert.equal(sentTo(app, alpha).length, 3, "no more sends to a thread known to be gone");
  });

  test("a sub-agent whose thread is archived or deleted is stopped and its super agent is told once", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const a = await startSub(app, "alpha", { title: "Архивная", brief: "b" });
    const b = await startSub(app, "alpha", { title: "Удалённая", brief: "b" });
    app.fake.sendToUser(a, "Находка.");
    app.fake.archive(a);
    app.fake.remove(b);
    await app.supervisor.poll();
    await app.supervisor.poll();
    assert.equal(app.store.sub(a)!.state, "stopped");
    assert.equal(app.store.sub(b)!.state, "stopped");
    assert.equal(sentTo(app, alpha).length, 1, "the second event waits while the agent handles the first");
    app.fake.reply(alpha, "[[topic: general]]\n(silent)");
    await app.supervisor.poll();
    await app.supervisor.poll();
    const told = sentTo(app, alpha);
    assert.equal(told.length, 2);
    const archived = told.find((m) => m.includes(a))!;
    const deleted = told.find((m) => m.includes(b))!;
    assert.match(archived, new RegExp(`^\\[Sub-agent ${a} «Архивная» · thread archived\\]\\n\\(sent [^\\n]*, while it worked, with send_to_user\\)\\nНаходка\\.\\n\\nIts T3 thread is archived, so Crew marked this sub-agent stopped`));
    assert.match(deleted, new RegExp(`^\\[Sub-agent ${b} «Удалённая» · thread deleted\\]`));
  });
});

describe("CLI failures after T3 acted", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("a refresh retry adopts the thread the failed start created instead of starting another", async () => {
    app = makeApp();
    app.fake.failAfterStart = "t3 thread start failed (exit 1): socket hang up";
    await app.actions.andreiText("alpha", "первое сообщение");
    assert.equal(app.store.agent("alpha")!.current_thread_id, null);
    const created = [...app.fake.threads.values()].filter((t) => t.title === "Alpha · Crew");
    assert.equal(created.length, 1);
    app.clock.advance(61_000);
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.current_thread_id, created[0]!.threadId);
    assert.equal(app.fake.calls.filter((c) => c.kind === "start" && c.input.title === "Alpha · Crew").length, 1);
    assert.ok(app.store.events("refresh").some((e) => (e.detail as { adopted: boolean }).adopted === true));
    const bootstrapRun = app.fake.runs(created[0]!.threadId)[0]!;
    assert.equal(app.store.send(bootstrapRun.runId)?.source, "andrei-text");
    assert.equal(app.store.outbox("alpha").length, 0);
  });

  test("a refresh retry after a start that never reached T3 starts with the same title", async () => {
    app = makeApp();
    app.fake.failNextStart = "spawn t3 ENOENT";
    await app.actions.andreiText("alpha", "первое сообщение");
    const first = app.fake.calls.find((c) => c.kind === "start");
    app.clock.advance(61_000);
    await app.supervisor.poll();
    const starts = app.fake.calls.filter((c) => c.kind === "start" && c.input.title === "Alpha · Crew");
    assert.equal(starts.length, 2);
    assert.ok(first && first.kind === "start" && starts[1]!.kind === "start" && starts[1]!.input.title === first.input.title);
    assert.ok(app.store.agent("alpha")!.current_thread_id);
  });

  test("a retried send does not duplicate a message that already reached the thread", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.fake.failAfterSend = "t3 thread send failed (exit 1): timeout";
    const { result } = await app.actions.andreiText("alpha", "Один раз");
    assert.equal(result.ok && result.queued, true);
    assert.deepEqual(userMessages(app, alpha).slice(1), ["[Andrei · text]\nОдин раз"]);
    app.clock.advance(31_000);
    await app.supervisor.poll();
    assert.deepEqual(userMessages(app, alpha).slice(1), ["[Andrei · text]\nОдин раз"], "not sent twice");
    assert.equal(app.store.outbox("alpha").length, 0);
    const run = app.fake.runs(alpha).at(-1)!;
    assert.equal(app.store.send(run.runId)?.source, "andrei-text");
    app.fake.reply(alpha, "Получил.");
    await app.supervisor.poll();
    assert.deepEqual(
      app.store
        .recentMessages("alpha", 50)
        .filter((m) => m.role === "agent")
        .map((m) => m.body.text),
      ["Получил."],
    );
  });

  test("a repeated identical message whose send failed is sent again, not mistaken for the earlier copy", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const first = await app.actions.andreiText("alpha", "Ок, продолжай");
    app.fake.reply(alpha, "[[topic: t]]\nПродолжаю.");
    await app.supervisor.poll();
    app.clock.advance(20_000);
    app.fake.failNextSend = "t3 thread send failed (exit 1): ECONNRESET";
    const second = await app.actions.andreiText("alpha", "Ок, продолжай");
    assert.equal(second.result.ok && second.result.queued, true);
    app.clock.advance(31_000);
    await app.supervisor.poll();
    assert.equal(app.store.events("send-adopted").length, 0, "the first copy belongs to the first message");
    assert.deepEqual(userMessages(app, alpha).filter((m) => m === "[Andrei · text]\nОк, продолжай").length, 2);
    const runs = app.fake.runs(alpha);
    const repeat = app.store.send(runs.at(-1)!.runId)!;
    assert.equal(repeat.source, "andrei-text");
    assert.equal(repeat.payload.messageId, second.message.id);
    assert.equal(app.store.send(runs.at(-2)!.runId)!.payload.messageId, first.message.id);
    assert.equal(app.store.outbox("alpha").length, 0);
  });

  test("a repeated identical message that reached T3 despite a CLI error is adopted as itself, not as the earlier copy", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const first = await app.actions.andreiText("alpha", "Ок, продолжай");
    app.fake.reply(alpha, "[[topic: t]]\nПродолжаю.");
    await app.supervisor.poll();
    app.clock.advance(20_000);
    app.fake.failAfterSend = "t3 thread send failed (exit 1): ECONNRESET";
    const second = await app.actions.andreiText("alpha", "Ок, продолжай");
    app.clock.advance(31_000);
    await app.supervisor.poll();
    assert.equal(userMessages(app, alpha).filter((m) => m === "[Andrei · text]\nОк, продолжай").length, 2, "not sent a third time");
    const adopted = app.store.events("send-adopted");
    assert.equal(adopted.length, 1);
    const runs = app.fake.runs(alpha);
    assert.equal((adopted[0]!.detail as { runId: string }).runId, runs.at(-1)!.runId);
    assert.equal(app.store.send(runs.at(-1)!.runId)!.payload.messageId, second.message.id);
    assert.equal(app.store.send(runs.at(-2)!.runId)!.payload.messageId, first.message.id);
  });

  test("a sub-agent start retried after the CLI failed adopts the created thread", async () => {
    app = makeApp();
    await boot(app);
    app.fake.failAfterStart = "t3 thread start failed (exit 1): timeout";
    const failed = await app.subs.start("alpha", { title: "Повтор", brief: "b" });
    assert.equal(await failed.started, null);
    assert.equal(app.store.sub(failed.threadId)!.state, "stopped");
    const threadId = await startSub(app, "alpha", { title: "Повтор", brief: "b" });
    assert.equal(app.fake.calls.filter((c) => c.kind === "start" && c.input.title === "Повтор").length, 1);
    assert.equal(app.store.sub(threadId)!.state, "active");
    assert.ok(app.store.events("subagent-adopted").length === 1);
  });
});
