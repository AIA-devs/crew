import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, test } from "node:test";
import { ASKED_CALL_SQL, BACKGROUND_TASK_LIST_SQL, HELPER_ITEMS_SQL, ITEM_PAYLOAD_SQL, SENDER_ITEMS_SQL, SENDER_SQL, T3Reader, T3ReadError, WAITING_PROMPTS_SQL } from "../server/t3/read.ts";
import { RealT3 } from "../server/t3/real.ts";
import { tempDir } from "./helpers.ts";

const dir = tempDir();
const dbPath = join(dir, "statev2.sqlite");
writeFileSync(join(dir, "environment-id"), "env-123\n");

function build(): void {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL, completed_at TEXT, payload_json TEXT NOT NULL, provider_instance_id TEXT);
    CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, role TEXT NOT NULL, streaming INTEGER NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_provider_turns (provider_turn_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, status TEXT NOT NULL, started_at TEXT, completed_at TEXT, payload_json TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_provider_threads (provider_thread_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, payload_json TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_runtime_requests (runtime_request_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, ordinal INTEGER NOT NULL, type TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'completed');
    CREATE INDEX orchestration_v2_projection_turn_items_active_run_idx ON orchestration_v2_projection_turn_items(thread_id, run_id) WHERE status IN ('pending', 'running', 'waiting');
    CREATE INDEX orchestration_v2_projection_turn_items_thread_ordinal_idx ON orchestration_v2_projection_turn_items(thread_id, ordinal, turn_item_id);
    CREATE INDEX orchestration_v2_projection_turn_items_thread_type_idx ON orchestration_v2_projection_turn_items(thread_id, type, status);
    CREATE INDEX orchestration_v2_projection_turn_items_user_message_idx ON orchestration_v2_projection_turn_items(thread_id, ordinal, turn_item_id) WHERE type = 'user_message';
    CREATE INDEX orchestration_v2_projection_provider_threads_thread_idx ON orchestration_v2_projection_provider_threads(thread_id);
  `);
  db.prepare("INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?)").run("p1", "HeartBit", "/projects/heartbit", "2026-11-01", null);
  db.prepare("INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?)").run("p0", "Old", "/projects/old", "2026-10-01", "2026-11-01");
  const thread = db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?, ?)");
  thread.run("t1", "p1", "Crew · HeartBit", "2026-12-01T09:59:00.000Z", null, null, JSON.stringify({ modelSelection: { instanceId: "claudeSub", model: "claude-opus-5-5", options: [{ id: "effort", value: "xhigh" }, { value: "no id" }] }, worktreePath: "/wt/x", branch: "crew/heartbit/x-ab12" }));
  thread.run("t2", "p1", "Archived one", "2026-12-01T09:00:00.000Z", "2026-12-01T09:30:00.000Z", null, "{}");
  thread.run("t3", "p1", "Crew · HeartBit", "2026-11-30T09:00:00.000Z", null, null, JSON.stringify({ settledOverride: "settled", settledAt: "2026-11-30T10:00:00.000Z" }));
  thread.run("t4", "p1", "Deleted one", "2026-12-01T09:00:00.000Z", null, "2026-12-01T09:40:00.000Z", "{}");
  thread.run("t5", "p1", "Kept open", "2026-12-01T09:00:00.000Z", null, null, JSON.stringify({ settledOverride: "active", limitRecovery: { runId: "rx", resetAt: "2026-12-01T12:00:00.000Z", autoResume: true } }));
  const run = db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?, ?, ?, '{}', ?)");
  run.run("r1", "t1", 1, "completed", "2026-12-01T10:00:00.000Z", "2026-12-01T10:01:00.000Z", "claudeCrewMicro1");
  run.run("r2", "t1", 2, "interrupted", "2026-12-01T10:02:00.000Z", "2026-12-01T10:03:00.000Z", "claudeCrewMicro1");
  run.run("r3", "t1", 3, "running", "2026-12-01T10:04:00.000Z", null, "claudeCrew");
  run.run("q1", "q", 1, "completed", "2026-12-01T10:00:00.000Z", "2026-12-01T10:01:00.000Z", "claudeCrewMicro1");
  run.run("q2", "q", 2, "failed", "2026-12-01T10:02:00.000Z", "2026-12-01T10:03:00.000Z", "claudeCrew");
  run.run("q3", "q", 3, "cancelled", "2026-12-01T10:04:00.000Z", "2026-12-01T10:04:00.000Z", "claudeMicro1");
  run.run("q4", "q", 4, "queued", "2026-12-01T10:05:00.000Z", null, "claudeSub");
  const msg = db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?, ?)");
  msg.run("m1", "t1", "r1", "user", 0, "2026-12-01T10:00:00.000Z", JSON.stringify({ text: "[Andrei · text]\nпривет", createdBy: "user" }));
  msg.run("m2", "t1", "r1", "assistant", 0, "2026-12-01T10:00:30.000Z", JSON.stringify({ text: "Смотрю память" }));
  msg.run("m3", "t1", "r1", "assistant", 0, "2026-12-01T10:00:59.000Z", JSON.stringify({ text: "Итоговый ответ" }));
  msg.run("m4", "t1", "r3", "assistant", 1, "2026-12-01T10:05:00.000Z", JSON.stringify({ text: "Пишу тесты" }));
  msg.run("message:provider:claudeAgent:native-item:msg_01%3Athinking%3A1", "t1", "r1", "assistant", 0, "2026-12-01T10:00:59.500Z", JSON.stringify({ text: "I should check the memory first" }));
  msg.run("message:provider:claudeAgent:native-item:msg_02%3Athinking%3A1", "t1", "r3", "assistant", 0, "2026-12-01T10:05:01.000Z", JSON.stringify({ text: "Thinking about the tests" }));
  const reply = (id: string, runId: string, at: string, text: string) => msg.run(id, "fa", runId, "assistant", 0, `2026-12-01T${at}.000Z`, JSON.stringify({ text }));
  reply("fa-m1", "fa-r1", "10:00:00", "Looking");
  reply("fa-m2", "fa-r1", "10:01:00", "Whole answer");
  reply("fa-m3", "fa-r1", "10:02:00", "Adding it up");
  reply("fa-m4", "fa-r1", "10:03:00", "56");
  reply("message:provider:claudeAgent:native-item:msg_03%3Athinking%3A1", "fa-r1", "10:03:01", "Done");
  reply("fa-m5", "fa-r2", "10:05:00", "Only one");
  const turn = db.prepare("INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?, ?, ?, ?)");
  turn.run("pt1", "t1", 1, "completed", "2026-12-01T10:00:01.000Z", "2026-12-01T10:01:00.000Z", JSON.stringify({ tokenUsage: { usedTokens: 120000, maxTokens: 1000000 } }));
  turn.run("pt2", "t1", 2, "completed", "2026-12-01T10:02:01.000Z", "2026-12-01T10:03:00.000Z", JSON.stringify({ tokenUsage: { usedTokens: 130500, maxTokens: 1000000, autoCompactThreshold: 400000 } }));
  turn.run("pt3", "t1", 3, "running", "2026-12-01T10:04:01.000Z", null, JSON.stringify({}));
  const req = db.prepare("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?, ?, ?, ?, ?, ?)");
  req.run("rq1", "t1", "user_input", "pending", "2026-12-01T10:05:00.000Z", JSON.stringify({ id: "rq1", nodeId: "n", responseCapability: {}, kind: "user_input", questions: ["Какой цвет?"] }));
  req.run("rq2", "t1", "command", "resolved", "2026-12-01T10:01:00.000Z", JSON.stringify({}));
  const pthread = db.prepare("INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?)");
  pthread.run("pth1", "t1", JSON.stringify({ pendingBackgroundTasks: [{ taskId: "b1", kind: "command" }, { taskId: "b2", kind: "command" }] }));
  pthread.run("pth2", "t1", JSON.stringify({ pendingBackgroundTasks: [{ taskId: "b3", kind: "command" }] }));
  pthread.run("pth3", "t2", JSON.stringify({ pendingBackgroundTasks: [] }));
  pthread.run("pth4", "t3", JSON.stringify({}));
  const item = db.prepare("INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, updated_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const written = (messageId: string, runId: string, ordinal: number, phase?: string) => item.run(`ti-${messageId}`, "fa", runId, ordinal, "assistant_message", "2026-12-01T10:05:00.000Z", JSON.stringify({ messageId, ...(phase ? { phase } : {}) }));
  written("fa-m1", "fa-r1", 1, "commentary");
  written("fa-m2", "fa-r1", 2, "final_answer");
  written("fa-m3", "fa-r1", 3);
  written("fa-m4", "fa-r1", 4);
  written("fa-m5", "fa-r2", 5, "final_answer");
  item.run("ti1", "t1", "r2", 2000002, "run_interrupt_request", "2026-12-01T10:03:00.000Z", JSON.stringify({ message: "Stopped by user" }));
  item.run("ti2", "t1", "r3", 3000001, "reasoning", "2026-12-01T10:04:10.000Z", JSON.stringify({ text: "Looking at the tests" }));
  item.run("ti3", "t1", "r3", 3000002, "command_execution", "2026-12-01T10:04:20.000Z", JSON.stringify({ text: "npm test" }));
  item.run("ti4", "t1", "r3", 3000003, "assistant_message", "2026-12-01T10:04:30.000Z", JSON.stringify({ text: "Пишу тесты" }));
  item.run("ti5", "t1", "r3", 3000004, "reasoning", "2026-12-01T10:04:40.000Z", JSON.stringify({ text: "" }));
  item.run("ti6", "t1", "r1", 1000001, "reasoning", "2026-12-01T10:00:10.000Z", JSON.stringify({ text: "Old thought" }));
  item.run("ti7", "t1", "r2", 2000003, "error", "2026-12-01T10:03:00.000Z", JSON.stringify({ type: "error", title: "Usage limit reached", failure: { class: "usage_limit", message: "Claude API rate limit reached. Try again later.", code: "api_error_429", retryable: true, resetAt: "2026-12-01T13:00:00.000Z" } }));
  item.run("ti8", "t1", "r1", 1000002, "error", "2026-12-01T10:01:00.000Z", JSON.stringify({ type: "error", failure: { class: "provider_error", message: "overloaded" } }));
  item.run("ti9", "q", "q2", 1, "error", "2026-12-01T10:03:00.000Z", JSON.stringify({ type: "error", failure: { class: "provider_error", message: "Claude could not authenticate. Run `claude auth login`, then try again." } }));
  const work = db.prepare("INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, updated_at, payload_json, status) VALUES (?, 't1', ?, ?, ?, ?, ?, ?)");
  work.run("c1", "rc", 1000001, "compaction", "2026-12-01T10:02:58.000Z", JSON.stringify({ type: "compaction", title: "Context compacted", startedAt: "2026-12-01T10:02:02.000Z", beforeTokenCount: 367782, afterTokenCount: 8775 }), "completed");
  work.run("c2", "rc", 1000002, "compaction", "2026-12-01T10:05:30.000Z", JSON.stringify({ type: "compaction", startedAt: "2026-12-01T10:05:30.000Z" }), "running");
  work.run("w1", "rw", 1000001, "reasoning", "2026-12-01T10:06:00.000Z", JSON.stringify({ type: "reasoning", text: "x" }), "completed");
  work.run("w2", "rw", 1000002, "command_execution", "2026-12-01T10:06:30.000Z", JSON.stringify({ type: "command_execution", status: "running", startedAt: "2026-12-01T10:06:05.000Z", input: 'crew sub send s1 "hi"' }), "running");
  work.run("w3", "rr", 1000001, "dynamic_tool", "2026-12-01T10:07:00.000Z", JSON.stringify({ type: "dynamic_tool", toolName: "Read", startedAt: "2026-12-01T10:06:59.000Z", input: { file_path: "/m/index.md" } }), "completed");
  work.run("w4", "rf", 1000001, "file_change", "2026-12-01T10:08:00.000Z", JSON.stringify({ type: "file_change", fileName: "/m/tasks/a.md", diffStr: "+x" }), "completed");
  work.run("w5", "rs", 1000001, "dynamic_tool", "2026-12-01T10:09:00.000Z", JSON.stringify({ type: "dynamic_tool", toolName: "mcp__t3-code__t3_thread_organize", input: { action: "archive", threadId: "x" } }), "running");
  thread.run("t6", "p1", "Waits for its helpers", "2026-12-02T23:25:00.000Z", null, null, JSON.stringify({ activeProviderThreadId: "pth6" }));
  run.run("r6", "t6", 1, "completed", "2026-12-02T23:25:51.000Z", "2026-12-02T23:26:26.000Z");
  run.run("r6x", "t6", 2, "rolled_back", "2026-12-02T23:27:00.000Z", "2026-12-02T23:27:30.000Z");
  pthread.run("pth6", "t6", JSON.stringify({ pendingBackgroundTasks: [{ taskId: "bash-1", kind: "command" }] }));
  pthread.run("pth6-old", "t6", JSON.stringify({ pendingBackgroundTasks: [{ taskId: "old-1", kind: "command" }] }));
  const work6 = db.prepare("INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, updated_at, payload_json, status) VALUES (?, 't6', ?, 1, ?, ?, ?, ?)");
  const helper = (id: string, runId: string, type: string, status: string, nativeId: string | null, extra: Record<string, unknown> = {}) =>
    work6.run(id, runId, type, "2026-12-02T23:26:20.000Z", JSON.stringify({ type, status, nativeItemRef: nativeId ? { driver: "claudeAgent", nativeId, strength: "strong" } : null, ...extra }), status);
  helper("g1", "r6", "subagent", "running", "a61b4cd2e9c81e7ae", { origin: "provider_native", childThreadId: "thread:subagent:1" });
  helper("g2", "r6", "subagent", "running", "ae45f7a50394c14b9", { origin: "provider_native", childThreadId: "thread:subagent:2" });
  helper("g3", "r6", "subagent", "interrupted", "a0b578d0043f99e16");
  helper("g4", "r6", "command_execution", "running", "bash-1", { input: "npm run e2e" });
  helper("g5", "r6", "dynamic_tool", "running", "toolu_persistent", { toolName: "mcp__t3-code__t3_background_wait", input: { persistent: true } });
  helper("g6", "r6x", "subagent", "running", "rolled-back-agent");
  helper("g7", "r6", "reasoning", "running", null);
  helper("g8", "r6", "command_execution", "completed", "toolu_done", { input: "ls" });
  db.prepare("INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?)").run("p2", "Other", "/projects/other", "2026-11-01", null);
  const launched = [
    ["l1", "p1", "hb-7 · Paywall", "2026-12-01T11:00:00.000Z", null, { lineage: { parentThreadId: null } }, "orchestrator"],
    ["l2", "p1", "Started by the CLI", "2026-12-01T11:01:00.000Z", null, {}, null],
    ["l3", "p1", "Child of hb-7", "2026-12-01T11:02:00.000Z", null, { lineage: { parentThreadId: "l1" } }, "l1"],
    ["l4", "p1", "hb-8 · Archived", "2026-12-01T11:03:00.000Z", "2026-12-01T11:30:00.000Z", {}, "orchestrator"],
    ["l5", "p2", "x-1 · Other project", "2026-12-01T11:04:00.000Z", null, {}, "orchestrator"],
    ["l6", "p1", "hb-6 · Old", "2026-11-29T11:00:00.000Z", null, {}, "orchestrator"],
  ] as const;
  for (const [id, project, title, created, archived, payload, sender] of launched) {
    thread.run(id, project, title, created, archived, null, JSON.stringify(payload));
    item.run(`${id}-u1`, id, `${id}-r1`, 1000001, "user_message", created, JSON.stringify(sender ? { text: "/ticket", senderThreadId: sender } : { text: "brief" }));
  }
  item.run("l1-u2", "l1", "l1-r2", 2000001, "user_message", "2026-12-01T11:10:00.000Z", JSON.stringify({ text: "later", senderThreadId: "someone-else" }));
  thread.run("c1", "p1", "Child of t1", "2026-12-01T10:04:30.000Z", null, null, JSON.stringify({ lineage: { parentThreadId: "t1", rootThreadId: "t1" } }));
  const prompt = db.prepare("INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, updated_at, payload_json, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const toolCall = (id: string, type: string, status: string, nativeId: string, extra: Record<string, unknown>) =>
    prompt.run(id, "asks", "asks-r1", 1, type, "2026-12-01T10:04:00.000Z", JSON.stringify({ type, status, nativeItemRef: { driver: "claudeAgent", nativeId, strength: "strong" }, ...extra }), status);
  toolCall("call-command", "command_execution", "running", "toolu_1", { input: "npm run e2e" });
  toolCall("ask-command", "approval_request", "cancelled", "toolu_1", { prompt: "npm run e2e" });
  toolCall("call-tool", "dynamic_tool", "running", "toolu_2", { toolName: "SendMessage", input: { to: "x", label: "Build" } });
  toolCall("ask-tool", "approval_request", "cancelled", "toolu_2", { prompt: "Ask rule" });
  toolCall("call-file", "file_change", "running", "toolu_3", { fileName: "/etc/hosts" });
  toolCall("ask-file", "approval_request", "cancelled", "toolu_3", {});
  toolCall("call-done", "command_execution", "completed", "toolu_4", { input: "ls" });
  toolCall("ask-done", "approval_request", "cancelled", "toolu_4", {});
  const hidden = (id: string, thread: string, run: string, type: string, startedAt: string) => ({ id, threadId: thread, runId: run, nodeId: "n", providerThreadId: "pt", providerTurnId: "ptu", nativeItemRef: null, parentItemId: null, ordinal: 1, title: "t", startedAt, completedAt: null, updatedAt: startedAt, type });
  prompt.run("s1", "t1", "rp", 4000001, "secret_request", "2026-12-01T10:04:50.000Z", JSON.stringify({ ...hidden("s1", "t1", "rp", "secret_request", "2026-12-01T10:04:50.000Z"), status: "waiting", label: "APNs key", reason: "For push to the iPhone.", url: "https://developer.apple.com/account/resources/authkeys/list", placeholder: "-----BEGIN PRIVATE KEY----- ...", delivery: "file", secretStatus: "pending" }), "waiting");
  prompt.run("s2", "t1", "r1", 1000002, "secret_request", "2026-12-01T10:00:20.000Z", JSON.stringify({ ...hidden("s2", "t1", "r1", "secret_request", "2026-12-01T10:00:10.000Z"), status: "completed", label: "Old key", reason: "", url: "javascript:alert(1)", secretStatus: "saved" }), "completed");
  prompt.run("s3", "c1", "c1-r1", 1000003, "approval_request", "2026-12-01T10:04:40.000Z", JSON.stringify({ ...hidden("s3", "c1", "c1-r1", "approval_request", "2026-12-01T10:04:40.000Z"), status: "waiting", requestId: "rq9", requestKind: "command", prompt: "rm -rf build" }), "waiting");
  prompt.run("s4", "c1", "c1-r1", 1000004, "user_input_request", "2026-12-01T10:04:45.000Z", JSON.stringify({ ...hidden("s4", "c1", "c1-r1", "user_input_request", "2026-12-01T10:04:45.000Z"), status: "pending", requestId: "rq10", questions: [{ id: "q", header: "Цвет", question: "Какой цвет?", options: [] }] }), "pending");
  prompt.run("s5", "t5", "t5-r1", 1000005, "link_request", "2026-12-01T10:04:55.000Z", JSON.stringify({ ...hidden("s5", "t5", "t5-r1", "link_request", "2026-12-01T10:04:55.000Z"), status: "waiting", label: "MacBook", reason: "Run the iOS build", linkStatus: "pending" }), "waiting");
  prompt.run("s6", "t1", "rp", 4000002, "secret_request", "2026-12-01T10:04:56.000Z", JSON.stringify({ ...hidden("s6", "t1", "rp", "secret_request", "2026-12-01T10:04:56.000Z"), status: "waiting", label: "Stale", reason: "", secretStatus: "cancelled" }), "waiting");
  prompt.run("s7", "t5", "t5-r1", 1000006, "link_request", "2026-12-01T10:04:57.000Z", JSON.stringify({ ...hidden("s7", "t5", "t5-r1", "link_request", "2026-12-01T10:04:57.000Z"), status: "waiting", label: "Linked already", reason: "", linkStatus: "linked" }), "waiting");
  thread.run("w1", "p2", "In a worktree", "2026-11-20T10:00:00.000Z", null, null, JSON.stringify({ worktreePath: "/worktrees/w" }));
  thread.run("w2", "p2", "Its sub-agent", "2026-11-20T10:01:00.000Z", null, null, JSON.stringify({ worktreePath: "/worktrees/w", lineage: { parentThreadId: "w1", relationshipToParent: "subagent", rootThreadId: "w1" } }));
  thread.run("w3", "p2", "A fork of it", "2026-11-20T10:02:00.000Z", null, null, JSON.stringify({ worktreePath: "/worktrees/w", lineage: { parentThreadId: "w1", relationshipToParent: "fork", rootThreadId: "w1" } }));
  thread.run("mv", "p2", "Moved", "2026-12-02T10:00:00.000Z", null, null, "{}");
  run.run("mv-r1", "mv", 1, "failed", "2026-12-02T10:00:00.000Z", "2026-12-02T10:01:00.000Z", "claudeSub");
  run.run("mv-r2", "mv", 2, "completed", "2026-12-02T10:02:00.000Z", "2026-12-02T10:03:00.000Z", "claudeMicro1");
  pthread.run("pth-mv2", "mv", JSON.stringify({ providerInstanceId: "claudeMicro1", nativeThreadRef: { nativeId: "native-2" }, lastRunOrdinal: 2 }));
  pthread.run("pth-mv1", "mv", JSON.stringify({ providerInstanceId: "claudeSub", nativeThreadRef: { nativeId: "native-1" }, lastRunOrdinal: 1 }));
  msg.run("mv-m1", "mv", "mv-r1", "user", 0, "2026-12-02T10:00:00.000Z", JSON.stringify({ text: "Brief" }));
  msg.run("mv-m2", "mv", "mv-r1", "user", 0, "2026-12-02T10:00:30.000Z", JSON.stringify({ text: "Steered in" }));
  msg.run("mv-a1", "mv", "mv-r1", "assistant", 0, "2026-12-02T10:00:40.000Z", JSON.stringify({ text: "Reading the letters" }));
  msg.run("mv-m3", "mv", "mv-r2", "user", 0, "2026-12-02T10:02:00.000Z", JSON.stringify({ text: "Later", createdBy: "agent", creationSource: "mcp", senderThreadId: "crew:beta-1" }));
  const step = (ordinal: number, type: string, status: string, payload: Record<string, unknown>) => prompt.run(`mv-s${ordinal}`, "mv", "mv-r1", ordinal, type, "2026-12-02T10:00:50.000Z", JSON.stringify(payload), status);
  step(1000002, "reasoning", "completed", { text: "Let me look" });
  step(1000003, "assistant_message", "completed", { text: "Reading the letters" });
  step(1000004, "command_execution", "completed", { input: "ls letters", output: "a.md" });
  const woken = (id: string, notes: string[], ...work: string[]) => {
    msg.run(`${id}-u`, "woken", id, "user", 0, "2026-12-03T10:00:00.000Z", JSON.stringify({ text: 'Background command "Run the suite" completed (exit code 0)', createdBy: "agent", creationSource: "provider", notification: { source: { kind: "background_command" }, outcome: "completed" } }));
    for (const [index, type] of ["notification", ...notes, ...work, "checkpoint"].entries()) prompt.run(`${id}-i${index}`, "woken", id, index + 1, type, "2026-12-03T10:00:00.200Z", JSON.stringify({ type, status: "completed" }), "completed");
  };
  woken("wk-empty", []);
  woken("wk-notice", ["system_notice"]);
  woken("wk-thought", [], "reasoning");
  woken("wk-command", [], "command_execution");
  woken("wk-new", [], "a_type_t3_adds_later");
  woken("wk-text", []);
  msg.run("wk-text-a", "woken", "wk-text", "assistant", 0, "2026-12-03T10:00:00.250Z", JSON.stringify({ text: "The suite passed." }));
  step(1000005, "file_change", "completed", { changes: [{ path: "letters/a.md" }, { path: "letters/b.md" }] });
  step(1000006, "file_change", "completed", { fileName: "letters/c.md" });
  step(1000007, "dynamic_tool", "failed", { toolName: "Read", input: { file_path: "x" } });
  step(1000008, "subagent", "running", { title: "Check the draft", prompt: "Read it" });
  const sent = (ordinal: number, status: string, payload: Record<string, unknown>) => prompt.run(`mv-s${ordinal}`, "mv", "mv-r2", ordinal, "dynamic_tool", "2026-12-02T10:02:50.000Z", JSON.stringify(payload), status);
  sent(2000002, "completed", { toolName: "mcp__t3-code__send_to_user", input: { message: "First, the plan" }, completedAt: "2026-12-02T10:02:20.000Z" });
  sent(2000003, "completed", { toolName: "send_to_user", input: { message: "Second" } });
  sent(2000004, "running", { toolName: "mcp__t3-code__send_to_user", input: { message: "Not sent yet" } });
  sent(2000005, "failed", { toolName: "mcp__t3-code__send_to_user", input: { message: "Refused" } });
  sent(2000006, "completed", { toolName: "mcp__t3-code__html_render", input: { message: "Not a message" } });
  db.prepare("INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?)").run("p3", "Helpers", "/projects/helpers", "2026-11-01", null);
  thread.run("h1", "p3", "Has helpers", "2026-12-03T08:00:00.000Z", null, null, JSON.stringify({ activeProviderThreadId: "pth-h1" }));
  run.run("h1-r1", "h1", 1, "completed", "2026-12-03T09:00:00.000Z", "2026-12-03T09:30:00.000Z");
  run.run("h1-r2", "h1", 2, "rolled_back", "2026-12-03T09:40:00.000Z", "2026-12-03T09:41:00.000Z");
  run.run("h1-r3", "h1", 3, "running", "2026-12-03T10:00:00.000Z", null);
  const any = db.prepare("INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, updated_at, payload_json, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const sub = (id: string, threadId: string, runId: string, ordinal: number, status: string, payload: Record<string, unknown>) => any.run(id, threadId, runId, ordinal, "subagent", "2026-12-03T10:00:00.000Z", JSON.stringify({ type: "subagent", status, ...payload }), status);
  sub("hi1", "h1", "h1-r1", 1000005, "completed", { title: "Check the docs", origin: "provider_native", childThreadId: "thread:subagent:aa", progress: "Running Read docs", result: "**Done**: the docs match.\nMore lines.", prompt: "Read the docs", startedAt: "2026-12-03T09:05:00.000Z", completedAt: "2026-12-03T09:10:00.000Z", providerInstanceId: "claudeAgent" });
  sub("hi2", "h1", "h1-r2", 2000002, "running", { title: "Rolled back", origin: "provider_native", childThreadId: "thread:subagent:bb", startedAt: "2026-12-03T09:40:30.000Z" });
  sub("hi3", "h1", "h1-r3", 3000002, "running", { title: "Delegated review", origin: "app_owned", childThreadId: "thread:delegated-task:cc", progress: null, startedAt: "2026-12-03T09:00:00.000Z" });
  sub("hi4", "h1", "h1-r1", 1000003, "failed", { title: "Same start, lower ordinal", origin: "provider_native", startedAt: "2026-12-03T09:05:00.000Z", completedAt: "2026-12-03T09:06:00.000Z" });
  sub("hx", "elsewhere", "rx9", 3000009, "running", { title: "Another thread's helper", origin: "provider_native" });
  any.run("hc", "h1", "h1-r3", 3000003, "command_execution", "2026-12-03T10:00:00.000Z", JSON.stringify({ type: "command_execution", input: "ls" }), "running");
  pthread.run("pth-h1", "h1", JSON.stringify({ pendingBackgroundTasks: [{ taskId: "bt1", kind: "command", command: "npm test\n--watch", description: "Run the tests", itemId: "i1", awaited: true }, { taskId: "bt2", kind: "subagent", description: "A helper" }, { taskId: "bt3", kind: "monitor", command: "tail -f build.log" }, { taskId: "bt1", kind: "command" }, { kind: "command", command: "no id" }] }));
  pthread.run("pth-h1-old", "h1", JSON.stringify({ pendingBackgroundTasks: [{ taskId: "old", kind: "command", command: "old" }] }));
  const said = (id: string, threadId: string, ordinal: number, payload: Record<string, unknown>) => any.run(id, threadId, null, ordinal, "user_message", "2026-12-03T12:00:00.000Z", JSON.stringify({ type: "user_message", text: "hi", ...payload }), "completed");
  said("hs1", "h1", 1000001, { senderThreadId: "lead-a", startedAt: "2026-12-03T08:00:00.000Z" });
  said("hs2", "h1", 2000001, { senderThreadId: "lead-a", startedAt: "2026-12-03T10:00:00.000Z" });
  said("hs3", "h1", 3000001, { senderThreadId: "lead-b", startedAt: "2026-12-03T10:30:00.000Z", createdBy: "agent" });
  said("hs4", "h1", 3000004, { senderThreadId: "lead-a", startedAt: "2026-12-03T11:00:00.000Z" });
  said("hs5", "h1", 3000005, { startedAt: "2026-12-03T11:10:00.000Z", createdBy: "user" });
  said("hs6", "h1", 3000006, { senderThreadId: "h1", startedAt: "2026-12-03T11:20:00.000Z" });
  said("hs7", "h1", 3000007, { senderThreadId: "lead-c" });
  said("gs1", "g1", 1000001, { senderThreadId: "lead-a", startedAt: "2026-12-03T10:00:00.000Z" });
  said("gs3", "g1", 2000001, { senderThreadId: "lead-b", startedAt: "2026-12-03T11:00:00.000Z" });
  db.close();
}

build();

after(() => rmSync(dir, { recursive: true, force: true }));

describe("T3Reader on a fixture database", () => {
  const reader = new T3Reader(dbPath, join(dir, "environment-id"));
  after(() => reader.close());

  test("thread with model, worktree, branch and link", () => {
    assert.deepEqual(reader.thread("t1"), {
      threadId: "t1",
      projectId: "p1",
      title: "Crew · HeartBit",
      model: "claude-opus-5-5",
      worktreePath: "/wt/x",
      branch: "crew/heartbit/x-ab12",
      link: "https://app.t3.codes/threads/env-123/t1",
      createdAt: "2026-12-01T09:59:00.000Z",
      archivedAt: null,
      deletedAt: null,
      settled: null,
      limitAutoResume: false,
      parentThreadId: null,
      selection: { instanceId: "claudeSub", model: "claude-opus-5-5", options: [{ id: "effort", value: "xhigh" }] },
    });
    assert.equal(reader.thread("c1")!.parentThreadId, "t1");
    assert.equal(reader.thread("t3")!.selection, null, "a thread without an instance in its model selection has none");
    assert.equal(reader.thread("t3")!.settled, "settled");
    assert.equal(reader.thread("t5")!.settled, "active");
    assert.equal(reader.thread("t5")!.limitAutoResume, true);
    assert.equal(reader.thread("t2")!.archivedAt, "2026-12-01T09:30:00.000Z");
    assert.equal(reader.thread("t4")!.deletedAt, "2026-12-01T09:40:00.000Z");
    assert.equal(reader.thread("missing"), null);
    assert.equal(reader.link("mcp:a b"), "https://app.t3.codes/threads/env-123/mcp%3Aa%20b");
  });

  test("runs after an ordinal and the latest run", () => {
    assert.deepEqual(reader.runs("t1").map((r) => [r.runId, r.status]), [["r1", "completed"], ["r2", "interrupted"], ["r3", "running"]]);
    assert.deepEqual(reader.runs("t1", 2).map((r) => r.runId), ["r3"]);
    assert.equal(reader.latestRun("t1")?.runId, "r3");
    assert.equal(reader.latestRun("t1")?.completedAt, null);
    assert.equal(reader.latestRun("none"), null);
  });

  test("the instance a thread last ran on: the newest run that started, not one queued or cancelled", () => {
    assert.equal(reader.ranOn("t1"), "claudeCrew");
    assert.equal(reader.ranOn("t1", "r1"), "claudeCrewMicro1");
    assert.equal(reader.ranOn("t1", "r3"), "claudeCrew");
    assert.equal(reader.ranOn("t1", "q1"), null);
    assert.equal(reader.ranOn("q", "q4"), null);
    assert.equal(reader.ranOn("q"), "claudeCrew");
    assert.equal(reader.ranOn("none"), null);
  });

  test("every instance a thread ran on, the latest last, and its native sessions there", () => {
    assert.deepEqual(reader.ranInstances("t1"), ["claudeCrewMicro1", "claudeCrew"]);
    assert.deepEqual(reader.ranInstances("q"), ["claudeCrewMicro1", "claudeCrew"], "a queued or cancelled run never ran there");
    assert.deepEqual(reader.ranInstances("none"), []);
    assert.deepEqual(reader.sessions("mv"), [{ instance: "claudeSub", nativeId: "native-1", lastRunOrdinal: 1 }, { instance: "claudeMicro1", nativeId: "native-2", lastRunOrdinal: 2 }]);
    assert.deepEqual(reader.sessions("t1"), [], "a session without a native id is left out");
  });

  test("what was sent to a thread, all of it or into one run, and the steps of a run without its thinking", () => {
    assert.deepEqual(reader.userInputs("mv").map((m) => [m.id, m.text]), [["mv-m1", "Brief"], ["mv-m2", "Steered in"], ["mv-m3", "Later"]]);
    assert.deepEqual(reader.userInputs("mv", "mv-r2").map((m) => [m.id, m.createdBy, m.creationSource, m.senderThreadId]), [["mv-m3", "agent", "mcp", "crew:beta-1"]]);
    assert.deepEqual(reader.runSteps("mv-r1").map((step) => [step.type, step.status, step.text]), [
      ["assistant_message", "completed", "Reading the letters"],
      ["command_execution", "completed", "ls letters"],
      ["file_change", "completed", "letters/a.md, letters/b.md"],
      ["file_change", "completed", "letters/c.md"],
      ["dynamic_tool", "failed", 'Read {"file_path":"x"}'],
      ["subagent", "running", "Check the draft"],
    ]);
    assert.deepEqual(reader.runSteps("none"), []);
  });

  test("what a run sent to the user with send_to_user, in order, only what went out", () => {
    assert.deepEqual(reader.sentToUser("mv-r2"), [
      { id: "mv-s2000002", text: "First, the plan", at: "2026-12-02T10:02:20.000Z" },
      { id: "mv-s2000003", text: "Second", at: "2026-12-02T10:02:50.000Z" },
    ]);
    assert.deepEqual(reader.sentToUser("mv-r1"), []);
  });

  test("final assistant text ignores narration earlier in the run and the thinking T3 keeps as assistant messages", () => {
    assert.equal(reader.finalAssistantText("r1"), "Итоговый ответ");
    assert.equal(reader.finalAssistantText("r2"), null);
  });

  test("the answers of a run: the ones T3 marks as final and the last text, in order, each once", () => {
    const of = (runId: string) => reader.finalAnswers(runId).map(({ text, at, marked }) => [text, at.slice(11, 19), marked]);
    assert.deepEqual(of("r1"), [["Итоговый ответ", "10:00:59", false]]);
    assert.deepEqual(of("fa-r1"), [["Whole answer", "10:01:00", true], ["56", "10:03:00", false]], "not the narration, nor the thinking after them");
    assert.deepEqual(of("fa-r2"), [["Only one", "10:05:00", true]], "the last text may be marked itself");
    assert.deepEqual(of("r2"), []);
  });

  test("messages in order, filtered by run, limited to the latest, without thinking", () => {
    assert.deepEqual(reader.messages("t1").map((m) => m.id), ["m1", "m2", "m3", "m4"]);
    assert.deepEqual(reader.messages("t1", { limit: 2 }).map((m) => m.id), ["m3", "m4"]);
    assert.deepEqual(reader.messages("t1", { runId: "r1" }).map((m) => m.id), ["m1", "m2", "m3"]);
    assert.deepEqual(reader.messages("t1", { afterCreatedAt: "2026-12-01T10:00:30.000Z" }).map((m) => m.id), ["m3", "m4"]);
    assert.equal(reader.messages("t1").at(-1)!.streaming, true);
  });

  test("context tokens come from the latest provider turn that has usage", () => {
    assert.deepEqual(reader.contextTokens("t1"), { used: 130500, max: 1000000, compactsAt: 400000 });
    assert.equal(reader.contextTokens("none"), null);
  });

  test("compactions of a thread are read with their start and sizes, a running one is not there yet", () => {
    assert.deepEqual(reader.compactions("t1"), [{ id: "c1", runId: "rc", at: "2026-12-01T10:02:02.000Z", before: 367782, after: 8775 }]);
    assert.deepEqual(reader.compactions("none"), []);
  });

  test("the start cost is the usage of the first provider turn", () => {
    assert.equal(reader.firstContextTokens("t1"), 120000);
    assert.equal(reader.firstContextTokens("none"), null);
  });

  test("last activity (thinking counts: it shows the agent is alive), pending requests, background tasks, project lookup and interrupt reason", () => {
    assert.deepEqual(reader.lastActivity("t1"), { at: "2026-12-01T10:05:01.000Z", text: "Thinking about the tests" });
    assert.deepEqual(reader.pendingRequests("t1"), [{ id: "rq1", kind: "user_input", createdAt: "2026-12-01T10:05:00.000Z", payload: { questions: ["Какой цвет?"] } }]);
    assert.equal(reader.backgroundTasks("t1"), 5);
    assert.equal(reader.backgroundTasks("t2"), 0);
    assert.equal(reader.backgroundTasks("t3"), 0);
    assert.equal(reader.backgroundTasks("none"), 0);
    assert.equal(reader.projectIdForRoot("/projects/heartbit"), "p1");
    assert.equal(reader.projectIdForRoot("/projects/old"), null);
    assert.equal(reader.interruptReason("r2"), "Stopped by user");
    assert.equal(reader.interruptReason("r1"), null);
    assert.deepEqual(reader.usageLimit("r2"), { resetAt: "2026-12-01T13:00:00.000Z", message: "Claude API rate limit reached. Try again later." });
    assert.equal(reader.usageLimit("r1"), null, "another failure class is not the usage limit");
    assert.equal(reader.usageLimit("r3"), null);
    assert.deepEqual(["q2", "r1", "r2", "r3"].map((runId) => reader.loginFailure(runId)), [true, false, false, false], "only Claude's own sign-in error is a lost login");
  });

  test("a turn a background command started did nothing when it holds only T3's own notes; anything else counts as work", () => {
    assert.deepEqual(["wk-empty", "wk-notice", "wk-thought", "wk-command", "wk-new", "wk-text", "r1"].map((runId) => reader.didNothing(runId)), [true, true, false, false, false, false, false]);
  });

  test("background work after a turn, as T3 counts it: the active provider thread's background shells plus sub-agents, commands and tools still running, each once", () => {
    assert.equal(reader.backgroundTasks("t6"), 3, "two Agent-tool children and one background shell; ended, persistent, rolled-back and other items and an old provider thread's list do not count");
  });

  test("run user text, run activity from reasoning and assistant items, and finding a thread by title", () => {
    assert.deepEqual(reader.runUserMessage("r1"), { text: "[Andrei · text]\nпривет", createdBy: "user" });
    assert.equal(reader.runUserMessage("r9"), null);
    assert.deepEqual(reader.runActivity("r3"), { at: "2026-12-01T10:04:30.000Z", text: "Пишу тесты" });
    assert.deepEqual(reader.runActivity("r1"), { at: "2026-12-01T10:00:10.000Z", text: "Old thought" });
    assert.equal(reader.runActivity("r2"), null);
    assert.deepEqual(reader.latestTurnItem("rw"), { type: "command_execution", status: "running", at: "2026-12-01T10:06:05.000Z", toolName: null, command: 'crew sub send s1 "hi"', path: null });
    assert.deepEqual(reader.latestTurnItem("rr"), { type: "dynamic_tool", status: "completed", at: "2026-12-01T10:06:59.000Z", toolName: "Read", command: null, path: "/m/index.md" });
    assert.deepEqual(reader.latestTurnItem("rf"), { type: "file_change", status: "completed", at: "2026-12-01T10:08:00.000Z", toolName: null, command: null, path: "/m/tasks/a.md" });
    assert.deepEqual(reader.latestTurnItem("rs"), { type: "dynamic_tool", status: "running", at: "2026-12-01T10:09:00.000Z", toolName: "mcp__t3-code__t3_thread_organize", command: null, path: null });
    assert.equal(reader.latestTurnItem("r3")?.type, "reasoning");
    assert.equal(reader.latestTurnItem("r9"), null);
    assert.equal(reader.findThread({ projectRoot: "/projects/heartbit", title: "Crew · HeartBit", since: "2026-12-01T09:50:00.000Z" })?.threadId, "t1");
    assert.equal(reader.findThread({ projectRoot: "/projects/heartbit", title: "Crew · HeartBit", since: "2026-12-01T10:00:00.000Z" }), null);
    assert.equal(reader.findThread({ projectRoot: "/projects/heartbit", title: "Deleted one", since: "2026-11-01T00:00:00.000Z" }), null);
    assert.equal(reader.findThread({ projectRoot: "/projects/other", title: "Crew · HeartBit", since: "2026-11-01T00:00:00.000Z" }), null);
  });

  test("launched threads: top-level, open, in that project, since the given time, with the thread that launched them", () => {
    const found = reader.launchedThreads({ projectRoot: "/projects/heartbit", since: "2026-11-30T00:00:00.000Z" });
    assert.deepEqual(found.map((t) => [t.threadId, t.title, t.launcherThreadId]), [["l1", "hb-7 · Paywall", "orchestrator"]]);
    assert.equal(found[0]!.link, "https://app.t3.codes/threads/env-123/l1");
    assert.deepEqual(reader.launchedThreads({ projectRoot: "/projects/heartbit", since: "2026-11-01T00:00:00.000Z" }).map((t) => t.threadId), ["l6", "l1"]);
    assert.deepEqual(reader.launchedThreads({ projectRoot: "/projects/heartbit", since: "2026-12-01T11:00:01.000Z" }), []);
    assert.deepEqual(reader.launchedThreads({ projectRoot: "/projects/other", since: "2026-11-01T00:00:00.000Z" }).map((t) => t.threadId), ["l5"]);
  });

  test("the folder every thread works in: its worktree, else its project; a sub-agent names the threads above it, a fork does not", () => {
    const folders = new Map(reader.workFolders().map((item) => [item.threadId, item]));
    assert.deepEqual(folders.get("w1"), { threadId: "w1", path: "/worktrees/w", parents: [] });
    assert.deepEqual(folders.get("w2"), { threadId: "w2", path: "/worktrees/w", parents: ["w1", "w1"] });
    assert.deepEqual(folders.get("w3"), { threadId: "w3", path: "/worktrees/w", parents: [] });
    assert.deepEqual(folders.get("mv"), { threadId: "mv", path: "/projects/other", parents: [] });
  });

  test("a thread's sub-agents and delegated tasks, oldest first, an item of a rolled-back run counted as stopped", () => {
    assert.deepEqual(reader.helpers("h1"), [
      { id: "hi3", threadId: "h1", runId: "h1-r3", childThreadId: "thread:delegated-task:cc", title: "Delegated review", origin: "app_owned", status: "running", progress: null, result: null, startedAt: "2026-12-03T09:00:00.000Z", completedAt: null },
      { id: "hi4", threadId: "h1", runId: "h1-r1", childThreadId: null, title: "Same start, lower ordinal", origin: "provider_native", status: "failed", progress: null, result: null, startedAt: "2026-12-03T09:05:00.000Z", completedAt: "2026-12-03T09:06:00.000Z" },
      { id: "hi1", threadId: "h1", runId: "h1-r1", childThreadId: "thread:subagent:aa", title: "Check the docs", origin: "provider_native", status: "completed", progress: "Running Read docs", result: "**Done**: the docs match.\nMore lines.", startedAt: "2026-12-03T09:05:00.000Z", completedAt: "2026-12-03T09:10:00.000Z" },
      { id: "hi2", threadId: "h1", runId: "h1-r2", childThreadId: "thread:subagent:bb", title: "Rolled back", origin: "provider_native", status: "stopped", progress: null, result: null, startedAt: "2026-12-03T09:40:30.000Z", completedAt: null },
    ]);
    assert.deepEqual(reader.helpers("none"), []);
  });

  test("background shells and Monitors of the thread's active provider thread, each once, without sub-agent entries", () => {
    assert.deepEqual(reader.backgroundTaskList("h1"), [
      { taskId: "bt1", kind: "command", command: "npm test\n--watch", description: "Run the tests" },
      { taskId: "bt3", kind: "monitor", command: "tail -f build.log", description: null },
    ]);
    assert.deepEqual(reader.backgroundTaskList("t1").map((task) => task.taskId).sort(), ["b1", "b2", "b3"], "without an active provider thread every provider thread of the thread counts");
    assert.deepEqual(reader.backgroundTaskList("t2"), []);
    assert.deepEqual(reader.backgroundTaskList("none"), []);
  });

  test("messages other threads sent to a thread since a time, grouped by sender, the thread itself left out", () => {
    assert.deepEqual(reader.threadSenders("h1", "2026-12-03T09:00:00.000Z"), [
      { senderThreadId: "lead-a", count: 2, lastAt: "2026-12-03T11:00:00.000Z" },
      { senderThreadId: "lead-b", count: 1, lastAt: "2026-12-03T10:30:00.000Z" },
      { senderThreadId: "lead-c", count: 1, lastAt: "2026-12-03T12:00:00.000Z" },
    ]);
    assert.deepEqual(reader.threadSenders("h1", "2026-12-03T10:45:00.000Z").map((s) => [s.senderThreadId, s.count]), [["lead-a", 1], ["lead-c", 1]]);
    assert.deepEqual(reader.threadSenders("none", "2026-01-01T00:00:00.000Z"), []);
  });

  test("senders read again later see new messages, also one steered into the run before the newest", () => {
    assert.deepEqual(reader.threadSenders("g1", "2026-12-03T00:00:00.000Z"), [
      { senderThreadId: "lead-a", count: 1, lastAt: "2026-12-03T10:00:00.000Z" },
      { senderThreadId: "lead-b", count: 1, lastAt: "2026-12-03T11:00:00.000Z" },
    ]);
    const db = new DatabaseSync(dbPath);
    const add = db.prepare("INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, run_id, ordinal, type, updated_at, payload_json, status) VALUES (?, 'g1', NULL, ?, 'user_message', '2026-12-03T12:00:00.000Z', ?, 'completed')");
    add.run("gs2", 1000002, JSON.stringify({ senderThreadId: "lead-a", startedAt: "2026-12-03T10:30:00.000Z" }));
    add.run("gs4", 2000002, JSON.stringify({ senderThreadId: "lead-b", startedAt: "2026-12-03T11:30:00.000Z" }));
    db.close();
    assert.deepEqual(reader.threadSenders("g1", "2026-12-03T00:00:00.000Z"), [
      { senderThreadId: "lead-a", count: 2, lastAt: "2026-12-03T10:30:00.000Z" },
      { senderThreadId: "lead-b", count: 2, lastAt: "2026-12-03T11:30:00.000Z" },
    ]);
  });

  test("the helper, background-task and sender queries read through T3's indexes", () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const plan = (sql: string) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array((sql.match(/\?/g) ?? []).length).fill("x")).map((row) => String(row.detail)).join(" | ");
      assert.match(plan(HELPER_ITEMS_SQL), /SEARCH i USING INDEX orchestration_v2_projection_turn_items_thread_type_idx \(thread_id=\? AND type=\?\)/);
      assert.doesNotMatch(plan(HELPER_ITEMS_SQL), /thread_ordinal_idx|SCAN/);
      assert.match(plan(ASKED_CALL_SQL), /SEARCH i USING INDEX orchestration_v2_projection_turn_items_\w+ \(thread_id=\?/);
      assert.doesNotMatch(plan(ASKED_CALL_SQL), /SCAN/);
      assert.match(plan(ITEM_PAYLOAD_SQL), /SEARCH .* USING INDEX sqlite_autoindex_orchestration_v2_projection_turn_items_1/);
      assert.match(plan(BACKGROUND_TASK_LIST_SQL), /SEARCH p USING INDEX orchestration_v2_projection_provider_threads_thread_idx/);
      assert.match(plan(SENDER_ITEMS_SQL), /USING COVERING INDEX orchestration_v2_projection_turn_items_user_message_idx \(thread_id=\? AND ordinal>\?\)/);
      assert.match(plan(SENDER_SQL), /SEARCH .* USING INDEX sqlite_autoindex_orchestration_v2_projection_turn_items_1/);
    } finally {
      db.close();
    }
  });

  test("the tool call an approval stops: a command, a tool with its input, a file; none when T3 has no such call", () => {
    assert.deepEqual(reader.askedCall("ask-command"), { type: "command_execution", tool: null, label: null, text: "npm run e2e" });
    assert.deepEqual(reader.askedCall("ask-tool"), { type: "dynamic_tool", tool: "SendMessage", label: "Build", text: 'SendMessage {"to":"x","label":"Build"}' });
    assert.deepEqual(reader.askedCall("ask-file"), { type: "file_change", tool: null, label: null, text: "/etc/hosts" });
    assert.equal(reader.askedCall("ask-done"), null);
    assert.equal(reader.askedCall("s3"), null);
    assert.equal(reader.askedCall("none"), null);
  });

  test("waiting T3 prompts of every thread, oldest first, without T3's ids, and one secret request by id", () => {
    assert.deepEqual(reader.waitingPrompts(), [
      { id: "s3", threadId: "c1", runId: "c1-r1", type: "approval_request", startedAt: "2026-12-01T10:04:40.000Z", requestId: "rq9", payload: { requestKind: "command", prompt: "rm -rf build" } },
      { id: "s4", threadId: "c1", runId: "c1-r1", type: "user_input_request", startedAt: "2026-12-01T10:04:45.000Z", requestId: "rq10", payload: { questions: [{ id: "q", header: "Цвет", question: "Какой цвет?", options: [] }] } },
      {
        id: "s1",
        threadId: "t1",
        runId: "rp",
        type: "secret_request",
        startedAt: "2026-12-01T10:04:50.000Z",
        requestId: null,
        payload: { label: "APNs key", reason: "For push to the iPhone.", url: "https://developer.apple.com/account/resources/authkeys/list", placeholder: "-----BEGIN PRIVATE KEY----- ...", delivery: "file", secretStatus: "pending" },
      },
      { id: "s5", threadId: "t5", runId: "t5-r1", type: "link_request", startedAt: "2026-12-01T10:04:55.000Z", requestId: null, payload: { label: "MacBook", reason: "Run the iOS build", linkStatus: "pending" } },
    ]);
    assert.deepEqual(reader.secretRequest("t1", "s1"), {
      id: "s1",
      threadId: "t1",
      runId: "rp",
      label: "APNs key",
      reason: "For push to the iPhone.",
      url: "https://developer.apple.com/account/resources/authkeys/list",
      placeholder: "-----BEGIN PRIVATE KEY----- ...",
      delivery: "file",
      status: "pending",
      startedAt: "2026-12-01T10:04:50.000Z",
    });
    const old = reader.secretRequest("t1", "s2")!;
    assert.equal(old.status, "saved");
    assert.equal(old.url, null);
    assert.equal(old.delivery, "ref");
    assert.equal(reader.secretRequest("t5", "s1"), null);
    assert.equal(reader.secretRequest("t1", "s3"), null);
  });

  test("the waiting-prompts query reads only T3's partial index of active items", () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${WAITING_PROMPTS_SQL}`).all().map((row) => String(row.detail)).join(" | ");
      assert.match(plan, /USING INDEX orchestration_v2_projection_turn_items_active_run_idx/);
    } finally {
      db.close();
    }
  });

  test("the read-only connection waits for locks instead of failing at once", () => {
    reader.runs("t1");
    const db = (reader as unknown as { db: DatabaseSync }).db;
    assert.equal(Number(db.prepare("PRAGMA busy_timeout").get()?.timeout), 2000);
  });

  test("the database is opened read-only", () => {
    reader.runs("t1");
    const before = new DatabaseSync(dbPath, { readOnly: true }).prepare("SELECT COUNT(*) AS n FROM orchestration_v2_projection_runs").get();
    assert.equal(Number(before?.n), 14);
    assert.throws(() => (reader as unknown as { db: DatabaseSync }).db.exec("DELETE FROM orchestration_v2_projection_runs"), /readonly|read-only|attempt to write/i);
  });
});

describe("unreadable database", () => {
  test("queries throw T3ReadError and health reports it, without crashing", () => {
    const t3 = new RealT3({ db: join(dir, "nope", "missing.sqlite"), bin: "/bin/false" });
    assert.throws(() => t3.runs("t1"), T3ReadError);
    const health = t3.health();
    assert.equal(health.dbOk, false);
    assert.ok(health.dbError);
    t3.close();
  });
});

const liveDb = join(homedir(), ".t3/userdata/statev2.sqlite");
const liveThread = "88a83934-020f-4544-9f6e-d212c4814a76";

describe("live T3 database (read-only)", { skip: !existsSync(liveDb) }, () => {
  test("a known HeartBit thread has two completed runs with final texts", (t) => {
    const reader = new T3Reader(liveDb, join(homedir(), ".t3/userdata/environment-id"));
    try {
      const thread = reader.thread(liveThread);
      if (!thread) {
        t.skip("thread no longer exists");
        return;
      }
      assert.equal(reader.projectIdForRoot("/home/orchestrator/projects/heartbit"), thread.projectId);
      const runs = reader.runs(liveThread);
      assert.equal(runs.length, 2);
      assert.ok(runs.every((run) => run.status === "completed"));
      for (const run of runs) {
        const text = reader.finalAssistantText(run.runId);
        assert.ok(text && text.length > 0);
      }
      const narration = reader.messages(liveThread, { runId: runs[0]!.runId }).filter((m) => m.role === "assistant");
      assert.ok(narration.length >= 1);
      assert.equal(reader.finalAssistantText(runs[0]!.runId), narration.at(-1)!.text);
      const tokens = reader.contextTokens(liveThread);
      assert.ok(tokens && tokens.used > 0 && tokens.max > 0);
      assert.match(thread.link, /^https:\/\/app\.t3\.codes\/threads\/[^/]+\/88a83934/);
      assert.equal(thread.archivedAt, null);
      assert.ok(reader.runUserMessage(runs[0]!.runId)?.text);
      assert.equal(reader.findThread({ projectRoot: "/home/orchestrator/projects/heartbit", title: thread.title, since: "2026-11-01T00:00:00.000Z" }) !== null, true);
    } finally {
      reader.close();
    }
  });

  test("the activity, user-text and find-thread queries use indexes on the live database", () => {
    const db = new DatabaseSync(liveDb, { readOnly: true });
    try {
      const plan = (sql: string, ...params: string[]) =>
        db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...params)
          .map((row) => String(row.detail))
          .join(" | ");
      const activity = plan("SELECT updated_at, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_turn_items WHERE run_id = ? AND type IN ('reasoning', 'assistant_message') ORDER BY ordinal DESC LIMIT 8", "r");
      assert.match(activity, /USING INDEX orchestration_v2_projection_turn_items_run_ordinal_idx/);
      const newest = plan("SELECT type, status, updated_at, json_extract(payload_json, '$.toolName') AS tool FROM orchestration_v2_projection_turn_items WHERE run_id = ? ORDER BY ordinal DESC LIMIT 1", "r");
      assert.match(newest, /USING INDEX orchestration_v2_projection_turn_items_run_ordinal_idx/);
      const userText = plan("SELECT json_extract(payload_json, '$.text') AS text, json_extract(payload_json, '$.createdBy') AS created_by FROM orchestration_v2_projection_messages WHERE run_id = ? AND role = 'user' ORDER BY created_at ASC, message_id ASC LIMIT 1", "r");
      assert.match(userText, /USING INDEX orchestration_v2_projection_messages_run_idx/);
      const find = plan(
        "SELECT t.thread_id FROM orchestration_v2_projection_threads t JOIN projection_projects p ON p.project_id = t.project_id WHERE p.workspace_root = ? AND p.deleted_at IS NULL AND t.title = ? AND t.created_at >= ? AND t.deleted_at IS NULL ORDER BY t.created_at DESC LIMIT 1",
        "/x",
        "t",
        "2026",
      );
      assert.match(find, /SEARCH t USING INDEX/);
      assert.match(plan(WAITING_PROMPTS_SQL), /USING INDEX orchestration_v2_projection_turn_items_active_run_idx/);
      assert.match(plan(HELPER_ITEMS_SQL, "x"), /SEARCH i USING INDEX orchestration_v2_projection_turn_items_thread_type_idx \(thread_id=\? AND type=\?\)/);
      assert.match(plan(ASKED_CALL_SQL, "x"), /SEARCH i USING INDEX orchestration_v2_projection_turn_items_\w+ \(thread_id=\?/);
      assert.match(plan(ITEM_PAYLOAD_SQL, "x"), /USING INDEX sqlite_autoindex_orchestration_v2_projection_turn_items_1 \(turn_item_id=\?\)/);
      assert.match(plan(BACKGROUND_TASK_LIST_SQL, "x", "x"), /SEARCH p USING INDEX orchestration_v2_projection_provider_threads_thread_idx/);
      assert.match(plan(SENDER_ITEMS_SQL, "x", "0"), /USING COVERING INDEX orchestration_v2_projection_turn_items_user_message_idx \(thread_id=\? AND ordinal>\?\)/);
      assert.match(plan(SENDER_SQL, "x"), /USING INDEX sqlite_autoindex_orchestration_v2_projection_turn_items_1 \(turn_item_id=\?\)/);
      const reader = new T3Reader(liveDb, join(homedir(), ".t3/userdata/environment-id"));
      try {
        reader.waitingPrompts();
        const started = performance.now();
        reader.waitingPrompts();
        const ms = performance.now() - started;
        assert.ok(ms < 50, `waitingPrompts took ${ms.toFixed(1)} ms`);
      } finally {
        reader.close();
      }
      const run = db.prepare("SELECT run_id FROM orchestration_v2_projection_turn_items WHERE type = 'reasoning' ORDER BY rowid DESC LIMIT 1").get();
      if (run) {
        const reader = new T3Reader(liveDb, join(homedir(), ".t3/userdata/environment-id"));
        const started = performance.now();
        const activity = reader.runActivity(String(run.run_id));
        const ms = performance.now() - started;
        reader.close();
        assert.ok(activity && activity.text.length > 0);
        assert.ok(ms < 250, `runActivity took ${ms.toFixed(1)} ms`);
        const timed = new T3Reader(liveDb, join(homedir(), ".t3/userdata/environment-id"));
        const begun = performance.now();
        const newestItem = timed.latestTurnItem(String(run.run_id));
        const took = performance.now() - begun;
        timed.close();
        assert.ok(newestItem && newestItem.type.length > 0);
        assert.ok(took < 250, `latestTurnItem took ${took.toFixed(1)} ms`);
      }
    } finally {
      db.close();
    }
  });
});
