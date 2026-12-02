import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { Store } from "../server/store.ts";
import { tempDir } from "./helpers.ts";

const PER_AGENT = 30_000;
const AGENTS = ["heartbit", "recapp", "rvn"];
const dir = tempDir();
const store = new Store(join(dir, "crew.sqlite"));
after(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function generate(): { openQuestion: string; lastCall: string } {
  const insert = store.db.prepare("INSERT INTO messages(agent_id, role, kind, body_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)");
  let openQuestion = "";
  let lastCall = "";
  store.tx(() => {
    for (const agentId of AGENTS) {
      store.ensureAgent(agentId, agentId);
      for (let i = 0; i < PER_AGENT; i += 1) {
        const at = new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
        const slot = i % 20;
        if (slot < 12) {
          insert.run(agentId, i % 3 === 0 ? "andrei" : "agent", "text", JSON.stringify({ text: `message ${i} `.repeat(8), via: "text" }), at, at);
        } else if (slot < 14) {
          const id = Number(insert.run(agentId, "agent", "question", JSON.stringify({ questionId: "", status: "answered", task: "t", question: "q", answer: "a" }), at, at).lastInsertRowid);
          const open = i > PER_AGENT - 200 && slot === 12;
          store.db.prepare("UPDATE messages SET body_json = ? WHERE id = ?").run(JSON.stringify({ questionId: `q${id}`, status: open ? "open" : "answered", task: "t", question: "q", answer: "a" }), id);
          if (open && agentId === "rvn") openQuestion = `q${id}`;
        } else if (slot === 14) {
          const callId = `c${agentId}${i}`;
          insert.run(agentId, "agent", "call", JSON.stringify({ callId, direction: "out", status: i % 400 === 14 ? "missed" : "ended", transcript: [] }), at, at);
          lastCall = callId;
        } else {
          insert.run(agentId, "system", "notice", JSON.stringify({ text: "notice" }), at, at);
        }
      }
    }
  });
  return { openQuestion, lastCall };
}

const { openQuestion, lastCall } = generate();

function time(fn: () => unknown, runs = 50): number {
  fn();
  const started = performance.now();
  for (let i = 0; i < runs; i += 1) fn();
  return (performance.now() - started) / runs;
}

const QUERIES: Record<string, () => unknown> = {
  openQuestions: () => store.openQuestions("rvn"),
  callsWithStatus: () => store.callsWithStatus("rvn", ["ringing", "active", "missed"]),
  countCalls: () => store.countCalls("rvn", "missed", 0),
  openQuestionCount: () => store.openQuestionCount("rvn"),
  unread: () => store.unread("rvn", PER_AGENT),
  findCall: () => store.findCall(lastCall),
  findQuestion: () => store.findQuestion("rvn", openQuestion),
  lastAndreiAt: () => store.lastAndreiAt("rvn"),
  lastMessageAt: () => store.lastMessageAt("rvn"),
  agenda: () => store.agenda("rvn"),
  lastMessageId: () => store.lastMessageId("rvn"),
  recentMessages: () => store.recentMessages("rvn", 200),
};

const PLANS: Record<string, [string, unknown[]]> = {
  openQuestions: ["SELECT * FROM messages WHERE agent_id = ? AND kind = 'question' AND json_extract(body_json, '$.status') = 'open' ORDER BY id", ["rvn"]],
  callsWithStatus: ["SELECT * FROM messages WHERE agent_id = ? AND kind = 'call' AND json_extract(body_json, '$.status') = ?", ["rvn", "missed"]],
  countCalls: ["SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND kind = 'call' AND json_extract(body_json, '$.status') = ? AND id > ?", ["rvn", "missed", 0]],
  openQuestionCount: ["SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND kind = 'question' AND json_extract(body_json, '$.status') = 'open'", ["rvn"]],
  unread: ["SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND role = 'agent' AND id > ?", ["rvn", 0]],
  unreadHidden: ["SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND role = 'agent' AND kind = 'text' AND json_extract(body_json, '$.via') = 'call' AND id > ?", ["rvn", 0]],
  findCall: ["SELECT * FROM messages WHERE kind = 'call' AND json_extract(body_json, '$.callId') = ?", ["c1"]],
  lastAndreiAt: ["SELECT created_at AS at FROM messages WHERE agent_id = ? AND role = 'andrei' ORDER BY id DESC LIMIT 1", ["rvn"]],
  lastMessageAt: ["SELECT id, created_at FROM messages WHERE agent_id = ? AND role = ? ORDER BY id DESC LIMIT 1", ["rvn", "agent"]],
};

describe(`store with ${PER_AGENT} messages per agent`, () => {
  test("the hot queries use indexes, not a scan of messages", () => {
    for (const [name, [sql, params]] of Object.entries(PLANS)) {
      const plan = store.db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...(params as (string | number)[]))
        .map((row) => String(row.detail))
        .join(" | ");
      assert.match(plan, /USING (COVERING )?INDEX/, `${name}: ${plan}`);
      assert.doesNotMatch(plan, /SCAN messages(?! USING)/, `${name}: ${plan}`);
    }
  });

  test("every hot query stays in the low milliseconds, and the indexes make the difference", () => {
    const fast: Record<string, number> = {};
    for (const [name, fn] of Object.entries(QUERIES)) {
      fast[name] = time(fn);
      assert.ok(fast[name] < 25, `${name} took ${fast[name]!.toFixed(2)} ms`);
    }
    assert.equal(store.openQuestions("rvn").length > 0, true);
    assert.equal(store.findQuestion("rvn", openQuestion)?.body.status, "open");
    for (const index of ["messages_agent_role_idx", "messages_agent_kind_idx", "messages_status_idx", "messages_call_idx", "messages_via_idx"]) store.db.exec(`DROP INDEX ${index}`);
    const slow = { openQuestions: time(QUERIES.openQuestions!, 5), findCall: time(QUERIES.findCall!, 5), unread: time(QUERIES.unread!, 5) };
    for (const [name, ms] of Object.entries(slow)) assert.ok(ms > fast[name]! * 3, `${name}: ${fast[name]!.toFixed(3)} ms with indexes vs ${ms.toFixed(3)} ms without`);
    console.log(
      `# timings (ms) with indexes: ${Object.entries(fast)
        .map(([k, v]) => `${k}=${v.toFixed(3)}`)
        .join(" ")}; without: ${Object.entries(slow)
        .map(([k, v]) => `${k}=${v.toFixed(2)}`)
        .join(" ")}`,
    );
  });
});
