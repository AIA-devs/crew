export type DocItem = { section: string; text: string; raw: string[] };
type Entry = { kind: "heading" | "blank" | "item"; section: string; lines: string[]; text: string };

const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const COMMENT = /^\s{0,3}<!--/;
const MARKER = /^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+(.*)$/;
export const EMPTY_LINE = /^(?:\((?:none|empty)\)|-|none|empty)\.?$/i;

function joined(lines: string[]): string {
  return lines
    .map((line, index) => (index === 0 ? (MARKER.exec(line)?.[1] ?? line) : line).trim())
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function lineKey(text: string): string {
  return (MARKER.exec(text)?.[1] ?? text).replace(/\s+/g, " ").trim();
}

export function sameSection(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export class MemoryDoc {
  private entries: Entry[] = [];

  constructor(markdown: string) {
    let section = "";
    let open: Entry | null = null;
    for (const raw of markdown.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n")) {
      const line = raw.trimEnd();
      const heading = HEADING.exec(line);
      if (heading || COMMENT.test(line)) {
        if (heading && heading[1]!.length === 2) section = heading[2]!;
        this.entries.push({ kind: "heading", section, lines: [line], text: "" });
        open = null;
        continue;
      }
      if (!line.trim()) {
        this.entries.push({ kind: "blank", section, lines: [line], text: "" });
        open = null;
        continue;
      }
      if (open && /^\s/.test(line) && !MARKER.test(line)) {
        open.lines.push(line);
        open.text = joined(open.lines);
        continue;
      }
      open = { kind: "item", section, lines: [line], text: joined([line]) };
      this.entries.push(open);
    }
    if (markdown.trim() === "") this.entries = [];
  }

  items(section?: string): DocItem[] {
    return this.entries
      .filter((entry) => entry.kind === "item" && !EMPTY_LINE.test(entry.text) && (section === undefined || sameSection(entry.section, section)))
      .map((entry) => ({ section: entry.section, text: entry.text, raw: [...entry.lines] }));
  }

  sections(): string[] {
    return [...new Set(this.entries.map((entry) => entry.section).filter(Boolean))];
  }

  has(text: string): boolean {
    return this.find(text) !== null;
  }

  private find(text: string, section?: string): Entry | null {
    const key = lineKey(text);
    return this.entries.find((entry) => entry.kind === "item" && entry.text === key && (section === undefined || sameSection(entry.section, section))) ?? null;
  }

  replace(old: string, line: string, section?: string): boolean {
    const entry = this.find(old, section);
    if (!entry) return false;
    const bullet = MARKER.test(entry.lines[0]!);
    entry.lines = [bullet ? `- ${lineKey(line)}` : lineKey(line)];
    entry.text = lineKey(line);
    return true;
  }

  remove(old: string, section?: string): boolean {
    const entry = this.find(old, section);
    if (!entry) return false;
    this.entries.splice(this.entries.indexOf(entry), 1);
    return true;
  }

  add(section: string, line: string, at: "top" | "end" = "end"): void {
    const entry: Entry = { kind: "item", section, lines: [`- ${lineKey(line)}`], text: lineKey(line) };
    const head = this.entries.findIndex((other) => other.kind === "heading" && HEADING.exec(other.lines[0]!)?.[1]!.length === 2 && sameSection(other.section, section));
    if (head < 0) {
      if (section) {
        if (this.entries.length > 0 && this.entries.at(-1)!.kind !== "blank") this.entries.push({ kind: "blank", section: "", lines: [""], text: "" });
        this.entries.push({ kind: "heading", section, lines: [`## ${section}`], text: "" });
      }
      this.entries.push(entry);
      return;
    }
    let end = head + 1;
    while (end < this.entries.length && !(this.entries[end]!.kind === "heading" && !sameSection(this.entries[end]!.section, section))) end += 1;
    const inside = this.entries.slice(head + 1, end);
    for (const placeholder of inside.filter((other) => other.kind === "item" && EMPTY_LINE.test(other.text))) this.entries.splice(this.entries.indexOf(placeholder), 1);
    if (at === "top") {
      this.entries.splice(head + 1, 0, entry);
      return;
    }
    let last = head;
    for (let i = head + 1; i < this.entries.length && sameSection(this.entries[i]!.section, section); i += 1) if (this.entries[i]!.kind === "item") last = i;
    this.entries.splice(last + 1, 0, entry);
  }

  toString(): string {
    const text = this.entries.flatMap((entry) => entry.lines).join("\n");
    return text.trim() === "" ? "" : `${text.replace(/\n+$/, "")}\n`;
  }
}
