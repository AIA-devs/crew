import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const TASKS_MAX = 3;
export const TASKS_CHARS = 12_000;
export const TASK_CHARS = 9000;
export const TASK_END_CHARS = 1500;
const STATE_SHARE = 0.5;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type TaskFile = { slug: string; file: string; text: string };

export function taskFile(memoryDir: string, slug: string): TaskFile | null {
  if (!SLUG.test(slug) || slug === "general") return null;
  for (const folder of ["tasks", "closed"]) {
    const file = `${folder}/${slug}.md`;
    const path = join(memoryDir, file);
    if (!existsSync(path)) continue;
    try {
      return { slug, file, text: readFileSync(path, "utf8").replace(/\r\n?/g, "\n").trim() };
    } catch {
      return null;
    }
  }
  return null;
}

function dateOf(line: string): number | null {
  const iso = /\b(?:\d{4}-)?(\d{2})-(\d{2})\b(?:[ T,]+(\d{1,2}):(\d{2}))?/.exec(line);
  const dotted = /\b(\d{1,2})\.(\d{2})\b(?:[ ,]+(\d{1,2}):(\d{2}))?/.exec(line);
  const found = iso && (!dotted || iso.index <= dotted.index) ? { month: Number(iso[1]), day: Number(iso[2]), rest: iso } : dotted ? { month: Number(dotted[2]), day: Number(dotted[1]), rest: dotted } : null;
  if (!found || found.month < 1 || found.month > 12 || found.day < 1 || found.day > 31) return null;
  return (found.month * 31 + found.day) * 1440 + Number(found.rest[3] ?? 0) * 60 + Number(found.rest[4] ?? 0);
}

const HALF_YEAR = 6 * 31 * 1440;

export function newestFirst(lines: string[]): boolean {
  const dates = lines.map(dateOf).filter((date): date is number => date !== null);
  if (dates.length < 2) return false;
  const step = dates.at(-1)! - dates[0]!;
  return step < 0 ? step > -HALF_YEAR : step > HALF_YEAR;
}

function keep(lines: string[], max: number): string[] {
  const kept: string[] = [];
  let left = max;
  for (const line of lines) {
    if (line.length + 1 > left) break;
    kept.push(line);
    left -= line.length + 1;
  }
  return kept.length > 0 || lines.length === 0 ? kept : [`${lines[0]!.slice(0, Math.max(0, max - 1))}…`];
}

function newest(text: string, max: number): string {
  if (text.length <= max) return text;
  const lines = text.split("\n").filter((line) => line.trim());
  const down = newestFirst(lines);
  const kept = keep(down ? lines : [...lines].reverse(), max);
  const note = `(${lines.length - kept.length} older lines are only in the file)`;
  return down ? [...kept, note].join("\n") : [note, ...kept.reverse()].join("\n");
}

function ending(text: string, max: number): string {
  if (text.length <= max) return text;
  const lines = text.split("\n").filter((line) => line.trim());
  return keep(lines.reverse(), max).reverse().join("\n");
}

type Part = { heading: string; body: string };

function partsOf(text: string): Part[] {
  return text.split(/^(?=## )/m).map((chunk) => {
    const newline = chunk.indexOf("\n");
    return chunk.startsWith("## ") ? { heading: (newline < 0 ? chunk : chunk.slice(0, newline)).slice(3).trim(), body: newline < 0 ? "" : chunk.slice(newline + 1).trim() } : { heading: "", body: chunk.trim() };
  });
}

function demote(text: string): string {
  return text.replace(/^#{1,6} /gm, "#### ");
}

export function taskExcerpt(file: TaskFile, max: number): string {
  const lines = file.text.split("\n").length;
  if (file.text.length <= max) return [`### ${file.file} (the whole file)`, demote(file.text)].join("\n");
  const parts = partsOf(file.text);
  const wanted = (name: RegExp) => parts.filter((part) => name.test(part.heading) && part.body);
  const state = wanted(/^state\b/i);
  const decisions = wanted(/^decisions?\b/i);
  const last = parts.at(-1)!;
  const inside = state.includes(last) || decisions.includes(last);
  const room = max - (inside ? 0 : TASK_END_CHARS);
  const size = (list: Part[]) => list.reduce((sum, part) => sum + part.body.length, 0);
  const stateRoom = Math.min(size(state), Math.max(Math.floor(room * STATE_SHARE), room - size(decisions)));
  const decisionsRoom = Math.min(size(decisions), room - stateRoom);
  const out: string[] = [];
  for (const [list, total] of [[state, stateRoom], [decisions, decisionsRoom]] as const) {
    let left = total;
    const shown: string[] = [];
    for (const part of [...list].reverse()) {
      if (left <= 0) break;
      shown.unshift(`#### ${part.heading}`, newest(part.body, left));
      left -= part.body.length;
    }
    out.push(...shown);
  }
  if (!inside) out.push("#### The end of the file", ending(last.body, max - stateRoom - decisionsRoom));
  return [`### ${file.file} (${lines} lines, cut: its State, its newest Decisions${inside ? "" : " and its last lines"}; read the file for the rest)`, ...out].join("\n");
}

export function taskSection(memoryDir: string, slugs: string[]): string[] {
  const files: TaskFile[] = [];
  for (const slug of new Set(slugs)) {
    const file = taskFile(memoryDir, slug);
    if (file && file.text) files.push(file);
    if (files.length === TASKS_MAX) break;
  }
  const share = Math.min(TASK_CHARS, Math.floor(TASKS_CHARS / Math.max(1, files.length)));
  return files.map((file) => taskExcerpt(file, share));
}
