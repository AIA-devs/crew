import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, test } from "node:test";
import { EFFECT_STUCK_MS, RETRY_NOTED_MS, SOON_MS } from "../server/t3/continuation.ts";
import { RealT3 } from "../server/t3/real.ts";
import type { T3Run } from "../server/t3/types.ts";
import { tempDir } from "./helpers.ts";

const dir = tempDir();
const db = join(dir, "statev2.sqlite");
const runtimeFile = join(dir, "server-runtime.json");
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const HOUR = 3_600_000;

describe("what T3 does with a turn its restart cut off, read from its database", () => {
  let t3: RealT3;
  let seq = 0;
  const sql = (text: string, ...values: (string | number | null)[]) => {
    const write = new DatabaseSync(db);
    write.prepare(text).run(...values);
    write.close();
  };
  const run = (threadId: string, status: string, completedAt: string | null, payload: object = {}): T3Run => {
    seq += 1;
    const made = { runId: `run:${threadId}:${seq}`, threadId, ordinal: seq, status, requestedAt: ago(HOUR), completedAt };
    sql("INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?, ?, ?, ?)", made.runId, threadId, seq, status, made.requestedAt, completedAt, JSON.stringify(payload));
    return made;
  };
  const item = (made: T3Run, type: string, status = "completed", payload: object = {}, id = `item:${(seq += 1)}`) =>
    sql("INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, made.threadId, made.runId, (seq += 1), type, ago(0), JSON.stringify(payload), status);
  const cut = (threadId: string, endedAt = ago(1000), payload: object = {}) => {
    const made = run(threadId, "cancelled", endedAt, payload);
    item(made, "command_execution", "cancelled");
    item(made, "system_notice", "completed", {}, `turn-item:run:${encodeURIComponent(made.runId)}:signal:server-recovery`);
    return made;
  };
  const effect = (made: T3Run, status = "pending", availableAt = made.completedAt!) => sql("INSERT INTO orchestration_v2_effect_outbox VALUES (?, ?, ?)", `effect:restart-continuation:${made.runId}`, status, availableAt);
  const server = (startedAt: string | null) => {
    if (startedAt === null) rmSync(runtimeFile, { force: true });
    else writeFileSync(runtimeFile, JSON.stringify({ pid: process.pid, serverVersion: "0.1.18", startedAt }));
  };

  before(() => {
    const write = new DatabaseSync(db);
    write.exec(`
      CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL, completed_at TEXT, payload_json TEXT NOT NULL);
      CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, role TEXT NOT NULL, streaming INTEGER NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL);
      CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, ordinal INTEGER NOT NULL, type TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL);
      CREATE TABLE orchestration_v2_effect_outbox (effect_id TEXT PRIMARY KEY, status TEXT NOT NULL, available_at TEXT NOT NULL);
    `);
    write.close();
    t3 = new RealT3({ db, bin: null, runtimeFile });
  });
  after(async () => {
    await t3.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("undecided while T3 is down, whether its plan to go on is written yet or not", () => {
    server(null);
    const planned = cut("down-1");
    effect(planned);
    assert.deepEqual(t3.continuation(planned), { state: "due", soon: false });
    assert.deepEqual(t3.continuation(cut("down-2", ago(HOUR))), { state: "due", soon: false });
  });

  test("undecided while the server that stops still runs, and until the new one has carried out its plan", () => {
    const planned = cut("up-1", ago(1000));
    effect(planned);
    server(ago(HOUR));
    assert.deepEqual(t3.continuation(planned), { state: "due", soon: true });
    server(ago(0));
    assert.deepEqual(t3.continuation(planned), { state: "due", soon: true });
    server(ago(SOON_MS + 5000));
    const slow = cut("up-2", ago(HOUR));
    effect(slow, "running");
    assert.deepEqual(t3.continuation(slow), { state: "due", soon: false }, "messages do not wait for it for long");
    server(ago(EFFECT_STUCK_MS + 5000));
    assert.deepEqual(t3.continuation(slow), { state: "refused" }, "a plan that is never carried out");
    const later = cut("up-3", ago(HOUR));
    effect(later, "pending", new Date(Date.now() + 60_000).toISOString());
    assert.deepEqual(t3.continuation(later), { state: "due", soon: false }, "one planned for later");
  });

  test("started once T3's own run for it is there; refused when the server is back without one", () => {
    const made = cut("back-1", ago(HOUR));
    effect(made, "succeeded");
    server(ago(1000));
    assert.deepEqual(t3.continuation(made), { state: "refused" });
    const next = run("back-1", "running", null, { userMessageId: `message:restart-continuation:${made.runId}`, restartContinuationOfRunId: made.runId });
    assert.deepEqual(t3.continuation(made), { state: "started", runId: next.runId });
    assert.deepEqual(t3.origin(next.runId), { messageId: `message:restart-continuation:${made.runId}`, continues: made.runId });
    assert.deepEqual(t3.continuation(cut("back-2", ago(HOUR))), { state: "refused" }, "no plan at all, as with the setting off");
  });

  test("a turn that ended in any other way has no continuation", () => {
    server(ago(1000));
    const cancelled = run("other", "cancelled", ago(HOUR));
    item(cancelled, "system_notice", "completed", {}, `turn-item:${cancelled.runId}:signal:something-else`);
    const failed = run("other", "failed", ago(HOUR));
    const completed = run("other", "completed", ago(HOUR));
    effect(completed);
    assert.deepEqual([cancelled, failed, completed, run("other", "running", null)].map((made) => t3.continuation(made)), [null, null, null, null]);
  });

  test("a continuation that failed before it began waits for T3's next try, then counts as refused", () => {
    server(ago(HOUR));
    const payload = { restartContinuationOfRunId: "run:first" };
    assert.deepEqual(t3.continuation(run("retry", "failed", ago(1000), payload)), { state: "due", soon: true });
    const empty = run("retry", "failed", ago(RETRY_NOTED_MS + 5000), payload);
    assert.deepEqual(t3.continuation(empty), { state: "refused" });
    effect(empty, "pending", new Date(Date.now() + 60_000).toISOString());
    assert.equal(t3.continuation(empty)?.state, "due");
    const worked = run("retry", "failed", ago(RETRY_NOTED_MS + 5000), payload);
    item(worked, "command_execution");
    assert.equal(t3.continuation(worked), null, "it did part of the job");
  });

  test("whether Claude read a message added to a running turn, and which queued ones T3 holds", () => {
    const made = cut("steers");
    for (const [id, status] of [["read", "completed"], ["dropped", "cancelled"], ["open", "pending"], ["moved", "pending"]] as const) item(made, "user_message", status, { messageId: id, completedAt: status === "pending" ? null : "2026-12-26T09:00:02.500Z" });
    const held = run("steers", "queued", null, { userMessageId: "moved", queueHeld: true });
    run("steers", "queued", null, { userMessageId: "free" });
    run("steers", "cancelled", ago(0), { userMessageId: "read", steerWhenReadyRunId: made.runId });
    assert.deepEqual(["read", "dropped", "open", "moved", "unknown"].map((id) => t3.steerFate("steers", id)), ["read", "unread", null, "own", null]);
    assert.deepEqual(["read", "dropped", "open", "unknown"].map((id) => t3.readAt("steers", id)), ["2026-12-26T09:00:02.500Z", null, null, null]);
    server(ago(1000));
    assert.deepEqual(t3.heldRuns("steers").map((other) => other.runId), [held.runId]);
    server(null);
    assert.deepEqual(t3.heldRuns("steers"), [], "none that could go on while T3 is down");
  });
});
