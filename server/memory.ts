import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { MemoryFixRow, Store } from "./store.ts";

export type MemorySectionKey = "rules" | "tasks" | "now" | "other" | "decisions";
export type MemoryFileName = "index.md" | "decisions.md";
export type MemoryPending = { action: "forget" | "correct"; text: string | null; at: string };
export type MemoryItem = { id: string; text: string; task?: string; title?: string; state?: string; date?: string; pending?: MemoryPending };
export type MemorySection = { key: MemorySectionKey; title: string; file: MemoryFileName; items: MemoryItem[] };
export type MemoryView = { agentId: string; sections: MemorySection[]; updatedAt: string | null };
export type MemoryLine = { id: string; raw: string; text: string; section: string; file: MemoryFileName };
export type ParsedMemory = { sections: MemorySection[]; lines: Map<string, MemoryLine> };

export const DECISIONS_SHOWN = 10;
export const FIX_TTL_MS = 24 * 60 * 60 * 1000;
export const FIX_TEXT_MAX = 1000;

const KNOWN: Record<string, { key: MemorySectionKey; title: string }> = {
  "standing rules": { key: "rules", title: "Standing rules" },
  "open tasks": { key: "tasks", title: "Open tasks" },
  now: { key: "now", title: "Now" },
};
const SKIPPED = new Set(["where the rest is"]);
const MARKER = /^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+(.*)$/;
const EMPTY = /^(?:\((?:none|empty)\)|-|none|empty)\.?$/i;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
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

function taskParts(text: string): Pick<MemoryItem, "task" | "title" | "state"> {
  const parts = text.split(" · ");
  if (parts.length < 2 || !SLUG.test(parts[0]!.trim())) return {};
  const state = parts.slice(2).join(" · ").trim();
  return { task: parts[0]!.trim(), title: parts[1]!.trim(), ...(state ? { state } : {}) };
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

export function parseMemory(indexMd: string, decisionsMd: string): ParsedMemory {
  const lines = new Map<string, MemoryLine>();
  const make = (key: MemorySectionKey, title: string, file: MemoryFileName, texts: string[]): MemorySection => {
    const seen = new Map<string, number>();
    const scope = key === "other" ? `other:${title.toLowerCase()}` : key;
    const items = texts.map((raw) => {
      const shown = key === "decisions" ? dated(raw) : { text: raw };
      let id = hashId(scope, raw);
      const count = (seen.get(id) ?? 0) + 1;
      seen.set(id, count);
      if (count > 1) id = `${id}-${count}`;
      lines.set(id, { id, raw, text: shown.text, section: title, file });
      const item: MemoryItem = { id, text: shown.text };
      if (key === "tasks") Object.assign(item, taskParts(raw));
      if (shown.date) item.date = shown.date;
      return item;
    });
    return { key, title, file, items };
  };
  const found = new Map<MemorySectionKey, MemorySection>();
  const others: MemorySection[] = [];
  for (const section of splitSections(indexMd)) {
    const name = section.heading.toLowerCase();
    if (SKIPPED.has(name)) continue;
    const known = KNOWN[name];
    if (known) {
      if (found.has(known.key)) {
        const extra = make(known.key, known.title, "index.md", [...found.get(known.key)!.items.map((item) => lines.get(item.id)!.raw), ...blocks(section.lines)]);
        found.set(known.key, extra);
      } else found.set(known.key, make(known.key, known.title, "index.md", blocks(section.lines)));
      continue;
    }
    others.push(make("other", section.heading, "index.md", blocks(section.lines)));
  }
  const decisions = blocks(decisionsMd.replace(/\r\n?/g, "\n").split("\n"), true)
    .slice(-DECISIONS_SHOWN)
    .reverse();
  const sections = [
    found.get("rules") ?? make("rules", "Standing rules", "index.md", []),
    found.get("tasks") ?? make("tasks", "Open tasks", "index.md", []),
    ...others,
    found.get("now") ?? make("now", "Now", "index.md", []),
    make("decisions", "Recent decisions", "decisions.md", decisions),
  ];
  const live = new Set(sections.flatMap((section) => section.items.map((item) => item.id)));
  for (const id of [...lines.keys()]) if (!live.has(id)) lines.delete(id);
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
      "Take it out of your memory files, and out of anything that repeats it, and stop following it from now on. Then reply (silent).",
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

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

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

  private paths(agentId: string): { index: string; decisions: string } {
    const dir = this.deps.dir(agentId);
    return { index: join(dir, "index.md"), decisions: join(dir, "decisions.md") };
  }

  signature(agentId: string): string {
    const { index, decisions } = this.paths(agentId);
    const fixes = this.deps.store
      .openMemoryFixes(agentId)
      .map((fix) => fix.id)
      .join(",");
    return `${fileStamp(index).sig}|${fileStamp(decisions).sig}|${fixes}`;
  }

  parsed(agentId: string): ParsedMemory {
    const { index, decisions } = this.paths(agentId);
    return parseMemory(readText(index), readText(decisions));
  }

  view(agentId: string): MemoryView | null {
    if (!this.deps.has(agentId)) return null;
    const { index, decisions } = this.paths(agentId);
    const parsed = this.parsed(agentId);
    const pending = this.settle(agentId, parsed);
    const sections = parsed.sections.map((section) => ({
      ...section,
      items: section.items.map((item) => {
        const fix = pending.get(item.id);
        return fix ? { ...item, pending: { action: fix.action, text: fix.newText, at: fix.createdAt } } : item;
      }),
    }));
    const times = [fileStamp(index).mtime, fileStamp(decisions).mtime].filter((value): value is number => value !== null);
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
