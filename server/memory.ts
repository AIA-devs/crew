import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { openSlugs, openTasks, readMemory } from "./memoryFiles.ts";
import { ARCHIVE_FILE, MEMORY_FILE, RECENT_FILE } from "./memoryPass.ts";
import type { MemoryFixRow, Store } from "./store.ts";

export type MemorySectionKey = "rules" | "tasks" | "now" | "other" | "decisions";
export type MemoryPending = { action: "forget" | "correct"; text: string | null; at: string };
export type MemoryItem = { id: string; text: string; task?: string; title?: string; state?: string; date?: string; pending?: MemoryPending };
export type MemorySection = { key: MemorySectionKey; title: string; file: string; items: MemoryItem[] };
export type MemoryView = { agentId: string; sections: MemorySection[]; updatedAt: string | null };
export type MemoryLine = { id: string; raw: string; text: string; section: string; file: string };
export type MemoryTexts = { memory: string; recent: string; decisions: string; tasks: { slug: string; file: string; title: string; state: string }[] };
export type ParsedMemory = { sections: MemorySection[]; lines: Map<string, MemoryLine> };

export const DECISIONS_SHOWN = 10;
export const FIX_TTL_MS = 24 * 60 * 60 * 1000;
export const FIX_TEXT_MAX = 1000;

const RULES = "standing rules";
const MARKER = /^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+(.*)$/;
const EMPTY = /^(?:\((?:none|empty)\)|-|none|empty)\.?$/i;
const DATE = /^(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?)(?:\s*[:·—–-]\s*|\s+)(?=\S)/;

function blocks(lines: string[], listOnly = false): string[] {
  const out: string[][] = [];
  let open: string[] | null = null;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim() || /^\s{0,3}#/.test(line) || /^\s{0,3}<!--/.test(line)) {
      open = null;
      continue;
    }
    const marker = MARKER.exec(line);
    if (marker) {
      open = [marker[1]!];
      out.push(open);
      continue;
    }
    if (open && /^\s/.test(line)) {
      open.push(line.trim());
      continue;
    }
    if (listOnly) {
      open = null;
      continue;
    }
    open = [line.trim()];
    out.push(open);
  }
  return out.map((parts) => parts.join(" ").replace(/\s+/g, " ").trim()).filter((text) => text.length > 0 && !EMPTY.test(text));
}

function hashId(scope: string, text: string): string {
  return `m${createHash("sha1").update(`${scope}\n${text}`).digest("hex").slice(0, 12)}`;
}

function dated(text: string): { date?: string; text: string } {
  const match = DATE.exec(text);
  if (!match) return { text };
  return { date: match[1]!.replace("T", " "), text: text.slice(match[0].length) };
}

function splitSections(markdown: string): { heading: string; lines: string[] }[] {
  const out: { heading: string; lines: string[] }[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const heading = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading && !line.startsWith("###")) {
      current = { heading: heading[1]!.trim(), lines: [] };
      out.push(current);
      continue;
    }
    current?.lines.push(line);
  }
  return out;
}

export function parseMemory(files: MemoryTexts): ParsedMemory {
  const lines = new Map<string, MemoryLine>();
  const seen = new Map<string, number>();
  const idOf = (scope: string, raw: string): string => {
    const id = hashId(scope, raw);
    const count = (seen.get(id) ?? 0) + 1;
    seen.set(id, count);
    return count > 1 ? `${id}-${count}` : id;
  };
  const make = (key: MemorySectionKey, title: string, file: string, texts: string[]): MemorySection => {
    const scope = key === "other" ? `other:${title.toLowerCase()}` : key;
    const items = texts.map((raw) => {
      const shown = key === "decisions" ? dated(raw) : { text: raw };
      const id = idOf(scope, raw);
      lines.set(id, { id, raw, text: shown.text, section: title, file });
      return { id, text: shown.text, ...(shown.date ? { date: shown.date } : {}) };
    });
    return { key, title, file, items };
  };
  const rules: string[] = [];
  const others: MemorySection[] = [];
  for (const section of splitSections(files.memory)) {
    const texts = blocks(section.lines);
    if (section.heading.toLowerCase() === RULES) rules.push(...texts);
    else others.push(make("other", section.heading, MEMORY_FILE, texts));
  }
  const tasks: MemorySection = {
    key: "tasks",
    title: "Open tasks",
    file: "tasks",
    items: files.tasks.map((task) => {
      const raw = task.state || task.title;
      const id = idOf(`tasks:${task.slug}`, raw);
      lines.set(id, { id, raw, text: raw, section: "State", file: task.file });
      return { id, text: raw, task: task.slug, title: task.title, ...(task.state ? { state: task.state } : {}) };
    }),
  };
  const archive = blocks(files.decisions.replace(/\r\n?/g, "\n").split("\n"), true)
    .slice(-DECISIONS_SHOWN)
    .reverse();
  const sections = [make("rules", "Standing rules", MEMORY_FILE, rules), tasks, ...others, make("now", "Recent", RECENT_FILE, blocks(files.recent.split("\n"))), make("decisions", "Recently replaced", ARCHIVE_FILE, archive)];
  return { sections, lines };
}

export type MemoryFix = { action: "forget" | "correct"; line: MemoryLine; text: string | null };

export function correctedLine(line: MemoryLine, text: string): string {
  if (line.raw === line.text || !line.raw.endsWith(line.text) || DATE.test(text)) return text;
  return `${line.raw.slice(0, line.raw.length - line.text.length)}${text}`;
}

export function fixMessage(fix: MemoryFix, header: string): string {
  const where = `${fix.line.file}, «${fix.line.section}»`;
  const caveat = "Only if this would break something he must know about, say so in one sentence instead.";
  if (fix.action === "forget") {
    return [
      header,
      `He looked at what you remember (Crew's "What I remember") and asks you to forget this line of ${where}:`,
      `«${fix.line.raw}»`,
      "Take it out of your memory files with crew forget, and out of anything that repeats it, and stop following it from now on. Then reply (silent).",
      caveat,
    ].join("\n");
  }
  return [
    header,
    `He looked at what you remember (Crew's "What I remember") and corrected this line of ${where}:`,
    `«${fix.line.raw}»`,
    "It should say:",
    `«${correctedLine(fix.line, fix.text ?? "")}»`,
    "Change it in your memory files, and in anything that repeats it, and act on the corrected version from now on. Then reply (silent).",
    caveat,
  ].join("\n");
}

export type MemoryDeps = {
  store: Store;
  clock: () => Date;
  dir(agentId: string): string;
  has(agentId: string): boolean;
  log?(kind: string, agentId: string, detail: unknown): void;
};

function fileStamp(path: string): { sig: string; mtime: number | null } {
  try {
    const stat = statSync(path);
    return { sig: `${stat.mtimeMs}:${stat.size}`, mtime: stat.mtimeMs };
  } catch {
    return { sig: "-", mtime: null };
  }
}

export class Memory {
  private readonly deps: MemoryDeps;

  constructor(deps: MemoryDeps) {
    this.deps = deps;
  }

  private stamps(agentId: string): { sig: string; mtime: number | null }[] {
    const dir = this.deps.dir(agentId);
    return [MEMORY_FILE, RECENT_FILE, ARCHIVE_FILE, ...openSlugs(dir).map((slug) => `tasks/${slug}.md`)].map((file) => {
      const stamp = fileStamp(join(dir, file));
      return { ...stamp, sig: `${file}:${stamp.sig}` };
    });
  }

  signature(agentId: string): string {
    const fixes = this.deps.store
      .openMemoryFixes(agentId)
      .map((fix) => fix.id)
      .join(",");
    return [...this.stamps(agentId).map((stamp) => stamp.sig), fixes].join("|");
  }

  parsed(agentId: string): ParsedMemory {
    const dir = this.deps.dir(agentId);
    return parseMemory({ memory: readMemory(dir, MEMORY_FILE), recent: readMemory(dir, RECENT_FILE), decisions: readMemory(dir, ARCHIVE_FILE), tasks: openTasks(dir) });
  }

  view(agentId: string): MemoryView | null {
    if (!this.deps.has(agentId)) return null;
    const parsed = this.parsed(agentId);
    const pending = this.settle(agentId, parsed);
    const sections = parsed.sections.map((section) => ({
      ...section,
      items: section.items.map((item) => {
        const fix = pending.get(item.id);
        return fix ? { ...item, pending: { action: fix.action, text: fix.newText, at: fix.createdAt } } : item;
      }),
    }));
    const times = this.stamps(agentId).map((stamp) => stamp.mtime).filter((value): value is number => value !== null);
    const updatedAt = times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
    return { agentId, sections, updatedAt };
  }

  private settle(agentId: string, parsed: ParsedMemory): Map<string, MemoryFixRow> {
    const now = this.deps.clock().getTime();
    const pending = new Map<string, MemoryFixRow>();
    for (const fix of this.deps.store.openMemoryFixes(agentId)) {
      if (!parsed.lines.has(fix.itemId)) {
        this.deps.store.closeMemoryFix(fix.id);
        this.deps.log?.("memory-fix-done", agentId, { fixId: fix.id, itemId: fix.itemId, action: fix.action });
        continue;
      }
      if (now - Date.parse(fix.createdAt) > FIX_TTL_MS) {
        this.deps.store.closeMemoryFix(fix.id);
        this.deps.log?.("memory-fix-expired", agentId, { fixId: fix.id, itemId: fix.itemId, action: fix.action });
        continue;
      }
      pending.set(fix.itemId, fix);
    }
    return pending;
  }

  line(agentId: string, itemId: string): MemoryLine | null {
    return this.parsed(agentId).lines.get(itemId) ?? null;
  }
}
