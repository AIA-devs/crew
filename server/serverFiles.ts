import { createHash, randomBytes } from "node:crypto";
import { constants, realpathSync, type Stats } from "node:fs";
import { type FileHandle, open, realpath, rename, stat, unlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { pipeline } from "node:stream";
import { sendJson } from "./api.ts";
import type { AgentConfig, Config } from "./config.ts";
import { sniffImage } from "./files.ts";
import { FILE_SANDBOX, originAllowed } from "./http.ts";
import { SERVER_FILE_ERRORS } from "./texts.ts";

export type FilePolicy = {
  home: string;
  homes: string[];
  roots: string[];
  openFolders: string[];
  closedFolders: string[];
  secretFiles: string[];
  rootsText: string;
};

export type FileRefusal = "invalid" | "off" | "outside" | "denied" | "missing" | "folder" | "unreadable";
export type SaveRefusal = FileRefusal | "readonly" | "changed" | "tooLarge" | "unwritable";
export type FileKind = "markdown" | "text" | "image" | "audio" | "pdf" | "file";

export const TEXT_MAX_BYTES = 1024 * 1024;
const PATH_MAX = 4096;
const TEXT_MIME = "text/plain; charset=utf-8";
const PDF_MIME = "application/pdf";
const SAVE_BODY_MAX = 8 * TEXT_MAX_BYTES;
const SYSTEM_FOLDERS = ["/proc", "/sys", "/dev"];
const DENIED_FOLDERS: ReadonlySet<string> = new Set(["keys", "secrets", "credentials"]);
const DENIED_NAMES = [
  /\.(key|pem|p8|p12|pfx|ppk|jks|keystore|kdbx|gpg|pgp|asc|ovpn|env|secrets?)$/i,
  /^(id_rsa|id_dsa|id_ecdsa|id_ed25519|authorized_keys|known_hosts|client_secret)/i,
  /^(credentials?|secrets?)(\.(json|ya?ml|toml|ini|txt|env))?$/i,
  /[._-]credentials?\.(json|ya?ml|toml|ini|txt|env)$/i,
  /^tokens?(\.(json|txt|ya?ml))?$/i,
  /[._-]tokens?$/i,
  /^service[-_]account.*\.json$/i,
  /^auth\.json$/i,
  /^[^.]*(credential|secret|token)[^.]*$/i,
];
const SAFE_DOTFILES = /^\.(gitignore|gitattributes|gitmodules|editorconfig|dockerignore|npmignore|prettierrc.*|eslintrc.*|nvmrc|node-version|tool-versions|env\.(example|sample|template))$/;
const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:\s|\\[rn])*(?:[A-Za-z0-9+/]|$)/;
const MARKDOWN: ReadonlySet<string> = new Set([".md", ".markdown", ".mdx"]);
const AUDIO_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".weba": "audio/webm",
  ".webm": "audio/webm",
};
const STATUS: Record<SaveRefusal, number> = { invalid: 400, off: 403, outside: 403, denied: 403, missing: 404, folder: 400, unreadable: 403, readonly: 400, changed: 409, tooLarge: 413, unwritable: 403 };

function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
}

function depth(path: string): number {
  return path.split("/").filter(Boolean).length;
}

function withReal(paths: string[]): string[] {
  const all = new Set<string>();
  for (const raw of paths) {
    const path = resolve(raw);
    all.add(path);
    try {
      all.add(realpathSync(path));
    } catch {}
  }
  return [...all];
}

function tilde(homes: string[], path: string): string {
  for (const home of homes) {
    if (path === home) return "~";
    if (home !== "/" && path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  }
  return path;
}

function listText(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? "");
}

export function filePolicy(opts: { home: string; roots: string[]; openFolders?: string[]; closedFolders?: string[]; secretFiles?: string[] }): FilePolicy {
  const home = resolve(opts.home);
  const homes = withReal([home]);
  const asked = [...new Set(opts.roots.map((root) => resolve(root)))];
  const shown = asked.filter((root) => !asked.some((other) => other !== root && within(root, other)));
  return {
    home,
    homes,
    roots: withReal(asked),
    openFolders: withReal(opts.openFolders ?? []),
    closedFolders: withReal(opts.closedFolders ?? []),
    secretFiles: withReal(opts.secretFiles ?? []),
    rootsText: listText(shown.map((root) => tilde(homes, root))),
  };
}

export function policyFromConfig(cfg: Config, agents: AgentConfig[]): FilePolicy | null {
  const projects = agents.map((agent) => agent.projectRoot);
  const roots = cfg.fileRoots ?? [homedir(), tmpdir(), cfg.home, ...projects];
  if (roots.length === 0) return null;
  return filePolicy({
    home: homedir(),
    roots,
    openFolders: [cfg.configDir, ...projects, join(cfg.t3Home, "worktrees"), join(cfg.t3Home, "userdata", "attachments")],
    closedFolders: [cfg.t3Home],
    secretFiles: [cfg.elevenLabsKeyFile, ...(cfg.apnsKeyFile ? [cfg.apnsKeyFile] : []), join(cfg.home, "cli-token")],
  });
}

export function expandPath(policy: FilePolicy, raw: string | null): string | null {
  if (!raw || raw.length > PATH_MAX || raw.includes("\0")) return null;
  if (raw === "~") return policy.home;
  if (raw.startsWith("~/")) return resolve(policy.home, raw.slice(2));
  if (raw.startsWith("/")) return resolve(raw);
  return null;
}

export function displayPath(policy: FilePolicy, path: string): string {
  return tilde(policy.homes, path);
}

function hiddenAllowed(part: string, last: boolean, name: string): boolean {
  if (part === ".github") return true;
  if ((part === ".claude" || part === ".codex") && /\.(md|markdown)$/i.test(name)) return true;
  return last && SAFE_DOTFILES.test(part);
}

export function checkPath(policy: FilePolicy, path: string): FileRefusal | null {
  if (!policy.roots.some((root) => within(path, root))) return "outside";
  if (SYSTEM_FOLDERS.some((folder) => within(path, folder))) return "denied";
  if (policy.secretFiles.includes(path)) return "denied";
  const open = policy.openFolders.filter((folder) => within(path, folder));
  if (policy.closedFolders.some((closed) => within(path, closed) && !open.some((folder) => within(folder, closed)))) return "denied";
  const parts = path.split("/").filter(Boolean);
  const name = parts.at(-1) ?? "";
  if (parts.some((part) => DENIED_FOLDERS.has(part.toLowerCase())) || DENIED_NAMES.some((pattern) => pattern.test(name))) return "denied";
  const from = open.length > 0 ? Math.min(...open.map(depth)) : 0;
  for (let index = from; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part.startsWith(".") && !hiddenAllowed(part, index === parts.length - 1, name)) return "denied";
  }
  return null;
}

function versionOf(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 32);
}

function decodeText(bytes: Buffer, truncated: boolean): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
  } catch {
    return null;
  }
}

function imageOf(bytes: Buffer): { mime: string; width?: number; height?: number } | null {
  const sized = sniffImage(bytes);
  if (sized) return sized;
  if (bytes.length >= 18 && bytes.toString("latin1", 0, 2) === "BM" && [12, 40, 52, 56, 64, 108, 124].includes(bytes.readUInt32LE(14))) return { mime: "image/bmp" };
  if (bytes.length >= 16 && bytes.toString("latin1", 4, 8) === "ftyp" && /avi[fs]/.test(bytes.toString("latin1", 8, Math.min(bytes.length, bytes.readUInt32BE(0), 64)))) return { mime: "image/avif" };
  return null;
}

type FileInfo = { kind: FileKind; mime: string; text?: string; truncated?: boolean; width?: number; height?: number; secret: boolean; version?: string };

function inspect(head: Buffer, name: string): FileInfo {
  const truncated = head.length > TEXT_MAX_BYTES;
  const bytes = truncated ? head.subarray(0, TEXT_MAX_BYTES) : head;
  const text = decodeText(bytes, truncated);
  const secret = text !== null && PRIVATE_KEY.test(text);
  const extension = extname(name).toLowerCase();
  const image = imageOf(bytes);
  if (image) return { kind: "image", ...image, secret };
  if (bytes.toString("latin1", 0, 5) === "%PDF-") return { kind: "pdf", mime: PDF_MIME, secret };
  const audio = AUDIO_TYPES[extension];
  if (audio) return { kind: "audio", mime: audio, secret };
  if (text === null) return { kind: "file", mime: "application/octet-stream", secret };
  const cut = truncated && text.includes("\n") ? text.slice(0, text.lastIndexOf("\n") + 1) : text;
  const version = truncated ? undefined : versionOf(bytes);
  return { kind: MARKDOWN.has(extension) ? "markdown" : "text", mime: TEXT_MIME, text: cut, truncated, secret, ...(version ? { version } : {}) };
}

async function readHead(handle: FileHandle, size: number): Promise<Buffer> {
  const buffer = Buffer.alloc(Math.min(size, TEXT_MAX_BYTES) + 1);
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

type Where = { path: string; display: string };
type Opened = { ok: true; path: string; display: string; name: string; real: string; handle: FileHandle; stats: Stats; info: FileInfo } | { ok: false; reason: FileRefusal; path?: string; display?: string };

function failure(error: unknown): FileRefusal {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable";
}

async function inspectOpen(handle: FileHandle, where: Where, real: string): Promise<Opened> {
  const stats = await handle.stat();
  if (!stats.isFile()) return { ok: false, reason: "unreadable", ...where };
  const name = basename(where.path);
  const info = inspect(await readHead(handle, stats.size), name);
  if (info.secret) return { ok: false, reason: "denied", ...where };
  return { ok: true, ...where, name, real, handle, stats, info };
}

async function openServerFile(policy: FilePolicy | null, raw: string | null): Promise<Opened> {
  if (!policy) return { ok: false, reason: "off" };
  const path = expandPath(policy, raw);
  if (!path) return { ok: false, reason: "invalid" };
  const where: Where = { path, display: displayPath(policy, path) };
  const refuse = (reason: FileRefusal): Opened => ({ ok: false, reason, ...where });
  const asked = checkPath(policy, path);
  if (asked) return refuse(asked);
  let real: string;
  let stats: Stats;
  try {
    real = await realpath(path);
    const target = checkPath(policy, real);
    if (target) return refuse(target);
    stats = await stat(real);
  } catch (error) {
    return refuse(failure(error));
  }
  if (stats.isDirectory()) return refuse("folder");
  if (!stats.isFile()) return refuse("unreadable");
  let handle: FileHandle;
  try {
    handle = await open(real, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch (error) {
    return refuse(failure(error));
  }
  let opened: Opened;
  try {
    opened = await inspectOpen(handle, where, real);
  } catch {
    opened = refuse("unreadable");
  }
  if (!opened.ok) await handle.close().catch(() => {});
  return opened;
}

export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec((header ?? "").trim());
  if (!match || (match[1] === "" && match[2] === "")) return null;
  if (match[1] === "") {
    const count = Number(match[2]);
    return count === 0 || size === 0 ? "unsatisfiable" : { start: Math.max(0, size - count), end: size - 1 };
  }
  const start = Number(match[1]);
  if (match[2] !== "" && Number(match[2]) < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, end: match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1) };
}

function contentName(name: string): string {
  return encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function refusalText(policy: FilePolicy | null, reason: SaveRefusal): string {
  return reason === "outside" ? SERVER_FILE_ERRORS.outside(policy?.rootsText ?? "") : SERVER_FILE_ERRORS[reason];
}

function editable(file: Extract<Opened, { ok: true }>): boolean {
  return file.info.kind === "markdown" && file.info.version !== undefined && MARKDOWN.has(extname(file.real).toLowerCase());
}

function described(file: Extract<Opened, { ok: true }>): Record<string, unknown> {
  const { info } = file;
  return {
    ok: true,
    path: file.path,
    display: file.display,
    name: file.name,
    size: file.stats.size,
    modifiedAt: file.stats.mtime.toISOString(),
    kind: info.kind,
    mime: info.mime,
    raw: `/api/fs/raw?path=${encodeURIComponent(file.path)}`,
    ...(info.text !== undefined ? { text: info.text, truncated: info.truncated } : {}),
    ...(info.width && info.height ? { width: info.width, height: info.height } : {}),
    ...(editable(file) ? { editable: true, version: info.version } : {}),
  };
}

function readSaveBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => {
      if (over) return;
      size += chunk.length;
      if (size > SAVE_BODY_MAX) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (over) return resolve("tooLarge");
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        resolve(null);
      }
    });
    req.on("error", reject);
  });
}

async function writeReplacing(real: string, text: string, mode: number): Promise<void> {
  const temp = join(dirname(real), `.${basename(real)}.crew-${randomBytes(6).toString("hex")}.tmp`);
  let handle: FileHandle | null = null;
  try {
    handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode & 0o7777);
    await handle.writeFile(text, "utf8");
    await handle.chmod(mode & 0o7777);
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temp, real);
  } catch (error) {
    await handle?.close().catch(() => {});
    await unlink(temp).catch(() => {});
    throw error;
  }
}

async function saveServerFile(policy: FilePolicy | null, req: IncomingMessage, res: ServerResponse, asked: string | null, log?: (kind: string, detail: unknown) => void): Promise<void> {
  const shown = asked?.slice(0, 500) ?? null;
  const refuse = (reason: SaveRefusal, where: { path?: string; display?: string } = {}, extra: Record<string, unknown> = {}) => {
    log?.("server-file-save-refused", { reason, path: where.path ?? shown });
    sendJson(res, STATUS[reason], { ok: false, reason, error: refusalText(policy, reason), ...(where.path ? { path: where.path, display: where.display } : {}), ...extra });
  };
  if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) {
    req.resume();
    return refuse("invalid");
  }
  const body = await readSaveBody(req);
  if (body === "tooLarge") return refuse("tooLarge");
  const fields = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const text = fields?.text;
  const version = fields?.version;
  if (typeof text !== "string" || typeof version !== "string") return refuse("invalid");
  const file = await openServerFile(policy, asked);
  if (!file.ok) return refuse(file.reason, file);
  const where = { path: file.path, display: file.display };
  const current = file.info.version;
  const mode = file.stats.mode;
  const real = file.real;
  const allowed = editable(file);
  await file.handle.close().catch(() => {});
  if (!allowed) return refuse("readonly", where);
  if (current !== version) return refuse("changed", where, { version: current });
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > TEXT_MAX_BYTES) return refuse("tooLarge", where);
  if (text.includes("\0")) return refuse("invalid", where);
  if (PRIVATE_KEY.test(text)) return refuse("denied", where);
  try {
    await writeReplacing(real, text, mode);
  } catch {
    return refuse("unwritable", where);
  }
  const saved = await openServerFile(policy, asked);
  if (!saved.ok) return refuse(saved.reason, saved);
  await saved.handle.close().catch(() => {});
  log?.("server-file-saved", { size: bytes });
  sendJson(res, 200, described(saved));
}

function serveRaw(file: Extract<Opened, { ok: true }>, req: IncomingMessage, res: ServerResponse, url: URL): void {
  const size = file.stats.size;
  const etag = `"${size.toString(36)}-${Math.floor(file.stats.mtimeMs).toString(36)}"`;
  const attachment = url.searchParams.get("download") === "1" || file.info.kind === "file";
  const range = parseRange(req.headers.range, size);
  const close = () => void file.handle.close().catch(() => {});
  if (range === "unsatisfiable") {
    close();
    res.writeHead(416, { "content-range": `bytes */${size}`, "accept-ranges": "bytes", "cache-control": "private, no-cache" });
    res.end();
    return;
  }
  const headers: Record<string, string | number> = {
    "content-type": file.info.mime,
    "content-disposition": `${attachment ? "attachment" : "inline"}; filename*=UTF-8''${contentName(file.name)}`,
    "accept-ranges": "bytes",
    etag,
    "cache-control": "private, no-cache",
    "x-content-type-options": "nosniff",
  };
  if (file.info.kind !== "pdf") headers["content-security-policy"] = FILE_SANDBOX;
  if (!range && (req.headers["if-none-match"] ?? "").split(",").some((tag) => tag.trim() === etag)) {
    close();
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  const length = end - start + 1;
  if (range) headers["content-range"] = `bytes ${start}-${end}/${size}`;
  res.writeHead(range ? 206 : 200, { ...headers, "content-length": length });
  if (req.method === "HEAD" || length === 0) {
    close();
    res.end();
    return;
  }
  pipeline(file.handle.createReadStream({ start, end }), res, () => {});
}

export async function handleServerFile(
  policy: FilePolicy | null,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  opts: { raw: boolean; allowedOrigins?: string[]; log?(kind: string, detail: unknown): void },
): Promise<void> {
  const saving = !opts.raw && req.method === "PUT";
  if (req.method !== "GET" && !saving && !(opts.raw && req.method === "HEAD")) return sendJson(res, 405, { ok: false, error: "method not allowed" });
  const asked = url.searchParams.get("path");
  const shown = asked?.slice(0, 500) ?? null;
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  if (req.headers["sec-fetch-site"] === "cross-site" || !originAllowed(origin, req.headers.host, opts.allowedOrigins)) {
    opts.log?.(saving ? "server-file-save-refused" : "server-file-refused", { reason: "forbidden", path: shown });
    if (saving) req.resume();
    return sendJson(res, 403, { ok: false, reason: "denied", error: "forbidden" });
  }
  if (saving) return saveServerFile(policy, req, res, asked, opts.log);
  const file = await openServerFile(policy, asked);
  if (!file.ok) {
    opts.log?.("server-file-refused", { reason: file.reason, path: file.path ?? shown });
    return sendJson(res, STATUS[file.reason], { ok: false, reason: file.reason, error: refusalText(policy, file.reason), ...(file.path ? { path: file.path, display: file.display } : {}) });
  }
  const { info } = file;
  if (!opts.raw || !/^bytes=(?!0-)/.test(String(req.headers.range ?? "").trim())) opts.log?.("server-file", { kind: info.kind, size: file.stats.size, raw: opts.raw });
  if (opts.raw) return serveRaw(file, req, res, url);
  await file.handle.close();
  sendJson(res, 200, described(file));
}
