import { randomBytes } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { guessLanguage, normalizeLanguage } from "./language.ts";

export type LongWord = { text: string; start: number; end: number; type: string; speaker: string | null };
export type LongTranscript = { text: string; language: string | null; duration: number | null; words: LongWord[] };

export const ELEVENLABS_API = "https://api.elevenlabs.io";
const RETRY_PAUSE_MS = 10_000;
const FAKE_PREFIX = "FAKE:";
const FAKE_WORD_SECONDS = 0.5;

function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function parseLongTranscript(body: unknown): LongTranscript {
  const raw = (body ?? {}) as { text?: unknown; language_code?: unknown; audio_duration_secs?: unknown; words?: unknown };
  const words: LongWord[] = Array.isArray(raw.words)
    ? raw.words
        .filter((word): word is Record<string, unknown> => !!word && typeof (word as { text?: unknown }).text === "string")
        .map((word) => ({
          text: String(word.text),
          start: number(word.start),
          end: number(word.end),
          type: typeof word.type === "string" ? word.type : "word",
          speaker: typeof word.speaker_id === "string" ? word.speaker_id : null,
        }))
    : [];
  const last = words.length > 0 ? words[words.length - 1]!.end : 0;
  const duration = number(raw.audio_duration_secs) || last || null;
  return { text: typeof raw.text === "string" ? raw.text.trim() : "", language: normalizeLanguage(raw.language_code), duration, words };
}

function extension(mime: string, path: string): string {
  const fromPath = /\.([a-z0-9]{1,5})$/i.exec(path)?.[1]?.toLowerCase();
  if (fromPath) return fromPath;
  const base = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base.includes("mp4") || base.includes("m4a") || base.includes("aac")) return "m4a";
  if (base.includes("mpeg") || base.includes("mp3")) return "mp3";
  if (base.includes("wav")) return "wav";
  if (base.includes("ogg")) return "ogg";
  if (base.includes("webm")) return "webm";
  return "bin";
}

type Answer = { status: number; body: string };

function post(url: URL, headers: Record<string, string | number>, head: Buffer, path: string, tail: Buffer, signal: AbortSignal | undefined): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const send = url.protocol === "http:" ? httpRequest : httpsRequest;
    const req = send(url, { method: "POST", headers, signal }, (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.write(head);
    const file = createReadStream(path);
    req.on("close", () => file.destroy());
    file.on("error", (error) => req.destroy(error));
    file.on("end", () => req.end(tail));
    file.pipe(req, { end: false });
  });
}

function refusal(answer: Answer): Error & { status: number } {
  let reason = answer.body.slice(0, 300);
  try {
    const parsed = JSON.parse(answer.body) as { detail?: { message?: string; status?: string } | string };
    reason = typeof parsed.detail === "string" ? parsed.detail : [parsed.detail?.status, parsed.detail?.message].filter(Boolean).join(": ") || reason;
  } catch {}
  const error = new Error(`ElevenLabs refused to transcribe: ${answer.status} ${reason}`) as Error & { status: number };
  error.status = answer.status;
  return error;
}

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}

export type FileTranscription = { key: string; model: string; path: string; mime: string; signal?: AbortSignal; api?: string; retryPauseMs?: number };

export async function elevenLabsTranscribeFile(opts: FileTranscription): Promise<LongTranscript> {
  const boundary = `----crew${randomBytes(12).toString("hex")}`;
  const field = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const mime = opts.mime || "application/octet-stream";
  const head = Buffer.from(
    field("model_id", opts.model) +
      field("diarize", "true") +
      field("tag_audio_events", "false") +
      field("timestamps_granularity", "word") +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording.${extension(mime, opts.path)}"\r\nContent-Type: ${mime}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const url = new URL("/v1/speech-to-text", opts.api ?? ELEVENLABS_API);
  const attempt = () =>
    post(
      url,
      { "xi-api-key": opts.key, "content-type": `multipart/form-data; boundary=${boundary}`, "content-length": head.length + statSync(opts.path).size + tail.length, accept: "application/json" },
      head,
      opts.path,
      tail,
      opts.signal,
    );
  let answer: Answer;
  let retried = false;
  try {
    answer = await attempt();
  } catch (error) {
    if (opts.signal?.aborted) throw error;
    await pause(opts.retryPauseMs ?? RETRY_PAUSE_MS, opts.signal);
    retried = true;
    answer = await attempt();
  }
  if (!retried && (answer.status === 429 || answer.status >= 500)) {
    await pause(opts.retryPauseMs ?? RETRY_PAUSE_MS, opts.signal);
    answer = await attempt();
  }
  if (answer.status < 200 || answer.status >= 300) throw refusal(answer);
  return parseLongTranscript(JSON.parse(answer.body));
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return ms > 0 ? pause(ms, signal) : Promise.resolve();
}

export async function fakeTranscribeFile(path: string, signal?: AbortSignal): Promise<LongTranscript> {
  const raw = readFileSync(path).subarray(0, 64 * 1024).toString("utf8");
  const at = raw.indexOf(FAKE_PREFIX);
  if (at < 0) {
    const text = "тестовая запись";
    return { text, language: "ru", duration: 1, words: [{ text, start: 0, end: 1, type: "word", speaker: "speaker_0" }] };
  }
  let body = raw.slice(at + FAKE_PREFIX.length);
  for (;;) {
    const directive = /^\s*\[(wait (\d+)|fail)\]/.exec(body);
    if (!directive) break;
    body = body.slice(directive[0].length);
    if (directive[1] === "fail") throw new Error("fake transcription failed");
    await wait(Number(directive[2]), signal);
  }
  const words: LongWord[] = [];
  let time = 0;
  body
    .trim()
    .split(/\s*\|\s*/)
    .forEach((turn, index) => {
      for (const word of turn.split(/\s+/).filter(Boolean)) {
        if (words.length > 0) words.push({ text: " ", start: time, end: time, type: "spacing", speaker: `speaker_${index % 2}` });
        words.push({ text: word, start: time, end: time + FAKE_WORD_SECONDS - 0.1, type: "word", speaker: `speaker_${index % 2}` });
        time += FAKE_WORD_SECONDS;
      }
    });
  const text = words.map((word) => word.text).join("");
  return { text, language: text ? guessLanguage(text) : null, duration: time || null, words };
}
