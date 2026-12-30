import { createHash, randomBytes } from "node:crypto";
import { constants, type Dirent, realpathSync, type Stats, statSync } from "node:fs";
import { type FileHandle, lstat, open, readdir, realpath, rename, stat, unlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { pipeline } from "node:stream";
import { sendJson } from "./api.ts";
import type { AgentConfig, Config } from "./config.ts";
import { sniffImage } from "./files.ts";
import { FILE_SANDBOX, originAllowed } from "./http.ts";
import { SERVER_FILE_ERRORS, SERVER_FOLDER_ERRORS, WORKSPACE_NAMES } from "./texts.ts";

export type PlaceKind = "project" | "projects" | "worktrees" | "memory" | "temp" | "folder";
export type PlaceInput = { name: string; path: string; place: PlaceKind; agentId?: string };
export type FilePlace = PlaceInput & { display: string };

export type FilePolicy = {
  home: string;
  homes: string[];
  roots: string[];
  openFolders: string[];
  closedFolders: string[];
  secretFiles: string[];
  projectFolders: string[];
  agentHomes: string[];
  rootsText: string;
  places: FilePlace[];
  placeRoots: { path: string; name: string }[];
  workspaceText: string;
};

export type FileRefusal = "invalid" | "off" | "outside" | "denied" | "missing" | "folder" | "unreadable";
export type SaveRefusal = FileRefusal | "readonly" | "changed" | "tooLarge" | "unwritable";
export type FileKind = "markdown" | "text" | "image" | "audio" | "video" | "file";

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
const AGENT_FOLDERS: ReadonlySet<string> = new Set([".claude", ".codex"]);
const AGENT_STATE: ReadonlySet<string> = new Set(["projects", "sessions", "archived_sessions", "file-history", "shell-snapshots", "shell_snapshots", "session-env", "paste-cache", "ide", "debug", "telemetry"]);
const AGENT_DENIED_FOLDERS: ReadonlySet<string> = new Set(["key", "secret", "credential", "token", "tokens", "password", "passwords"]);
const AGENT_DENIED_NAMES = [
  /^(.+[._-])?(settings|mcp)([._-].*)?\.json$/i,
  /^claude\.json$/i,
  /^(.+[._-])?config\.toml$/i,
  /\.env\./i,
  /(^|[._-])(token|secrets?|credentials?|passwords?|passwd|(api|access|private)[._-]?keys?|(api|access|auth|bot|refresh|session)[._-]?tokens)\.(jsonl?|ya?ml|toml|ini|txt|conf|cfg|csv|log)$/i,
];
const BACKUP_SUFFIX = /(~|[._-](bak|backup|old|orig|save|copy)([._-].*)?)$/i;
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
const VIDEO_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/x-m4v",
  ".mov": "video/quicktime",
};
const FOLDER_MAX = 1000;
const NAMES = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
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

function outermost(paths: string[]): string[] {
  return paths.filter((path) => !paths.some((other) => other !== path && within(path, other)));
}

function placeFolder(policy: FilePolicy, path: string): boolean {
  try {
    return statSync(path).isDirectory() && !checkPath(policy, path, { folder: true }) && !checkPath(policy, realpathSync(path), { folder: true });
  } catch {
    return false;
  }
}

function withPlaces(policy: FilePolicy, inputs: PlaceInput[]): FilePolicy {
  const places: FilePlace[] = [];
  for (const input of inputs) {
    const path = resolve(input.path);
    if (places.some((place) => place.path === path) || !placeFolder(policy, path)) continue;
    places.push({ ...input, path, display: tilde(policy.homes, path) });
  }
  const placeRoots = places.flatMap((place) => withReal([place.path]).map((path) => ({ path, name: place.name })));
  const shown = outermost(places.map((place) => place.path));
  return { ...policy, places, placeRoots, workspaceText: listText(shown.map((path) => tilde(policy.homes, path))) };
}

export function filePolicy(opts: { home: string; roots: string[]; openFolders?: string[]; closedFolders?: string[]; secretFiles?: string[]; projectFolders?: string[]; agentHomes?: string[]; places?: PlaceInput[] }): FilePolicy {
  const home = resolve(opts.home);
  const homes = withReal([home]);
  const asked = [...new Set(opts.roots.map((root) => resolve(root)))];
  const policy: FilePolicy = {
    home,
    homes,
    roots: withReal(asked),
    openFolders: withReal(opts.openFolders ?? []),
    closedFolders: withReal(opts.closedFolders ?? []),
    secretFiles: withReal(opts.secretFiles ?? []),
    projectFolders: withReal(opts.projectFolders ?? []),
    agentHomes: withReal([...homes.flatMap((path) => [...AGENT_FOLDERS].map((folder) => join(path, folder))), ...(opts.agentHomes ?? [])]),
    rootsText: listText(outermost(asked).map((root) => tilde(homes, root))),
    places: [],
    placeRoots: [],
    workspaceText: "",
  };
  return withPlaces(policy, opts.places ?? []);
}

function workspacePlaces(cfg: Config, agents: AgentConfig[]): PlaceInput[] {
  const defaults: PlaceInput[] = [
    ...agents.map((agent): PlaceInput => ({ name: agent.name, path: agent.projectRoot, place: "project", agentId: agent.id })),
    { name: WORKSPACE_NAMES.projects, path: cfg.projectsDir, place: "projects" },
    { name: WORKSPACE_NAMES.worktrees, path: join(cfg.t3Home, "worktrees"), place: "worktrees" },
    { name: WORKSPACE_NAMES.memory, path: join(cfg.home, "agents"), place: "memory" },
    { name: WORKSPACE_NAMES.temp, path: tmpdir(), place: "temp" },
  ];
  if (!cfg.workspace) return defaults;
  return cfg.workspace.map((path) => defaults.find((place) => resolve(place.path) === path) ?? { name: basename(path) || path, path, place: "folder" });
}

export function policyFromConfig(cfg: Config, agents: AgentConfig[]): FilePolicy | null {
  const projects = agents.map((agent) => agent.projectRoot);
  const worktrees = join(cfg.t3Home, "worktrees");
  const roots = cfg.fileRoots ?? [homedir(), tmpdir(), cfg.home, ...projects];
  if (roots.length === 0) return null;
  return filePolicy({
    home: homedir(),
    roots,
    openFolders: [cfg.configDir, ...projects, worktrees, join(cfg.t3Home, "userdata", "attachments")],
    closedFolders: [cfg.t3Home],
    secretFiles: [cfg.elevenLabsKeyFile, cfg.speechifyKeyFile, cfg.peerKeyFile, ...(cfg.apnsKeyFile ? [cfg.apnsKeyFile] : []), join(cfg.home, "cli-token"), cfg.claudeCredentials],
    projectFolders: [...projects, cfg.projectsDir, worktrees],
    agentHomes: [cfg.claudeHome],
    places: workspacePlaces(cfg, agents),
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

export function homeDisplay(path: string): string {
  return tilde(withReal([homedir()]), path);
}

function agentFolderFile(policy: FilePolicy, parts: string[], index: number): boolean {
  const parent = `/${parts.slice(0, index).join("/")}`;
  if (!policy.projectFolders.some((folder) => within(parent, folder)) || policy.agentHomes.includes(join(parent, parts[index]!))) return false;
  const folders = parts.slice(index + 1, -1).map((part) => part.toLowerCase());
  if (folders.length === 0 || AGENT_STATE.has(folders[0]!) || folders.some((part) => AGENT_DENIED_FOLDERS.has(part))) return false;
  const name = parts.at(-1)!;
  const original = name.replace(BACKUP_SUFFIX, "");
  return ![...DENIED_NAMES, ...AGENT_DENIED_NAMES].some((pattern) => pattern.test(name) || pattern.test(original));
}

function hiddenAllowed(policy: FilePolicy, parts: string[], index: number, folder: boolean): boolean {
  const part = parts[index]!;
  if (part === ".github") return true;
  if (AGENT_FOLDERS.has(part) && (folder || /\.(md|markdown)$/i.test(parts.at(-1)!) || agentFolderFile(policy, parts, index))) return true;
  return index === parts.length - 1 && SAFE_DOTFILES.test(part);
}

export function checkPath(policy: FilePolicy, path: string, opts: { folder?: boolean } = {}): FileRefusal | null {
  const isFolder = opts.folder === true;
  if (!policy.roots.some((root) => within(path, root))) return "outside";
  if (SYSTEM_FOLDERS.some((folder) => within(path, folder))) return "denied";
  if (policy.secretFiles.includes(path)) return "denied";
  const open = policy.openFolders.filter((folder) => within(path, folder));
  if (policy.closedFolders.some((closed) => within(path, closed) && !open.some((folder) => within(folder, closed)))) return "denied";
  const parts = path.split("/").filter(Boolean);
  const name = parts.at(-1) ?? "";
  if (parts.some((part) => DENIED_FOLDERS.has(part.toLowerCase())) || (!isFolder && DENIED_NAMES.some((pattern) => pattern.test(name)))) return "denied";
  const from = open.length > 0 ? Math.min(...open.map(depth)) : 0;
  for (let index = from; index < parts.length; index += 1) {
    if (parts[index]!.startsWith(".") && !hiddenAllowed(policy, parts, index, isFolder)) return "denied";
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
  if (bytes.toString("latin1", 0, 5) === "%PDF-") return { kind: "file", mime: PDF_MIME, secret };
  const audio = AUDIO_TYPES[extension];
  if (audio) return { kind: "audio", mime: audio, secret };
  const video = VIDEO_TYPES[extension];
  if (video && text === null) return { kind: "video", mime: video, secret };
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
type Found = Where & { real: string };
type Opened = { ok: true; path: string; display: string; name: string; real: string; handle: FileHandle; stats: Stats; info: FileInfo } | { ok: false; reason: FileRefusal; path?: string; display?: string; folder?: Found };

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

async function openServerFile(policy: FilePolicy | null, raw: string | null, folders = false): Promise<Opened> {
  if (!policy) return { ok: false, reason: "off" };
  const path = expandPath(policy, raw);
  if (!path) return { ok: false, reason: "invalid" };
  const where: Where = { path, display: displayPath(policy, path) };
  const refuse = (reason: FileRefusal): Opened => ({ ok: false, reason, ...where });
  const asked = checkPath(policy, path);
  if (asked && (!folders || checkPath(policy, path, { folder: true }))) return refuse(asked);
  let real: string;
  let stats: Stats;
  try {
    real = await realpath(path);
    const early = folders ? await stat(real) : null;
    if (early?.isDirectory()) return { ok: false, reason: "folder", ...where, folder: { ...where, real } };
    if (asked) return refuse(asked);
    const target = checkPath(policy, real);
    if (target) return refuse(target);
    stats = early ?? (await stat(real));
  } catch (error) {
    return refuse(asked ?? failure(error));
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

function folderRefusalText(policy: FilePolicy | null, reason: FileRefusal): string {
  if (reason === "off" || reason === "unreadable") return SERVER_FOLDER_ERRORS[reason];
  if (reason === "outside") return SERVER_FOLDER_ERRORS.outside(policy?.workspaceText ?? "");
  return refusalText(policy, reason);
}

function inWorkspace(policy: FilePolicy, path: string): boolean {
  return policy.placeRoots.some((root) => within(path, root.path));
}

function folderAllowed(policy: FilePolicy, asked: string, real: string): boolean {
  return !checkPath(policy, asked, { folder: true }) && !checkPath(policy, real, { folder: true });
}

function fileAllowed(policy: FilePolicy, asked: string, real: string): boolean {
  return !checkPath(policy, asked) && !checkPath(policy, real);
}

type EntryKind = "folder" | "file";
type Seen = { name: string; kind: EntryKind; link: boolean; stats?: Stats };
type FolderEntry = { name: string; path: string; kind: EntryKind; link?: true; size?: number; modifiedAt: string };
type Crumb = { name: string; path: string };
type FolderAnswer = { ok: true; kind: "folder"; path: string; display: string; name: string; parent: string | null; crumbs: Crumb[]; entries: FolderEntry[]; total: number; hidden: number; truncated: boolean };

async function linkedEntry(policy: FilePolicy, asked: string, real: string, name: string): Promise<Seen | null> {
  try {
    const target = await realpath(real);
    const stats = await stat(target);
    if (stats.isDirectory()) return folderAllowed(policy, asked, target) && inWorkspace(policy, target) ? { name, kind: "folder", link: true, stats } : null;
    if (stats.isFile()) return fileAllowed(policy, asked, target) ? { name, kind: "file", link: true, stats } : null;
  } catch {}
  return null;
}

function seenEntry(policy: FilePolicy, folder: Found, dirent: Dirent): Seen | Promise<Seen | null> | null {
  const asked = join(folder.path, dirent.name);
  const real = join(folder.real, dirent.name);
  if (dirent.isDirectory()) return folderAllowed(policy, asked, real) ? { name: dirent.name, kind: "folder", link: false } : null;
  if (dirent.isFile()) return fileAllowed(policy, asked, real) ? { name: dirent.name, kind: "file", link: false } : null;
  if (dirent.isSymbolicLink()) return linkedEntry(policy, asked, real, dirent.name);
  return null;
}

function byKindAndName(a: Seen, b: Seen): number {
  if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
  return NAMES.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

async function folderEntry(folder: Found, seen: Seen): Promise<FolderEntry | null> {
  try {
    const stats = seen.stats ?? (await lstat(join(folder.real, seen.name)));
    return {
      name: seen.name,
      path: join(folder.path, seen.name),
      kind: seen.kind,
      ...(seen.link ? { link: true as const } : {}),
      ...(seen.kind === "file" ? { size: stats.size } : {}),
      modifiedAt: stats.mtime.toISOString(),
    };
  } catch {
    return null;
  }
}

function parentOf(policy: FilePolicy, path: string): string | null {
  const parent = dirname(path);
  return parent !== path && inWorkspace(policy, parent) && !checkPath(policy, parent, { folder: true }) ? parent : null;
}

function crumbsOf(policy: FilePolicy, path: string): Crumb[] {
  const outer = policy.placeRoots.filter((root) => within(path, root.path)).reduce<string | null>((best, root) => (best === null || depth(root.path) < depth(best) ? root.path : best), null);
  if (outer === null) return [];
  const crumbs: Crumb[] = [];
  for (let at = path; ; at = dirname(at)) {
    crumbs.unshift({ name: policy.placeRoots.find((root) => root.path === at)?.name ?? (basename(at) || at), path: at });
    if (at === outer || at === dirname(at)) break;
  }
  return crumbs;
}

function folderRefusal(policy: FilePolicy, folder: Found): FileRefusal | null {
  if (policy.places.length === 0) return "off";
  const denied = checkPath(policy, folder.path, { folder: true }) ?? checkPath(policy, folder.real, { folder: true });
  if (denied) return denied;
  return inWorkspace(policy, folder.path) && inWorkspace(policy, folder.real) ? null : "outside";
}

async function listFolder(policy: FilePolicy, folder: Found): Promise<FolderAnswer | { ok: false; reason: FileRefusal }> {
  const refusal = folderRefusal(policy, folder);
  if (refusal) return { ok: false, reason: refusal };
  let dirents: Dirent[];
  try {
    dirents = await readdir(folder.real, { withFileTypes: true });
  } catch (error) {
    return { ok: false, reason: failure(error) };
  }
  const seen = (await Promise.all(dirents.map((dirent) => seenEntry(policy, folder, dirent)))).filter((entry) => entry !== null).sort(byKindAndName);
  const entries = (await Promise.all(seen.slice(0, FOLDER_MAX).map((entry) => folderEntry(folder, entry)))).filter((entry) => entry !== null);
  return {
    ok: true,
    kind: "folder",
    path: folder.path,
    display: folder.display,
    name: basename(folder.path) || folder.path,
    parent: parentOf(policy, folder.path),
    crumbs: crumbsOf(policy, folder.path),
    entries,
    total: seen.length,
    hidden: dirents.length - seen.length,
    truncated: seen.length > FOLDER_MAX,
  };
}

async function serveFolder(policy: FilePolicy, res: ServerResponse, folder: Found, log?: (kind: string, detail: unknown) => void): Promise<void> {
  const listed = await listFolder(policy, folder);
  if (!listed.ok) {
    log?.("server-file-refused", { reason: listed.reason, path: folder.path });
    return sendJson(res, STATUS[listed.reason], { ok: false, reason: listed.reason, error: folderRefusalText(policy, listed.reason), path: folder.path, display: folder.display });
  }
  log?.("server-folder", { entries: listed.total, hidden: listed.hidden });
  sendJson(res, 200, listed);
}

export function foreignRequest(req: IncomingMessage, allowedOrigins?: string[]): boolean {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  return req.headers["sec-fetch-site"] === "cross-site" || !originAllowed(origin, req.headers.host, allowedOrigins);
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
    "content-security-policy": FILE_SANDBOX,
  };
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
  if (foreignRequest(req, opts.allowedOrigins)) {
    opts.log?.(saving ? "server-file-save-refused" : "server-file-refused", { reason: "forbidden", path: shown });
    if (saving) req.resume();
    return sendJson(res, 403, { ok: false, reason: "denied", error: "forbidden" });
  }
  if (saving) return saveServerFile(policy, req, res, asked, opts.log);
  const file = await openServerFile(policy, asked, !opts.raw && url.searchParams.get("folder") === "1");
  if (!file.ok && file.folder && policy) return serveFolder(policy, res, file.folder, opts.log);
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

export function handleServerWorkspace(policy: FilePolicy | null, req: IncomingMessage, res: ServerResponse, opts: { allowedOrigins?: string[]; log?(kind: string, detail: unknown): void } = {}): void {
  if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method not allowed" });
  if (foreignRequest(req, opts.allowedOrigins)) {
    opts.log?.("server-file-refused", { reason: "forbidden", path: null });
    return sendJson(res, 403, { ok: false, reason: "denied", error: "forbidden" });
  }
  if (!policy || policy.places.length === 0) {
    opts.log?.("server-file-refused", { reason: "off", path: null });
    return sendJson(res, STATUS.off, { ok: false, reason: "off", error: SERVER_FOLDER_ERRORS.off });
  }
  const entries = policy.places.map((place) => ({ name: place.name, path: place.path, display: place.display, kind: "folder", place: place.place, ...(place.agentId ? { agentId: place.agentId } : {}) }));
  opts.log?.("server-folder", { entries: entries.length, hidden: 0 });
  sendJson(res, 200, { ok: true, kind: "workspace", path: "", display: WORKSPACE_NAMES.workspace, name: WORKSPACE_NAMES.workspace, parent: null, crumbs: [], entries, total: entries.length, hidden: 0, truncated: false });
}
