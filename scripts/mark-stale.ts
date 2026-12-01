import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = process.env.CREW_HOME;
const dryRun = process.argv.includes("--dry-run");

if (!home) {
  console.error("usage: CREW_HOME=<crew home> node --no-warnings scripts/mark-stale.ts [--dry-run]");
  process.exit(1);
}
const path = join(home, "crew.sqlite");
if (!existsSync(path)) {
  console.error(`no crew.sqlite in ${home}`);
  process.exit(1);
}
const db = new DatabaseSync(path);
db.exec("PRAGMA busy_timeout = 5000");
const columns = db.prepare("PRAGMA table_info(agents)").all().map((row) => String(row.name));
const hasStale = columns.includes("stale");
const rows = db.prepare(`SELECT id, current_thread_id, ${hasStale ? "stale" : "0 AS stale"} FROM agents ORDER BY id`).all();
for (const row of rows) console.log(`${row.id}: thread ${row.current_thread_id ?? "-"}, stale ${row.stale}`);
if (dryRun) {
  console.log(`${rows.length} agent(s) would be marked stale (dry run, nothing changed)`);
} else {
  if (!hasStale) db.exec("ALTER TABLE agents ADD COLUMN stale INTEGER NOT NULL DEFAULT 0");
  const result = db.prepare("UPDATE agents SET stale = 1, prepare_run_id = NULL, reset_requested_at = NULL, reset_reason = 'switch to the new memory rules', updated_at = ?").run(new Date().toISOString());
  console.log(`marked ${result.changes} agent(s) stale; each starts a new context with its next input`);
}
db.close();
