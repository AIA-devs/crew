import { CREW_MESSAGES } from "./protocol.ts";

export const MEMORY_HEAD = "## memory.md, as it is now";
const OLD_MEMORY_HEAD = "## index.md, as it is now";
export const FULL_RULES_SHARE = 0.6;
const SAME_LINE_SHARE = 0.4;

type Line = { text: string; heading: string };
type Hunk = { heading: string; gone: Line[]; added: Line[] };

export type RulesChange = { text: string; full: boolean };

function linesOf(rules: string): Line[] {
  const out: Line[] = [];
  let heading = "";
  for (const raw of rules.split("\n")) {
    const text = raw.trimEnd();
    if (!text.trim()) continue;
    if (/^#{1,3} /.test(text)) heading = text;
    out.push({ text, heading });
  }
  return out;
}

function hunksOf(before: Line[], after: Line[]): Hunk[] {
  const width = after.length + 1;
  const common = new Uint16Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      common[i * width + j] = before[i]!.text === after[j]!.text ? common[(i + 1) * width + j + 1]! + 1 : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }
  const hunks: Hunk[] = [];
  let open: Hunk | null = null;
  const at = (line: Line): Hunk => {
    if (!open || open.heading !== line.heading) {
      open = { heading: line.heading, gone: [], added: [] };
      hunks.push(open);
    }
    return open;
  };
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i]!.text === after[j]!.text) {
      open = null;
      i += 1;
      j += 1;
    } else if (j >= after.length || (i < before.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) {
      at(before[i]!).gone.push(before[i]!);
      i += 1;
    } else {
      at(after[j]!).added.push(after[j]!);
      j += 1;
    }
  }
  return hunks;
}

function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

function alike(a: string, b: string): number {
  const left = words(a);
  const right = words(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / Math.max(left.size, right.size);
}

function sentences(text: string): string[] {
  return text
    .replace(/^\s*(?:[-*]|\d+\.)\s+/, "")
    .split(/(?<=[.!?;:»)])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function dropped(before: string, after: string): string {
  const kept = new Set(sentences(after));
  return sentences(before)
    .filter((part) => !kept.has(part))
    .join(" ");
}

function hunkLines(hunk: Hunk): string[] {
  const gone = [...hunk.gone];
  const replaced: string[] = [];
  const fresh: string[] = [];
  for (const line of hunk.added) {
    let best = -1;
    let score = SAME_LINE_SHARE;
    for (const [index, old] of gone.entries()) {
      const value = alike(old.text, line.text);
      if (value >= score) {
        best = index;
        score = value;
      }
    }
    if (best < 0) {
      if (line.text !== line.heading || hunk.added.length === 1) fresh.push(line.text);
      continue;
    }
    const [old] = gone.splice(best, 1);
    const out = dropped(old!.text, line.text);
    replaced.push([...(out ? [`No longer valid: «${out}»`] : []), `The whole rule now: ${line.text.trim()}`].join("\n"));
  }
  return [
    ...(gone.length > 0 ? ["Removed, no longer valid:", ...gone.map((line) => line.text)] : []),
    ...(replaced.length > 0 ? ["Changed:", ...replaced] : []),
    ...(fresh.length > 0 ? ["New:", ...fresh] : []),
  ];
}

export function rulesChange(before: string | null, after: string): RulesChange | null {
  const now = after.trim();
  const full = { text: [CREW_MESSAGES.rulesHead, CREW_MESSAGES.rulesFull, "", now].join("\n"), full: true };
  if (before === null) return full;
  const hunks = hunksOf(linesOf(before), linesOf(now));
  if (hunks.length === 0) return null;
  const parts: string[] = [];
  let heading: string | null = null;
  for (const hunk of hunks) {
    if (hunk.heading !== heading) {
      heading = hunk.heading;
      parts.push("", heading || "(before the first heading)");
    }
    parts.push(...hunkLines(hunk));
  }
  const text = [CREW_MESSAGES.rulesHead, CREW_MESSAGES.rulesDiff, ...parts].join("\n");
  return text.length > now.length * FULL_RULES_SHARE ? full : { text, full: false };
}

export function rulesInBootstrap(message: string): string | null {
  const ends = [MEMORY_HEAD, OLD_MEMORY_HEAD].map((head) => message.indexOf(`\n${head}\n`)).filter((at) => at >= 0);
  if (ends.length === 0) return null;
  const end = Math.min(...ends);
  const head = message.slice(0, end);
  const start = head.startsWith("# ") ? 0 : head.indexOf("\n# ") + 1;
  if (start === 0 && !head.startsWith("# ")) return null;
  return head.slice(start).trim() || null;
}
