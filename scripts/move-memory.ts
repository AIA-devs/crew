import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { applyEnvFile } from "../server/config.ts";
import { lastBackup, moveMemory, needsMove, planMove, undoMove } from "../server/memoryMove.ts";

const USAGE = `node --no-warnings scripts/move-memory.ts [--dry-run | --undo] [--home <crew home>]

Moves the memory of every agent from index.md to memory.md and recent.md, with a backup beside it.
--dry-run says what would move and changes nothing. Nothing moves while any line has no new place.
--undo puts the files of the last move back. Crew must be stopped for the move and for --undo.`;

const args = process.argv.slice(2);
const unknown = args.filter((arg, index) => !["--dry-run", "--undo", "--home", "--help"].includes(arg) && args[index - 1] !== "--home");
if (args.includes("--help") || unknown.length > 0 || (args.includes("--dry-run") && args.includes("--undo"))) {
  console.log(USAGE);
  process.exit(args.includes("--help") ? 0 : 2);
}

applyEnvFile();
const at = args.indexOf("--home");
const wanted = at >= 0 ? args[at + 1] : process.env.CREW_HOME;
const home = resolve((wanted || "~/crew").replace(/^~(?=\/|$)/, homedir()));
const agents = join(home, "agents");
if (!existsSync(agents)) {
  console.error(`no agents in ${home}`);
  process.exit(2);
}
const folders = readdirSync(agents)
  .sort()
  .map((id) => ({ id, dir: join(agents, id, "memory") }))
  .filter(({ dir }) => existsSync(dir));

async function running(): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${process.env.CREW_PORT || "4830"}/healthz`, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

async function main(): Promise<number> {
  const dry = args.includes("--dry-run");
  if (!dry && at < 0 && (await running())) {
    console.error("Crew is running: stop it first, or its agents write into the files that move.");
    return 1;
  }
  if (args.includes("--undo")) {
    let back = 0;
    for (const { id, dir } of folders) {
      const undone = undoMove(dir, new Date());
      if (undone) back += 1;
      console.log(`${id}: ${undone ? `index.md is back; the newer files are in ${undone.kept}` : lastBackup(dir) ? "index.md is there already, nothing done" : "no backup, nothing done"}`);
    }
    console.log(`${back} of ${folders.length} moved back. Start a Crew from before the move: a newer one moves them again at its start.`);
    return 0;
  }
  const plans = folders.filter(({ dir }) => needsMove(dir)).map((folder) => ({ ...folder, plan: planMove(folder.dir) }));
  for (const { id, plan } of plans) {
    console.log(`${id}: ${plan.lines} lines, ${plan.toMemory} to memory.md (${plan.memory.length} characters), ${plan.toRecent} to recent.md (${plan.recent.length} characters), ${plan.missing.length} without a new place`);
    for (const line of plan.missing) console.log(`  MISSING ${line}`);
  }
  const moved = folders.length - plans.length;
  if (moved > 0) console.log(`${moved} without an index.md: nothing to move there`);
  if (plans.some(({ plan }) => plan.missing.length > 0)) {
    console.error("Stopped: some lines have no new place. Nothing was changed.");
    return 1;
  }
  if (dry) {
    console.log("Dry run: nothing was changed.");
    return 0;
  }
  for (const { id, dir } of plans) {
    const { plan, backup } = moveMemory(dir, new Date());
    if (plan.missing.length > 0) {
      console.error(`${id}: stopped, ${plan.missing.length} lines did not arrive; index.md is untouched, the backup is ${backup ?? "not made"}. Agents above are moved; --undo takes them back.`);
      return 1;
    }
    console.log(`${id}: moved, backup in ${backup}`);
  }
  console.log(`${plans.length} moved.`);
  return 0;
}

process.exit(await main());
