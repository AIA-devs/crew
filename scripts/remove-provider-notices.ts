import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const MARKER = "--provider and --model go together";
const home = process.env.CREW_HOME;
const dryRun = process.argv.includes("--dry-run");

if (!home) {
  console.error("usage: CREW_HOME=<crew home> node --no-warnings scripts/remove-provider-notices.ts [--dry-run]");
  process.exit(1);
}
const path = join(home, "crew.sqlite");
if (!existsSync(path)) {
  console.error(`no crew.sqlite in ${home}`);
  process.exit(1);
}
const db = new DatabaseSync(path);
db.exec("PRAGMA busy_timeout = 5000");
const rows = db
  .prepare("SELECT id, agent_id, json_extract(body_json, '$.text') AS text FROM messages WHERE kind = 'notice' AND instr(json_extract(body_json, '$.text'), ?) > 0 ORDER BY id")
  .all(MARKER);
for (const row of rows) console.log(`${row.id} ${row.agent_id}: ${String(row.text).slice(0, 120)}`);
if (!dryRun && rows.length > 0) {
  const result = db.prepare("DELETE FROM messages WHERE kind = 'notice' AND instr(json_extract(body_json, '$.text'), ?) > 0").run(MARKER);
  console.log(`removed ${result.changes} notice(s)`);
} else {
  console.log(`${rows.length} notice(s) match${dryRun ? " (dry run, nothing removed)" : ""}`);
}
db.close();
