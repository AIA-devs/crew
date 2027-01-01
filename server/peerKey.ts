import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

export const PEER_HEADER = "x-crew-peer";
export const PEER_KEY_MIN_BYTES = 32;
export const PEER_KEY_FILE_MAX = 4096;
export const PEER_WINDOW_MS = 60_000;
export const PEER_REPLAY_MS = 2 * 60_000;
export const PEER_RATE_MAX = 600;
export const PEER_RATE_MS = 60_000;

const SIGNED = /^(\d{1,15})\.([0-9a-f]{16})\.([0-9a-f]{64})$/;
const OPEN_MODE = 0o044;
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

export type PeerKeyProblem = "missing" | "empty" | "too short" | "not a key" | "unreadable";
export type PeerKeyFile = { key: Buffer; problem: null; mode: number } | { key: null; problem: PeerKeyProblem };
export type PeerVerdict = "ok" | "forbidden" | "busy";

export type PeerSigner = { sign(method: string, path: string, receiver: string, body: string | Uint8Array): string };
export type PeerChecker = PeerSigner & {
  fresh(header: string | undefined): boolean;
  verify(header: string | undefined, method: string, path: string, receiver: string | null, body: string | Uint8Array): PeerVerdict;
};

function readSmall(path: string): { text: string; mode: number } | PeerKeyProblem {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    return (error as { code?: unknown }).code === "ENOENT" ? "missing" : "unreadable";
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return "unreadable";
    if (stat.size > PEER_KEY_FILE_MAX) return "not a key";
    const bytes = Buffer.alloc(stat.size);
    const read = stat.size > 0 ? readSync(fd, bytes, 0, stat.size, 0) : 0;
    return { text: bytes.subarray(0, read).toString("utf8"), mode: stat.mode & 0o7777 };
  } catch {
    return "unreadable";
  } finally {
    closeSync(fd);
  }
}

export function readPeerKey(path: string): PeerKeyFile {
  const read = readSmall(path);
  if (typeof read === "string") return { key: null, problem: read };
  const compact = read.text.replace(/\s+/g, "");
  if (!compact) return { key: null, problem: "empty" };
  if (!BASE64.test(compact) || compact.length % 4 === 1) return { key: null, problem: "not a key" };
  const key = Buffer.from(compact, "base64");
  if (key.length < PEER_KEY_MIN_BYTES) return { key: null, problem: "too short" };
  return { key, problem: null, mode: read.mode };
}

export function peerKeyOpen(read: PeerKeyFile): boolean {
  return read.key !== null && (read.mode & OPEN_MODE) !== 0;
}

export function peerKeyLine(read: PeerKeyFile, file: string): string {
  if (read.key === null) return `peer key: off (${read.problem})`;
  return peerKeyOpen(read) ? `peer key: on, but ${file} is readable by others: chmod 600` : "peer key: on";
}

export function requestPath(url: string | undefined): string {
  const parsed = new URL(url ?? "/", "http://crew.local");
  return `${parsed.pathname}${parsed.search}`;
}

export function peerSignature(key: Buffer, at: number, nonce: string, method: string, path: string, receiver: string, body: string | Uint8Array): string {
  return createHmac("sha256", key)
    .update(`${at}\n${nonce}\n${method.toUpperCase()}\n${path}\n${receiver.toLowerCase()}\n`)
    .update(typeof body === "string" ? Buffer.from(body, "utf8") : body)
    .digest("hex");
}

export class PeerKey implements PeerChecker {
  readonly #key: Buffer;
  readonly #now: () => number;
  readonly #startedAt: () => number;
  readonly #seen = new Map<string, number>();
  readonly #admitted: number[] = [];

  constructor(key: Buffer, opts: { now?: () => number; startedAt?: number; uptime?: () => number } = {}) {
    this.#key = Buffer.from(key);
    this.#now = opts.now ?? Date.now;
    const fixed = opts.startedAt;
    const uptime = opts.uptime ?? (() => process.uptime() * 1000);
    this.#startedAt = fixed === undefined ? () => this.#now() - uptime() : () => fixed;
  }

  get size(): number {
    return this.#seen.size;
  }

  toJSON(): object {
    return {};
  }

  sign(method: string, path: string, receiver: string, body: string | Uint8Array): string {
    const at = Math.trunc(this.#now());
    const nonce = randomBytes(8).toString("hex");
    return `${at}.${nonce}.${peerSignature(this.#key, at, nonce, method, path, receiver, body)}`;
  }

  #parse(header: string | undefined): { at: number; nonce: string; hex: string } | null {
    const match = header === undefined ? null : SIGNED.exec(header);
    if (!match) return null;
    const at = Number(match[1]);
    if (!Number.isSafeInteger(at) || at < this.#startedAt() || Math.abs(this.#now() - at) > PEER_WINDOW_MS) return null;
    return { at, nonce: match[2]!, hex: match[3]! };
  }

  #forget(now: number): void {
    for (const [id, at] of this.#seen) {
      if (now - at <= PEER_REPLAY_MS) break;
      this.#seen.delete(id);
    }
    while (this.#admitted.length > 0 && now - this.#admitted[0]! >= PEER_RATE_MS) this.#admitted.shift();
  }

  fresh(header: string | undefined): boolean {
    const parsed = this.#parse(header);
    if (!parsed) return false;
    this.#forget(this.#now());
    return !this.#seen.has(`${parsed.at}.${parsed.nonce}`);
  }

  verify(header: string | undefined, method: string, path: string, receiver: string | null, body: string | Uint8Array): PeerVerdict {
    const parsed = receiver === null ? null : this.#parse(header);
    if (!parsed || receiver === null) return "forbidden";
    const expected = Buffer.from(peerSignature(this.#key, parsed.at, parsed.nonce, method, path, receiver, body), "hex");
    if (!timingSafeEqual(Buffer.from(parsed.hex, "hex"), expected)) return "forbidden";
    const now = this.#now();
    this.#forget(now);
    const id = `${parsed.at}.${parsed.nonce}`;
    if (this.#seen.has(id)) return "forbidden";
    if (this.#admitted.length >= PEER_RATE_MAX) return "busy";
    this.#admitted.push(now);
    this.#seen.set(id, now);
    return "ok";
  }
}
