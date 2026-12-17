import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, relative, sep } from "node:path";
import type { Api } from "./api.ts";
import { readBody, sendJson } from "./api.ts";
import { AUDIO_MAX_BYTES, FILE_MAX_BYTES, type Files, isAudio, isVideo, NATIVE_IMAGE_MIMES, normalizeMime } from "./files.ts";
import { ART_PATH, ArtCache } from "./art.ts";
import { type FilePolicy, handleServerFile, handleServerWorkspace, parseRange } from "./serverFiles.ts";
import { INTAKE_ERRORS } from "./texts.ts";
import { VIDEO_MAX_BYTES } from "./video.ts";
import type { WsServer } from "./ws.ts";

const UPLOAD_TIMEOUT_MS = 3 * 60 * 60_000;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
  ".onnx": "application/octet-stream",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

export type HttpDeps = {
  webDist: string;
  api: Api;
  ws: WsServer;
  health(): object;
  log(kind: string, detail: unknown): void;
  voicePreview?(voiceId: string, language: string | null): Promise<Buffer | null>;
  allowedOrigins?: string[];
  environments?: { name: string; url: string }[];
  files?: Files;
  agentIds?(): string[];
  serverFiles?: FilePolicy | null | (() => FilePolicy | null);
  art?: ArtCache;
  preToolHook?(input: Record<string, unknown>, threadId: string): Promise<object>;
  handoff?(req: IncomingMessage, res: ServerResponse): Promise<void>;
  directory?(): object;
};

const LOOPBACK: ReadonlySet<string> = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

async function preToolHook(deps: HttpDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!deps.preToolHook || !LOOPBACK.has(req.socket.remoteAddress ?? "")) return sendJson(res, 404, { ok: false, error: "not found" });
  if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "use POST" });
  let decision: object = {};
  try {
    decision = await deps.preToolHook(await readBody(req), header(req.headers["x-crew-thread"])?.trim() ?? "");
  } catch (error) {
    deps.log("pre-tool-hook-error", { error: (error as Error).message });
  }
  sendJson(res, 200, decision);
}

const INLINE_TYPES: ReadonlySet<string> = new Set([...NATIVE_IMAGE_MIMES, "application/pdf", "text/plain", "video/mp4", "video/quicktime", "video/x-m4v", "video/webm"]);
export const FILE_SANDBOX = "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'";

export function originAllowed(origin: string | undefined, host: string | undefined, allowed: string[] = []): boolean {
  if (origin === undefined || origin === "") return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const normalized = `${parsed.protocol}//${parsed.host}`;
  if (host && parsed.host.toLowerCase() === host.toLowerCase()) return true;
  if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]") return true;
  return allowed.some((entry) => entry.toLowerCase() === normalized.toLowerCase());
}

const ENCODINGS = [
  { name: "br", suffix: ".br" },
  { name: "gzip", suffix: ".gz" },
] as const;

export function acceptedEncodings(header: string | undefined): Set<string> {
  const accepted = new Set<string>();
  for (const part of (header ?? "").split(",")) {
    const [token, ...params] = part.split(";").map((piece) => piece.trim().toLowerCase());
    if (!token) continue;
    const q = params.find((param) => param.startsWith("q="));
    if (q !== undefined && !(Number(q.slice(2)) > 0)) continue;
    accepted.add(token);
  }
  return accepted;
}

function serveFile(res: ServerResponse, path: string, immutable: boolean, req: StaticRequest): void {
  const type = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
  const accepted = acceptedEncodings(req.acceptEncoding);
  let file = path;
  let encoding: string | null = null;
  let variants = false;
  for (const candidate of ENCODINGS) {
    if (!isFile(path + candidate.suffix)) continue;
    variants = true;
    if (encoding === null && accepted.has(candidate.name)) {
      file = path + candidate.suffix;
      encoding = candidate.name;
    }
  }
  const stat = statSync(file);
  const etag = `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}${encoding ? `-${encoding}` : ""}"`;
  const headers: Record<string, string | number> = { "content-type": type, "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache", etag };
  if (variants) headers.vary = "Accept-Encoding";
  if (encoding) headers["content-encoding"] = encoding;
  if (req.ifNoneMatch !== undefined && req.ifNoneMatch.split(",").some((tag) => tag.trim() === etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(200, { ...headers, "content-length": stat.size });
  createReadStream(file).on("error", () => res.destroy()).pipe(res);
}

export type StaticRequest = { ifNoneMatch?: string; acceptEncoding?: string };

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.join(", ") : value;
}

function immutableFile(webDist: string, file: string): boolean {
  const inside = relative(webDist, file);
  return inside.startsWith(`assets${sep}`) || inside.startsWith(`vad${sep}`);
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function webBundle(webDist: string): string | null {
  try {
    return /assets\/(index-[\w-]+\.js)/.exec(readFileSync(join(webDist, "index.html"), "utf8"))?.[1] ?? null;
  } catch {
    return null;
  }
}

export function serveStatic(webDist: string, pathname: string, res: ServerResponse, req: StaticRequest = {}): void {
  const index = join(webDist, "index.html");
  if (!existsSync(index)) {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("Crew server is running; the web app is not built yet (npm run build).\n");
    return;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = "/";
  }
  const target = normalize(join(webDist, decoded));
  if ((target === webDist || target.startsWith(webDist + sep)) && isFile(target)) {
    serveFile(res, target, immutableFile(webDist, target), req);
    return;
  }
  if (extname(decoded) && decoded !== "/index.html") {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found\n");
    return;
  }
  serveFile(res, index, false, req);
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return "";
  }
}

async function servePreview(deps: HttpDeps, res: ServerResponse, voiceId: string, language: string | null, head: boolean): Promise<void> {
  if (!deps.voicePreview || !voiceId) return sendJson(res, 404, { ok: false, error: "not found" });
  let audio: Buffer | null;
  try {
    audio = await deps.voicePreview(voiceId, language);
  } catch (error) {
    deps.log("voice-preview-failed", { voiceId, error: (error as Error).message });
    return sendJson(res, 503, { ok: false, error: "voice unavailable" });
  }
  if (!audio) return sendJson(res, 404, { ok: false, error: "unknown voice" });
  res.writeHead(200, { "content-type": "audio/mpeg", "content-length": audio.length, "cache-control": "public, max-age=86400" });
  res.end(head ? undefined : audio);
}

function readBytes(req: IncomingMessage, max: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => {
      if (over) return;
      size += chunk.length;
      if (size > max) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(over ? null : Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function uploadFile(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method not allowed" });
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  if (!originAllowed(origin, req.headers.host, deps.allowedOrigins)) {
    deps.log("upload-origin-rejected", { origin });
    req.resume();
    return sendJson(res, 403, { ok: false, error: "forbidden" });
  }
  const agentId = url.searchParams.get("agent") ?? "";
  if (!deps.files || !(deps.agentIds?.() ?? []).includes(agentId)) {
    req.resume();
    return sendJson(res, 400, { ok: false, error: INTAKE_ERRORS.unknownAgent });
  }
  const name = url.searchParams.get("name") ?? "";
  const type = header(req.headers["content-type"]) ?? null;
  const audio = isAudio(type, name);
  const video = !audio && isVideo(normalizeMime(type, name), name);
  const max = audio ? AUDIO_MAX_BYTES : video ? VIDEO_MAX_BYTES : FILE_MAX_BYTES;
  const tooLarge = audio ? INTAKE_ERRORS.audioTooLarge : video ? INTAKE_ERRORS.videoTooLarge : INTAKE_ERRORS.fileTooLarge;
  const declared = Number(req.headers["content-length"] ?? NaN);
  if (Number.isFinite(declared) && declared > max) {
    req.resume();
    return sendJson(res, 413, { ok: false, error: tooLarge });
  }
  if (audio || video) {
    const saved = await deps.files.saveStream(agentId, name, type, req, max);
    if (saved === "too-large") return sendJson(res, 413, { ok: false, error: tooLarge });
    if (saved === "empty") return sendJson(res, 400, { ok: false, error: INTAKE_ERRORS.fileEmpty });
    deps.log("file-uploaded", { agentId, id: saved.id, mime: saved.mime, size: saved.size, ...(saved.duration ? { duration: saved.duration } : {}), ...(saved.width ? { width: saved.width, height: saved.height } : {}) });
    return sendJson(res, 200, { ok: true, file: saved });
  }
  const bytes = await readBytes(req, FILE_MAX_BYTES);
  if (bytes === null) return sendJson(res, 413, { ok: false, error: INTAKE_ERRORS.fileTooLarge });
  if (bytes.length === 0) return sendJson(res, 400, { ok: false, error: INTAKE_ERRORS.fileEmpty });
  const file = deps.files.save(agentId, name, type, bytes);
  deps.log("file-uploaded", { agentId, id: file.id, mime: file.mime, size: file.size });
  sendJson(res, 200, { ok: true, file });
}

function serveArt(art: ArtCache, res: ServerResponse, version: string, key: string, head: boolean): void {
  const png = art.png(Number(version), key);
  if (!png) return sendJson(res, 404, { ok: false, error: "not found" });
  res.writeHead(200, { "content-type": "image/png", "content-length": png.length, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" });
  res.end(head ? undefined : png);
}

function serveUpload(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, id: string, url: URL): void {
  const row = deps.files?.get(id) ?? null;
  const poster = url.searchParams.get("poster") === "1";
  const path = row ? (poster ? deps.files!.posterOf(row) : deps.files!.pathOf(row)) : null;
  if (!row || !path || !isFile(path)) return sendJson(res, 404, { ok: false, error: "not found" });
  const mime = poster ? "image/jpeg" : row.mime;
  const name = poster ? `${row.name}.jpg` : row.name;
  const stat = statSync(path);
  const size = stat.size;
  const etag = `"${size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
  const headers: Record<string, string | number> = {
    "content-type": mime.startsWith("text/") ? `${mime}; charset=utf-8` : mime,
    "content-disposition": `${INLINE_TYPES.has(mime) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
    "accept-ranges": "bytes",
    etag,
    "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
  };
  if (mime !== "application/pdf") headers["content-security-policy"] = FILE_SANDBOX;
  const range = parseRange(header(req.headers.range), size);
  if (range === "unsatisfiable") {
    res.writeHead(416, { ...headers, "content-range": `bytes */${size}` });
    res.end();
    return;
  }
  if (!range && (header(req.headers["if-none-match"]) ?? "").split(",").some((tag) => tag.trim() === etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  if (range) headers["content-range"] = `bytes ${start}-${end}/${size}`;
  res.writeHead(range ? 206 : 200, { ...headers, "content-length": end - start + 1 });
  if (req.method === "HEAD" || size === 0) {
    res.end();
    return;
  }
  createReadStream(path, { start, end }).on("error", () => res.destroy()).pipe(res);
}

function serveDirectory(deps: HttpDeps, req: IncomingMessage, res: ServerResponse): void {
  if (!deps.directory) return sendJson(res, 404, { ok: false, error: "not found" });
  if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { ok: false, error: "use GET" });
  sendJson(res, 200, deps.directory());
}

export function createHttpServer(deps: HttpDeps): Server {
  const art = deps.art ?? new ArtCache();
  const serverFiles = () => (typeof deps.serverFiles === "function" ? deps.serverFiles() : (deps.serverFiles ?? null));
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://crew.local");
    const path = url.pathname;
    const handle = async () => {
      if (path === "/healthz") return sendJson(res, 200, deps.health());
      if (path === "/api/environments") return sendJson(res, 200, { ok: true, environments: deps.environments ?? [] });
      if (path === "/api/handoff") return deps.handoff ? deps.handoff(req, res) : sendJson(res, 404, { ok: false, error: "not found" });
      if (path === "/api/directory") return serveDirectory(deps, req, res);
      if (path === "/hooks/pre-tool") return preToolHook(deps, req, res);
      if (path === "/api/notify") return deps.api.notify(req, res);
      if (path === "/api/devices") return deps.api.devices(req, res);
      if (path === "/api/push-test") return deps.api.pushTest(req, res);
      if (path === "/api/push-log") return deps.api.pushLog(req, res);
      if (path === "/api/diag") return deps.api.diag(req, res);
      if (path === "/api/app-log") return deps.api.appLog(req, res);
      if (path === "/api/files") return uploadFile(deps, req, res, url);
      if (path === "/api/fs" || path === "/api/fs/raw") return handleServerFile(serverFiles(), req, res, url, { raw: path === "/api/fs/raw", allowedOrigins: deps.allowedOrigins, log: deps.log });
      if (path === "/api/fs/workspace") return handleServerWorkspace(serverFiles(), req, res, { allowedOrigins: deps.allowedOrigins, log: deps.log });
      if (path.startsWith("/api/cli/")) return deps.api.cli(req, res, path.slice("/api/cli/".length).replace(/\/+$/, ""));
      if (path.startsWith("/api/dev/")) return deps.api.dev(req, res, path.slice("/api/dev/".length).replace(/\/+$/, ""));
      if (path.startsWith("/api/")) return sendJson(res, 404, { ok: false, error: "not found" });
      if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { ok: false, error: "method not allowed" });
      const upload = /^\/files\/(f[0-9a-f]{20})(?:\/[^/]*)?$/.exec(path);
      if (upload) return serveUpload(deps, req, res, upload[1]!, url);
      const drawn = ART_PATH.exec(path);
      if (drawn) return serveArt(art, res, drawn[1]!, drawn[2]!, req.method === "HEAD");
      if (path.startsWith("/art/")) return sendJson(res, 404, { ok: false, error: "not found" });
      const preview = /^\/voices\/([^/]+)\/preview\/?$/.exec(path);
      if (preview) return servePreview(deps, res, decodeSegment(preview[1]!), url.searchParams.get("lang"), req.method === "HEAD");
      serveStatic(deps.webDist, path, res, { ifNoneMatch: header(req.headers["if-none-match"]), acceptEncoding: header(req.headers["accept-encoding"]) });
    };
    handle().catch((error: Error) => {
      deps.log("http-error", { path, error: error.message });
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: "internal error" });
      else res.destroy();
    });
  });
  server.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url ?? "/", "http://crew.local").pathname;
    if (path !== "/ws") {
      socket.destroy();
      return;
    }
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!originAllowed(origin, req.headers.host, deps.allowedOrigins)) {
      deps.log("ws-origin-rejected", { origin });
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    deps.ws.handleUpgrade(req, socket, head);
  });
  server.requestTimeout = UPLOAD_TIMEOUT_MS;
  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });
  return server;
}
