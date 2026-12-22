import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyEnvFile, loadConfig } from "../server/config.ts";

const USAGE = "usage: node --no-warnings scripts/context-stats.ts [--since <date>] [--until <date>] [--home <crew home>]   (default: the last 7 days of this install)";
const DAY = 86_400_000;
const SOON = 10;
const LARGE = 300_000;
const CHECKPOINT_MS = 30 * 60_000;
const OWNER_SOURCES = new Set(["andrei-text", "andrei-voice", "answer"]);

type Row = { agent: string; answers: number; soon: number; turns: number; noTopic: number; measured: number; large: number; max: number; wipes: Map<string, number>; kept: number; returned: number };

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function dateOption(name: string, value: string | undefined): number {
  const at = Date.parse(value ?? "");
  if (Number.isNaN(at)) fail(`${name} needs a date, like 2026-12-15 or 2026-12-15T09:00\n${USAGE}`);
  return at;
}

let since: number | null = null;
let until = Date.now();
let home: string | null = null;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) {
  if (args[i] === "--since") since = dateOption("--since", args[i + 1]);
  else if (args[i] === "--until") until = dateOption("--until", args[i + 1]);
  else if (args[i] === "--home" && args[i + 1]) home = args[i + 1]!;
  else fail(USAGE);
}
since ??= until - 7 * DAY;
if (!home) {
  applyEnvFile();
  home = loadConfig().home;
}
const path = join(home, "crew.sqlite");
if (!existsSync(path)) fail(`no crew.sqlite in ${home}`);

const db = new DatabaseSync(path, { readOnly: true });
db.exec("PRAGMA busy_timeout = 5000");
const events = db.prepare("SELECT at, kind, agent_id, detail_json FROM events WHERE kind IN ('agent-turn', 'refresh', 'prepare', 'rules-changed') AND agent_id IS NOT NULL AND at <= ? ORDER BY id").all(new Date(until).toISOString());
db.close();

const rows = new Map<string, Row>();
const inContext = new Map<string, number>();
const prepared = new Map<string, number>();
for (const event of events) {
  const agent = String(event.agent_id);
  const at = Date.parse(String(event.at));
  const detail = JSON.parse(String(event.detail_json ?? "{}")) ?? {};
  const row = rows.get(agent) ?? { agent, answers: 0, soon: 0, turns: 0, noTopic: 0, measured: 0, large: 0, max: 0, wipes: new Map(), kept: 0, returned: 0 };
  rows.set(agent, row);
  const counted = at >= since;
  if (event.kind === "prepare") prepared.set(agent, at);
  else if (event.kind === "rules-changed") row.kept += counted ? 1 : 0;
  else if (event.kind === "refresh") {
    if (!detail.from) inContext.delete(agent);
    else if (detail.returned) row.returned += counted ? 1 : 0;
    else {
      const checkpoint = at - (prepared.get(agent) ?? 0) < CHECKPOINT_MS;
      const reason = detail.reason === "thread archived" && checkpoint ? "size cap" : String(detail.reason ?? "unknown");
      if (counted) row.wipes.set(reason, (row.wipes.get(reason) ?? 0) + 1);
      inContext.set(agent, 0);
    }
  } else {
    const his = OWNER_SOURCES.has(String(detail.source));
    const before = inContext.get(agent);
    const now = before === undefined ? undefined : before + (his ? 1 : 0);
    if (now !== undefined) inContext.set(agent, now);
    if (!counted || detail.source === "andrei-call") continue;
    row.turns += 1;
    if (!detail.topic) row.noTopic += 1;
    if (typeof detail.tokens === "number") {
      row.measured += 1;
      row.max = Math.max(row.max, detail.tokens);
      if (detail.tokens >= LARGE) row.large += 1;
    }
    if (detail.silent) continue;
    row.answers += 1;
    if (now !== undefined && now <= SOON) row.soon += 1;
  }
}

const count = (row: Row) => [...row.wipes.values()].reduce((sum, n) => sum + n, 0);
const share = (part: number, whole: number, digits = 0) => (whole === 0 ? "-" : `${((100 * part) / whole).toFixed(digits)}%`);
const list = [...rows.values()].filter((row) => row.turns > 0 || count(row) > 0).sort((a, b) => b.answers - a.answers || a.agent.localeCompare(b.agent));
const all: Row = { agent: "all", answers: 0, soon: 0, turns: 0, noTopic: 0, measured: 0, large: 0, max: 0, wipes: new Map(), kept: 0, returned: 0 };
for (const row of list) {
  for (const key of ["answers", "soon", "turns", "noTopic", "measured", "large", "kept", "returned"] as const) all[key] += row[key];
  all.max = Math.max(all.max, row.max);
  for (const [reason, n] of row.wipes) all.wipes.set(reason, (all.wipes.get(reason) ?? 0) + n);
}
const head = ["agent", "answers", "wipes", "per 100", "soon after", "no topic", "turns at 300k+", "largest", "rules sent", "returned"];
const table = [head, ...[...list, all].map((row) => [row.agent, String(row.answers), String(count(row)), row.answers === 0 ? "-" : ((100 * count(row)) / row.answers).toFixed(1), share(row.soon, row.answers), share(row.noTopic, row.turns, 1), row.measured === 0 ? "-" : `${row.large} of ${row.measured}`, row.max === 0 ? "-" : `${Math.round(row.max / 1000)}k`, String(row.kept), String(row.returned)])];
const widths = head.map((_, i) => Math.max(...table.map((cells) => cells[i]!.length)));
console.log(`Contexts from ${new Date(since).toISOString().slice(0, 16)} to ${new Date(until).toISOString().slice(0, 16)} UTC, live calls left out`);
for (const cells of table) console.log(cells.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join("  "));
console.log("");
console.log("Why contexts were dropped:");
for (const row of [...list, all]) if (count(row) > 0) console.log(`${row.agent}: ${[...row.wipes].sort((a, b) => b[1] - a[1]).map(([reason, n]) => `${reason} ${n}`).join(", ")}`);
if (count(all) === 0) console.log("none");
console.log("");
console.log(`wipes: contexts dropped and started again from the memory files. soon after: answers up to the owner's ${SOON}th message after a wipe. no topic: turns without a topic line. rules sent: changed rules that reached a kept context. returned: contexts an agent came back to.`);
