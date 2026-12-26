import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { BACKGROUND_CAP_MS } from "../server/context.ts";
import { CALL_HOLD_MS, INTERRUPTED_GRACE_MS, SETTLE_RETRY_MS, Settler } from "../server/settler.ts";

const TURN_HOLD_MS = 10 * 60_000;
import { Store } from "../server/store.ts";
import { FakeT3 } from "../server/t3/fake.ts";
import { boot, Clock, makeApp, tempDir, waitFor } from "./helpers.ts";

const dir = tempDir();
after(() => rmSync(dir, { recursive: true, force: true }));

describe("Settler keeps Crew's T3 threads settled", () => {
  let clock: Clock;
  let t3: FakeT3;
  let store: Store;
  let settler: Settler;
  let n = 0;

  beforeEach(() => {
    clock = new Clock();
    t3 = new FakeT3({ now: clock.now });
    store = new Store(join(dir, `crew-${(n += 1)}.sqlite`), clock.now);
    settler = new Settler({ store, t3, clock: clock.now });
  });

  function sub(title: string, state: "active" | "done" = "active"): string {
    const threadId = t3.createThread({ title });
    store.addSub({ thread_id: threadId, agent_id: "alpha", title, project_root: "/p", branch: null, link: t3.link(threadId), model: "claude-opus-5-5", state });
    return threadId;
  }

  test("a finished turn is settled, a new message unsettles, and the next finished turn is settled again", async () => {
    const id = sub("Fix the tests");
    await t3.send(id, "brief");
    await settler.kick();
    assert.equal(t3.settles.length, 0);
    assert.equal(t3.thread(id)!.settled, null);
    const first = t3.reply(id, "done");
    await settler.kick();
    assert.deepEqual(t3.settles, [{ threadId: id, runId: first, error: null }]);
    assert.equal(t3.thread(id)!.settled, "settled");
    await settler.kick();
    assert.equal(t3.settles.length, 1);
    await t3.send(id, "one more thing");
    assert.equal(t3.thread(id)!.settled, null);
    await settler.kick();
    assert.equal(t3.settles.length, 1);
    const second = t3.reply(id, "done again");
    await settler.kick();
    assert.equal(t3.settles[1]!.runId, second);
    assert.equal(t3.thread(id)!.settled, "settled");
  });

  test("a thread whose newest run is T3's cancelled placeholder of a steered message waits for the turn it went into, then is settled with the placeholder as its latest run", async () => {
    const id = sub("Steered");
    await t3.send(id, "brief");
    t3.steerPlaceholder = true;
    assert.equal((await t3.send(id, "и ещё", { steer: true })).delivery, "steered");
    await settler.kick();
    assert.deepEqual(t3.settles, [], "the turn it went into still runs");
    const ran = t3.reply(id, "done");
    const placeholder = t3.runs(id).at(-1)!.runId;
    assert.notEqual(placeholder, ran);
    await settler.kick();
    assert.deepEqual(t3.settles, [{ threadId: id, runId: placeholder, error: null }]);
  });

  test("super agent threads, current and past, and sub-agents in every state are covered", async () => {
    store.ensureAgent("alpha", "Alpha");
    const current = t3.createThread({ title: "Alpha · Crew" });
    const past = t3.createThread({ title: "Alpha · Crew" });
    store.updateAgent("alpha", { current_thread_id: current });
    store.addAgentThread(past, "alpha", "first");
    store.endAgentThread(past, "replaced");
    const done = sub("Finished", "done");
    for (const id of [current, past, done]) {
      await t3.send(id, "x");
      t3.reply(id, "ok");
    }
    await settler.kick();
    assert.deepEqual(new Set(t3.settles.map((s) => s.threadId)), new Set([current, past, done]));
  });

  test("a linked thread, started outside Crew, is never settled", async () => {
    const own = sub("Own");
    const lead = t3.createThread({ title: "vw-311 · Lead", launchedBy: "orchestrator" });
    store.addSub({ thread_id: lead, agent_id: "alpha", title: "vw-311 · Lead", project_root: "/p", branch: null, link: t3.link(lead), model: "claude-opus-5-5", state: "active", linked: 1 });
    for (const id of [own, lead]) {
      await t3.send(id, "x");
      t3.reply(id, "ok");
    }
    await settler.kick();
    assert.deepEqual(t3.settles.map((s) => s.threadId), [own]);
    assert.equal(t3.thread(lead)!.settled, null);
  });

  test("a thread Andrei kept open, an archived one, or one waiting on a T3 prompt is left alone", async () => {
    const kept = sub("Kept");
    const archived = sub("Archived");
    const blocked = sub("Blocked");
    for (const id of [kept, archived, blocked]) {
      await t3.send(id, "x");
      t3.reply(id, "ok");
    }
    t3.unsettle(kept);
    t3.archive(archived);
    t3.addRequest(blocked, "user_input", {});
    await settler.kick();
    assert.deepEqual(t3.settles, []);
  });

  test("a usage-limit failure that T3 or Crew resumes stays; other failures and cancels are settled", async () => {
    const paused = new Set<string>();
    settler = new Settler({ store, t3, clock: clock.now, limited: (threadId) => paused.has(threadId) });
    const limited = sub("Limited");
    const crewPaused = sub("Paused by Crew");
    const failed = sub("Failed");
    const cancelled = sub("Cancelled");
    for (const id of [limited, crewPaused, failed, cancelled]) await t3.send(id, "x");
    t3.reply(limited, null, "failed");
    t3.hitLimit(crewPaused, "2026-12-01T13:00:00.000Z");
    t3.reply(failed, null, "failed");
    t3.reply(cancelled, null, "cancelled");
    t3.threads.get(limited)!.limitAutoResume = true;
    paused.add(crewPaused);
    await settler.kick();
    assert.deepEqual(new Set(t3.settles.map((s) => s.threadId)), new Set([failed, cancelled]));
  });

  test("a turn cut off by a restart of T3 is not settled until T3 has gone on with it or not", async () => {
    const continued = sub("Continued");
    const left = sub("Left");
    for (const id of [continued, left]) await t3.send(id, "x");
    t3.stopServer();
    await settler.kick();
    t3.startServer(null);
    await settler.kick();
    assert.equal(t3.settles.length, 0, "T3 does not go on with a settled thread");
    await t3.send(left, "newer");
    t3.reply(left, "ok");
    t3.decideCut(true);
    await settler.kick();
    assert.deepEqual(t3.settles.map((s) => s.threadId), [left]);
    t3.reply(continued, "done");
    await settler.kick();
    assert.deepEqual(t3.settles.map((s) => s.threadId), [left, continued]);
  });

  test("an interrupted run waits so a resume can happen first", async () => {
    const id = sub("Interrupted");
    await t3.send(id, "x");
    t3.interrupt(id);
    await settler.kick();
    assert.equal(t3.settles.length, 0);
    clock.advance(INTERRUPTED_GRACE_MS);
    await settler.kick();
    assert.equal(t3.settles.length, 1);
  });

  test("a thread with background work still running is left alone until it ends, at most four hours after the turn", async () => {
    const waiting = sub("Waiting for e2e");
    const stuck = sub("Stuck background task");
    for (const id of [waiting, stuck]) {
      await t3.send(id, "x");
      t3.reply(id, "ok");
      t3.background.set(id, 1);
    }
    await settler.kick();
    assert.equal(t3.settles.length, 0);
    clock.advance(60 * 60_000);
    await settler.kick();
    assert.equal(t3.settles.length, 0, "an hour is not the cap: helpers and builds often run longer");
    clock.advance(BACKGROUND_CAP_MS - 60 * 60_000 - 1000);
    t3.background.set(waiting, 0);
    await settler.kick();
    assert.deepEqual(t3.settles.map((s) => s.threadId), [waiting]);
    clock.advance(1000);
    await settler.kick();
    assert.deepEqual(t3.settles.map((s) => s.threadId), [waiting, stuck]);
  });

  test("an agent's current thread stays unsettled while a call with it rings or runs and for five minutes after; its past thread and its sub-agents are settled", async () => {
    const calling = new Set<string>();
    settler = new Settler({ store, t3, clock: clock.now, inCall: (agentId) => calling.has(agentId) });
    store.ensureAgent("alpha", "Alpha");
    const current = t3.createThread({ title: "Alpha · Crew" });
    const past = t3.createThread({ title: "Alpha · Crew" });
    store.updateAgent("alpha", { current_thread_id: current });
    store.addAgentThread(past, "alpha", "first");
    store.endAgentThread(past, "replaced");
    const worker = sub("Worker");
    for (const id of [current, past, worker]) await t3.send(id, "x");
    calling.add("alpha");
    for (const id of [current, past, worker]) t3.reply(id, "ok");
    await settler.kick();
    assert.deepEqual(new Set(t3.settles.map((s) => s.threadId)), new Set([past, worker]));
    for (let turn = 0; turn < 3; turn += 1) {
      clock.advance(20_000);
      await t3.send(current, `utterance ${turn}`);
      t3.reply(current, "answer");
      await settler.kick();
    }
    calling.delete("alpha");
    clock.advance(CALL_HOLD_MS - 1000);
    await settler.kick();
    assert.equal(t3.settles.filter((s) => s.threadId === current).length, 0, "no settle between utterances or right after the call");
    clock.advance(1000);
    await settler.kick();
    assert.equal(t3.thread(current)!.settled, "settled");
  });

  test("an agent's current thread stays unsettled for the turn hold after each of its turns; its past thread and its sub-agents are settled at once", async () => {
    const hold = 10 * 60_000;
    settler = new Settler({ store, t3, clock: clock.now, turnHoldMs: hold });
    store.ensureAgent("alpha", "Alpha");
    const current = t3.createThread({ title: "Alpha · Crew" });
    const past = t3.createThread({ title: "Alpha · Crew" });
    store.updateAgent("alpha", { current_thread_id: current });
    store.addAgentThread(past, "alpha", "first");
    store.endAgentThread(past, "replaced");
    const worker = sub("Worker");
    for (const id of [current, past, worker]) await t3.send(id, "x");
    for (const id of [current, past, worker]) t3.reply(id, "ok");
    await settler.kick();
    assert.deepEqual(new Set(t3.settles.map((s) => s.threadId)), new Set([past, worker]));
    clock.advance(hold - 60_000);
    await t3.send(current, "his next message");
    t3.reply(current, "answer");
    clock.advance(hold - 1000);
    await settler.kick();
    assert.equal(t3.settles.filter((s) => s.threadId === current).length, 0, "each turn starts the hold again");
    clock.advance(1000);
    await settler.kick();
    assert.equal(t3.thread(current)!.settled, "settled");
  });

  test("a refused settle is logged once and retried after the back-off", async () => {
    const id = sub("Refused");
    await t3.send(id, "x");
    t3.reply(id, "ok");
    const real = t3.settle.bind(t3);
    t3.settle = async () => {
      throw new Error("thread.settle: T3 is restarting");
    };
    await settler.kick();
    await settler.kick();
    assert.equal(store.events("settle-error").length, 1);
    assert.equal(store.events("settle-error")[0]!.agentId, "alpha");
    t3.settle = real;
    clock.advance(SETTLE_RETRY_MS);
    await settler.kick();
    assert.equal(t3.thread(id)!.settled, "settled");
  });
});

describe("Crew's poll settles threads", () => {
  test("during a call the caller's thread is never settled between utterances, so T3 keeps its Claude Code process; ten minutes after its last turn it is", async () => {
    const app = makeApp();
    try {
      const { alpha } = await boot(app);
      const before = app.fake.settles.length;
      const call = app.stub.start("alpha");
      for (let turn = 0; turn < 4; turn += 1) {
        await app.stub.utterance(call.id, Buffer.from(`[Andrei · call]\nфраза ${turn}`), "audio/wav");
        app.fake.reply(alpha, "[[topic: general]]\nответ");
        await app.supervisor.poll();
        await app.supervisor.poll();
      }
      const during = app.fake.settles.slice(before).filter((s) => s.threadId === alpha).length;
      assert.equal(during, 0, `the caller's thread was settled ${during} times in a call of 4 utterances`);
      app.stub.end(call.id);
      await app.agents.kick("alpha");
      app.fake.reply(alpha, "[[topic: general]]\n(silent)");
      await app.supervisor.poll();
      app.clock.advance(CALL_HOLD_MS);
      await app.supervisor.poll();
      app.clock.advance(TURN_HOLD_MS - CALL_HOLD_MS - 1000);
      await app.supervisor.poll();
      assert.equal(app.fake.thread(alpha)!.settled, null);
      app.clock.advance(1000);
      await app.supervisor.poll();
      await waitFor(() => app.fake.thread(alpha)!.settled === "settled");
    } finally {
      await app.cleanup();
    }
  });

  test("a super agent's current thread stays unsettled for ten minutes after a turn, so his next message finds its Claude Code process; then a poll settles it, while a sub-agent's turn is settled at once", async () => {
    const app = makeApp();
    try {
      const { alpha } = await boot(app);
      const sub = (await (await app.subs.start("alpha", { title: "Рассылка", brief: "Сделай рассылку." })).started)!;
      app.fake.reply(sub, "Готово.");
      await app.supervisor.poll();
      await waitFor(() => app.fake.thread(sub)!.settled === "settled");
      await app.agents.kick("alpha");
      app.fake.reply(alpha, "[[topic: general]]\n(silent)");
      app.clock.advance(5 * 60_000);
      await app.agents.sendToAgent("alpha", "[Andrei · text]\nещё", "andrei-text");
      app.fake.reply(alpha, "[[topic: general]]\nок");
      await app.supervisor.poll();
      app.clock.advance(TURN_HOLD_MS - 1000);
      await app.supervisor.poll();
      assert.equal(app.fake.thread(alpha)!.settled, null);
      assert.equal(app.fake.settles.filter((s) => s.threadId === alpha).length, 0);
      app.clock.advance(1000);
      await app.supervisor.poll();
      await waitFor(() => app.fake.thread(alpha)!.settled === "settled");
    } finally {
      await app.cleanup();
    }
  });
});
