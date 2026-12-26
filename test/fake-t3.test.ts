import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { FakeT3 } from "../server/t3/fake.ts";

describe("fake T3", () => {
  test("runs queue behind the active one and complete in order", async () => {
    const t3 = new FakeT3();
    const { threadId, runId } = await t3.startThread({ projectRoot: "/p", message: "boot", title: "T" });
    const second = await t3.send(threadId, "next");
    assert.equal(second.delivery, "queued");
    assert.deepEqual(t3.runs(threadId).map((r) => r.status), ["running", "queued"]);
    assert.equal(t3.reply(threadId, "done"), runId);
    assert.deepEqual(t3.runs(threadId).map((r) => r.status), ["completed", "running"]);
    assert.equal(t3.finalAssistantText(runId), "done");
    t3.close();
  });

  test("a turn stopped by the usage limit holds the queue; a new message starts at once and the queue waits until it is released", async () => {
    const t3 = new FakeT3();
    const { threadId, runId } = await t3.startThread({ projectRoot: "/p", message: "boot", title: "T" });
    const queued = await t3.send(threadId, "queued behind");
    assert.equal(t3.hitLimit(threadId, "2026-12-11T07:00:00.000Z"), runId);
    assert.deepEqual(t3.runs(threadId).map((r) => r.status), ["failed", "queued"]);
    assert.deepEqual(t3.usageLimit(runId), { resetAt: "2026-12-11T07:00:00.000Z", message: "Claude API rate limit reached. Try again later." });
    assert.equal(t3.usageLimit(queued.runId), null);
    const resume = await t3.send(threadId, "continue");
    assert.equal(resume.delivery, "started");
    assert.deepEqual(t3.runs(threadId).map((r) => r.status), ["failed", "queued", "running"]);
    assert.equal(t3.reply(threadId, "continued"), resume.runId);
    assert.deepEqual(t3.runs(threadId).map((r) => r.status), ["failed", "queued", "completed"]);
    assert.deepEqual(t3.heldRuns(threadId).map((r) => r.runId), [queued.runId]);
    await t3.releaseHeld(threadId);
    assert.deepEqual(t3.runs(threadId).map((r) => [r.runId, r.ordinal, r.status]), [[runId, 1, "failed"], [resume.runId, 3, "completed"], [queued.runId, 4, "running"]], "T3 gives it a new place behind the turns that ran while it waited");
    t3.close();
  });

  test("background work holds a thread on its instance; its end starts a turn, which holds nothing of Claude's while the limit lasts", async () => {
    const t3 = new FakeT3();
    const { threadId } = await t3.startThread({ projectRoot: "/p", message: "boot", title: "T", model: "opus", provider: "claudeMicro1" });
    const [suite, build] = [t3.addBackgroundTask(threadId, { description: "suite" }), t3.addBackgroundTask(threadId, { description: "build" })];
    t3.hitLimit(threadId, null);
    const move = () => t3.setSelection(threadId, { instanceId: "claudeSub", model: "opus" });
    await assert.rejects(move(), /still running background agents or commands/);
    const empty = t3.backgroundEnds(threadId, suite, { empty: true, notice: true });
    assert.deepEqual([t3.latestRun(threadId)!.status, t3.didNothing(empty), t3.finalAssistantText(empty)], ["completed", true, null]);
    assert.deepEqual(t3.userInputs(threadId, empty).map((m) => [m.text, m.createdBy, m.creationSource]), [['Background command "suite" completed (exit code 0)', "agent", "provider"]]);
    await assert.rejects(move(), /still running background agents or commands/);
    const worked = t3.backgroundEnds(threadId, build);
    t3.reply(threadId, "The build is ready.");
    assert.equal(t3.didNothing(worked), false);
    await move();
    assert.equal(t3.thread(threadId)!.selection!.instanceId, "claudeSub");
    t3.close();
  });

  test("autoReply answers after the delay with the received text", async () => {
    const t3 = new FakeT3();
    t3.autoReplyDelayMs = 10;
    t3.autoReply = (_threadId, text) => `echo ${text}`;
    const { threadId, runId } = await t3.startThread({ projectRoot: "/p", message: "hi", title: "T" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(t3.latestRun(threadId)!.status, "completed");
    assert.equal(t3.finalAssistantText(runId), "echo hi");
    t3.close();
  });

  test("failure switches for tests", async () => {
    const t3 = new FakeT3();
    t3.failNextSend = "boom";
    await assert.rejects(t3.send("x", "m"), /boom/);
    t3.dbError = "locked";
    assert.throws(() => t3.runs("x"), /locked/);
    assert.equal(t3.health().dbOk, false);
  });

  test("sub-agents, delegated tasks and background shells: listed like T3 lists them and counted as background work", async () => {
    const t3 = new FakeT3();
    const { threadId } = await t3.startThread({ projectRoot: "/p", message: "boot", title: "T" });
    const native = t3.addHelper(threadId, { title: "Looks around", progress: "Running ls" });
    const delegated = t3.addHelper(threadId, { title: "Reviews", origin: "app_owned" });
    const plain = t3.addHelper(threadId, { title: "No thread", child: false, status: "completed", result: "Done" });
    assert.match(native.childThreadId!, /^thread:subagent:[0-9a-f]{16}$/);
    assert.match(delegated.childThreadId!, /^thread:delegated-task:/);
    assert.equal(plain.childThreadId, null);
    assert.equal(t3.thread(native.childThreadId!)!.parentThreadId, threadId);
    assert.equal(t3.latestRun(native.childThreadId!), null);
    assert.equal(t3.latestRun(delegated.childThreadId!)!.status, "running");
    assert.deepEqual(t3.helpers(threadId).map((h) => [h.title, h.origin, h.status, h.completedAt !== null]), [["Looks around", "provider_native", "running", false], ["Reviews", "app_owned", "running", false], ["No thread", "provider_native", "completed", true]]);
    const shell = t3.addBackgroundTask(threadId, { description: "Run tests", command: "npm test" });
    t3.addBackgroundTask(threadId, { kind: "subagent" });
    assert.deepEqual(t3.backgroundTaskList(threadId), [{ taskId: shell, kind: "command", command: "npm test", description: "Run tests" }]);
    assert.equal(t3.backgroundTasks(threadId), 4);
    t3.setHelper(delegated.id, { status: "completed", result: "Looks fine" });
    assert.equal(t3.latestRun(delegated.childThreadId!)!.status, "completed");
    assert.ok(t3.helpers(threadId)[1]!.completedAt);
    t3.endBackgroundTask(threadId, shell);
    assert.equal(t3.backgroundTasks(threadId), 2);
    t3.runList.get(threadId)!.at(-1)!.status = "rolled_back";
    assert.equal(t3.helpers(threadId)[0]!.status, "stopped");
    assert.equal(t3.backgroundTasks(threadId), 1);
    t3.close();
  });

  test("senders: a launched thread's first message, messages injected from another thread and a sub-agent's first message", async () => {
    const t3 = new FakeT3({ now: () => new Date("2026-12-11T10:00:00.000Z") });
    const lead = t3.createThread({ title: "Lead", launchedBy: "orchestrator" });
    await t3.send(lead, "/ticket");
    await t3.send(lead, "from Andrei");
    t3.inject(lead, "status?", "agent", "orchestrator");
    t3.inject(lead, "hello", "agent", "other");
    assert.deepEqual(t3.threadSenders(lead, "2026-12-11T00:00:00.000Z"), [
      { senderThreadId: "orchestrator", count: 2, lastAt: "2026-12-11T10:00:00.000Z" },
      { senderThreadId: "other", count: 1, lastAt: "2026-12-11T10:00:00.000Z" },
    ]);
    assert.deepEqual(t3.threadSenders(lead, "2026-12-11T10:00:00.001Z"), []);
    const { childThreadId } = t3.addHelper(lead, { title: "Helper" });
    assert.deepEqual(t3.threadSenders(childThreadId!, "2026-12-11T00:00:00.000Z").map((s) => s.senderThreadId), [lead]);
    t3.close();
  });
});
