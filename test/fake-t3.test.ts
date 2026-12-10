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

  test("a turn stopped by the usage limit holds the queue; a new message starts at once and the queue follows it", async () => {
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
    assert.deepEqual(t3.runs(threadId).map((r) => r.status), ["failed", "running", "completed"]);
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
});
