import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { lineKey, MemoryDoc, sameSection } from "./memoryDoc.ts";
import { FACTS_SECTION, MEMORY_FILE, RECENT_FILE, RULES_SECTION } from "./memoryPass.ts";

export const INDEX_FILE = "index.md";
export const MEMORY_TEMPLATE = `# Memory\n\n## ${RULES_SECTION}\n\n## ${FACTS_SECTION}\n`;
export const RECENT_TEMPLATE = "# Recent\n";
export const OLD_INDEX_FOOT = "tasks/<slug>.md: one open task each. closed/<slug>.md: closed tasks. log.md: one line per closed task. decisions.md: decisions about the whole area.";
const TO_RECENT = ["Open tasks", "Now"];
const FOOT = "Where the rest is";

export type MovePlan = { memory: string; recent: string; lines: number; toMemory: number; toRecent: number; missing: string[] };

const known = (text: string) => text === OLD_INDEX_FOOT;

export function splitIndex(index: string, memoryNow: string, recentNow: string): MovePlan {
  const from = new MemoryDoc(index);
  const memory = new MemoryDoc(memoryNow.trim() ? memoryNow : MEMORY_TEMPLATE);
  const recent = new MemoryDoc(recentNow.trim() ? recentNow : RECENT_TEMPLATE);
  let toMemory = 0;
  let toRecent = 0;
  const items = from.items().filter((item) => !known(item.text));
  for (const item of items) {
    if (memory.has(item.text) || recent.has(item.text)) continue;
    if (TO_RECENT.some((name) => sameSection(name, item.section))) {
      recent.add("", item.text);
      toRecent += 1;
      continue;
    }
    memory.add(item.section === "" || sameSection(item.section, FOOT) ? FACTS_SECTION : item.section, item.text);
    toMemory += 1;
  }
  const plan = { memory: memory.toString(), recent: recent.toString(), lines: items.length, toMemory, toRecent };
  return { ...plan, missing: missingLines(index, plan.memory, plan.recent) };
}

export function missingLines(index: string, memory: string, recent: string): string[] {
  const kept = `${memory}\n${recent}`.split("\n").map((line) => lineKey(line)).join("\n");
  const headings = new Set([...TO_RECENT, FOOT].map((name) => name.toLowerCase()));
  return index
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => {
      if (!line || line === "# Index" || known(line) || /^-?\s*\(?(?:none|empty)\)?\.?$/i.test(line)) return false;
      const heading = /^##\s+(.+?)\s*#*$/.exec(line);
      if (heading && headings.has(heading[1]!.toLowerCase())) return false;
      return !kept.includes(heading ? line : lineKey(line));
    });
}

const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");

export function needsMove(dir: string): boolean {
  return existsSync(join(dir, INDEX_FILE));
}

export function planMove(dir: string): MovePlan {
  return splitIndex(read(join(dir, INDEX_FILE)), read(join(dir, MEMORY_FILE)), read(join(dir, RECENT_FILE)));
}

export function backupsDir(dir: string): string {
  return join(dir, "..", "memory-backups");
}

function stampName(now: Date): string {
  return now.toISOString().slice(0, 19).replaceAll(":", "");
}

export function moveMemory(dir: string, now: Date): { plan: MovePlan; backup: string | null } {
  const plan = planMove(dir);
  if (plan.missing.length > 0) return { plan, backup: null };
  const backup = join(backupsDir(dir), stampName(now));
  mkdirSync(backupsDir(dir), { recursive: true });
  cpSync(dir, backup, { recursive: true, errorOnExist: true, force: false });
  for (const [file, text] of [[MEMORY_FILE, plan.memory], [RECENT_FILE, plan.recent]] as const) {
    writeFileSync(join(dir, `${file}.new`), text);
    renameSync(join(dir, `${file}.new`), join(dir, file));
  }
  const left = missingLines(read(join(backup, INDEX_FILE)), read(join(dir, MEMORY_FILE)), read(join(dir, RECENT_FILE)));
  if (left.length > 0) return { plan: { ...plan, missing: left }, backup };
  rmSync(join(dir, INDEX_FILE));
  return { plan, backup };
}

export function lastBackup(dir: string): string | null {
  const folder = backupsDir(dir);
  if (!existsSync(folder)) return null;
  const names = readdirSync(folder).filter((name) => /^\d{4}-\d{2}-\d{2}T\d{6}$/.test(name) && existsSync(join(folder, name, INDEX_FILE)));
  return names.length > 0 ? join(folder, names.sort().at(-1)!) : null;
}

export function undoMove(dir: string, now: Date): { backup: string; kept: string } | null {
  const backup = lastBackup(dir);
  if (!backup || needsMove(dir)) return null;
  const kept = join(backupsDir(dir), `undone-${stampName(now)}`);
  mkdirSync(kept, { recursive: true });
  for (const file of [MEMORY_FILE, RECENT_FILE]) if (existsSync(join(dir, file))) renameSync(join(dir, file), join(kept, file));
  for (const file of [INDEX_FILE, MEMORY_FILE, RECENT_FILE]) if (existsSync(join(backup, file))) copyFileSync(join(backup, file), join(dir, file));
  renameSync(backup, join(backupsDir(dir), `used-${basename(backup)}`));
  return { backup: join(backupsDir(dir), `used-${basename(backup)}`), kept };
}
