import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MemoryDoc } from "./memoryDoc.ts";
import { ARCHIVE_FILE, type Forgotten, MEMORY_FILE, type PassFiles, purge, RECENT_FILE } from "./memoryPass.ts";

export const TASK_BUDGET = 12_000;
export const ARCHIVE_TEMPLATE = "# Decisions\n";
export const EARLIER_DIR = "closed/earlier";
const STATE_CHARS = 220;

export type OpenTask = { slug: string; file: string; title: string; state: string };

export function readMemory(dir: string, file: string): string {
  try {
    return readFileSync(join(dir, file), "utf8").replace(/\r\n?/g, "\n");
  } catch {
    return "";
  }
}

export function writeMemory(dir: string, file: string, text: string): void {
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.new`, text);
  renameSync(`${path}.new`, path);
}

export function keepEarlier(dir: string, file: string, lines: string[]): void {
  if (lines.length === 0) return;
  const path = join(dir, EARLIER_DIR, file);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${existsSync(path) ? "" : `# Earlier lines of ${file}\n`}${lines.map((line) => `- ${line}\n`).join("")}`);
}

function slugs(dir: string, folder: string): string[] {
  try {
    return readdirSync(join(dir, folder))
      .filter((name) => name.endsWith(".md") && !name.startsWith("."))
      .map((name) => name.slice(0, -3))
      .sort();
  } catch {
    return [];
  }
}

export const openSlugs = (dir: string) => slugs(dir, "tasks");
export const closedSlugs = (dir: string) => slugs(dir, "closed");

export function openTasks(dir: string): OpenTask[] {
  return openSlugs(dir).map((slug) => {
    const file = `tasks/${slug}.md`;
    const text = readMemory(dir, file);
    return { slug, file, title: /^#\s+(.+?)\s*$/m.exec(text)?.[1] ?? slug, state: new MemoryDoc(text).items("State")[0]?.text ?? "" };
  });
}

export function openTaskLines(dir: string): string[] {
  return openTasks(dir).map((task) => `- ${task.slug}${task.state ? ` · ${task.state.length > STATE_CHARS ? `${task.state.slice(0, STATE_CHARS - 1)}…` : task.state}` : ""}`);
}

export function readPassFiles(dir: string, topics: ReadonlySet<string>): PassFiles {
  return {
    memory: readMemory(dir, MEMORY_FILE),
    recent: readMemory(dir, RECENT_FILE),
    archive: readMemory(dir, ARCHIVE_FILE),
    tasks: openSlugs(dir)
      .filter((slug) => topics.has(slug))
      .map((slug) => ({ slug, file: `tasks/${slug}.md`, text: readMemory(dir, `tasks/${slug}.md`) })),
  };
}

export function writePassFiles(dir: string, before: PassFiles, after: PassFiles, facts: { topic: string; line: string }[], earlier: string[]): string[] {
  const written: string[] = [];
  keepEarlier(dir, RECENT_FILE, earlier);
  const save = (file: string, old: string | null, text: string) => {
    if (old === text) return;
    writeMemory(dir, file, text);
    written.push(file);
  };
  for (const topic of new Set(facts.map((fact) => fact.topic))) {
    const file = `facts/${topic}.md`;
    const old = readMemory(dir, file);
    const doc = new MemoryDoc(old || `# ${topic}\n`);
    for (const fact of facts) if (fact.topic === topic && !doc.has(fact.line)) doc.add("", fact.line);
    save(file, old, doc.toString());
  }
  const old = new Map(before.tasks.map((task) => [task.file, task.text]));
  save(ARCHIVE_FILE, before.archive, after.archive);
  for (const task of after.tasks) save(task.file, old.get(task.file) ?? null, task.text);
  save(MEMORY_FILE, before.memory, after.memory);
  save(RECENT_FILE, before.recent, after.recent);
  return written;
}

export function purgeArchive(dir: string, forgotten: Forgotten[]): void {
  const earlier = [RECENT_FILE, ...slugs(dir, `${EARLIER_DIR}/tasks`).map((slug) => `tasks/${slug}.md`)].map((file) => `${EARLIER_DIR}/${file}`);
  for (const file of [ARCHIVE_FILE, ...earlier]) {
    if (!existsSync(join(dir, file))) continue;
    const old = readMemory(dir, file);
    const text = purge(old, forgotten);
    if (text !== old) writeMemory(dir, file, text || ARCHIVE_TEMPLATE);
  }
}
