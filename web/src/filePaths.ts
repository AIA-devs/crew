export type FilePathMatch = { index: number; match: string; path: string; line: number | null };
export type FileTarget = { path: string; line: number | null };

const SEG = "[\\p{L}\\p{N}._\\-+@%=]";
const CODE_SEG = "[^/:\\r\\n\\u2028\\u2029`*?$|<>{}\\[\\]\"'\\\\]";
const LINE = "(?::(\\d+)(?::\\d+|-\\d+)?)?";
export const URL_SOURCE = "https?:\\/\\/[^\\s<>]*[^\\s<>.,;:!?\"'»)\\]]";

export const TEXT_PATH_SOURCE = `(?<![\\p{L}\\p{N}_/.~:@\\-\\\\])(~?(?:\\/${SEG}+)+\\/?)(?<!\\.)${LINE}`;

const FIND = new RegExp(`(${URL_SOURCE})|${TEXT_PATH_SOURCE}`, "gu");
const CODE_PATH = new RegExp(`^(~?(?:\\/${CODE_SEG}+)+\\/?)${LINE}$`, "u");
const EXTENSION = /^.+\.[\p{L}\p{N}]{1,10}$/u;
const LINE_SUFFIX = /:(\d+)(?::\d+|-\d+)?$/;
const FRAGMENT_LINE = /^L(\d+)(?:-L?\d+)?$/;
const SCHEME = /^[a-z][a-z\d+.-]*:/i;

function lineOf(raw: string | undefined): number | null {
  return raw === undefined ? null : Number.parseInt(raw, 10);
}

function enoughSegments(path: string): boolean {
  const home = path.startsWith("~");
  const parts = path.slice(home ? 1 : 0).split("/").filter(Boolean);
  if (home) return parts.length >= 1;
  if (parts.length >= 3) return true;
  return parts.length === 2 && EXTENSION.test(parts[1]);
}

export function textPathAt(whole: string, rawPath: string, rawLine: string | undefined): { match: string; path: string; line: number | null } | null {
  const path = rawLine === undefined ? rawPath.replace(/\.+$/, "") : rawPath;
  if (!enoughSegments(path)) return null;
  return { match: rawLine === undefined ? path : whole, path, line: lineOf(rawLine) };
}

export function findFilePaths(text: string): FilePathMatch[] {
  const out: FilePathMatch[] = [];
  for (const m of text.matchAll(FIND)) {
    if (m[1] !== undefined) continue;
    const hit = textPathAt(m[0], m[2], m[3]);
    if (hit) out.push({ index: m.index ?? 0, ...hit });
  }
  return out;
}

export function codeFilePath(content: string): FileTarget | null {
  const m = CODE_PATH.exec(content.trim());
  if (!m || !enoughSegments(m[1])) return null;
  return { path: m[1], line: lineOf(m[2]) };
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function resolvePath(base: string, rel: string): string {
  const home = base === "~" || base.startsWith("~/");
  const parts: string[] = [];
  for (const p of `${base.slice(home ? 1 : 0)}/${rel}`.split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  return `${home ? "~" : ""}/${parts.join("/")}`;
}

export function targetFilePath(target: string, base: string | null): FileTarget | null {
  let t = target.trim();
  let line: number | null = null;
  if (/^file:\/\//i.test(t)) {
    t = t.slice(7);
    if (!t.startsWith("/")) return null;
  }
  const hashAt = t.indexOf("#");
  if (hashAt >= 0) {
    const m = FRAGMENT_LINE.exec(t.slice(hashAt + 1));
    if (m) line = lineOf(m[1]);
    t = t.slice(0, hashAt);
  }
  const queryAt = t.indexOf("?");
  if (queryAt >= 0) t = t.slice(0, queryAt);
  const suffix = LINE_SUFFIX.exec(t);
  if (suffix && suffix.index > 0) {
    line ??= lineOf(suffix[1]);
    t = t.slice(0, suffix.index);
  }
  if (!t) return null;
  const decoded = decode(t);
  if (t.startsWith("/") || t.startsWith("~/")) return { path: decoded, line };
  if (t.startsWith("~") || SCHEME.test(t) || !base) return null;
  return { path: resolvePath(base, decoded), line };
}

export function parentFolder(path: string): string {
  const at = path.replace(/\/+$/, "").lastIndexOf("/");
  return at <= 0 ? "/" : path.slice(0, at);
}

export function rawFileUrl(path: string, download = false): string {
  return `/api/fs/raw?path=${encodeURIComponent(path)}${download ? "&download=1" : ""}`;
}

export function fileViewUrl(path: string): string {
  return `/api/fs?path=${encodeURIComponent(path)}`;
}
