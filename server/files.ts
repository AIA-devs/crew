import { randomBytes } from "node:crypto";
import { closeSync, createWriteStream, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FileRow, Store, TranscriptInfo } from "./store.ts";
import { INTAKE_ERRORS } from "./texts.ts";
import { clock, describeVideo, FRAMES_FILE, POSTER_FILE, SOUND_FILE, type VideoTools } from "./video.ts";

export const FILE_MAX_BYTES = 500 * 1024 * 1024;
export const AUDIO_MAX_BYTES = 500 * 1024 * 1024;
export const ATTACH_MAX = 10;
export const UNUSED_FILE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DISK_RESERVE_BYTES = 1024 * 1024 * 1024;
const DISK_CHECK_BYTES = 32 * 1024 * 1024;
const IMAGE_HEAD_BYTES = 8 * 1024 * 1024;
const PARTIAL_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const PARTIAL_UPLOAD = ".upload";
export const NATIVE_IMAGE_MIMES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const NATIVE_IMAGE_MAX_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4);
export const NATIVE_IMAGE_MAX_SIDE = 2000;
const NAME_MAX = 120;
const NAME_MAX_BYTES = 200;

export type Attachment = { id: string; name: string; mime: string; size: number; width?: number; height?: number; duration?: number; poster?: boolean; transcript?: TranscriptInfo };
export type FramesFile = { path: string; mime: "image/jpeg"; size: number; width: number; height: number; count: number; at: number[] };
export type AttachedFile = Attachment & { path: string; frames?: FramesFile; sound?: boolean };

const EXTENSION_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".zip": "application/zip",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".3gp": "video/3gpp",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".aac": "audio/aac",
  ".caf": "audio/x-caf",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".amr": "audio/amr",
  ".aif": "audio/aiff",
  ".aiff": "audio/aiff",
  ".weba": "audio/webm",
};

const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([".m4a", ".mp3", ".wav", ".aac", ".caf", ".ogg", ".oga", ".opus", ".flac", ".amr", ".aif", ".aiff", ".weba"]);

export function isAudio(mime: string | null | undefined, name: string): boolean {
  return (mime ?? "").trim().toLowerCase().startsWith("audio/") || AUDIO_EXTENSIONS.has(extname(name).toLowerCase());
}

const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".3gp"]);

export function isVideo(mime: string | null | undefined, name: string): boolean {
  if (isAudio(mime, name)) return false;
  return (mime ?? "").trim().toLowerCase().startsWith("video/") || VIDEO_EXTENSIONS.has(extname(name).toLowerCase());
}

const TYPE_EXTENSIONS: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
};

function u16be(bytes: Buffer, at: number): number {
  return bytes.readUInt16BE(at);
}

function jpegRotated(bytes: Buffer, start: number, end: number): boolean {
  end = Math.min(end, bytes.length);
  if (end - start < 14 || bytes.toString("latin1", start, start + 4) !== "Exif") return false;
  const tiff = start + 6;
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  if (!little && !(bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d)) return false;
  const read16 = (at: number) => (little ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at));
  const read32 = (at: number) => (little ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at));
  const ifd = tiff + read32(tiff + 4);
  if (ifd + 2 > end) return false;
  const count = read16(ifd);
  for (let index = 0; index < count; index += 1) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > end) return false;
    if (read16(entry) === 0x0112) {
      const orientation = read16(entry + 8);
      return orientation >= 5 && orientation <= 8;
    }
  }
  return false;
}

function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  let at = 2;
  let rotated = false;
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = u16be(bytes, at + 5);
      const width = u16be(bytes, at + 7);
      return rotated ? { width: height, height: width } : { width, height };
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    const length = u16be(bytes, at + 2);
    if (marker === 0xe1 && !rotated) rotated = jpegRotated(bytes, at + 4, at + 2 + length);
    at += 2 + length;
  }
  return null;
}

export function sniffImage(bytes: Buffer): { mime: string; width: number; height: number } | null {
  const sized = (mime: string, size: { width: number; height: number } | null) => (size && size.width > 0 && size.height > 0 ? { mime, ...size } : null);
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.toString("latin1", 12, 16) === "IHDR") {
    return sized("image/png", { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });
  }
  if (bytes.length >= 10 && bytes.toString("latin1", 0, 4) === "GIF8") return sized("image/gif", { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) });
  if (bytes.length >= 16 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") {
    const chunk = bytes.toString("latin1", 12, 16);
    if (chunk === "VP8 " && bytes.length >= 30) return sized("image/webp", { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff });
    if (chunk === "VP8L" && bytes.length >= 25) {
      const bits = bytes.readUInt32LE(21);
      return sized("image/webp", { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 });
    }
    if (chunk === "VP8X" && bytes.length >= 30) return sized("image/webp", { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 });
    return null;
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    try {
      return sized("image/jpeg", jpegSize(bytes));
    } catch {
      return null;
    }
  }
  return null;
}

function sniffImageFile(path: string, size: number): ReturnType<typeof sniffImage> {
  const fd = openSync(path, "r");
  try {
    const start = readAt(fd, 0, Math.min(size, 64 * 1024));
    const jpeg = start[0] === 0xff && start[1] === 0xd8;
    return sniffImage(start) ?? (jpeg && size > start.length ? sniffImage(readAt(fd, 0, Math.min(size, IMAGE_HEAD_BYTES))) : null);
  } finally {
    closeSync(fd);
  }
}

function imageMime(image: { mime: string } | null, declared: string): string {
  return image ? image.mime : NATIVE_IMAGE_MIMES.has(declared) ? "application/octet-stream" : declared;
}

function freeBytes(dir: string): number {
  const disk = statfsSync(dir);
  return disk.bavail * disk.bsize;
}

export function normalizeMime(raw: string | null | undefined, name: string): string {
  const mime = (raw ?? "").split(";")[0]!.trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime) && mime !== "application/octet-stream") return mime;
  return EXTENSION_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
}

export function safeName(raw: string, mime: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  let name = base
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"|?*]/g, "_")
    .trim()
    .replace(/^[.\s]+/, "");
  if (name.length > NAME_MAX || Buffer.byteLength(name) > NAME_MAX_BYTES) {
    const extension = extname(name).slice(0, 16);
    let base = [...name.slice(0, name.length - extension.length)].slice(0, NAME_MAX - extension.length);
    while (base.length > 0 && Buffer.byteLength(base.join("") + extension) > NAME_MAX_BYTES) base = base.slice(0, -1);
    name = base.join("").trimEnd() + extension;
  }
  return name || `file${TYPE_EXTENSIONS[mime] ?? ""}`;
}

export function toAttachment(row: FileRow): Attachment {
  return {
    id: row.id,
    name: row.name,
    mime: row.mime,
    size: row.size,
    ...(row.width && row.height ? { width: row.width, height: row.height } : {}),
    ...(row.duration !== null && row.duration > 0 ? { duration: Math.round(row.duration * 10) / 10 } : {}),
    ...(row.media?.poster ? { poster: true } : {}),
    ...(row.transcript ? { transcript: row.transcript } : {}),
  };
}

function readAt(fd: number, at: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  const read = readSync(fd, buffer, 0, length, at);
  return buffer.subarray(0, read);
}

function mp4Duration(fd: number, size: number): number | null {
  let at = 0;
  let end = size;
  let depth = 0;
  while (at + 8 <= end) {
    const head = readAt(fd, at, 16);
    if (head.length < 8) return null;
    let length = head.readUInt32BE(0);
    const type = head.toString("latin1", 4, 8);
    let body = 8;
    if (length === 1) {
      if (head.length < 16) return null;
      length = Number(head.readBigUInt64BE(8));
      body = 16;
    } else if (length === 0) {
      length = end - at;
    }
    if (length < body || at + length > end) return null;
    if (type === "moov" && depth === 0) {
      end = at + length;
      at += body;
      depth = 1;
      continue;
    }
    if (type === "mvhd" && depth === 1) {
      const box = readAt(fd, at + body, 32);
      if (box.length < 20) return null;
      const version = box[0];
      const scale = version === 1 ? box.readUInt32BE(20) : box.readUInt32BE(12);
      const units = version === 1 ? (box.length >= 32 ? Number(box.readBigUInt64BE(24)) : 0) : box.readUInt32BE(16);
      return scale > 0 && units > 0 ? units / scale : null;
    }
    at += length;
  }
  return null;
}

function wavDuration(fd: number, size: number): number | null {
  let at = 12;
  let byteRate = 0;
  while (at + 8 <= size) {
    const head = readAt(fd, at, 8);
    if (head.length < 8) return null;
    const id = head.toString("latin1", 0, 4);
    const length = head.readUInt32LE(4);
    if (id === "fmt ") {
      const fmt = readAt(fd, at + 8, 16);
      if (fmt.length >= 12) byteRate = fmt.readUInt32LE(8);
    } else if (id === "data") {
      const bytes = Math.min(length, size - at - 8);
      return byteRate > 0 && bytes > 0 ? bytes / byteRate : null;
    }
    at += 8 + length + (length % 2);
  }
  return null;
}

export function audioDuration(path: string): number | null {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const size = fstatSync(fd).size;
    const head = readAt(fd, 0, 12);
    if (head.length < 12) return null;
    if (head.toString("latin1", 4, 8) === "ftyp") return mp4Duration(fd, size);
    if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WAVE") return wavDuration(fd, size);
    return null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

export function isAttachmentList(value: unknown): value is Attachment[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => item && typeof item.id === "string" && typeof item.name === "string");
}

export function attachmentLabel(attachments: { name: string; mime: string }[]): string {
  if (attachments.length === 0) return "";
  if (attachments.every((file) => NATIVE_IMAGE_MIMES.has(file.mime))) return attachments.length === 1 ? "Image" : `${attachments.length} images`;
  if (attachments.every((file) => isVideo(file.mime, file.name))) return attachments.length === 1 ? "Video" : `${attachments.length} videos`;
  const first = attachments[0]!.name;
  return attachments.length === 1 ? first : `${first} and ${attachments.length - 1} more`;
}

export function attachmentLines(files: { path: string }[]): string {
  return files.map((file) => `(attached: ${file.path})\n`).join("");
}

export function publicAttachment(file: AttachedFile): Attachment {
  const { path: _path, frames: _frames, sound: _sound, ...attachment } = file;
  return attachment;
}

export function videoLine(file: AttachedFile): string | null {
  if (!isVideo(file.mime, file.name)) return null;
  const facts = [
    file.duration ? clock(file.duration) : null,
    file.width && file.height ? `${file.width}×${file.height}` : null,
    file.sound === true ? "with sound" : file.sound === false ? "no sound" : null,
    file.frames ? `${file.frames.count === 1 ? "a frame" : `${file.frames.count} frames`} at ${file.frames.at.map(clock).join(", ")} in one picture${file.frames.count > 1 ? ", left to right, then down" : ""}: ${file.frames.path}` : null,
  ].filter(Boolean);
  return facts.length > 0 ? `(video ${file.name}: ${facts.join(" · ")})` : null;
}

export function nativeImages(value: unknown): AttachedFile[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((file) => (file && typeof file === "object" && file.frames && typeof file.frames === "object" ? [file, { id: `${file.id}-frames`, name: `${file.name}.frames.jpg`, ...file.frames }] : [file]))
    .filter(
      (file): file is AttachedFile =>
        !!file &&
        typeof file.path === "string" &&
        NATIVE_IMAGE_MIMES.has(file.mime) &&
        typeof file.size === "number" &&
        file.size > 0 &&
        file.size <= NATIVE_IMAGE_MAX_BYTES &&
        (typeof file.width !== "number" || file.width <= NATIVE_IMAGE_MAX_SIDE) &&
        (typeof file.height !== "number" || file.height <= NATIVE_IMAGE_MAX_SIDE),
    );
}

export class Files {
  readonly dir: string;
  readonly video: VideoTools | null;
  private readonly store: Store;
  private readonly clock: () => Date;
  private readonly log: (kind: string, detail: object) => void;
  private readonly free: (dir: string) => number;

  constructor(opts: { home: string; store: Store; clock: () => Date; video?: VideoTools | null; log?: (kind: string, detail: object) => void; free?: (dir: string) => number }) {
    this.dir = join(opts.home, "files");
    this.store = opts.store;
    this.clock = opts.clock;
    this.video = opts.video ?? null;
    this.log = opts.log ?? (() => {});
    this.free = opts.free ?? freeBytes;
  }

  hasRoom(bytes: number): boolean {
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      return this.free(this.dir) - bytes >= DISK_RESERVE_BYTES;
    } catch (error) {
      this.log("disk-check-failed", { error: (error as Error).message });
      return true;
    }
  }

  pathOf(file: { id: string; name: string }): string {
    return join(this.dir, file.id, file.name);
  }

  posterOf(file: { id: string }): string {
    return join(this.dir, file.id, POSTER_FILE);
  }

  framesOf(file: { id: string }): string {
    return join(this.dir, file.id, FRAMES_FILE);
  }

  soundOf(file: { id: string }): string {
    return join(this.dir, file.id, SOUND_FILE);
  }

  attached(row: FileRow): AttachedFile {
    const frames = row.media?.frames;
    return {
      ...toAttachment(row),
      path: this.pathOf(row),
      ...(row.media ? { sound: row.media.audio } : {}),
      ...(frames ? { frames: { path: this.framesOf(row), mime: "image/jpeg", size: frames.size, width: frames.width, height: frames.height, count: frames.count, at: frames.at } } : {}),
    };
  }

  save(agentId: string, rawName: string, rawMime: string | null, bytes: Buffer): Attachment {
    const image = sniffImage(bytes);
    const declared = normalizeMime(rawMime, rawName);
    const mime = imageMime(image, declared);
    const name = safeName(rawName, mime);
    const id = `f${randomBytes(10).toString("hex")}`;
    const folder = join(this.dir, id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, name), bytes, { mode: 0o600 });
    return toAttachment(this.store.addFile({ id, agentId, name, mime, size: bytes.length, width: image?.width ?? null, height: image?.height ?? null }));
  }

  async saveStream(agentId: string, rawName: string, rawMime: string | null, body: AsyncIterable<Buffer>, max: number): Promise<Attachment | "too-large" | "empty" | "no-space"> {
    const declared = normalizeMime(rawMime, rawName);
    const id = `f${randomBytes(10).toString("hex")}`;
    const folder = join(this.dir, id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const part = join(folder, PARTIAL_UPLOAD);
    let size = 0;
    let checked = 0;
    let refused: "too-large" | "no-space" | null = null;
    const full = () => !this.hasRoom(0);
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (refused === null && size > max) refused = "too-large";
        if (refused === null && size - checked >= DISK_CHECK_BYTES) {
          checked = size;
          if (full()) refused = "no-space";
        }
        done(null, refused ? undefined : chunk);
      },
    });
    try {
      await pipeline(body, limit, createWriteStream(part, { mode: 0o600 }));
    } catch (error) {
      rmSync(folder, { recursive: true, force: true });
      throw error;
    }
    if (refused || size === 0) {
      rmSync(folder, { recursive: true, force: true });
      return refused ?? "empty";
    }
    const image = sniffImageFile(part, size);
    const mime = imageMime(image, declared);
    const name = safeName(rawName, mime);
    const path = join(folder, name);
    renameSync(part, path);
    if (isVideo(mime, name)) {
      const started = Date.now();
      const video = await describeVideo(path, folder, this.video);
      if (video?.error) this.log("video-describe-failed", { id, error: video.error });
      const row = this.store.addFile({ id, agentId, name, mime, size, width: video?.width ?? null, height: video?.height ?? null, duration: video?.duration ?? null, media: video?.media ?? null });
      this.log("video-described", { id, ms: Date.now() - started, poster: !!video?.media?.poster, frames: video?.media?.frames?.count ?? 0, audio: !!video?.media?.audio, tools: !!this.video });
      return toAttachment(row);
    }
    const duration = isAudio(mime, name) ? audioDuration(path) : null;
    return toAttachment(this.store.addFile({ id, agentId, name, mime, size, width: image?.width ?? null, height: image?.height ?? null, duration }));
  }

  saveText(agentId: string, rawName: string, text: string, messageId: number | null): FileRow {
    const name = safeName(rawName, "text/plain");
    const id = `f${randomBytes(10).toString("hex")}`;
    const folder = join(this.dir, id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const bytes = Buffer.from(text, "utf8");
    writeFileSync(join(folder, name), bytes, { mode: 0o600 });
    return this.store.addFile({ id, agentId, name, mime: "text/plain", size: bytes.length, width: null, height: null, messageId });
  }

  get(id: string): FileRow | null {
    return /^f[0-9a-f]{20}$/.test(id) ? this.store.file(id) : null;
  }

  remove(id: string): void {
    const row = this.get(id);
    if (!row || row.messageId !== null) return;
    rmSync(join(this.dir, row.id), { recursive: true, force: true });
    this.store.deleteFile(row.id);
  }

  claim(agentId: string, raw: unknown): AttachedFile[] | { error: string } {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) return { error: INTAKE_ERRORS.noAttachment };
    const ids = [...new Set(raw.map((value) => (typeof value === "string" ? value : "")))];
    if (ids.length > ATTACH_MAX) return { error: INTAKE_ERRORS.tooManyAttachments };
    const files: AttachedFile[] = [];
    for (const id of ids) {
      const row = this.get(id);
      if (!row || row.agentId !== agentId) return { error: INTAKE_ERRORS.noAttachment };
      files.push(this.attached(row));
    }
    return files;
  }

  attach(files: { id: string }[], messageId: number): void {
    if (files.length > 0) this.store.attachFiles(files.map((file) => file.id), messageId);
  }

  prune(): number {
    const now = this.clock().getTime();
    const before = new Date(now - UNUSED_FILE_TTL_MS).toISOString();
    let removed = 0;
    for (const row of this.store.unusedFiles(before)) {
      rmSync(join(this.dir, row.id), { recursive: true, force: true });
      this.store.deleteFile(row.id);
      removed += 1;
    }
    const folders = existsSync(this.dir) ? readdirSync(this.dir) : [];
    for (const id of folders) {
      const part = join(this.dir, id, PARTIAL_UPLOAD);
      if (!existsSync(part) || this.store.file(id) || statSync(part).mtimeMs > now - PARTIAL_UPLOAD_TTL_MS) continue;
      rmSync(join(this.dir, id), { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }
}
