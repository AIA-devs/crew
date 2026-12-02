import { memo, type MouseEvent, type ReactNode } from "react";
import { codeFilePath, rawFileUrl, targetFilePath, TEXT_PATH_SOURCE, textPathAt, URL_SOURCE } from "./filePaths.ts";
import { isPlainClick, openServerFile } from "./fileView.ts";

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
    TEXT_PATH_SOURCE,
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

type Ctx = { base: string | null; files: boolean; doc: boolean };

const CHAT: Ctx = { base: null, files: true, doc: false };

function FileLink({ path, line, code, children }: { path: string; line: number | null; code?: boolean; children: ReactNode }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainClick(e)) return;
    e.preventDefault();
    openServerFile(path, line);
  };
  return (
    <a className={code ? "file-link is-code" : "file-link"} href={rawFileUrl(path)} target="_blank" rel="noopener noreferrer" onClick={onClick}>
      {children}
    </a>
  );
}

export function inline(text: string, key = "i", ctx: Ctx = CHAT): ReactNode[] {
  const out: ReactNode[] = [];
  const label: Ctx = ctx.files ? { ...ctx, files: false } : ctx;
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(...withBreaks(text.slice(last, idx), `${key}t${n}`));
    const k = `${key}.${n++}`;
    let end = idx + m[0].length;
    if (m[1] !== undefined) {
      const content = m[2].replace(/^ (.+) $/, "$1");
      const target = ctx.files ? codeFilePath(m[2]) : null;
      out.push(
        target ? (
          <FileLink key={k} path={target.path} line={target.line} code>
            <code>{content}</code>
          </FileLink>
        ) : (
          <code key={k}>{content}</code>
        )
      );
    } else if (m[3] !== undefined) {
      const url = m[4];
      const target = ctx.files && !SAFE_URL.test(url) ? targetFilePath(url, ctx.base) : null;
      if (SAFE_URL.test(url)) {
        out.push(
          <a key={k} href={url} target="_blank" rel="noopener noreferrer">
            {inline(m[3], k, label)}
          </a>
        );
      } else if (target) {
        out.push(
          <FileLink key={k} path={target.path} line={target.line}>
            {inline(m[3], k, label)}
          </FileLink>
        );
      } else {
        out.push(...inline(m[3], k, ctx));
      }
    } else if (m[5] !== undefined) {
      out.push(
        <a key={k} href={m[5]} target="_blank" rel="noopener noreferrer">
          {m[5]}
        </a>
      );
    } else if (m[6] !== undefined) {
      const hit = ctx.files ? textPathAt(m[0], m[6], m[7]) : null;
      if (hit) {
        out.push(
          <FileLink key={k} path={hit.path} line={hit.line}>
            {hit.match}
          </FileLink>
        );
        end = idx + hit.match.length;
      } else {
        out.push(m[0]);
      }
    } else if (m[8] !== undefined || m[9] !== undefined) {
      out.push(<strong key={k}>{inline(m[8] ?? m[9], k, ctx)}</strong>);
    } else if (m[10] !== undefined) {
      out.push(<s key={k}>{inline(m[10], k, ctx)}</s>);
    } else {
      out.push(<em key={k}>{inline(m[11] ?? m[12], k, ctx)}</em>);
    }
    last = end;
  }
  if (last < text.length) out.push(...withBreaks(text.slice(last), `${key}t${n}`));
  return out;
}

const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

function renderBlock(b: Block, key: string, ctx: Ctx): ReactNode {
  switch (b.type) {
    case "p":
      return <p key={key}>{inline(b.text, key, ctx)}</p>;
    case "h": {
      const Tag = ctx.doc ? HEADINGS[Math.min(b.level, 6) - 1] : "p";
      return (
        <Tag key={key} className={`md-h md-h${Math.min(b.level, 3)}`}>
          {inline(b.text, key, ctx)}
        </Tag>
      );
    }
    case "code":
      return (
        <pre key={key} className="md-pre">
          <code>{b.text}</code>
        </pre>
      );
    case "quote":
      return <blockquote key={key}>{inline(b.text, key, ctx)}</blockquote>;
    case "hr":
      return <hr key={key} />;
    case "table":
      return (
        <div key={key} className="md-table">
          <table>
            <thead>
              <tr>
                {b.head.map((c, i) => (
                  <th key={i}>{inline(c, `${key}h${i}`, ctx)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, ri) => (
                <tr key={ri}>
                  {b.head.map((_, ci) => (
                    <td key={ci}>{inline(r[ci] ?? "", `${key}r${ri}c${ci}`, ctx)}</td>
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
          {inline(it.text, `${key}l${i}`, ctx)}
          {it.children.map((c, ci) => renderBlock(c, `${key}l${i}c${ci}`, ctx))}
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

const AUTOLINK = new RegExp(`(${URL_SOURCE})|${TEXT_PATH_SOURCE}`, "gu");

export function linkify(text: string, key = "a"): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(AUTOLINK)) {
    const idx = m.index ?? 0;
    const hit = m[1] === undefined ? textPathAt(m[0], m[2], m[3]) : null;
    if (m[1] === undefined && !hit) continue;
    if (idx > last) out.push(...withBreaks(text.slice(last, idx), `${key}t${n}`));
    const k = `${key}.${n++}`;
    if (hit) {
      out.push(
        <FileLink key={k} path={hit.path} line={hit.line}>
          {hit.match}
        </FileLink>
      );
      last = idx + hit.match.length;
      continue;
    }
    out.push(
      <a key={k} href={m[0]} target="_blank" rel="noopener noreferrer">
        {m[0]}
      </a>
    );
    last = idx + m[0].length;
  }
  if (last < text.length) out.push(...withBreaks(text.slice(last), `${key}t${n}`));
  return out;
}

export const Markdown = memo(function Markdown({ text, className, base }: { text: string; className?: string; base?: string }) {
  const blocks = parseBlocks(text ?? "");
  const ctx: Ctx = base === undefined ? CHAT : { base, files: true, doc: true };
  return <div className={className ? `md ${className}` : "md"}>{blocks.map((b, i) => renderBlock(b, `b${i}`, ctx))}</div>;
});
