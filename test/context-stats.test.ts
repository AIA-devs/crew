import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { repoRoot } from "../server/config.ts";
import { tempDir } from "./helpers.ts";

const script = join(repoRoot, "scripts", "context-stats.ts");

function run(...args: string[]) {
  const out = spawnSync(process.execPath, ["--no-warnings", script, ...args], { encoding: "utf8", env: { ...process.env, CREW_CONFIG_DIR: tempDir() } });
  return { code: out.status, stdout: out.stdout, stderr: out.stderr };
}

test("scripts/context-stats.ts counts wipes and their reasons, answers soon after one, turns without a topic line and large contexts, per agent and for the asked days only", () => {
  const home = tempDir();
  const db = new DatabaseSync(join(home, "crew.sqlite"));
  db.exec("CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, kind TEXT, agent_id TEXT, detail_json TEXT)");
  let at = Date.parse("2026-12-01T10:00:00.000Z");
  const add = (agent: string, kind: string, detail: Record<string, unknown>, minutes = 1) => {
    at += minutes * 60_000;
    db.prepare("INSERT INTO events(at, kind, agent_id, detail_json) VALUES (?, ?, ?, ?)").run(new Date(at).toISOString(), kind, agent, JSON.stringify(detail));
  };
  const turn = (agent: string, extra: Record<string, unknown> = {}) => add(agent, "agent-turn", { runId: "r", source: "andrei-text", silent: false, topic: "t", tokens: 100_000, ...extra });
  add("alpha", "refresh", { reason: "rules changed", from: "a", to: "b", returned: false });
  at = Date.parse("2026-12-10T10:00:00.000Z");
  add("alpha", "refresh", { reason: "first input", from: null, to: "a" });
  for (let i = 0; i < 4; i += 1) turn("alpha");
  add("alpha", "prepare", { runId: "p", reason: "size cap" });
  add("alpha", "refresh", { reason: "thread archived", from: "a", to: "b", returned: false }, 5);
  for (let i = 0; i < 12; i += 1) turn("alpha", i === 0 ? { tokens: 310_000, topic: null } : {});
  turn("alpha", { source: "subagent-event", silent: true });
  turn("alpha", { source: "andrei-call", topic: null });
  add("alpha", "refresh", { reason: "subscription limit", from: "b", to: "a", returned: true });
  add("alpha", "rules-changed", { threadId: "a" });
  add("beta", "refresh", { reason: "cold and large", from: "x", to: "y" }, 60);
  turn("beta");
  db.close();

  const { code, stdout, stderr } = run("--home", home, "--since", "2026-12-08", "--until", "2026-12-15");
  assert.equal(code, 0, stderr);
  const lines = stdout.split("\n").map((line) => line.trim().split(/ {2,}/));
  assert.deepEqual(lines.slice(1, 5), [
    ["agent", "answers", "wipes", "per 100", "soon after", "no topic", "turns at 300k+", "largest", "rules sent", "returned"],
    ["alpha", "16", "1", "6.3", "63%", "5.9%", "1 of 17", "310k", "1", "1"],
    ["beta", "1", "1", "100.0", "100%", "0.0%", "0 of 1", "100k", "0", "0"],
    ["all", "17", "2", "11.8", "65%", "5.6%", "1 of 18", "310k", "1", "1"],
  ]);
  assert.match(stdout, /Why contexts were dropped:\nalpha: size cap 1\nbeta: cold and large 1\nall: size cap 1, cold and large 1\n/);
  assert.equal(run("--home", home, "--since", "yesterday").code, 1);
  assert.match(run("--home", tempDir()).stderr, /^no crew\.sqlite in /);
});
