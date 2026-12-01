import { memo, type ReactNode } from "react";

type ListItem = { text: string; children: Block[] };
type Block =
  | { type: "p"; text: string }
  | { type: "h"; level: number; text: string }
  | { type: "code"; lang: string; text: string }
  | { type: "quote"; text: string }
  | { type: "hr" }
  | { type: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { type: "table"; head: string[]; rows: string[][] };

type FlatItem = { indent: number; ordered: boolean; num: number; text: string };

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST = /^(\s*)([-*+•]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const SAFE_URL = /^(https?:\/\/|mailto:)/i;

const INLINE = new RegExp(
  [
    "(`+)([^`]|[^`][\\s\\S]*?[^`])\\1(?!`)",
    "\\[([^\\]\\n]+)\\]\\(\\s*<?([^)\\s>]+)>?\\s*\\)",
    "(https?:\\/\\/[^\\s<>]*[^\\s<>.,;:!?\"'»)\\]])",
    "\\*\\*(?=\\S)([\\s\\S]*?\\S)\\*\\*",
    "__(?=\\S)([\\s\\S]*?\\S)__",
    "~~(?=\\S)([\\s\\S]*?\\S)~~",
    "\\*(?=[^\\s*])([\\s\\S]*?[^\\s*])\\*",
    "(?<![\\p{L}\\p{N}_])_(?=[^\\s_])([\\s\\S]*?[^\\s_])_(?![\\p{L}\\p{N}_])"
  ].join("|"),
  "gu"
);

function isBlockStart(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || LIST.test(line) || QUOTE.test(line) || HR.test(line);
}

function isFenceClose(line: string, ch: string, len: number): boolean {
  const t = line.trim();
  return t.length >= len && t.split("").every((c) => c === ch);
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

function buildList(items: FlatItem[], start: number, base: number): { block: Block & { type: "list" }; next: number } {
  const first = items[start];
  const block: Block & { type: "list" } = { type: "list", ordered: first.ordered, start: first.num, items: [] };
  let i = start;
  while (i < items.length) {
    const it = items[i];
    if (it.indent < base) break;
    if (it.indent > base && block.items.length > 0) {
      const sub = buildList(items, i, it.indent);
      block.items[block.items.length - 1].children.push(sub.block);
      i = sub.next;
      continue;
    }
    block.items.push({ text: it.text, children: [] });
    i++;
  }
  return { block, next: i };
}

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const ch = fence[1][0];
      const len = fence[1].length;
      const body: string[] = [];
      i++;
      while (i < lines.length && !isFenceClose(lines[i], ch, len)) {
        body.push(lines[i]);
        i++;
      }
      i++;
      blocks.push({ type: "code", lang: fence[2], text: body.join("\n") });
      continue;
    }
    if (HR.test(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "h", level: heading[1].length, text: heading[2] });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && lines[i].trim()) {
        const q = QUOTE.exec(lines[i]);
        body.push(q ? q[1] : lines[i]);
        i++;
      }
      blocks.push({ type: "quote", text: body.join("\n") });
      continue;
    }
    if (LIST.test(line)) {
      const flat: FlatItem[] = [];
      while (i < lines.length) {
        const l = lines[i];
        const m = LIST.exec(l);
        if (m) {
          const ordered = /\d/.test(m[2]);
          flat.push({ indent: m[1].length, ordered, num: ordered ? parseInt(m[2], 10) : 1, text: m[3] });
          i++;
          continue;
        }
        if (!l.trim()) {
          let j = i + 1;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && LIST.test(lines[j])) {
            i = j;
            continue;
          }
          break;
        }
        if (/^\s{2,}\S/.test(l) || !isBlockStart(l)) {
          flat[flat.length - 1].text += "\n" + l.trim();
          i++;
          continue;
        }
        break;
      }
      const base = Math.min(...flat.map((f) => f.indent));
      let k = 0;
      while (k < flat.length) {
        const built = buildList(flat, k, Math.min(flat[k].indent, base));
        blocks.push(built.block);
        k = built.next > k ? built.next : k + 1;
      }
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const head = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", head, rows });
      continue;
    }
    const para: string[] = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      if (lines[i].includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) break;
      para.push(lines[i]);
      i++;
    }
    blocks.push({ type: "p", text: para.map((l) => l.trim()).join("\n") });
  }
  return blocks;
}

function withBreaks(text: string, key: string): ReactNode[] {
  const parts = text.split("\n");
  const out: ReactNode[] = [];
  parts.forEach((p, i) => {
    if (i > 0) out.push(<br key={`${key}b${i}`} />);
    if (p) out.push(p);
  });
  return out;
}

export function inline(text: string, key = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(...withBreaks(text.slice(last, idx), `${key}t${n}`));
    const k = `${key}.${n++}`;
    if (m[1] !== undefined) {
      out.push(<code key={k}>{m[2].replace(/^ (.+) $/, "$1")}</code>);
    } else if (m[3] !== undefined) {
      const url = m[4];
      if (SAFE_URL.test(url)) {
        out.push(
          <a key={k} href={url} target="_blank" rel="noopener noreferrer">
            {inline(m[3], k)}
          </a>
        );
      } else {
        out.push(...inline(m[3], k));
      }
    } else if (m[5] !== undefined) {
      out.push(
        <a key={k} href={m[5]} target="_blank" rel="noopener noreferrer">
          {m[5]}
        </a>
      );
    } else if (m[6] !== undefined || m[7] !== undefined) {
      out.push(<strong key={k}>{inline(m[6] ?? m[7], k)}</strong>);
    } else if (m[8] !== undefined) {
      out.push(<s key={k}>{inline(m[8], k)}</s>);
    } else {
      out.push(<em key={k}>{inline(m[9] ?? m[10], k)}</em>);
    }
    last = idx + m[0].length;
  }
  if (last < text.length) out.push(...withBreaks(text.slice(last), `${key}t${n}`));
  return out;
}

function renderBlock(b: Block, key: string): ReactNode {
  switch (b.type) {
    case "p":
      return <p key={key}>{inline(b.text, key)}</p>;
    case "h":
      return (
        <p key={key} className={`md-h md-h${Math.min(b.level, 3)}`}>
          {inline(b.text, key)}
        </p>
      );
    case "code":
      return (
        <pre key={key} className="md-pre">
          <code>{b.text}</code>
        </pre>
      );
    case "quote":
      return <blockquote key={key}>{inline(b.text, key)}</blockquote>;
    case "hr":
      return <hr key={key} />;
    case "table":
      return (
        <div key={key} className="md-table">
          <table>
            <thead>
              <tr>
                {b.head.map((c, i) => (
                  <th key={i}>{inline(c, `${key}h${i}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, ri) => (
                <tr key={ri}>
                  {b.head.map((_, ci) => (
                    <td key={ci}>{inline(r[ci] ?? "", `${key}r${ri}c${ci}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "list": {
      const items = b.items.map((it, i) => (
        <li key={i}>
          {inline(it.text, `${key}l${i}`)}
          {it.children.map((c, ci) => renderBlock(c, `${key}l${i}c${ci}`))}
        </li>
      ));
      return b.ordered ? (
        <ol key={key} start={b.start !== 1 ? b.start : undefined}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
  }
}

const AUTOLINK = /https?:\/\/[^\s<>]*[^\s<>.,;:!?"'»)\]]/g;

export function linkify(text: string, key = "a"): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(AUTOLINK)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(...withBreaks(text.slice(last, idx), `${key}t${n}`));
    out.push(
      <a key={`${key}.${n++}`} href={m[0]} target="_blank" rel="noopener noreferrer">
        {m[0]}
      </a>
    );
    last = idx + m[0].length;
  }
  if (last < text.length) out.push(...withBreaks(text.slice(last), `${key}t${n}`));
  return out;
}

export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = parseBlocks(text ?? "");
  return <div className={className ? `md ${className}` : "md"}>{blocks.map((b, i) => renderBlock(b, `b${i}`))}</div>;
});
