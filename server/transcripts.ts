import { rmSync } from "node:fs";
import { extname, join } from "node:path";
import type { Chat } from "./chat.ts";
import { type AttachedFile, type Attachment, type Files, isAudio, isVideo, toAttachment } from "./files.ts";
import type { FileRow, OutboxRow, Store, TranscriptInfo } from "./store.ts";
import { TRANSCRIPT_ERRORS } from "./texts.ts";
import type { LongTranscript, LongWord } from "./voice/longform.ts";
import type { VoiceProvider } from "./voice/provider.ts";

export const TRANSCRIBE_MAX_SECONDS = 4 * 3600;
export const TRANSCRIBE_TIMEOUT_MS = 30 * 60_000;
const PARAGRAPH_SECONDS = 60;
const PARAGRAPH_MAX_SECONDS = 120;
const SENTENCE_END = /[.!?…]["»”')\]]*$/u;

export function timestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

export function durationLabel(seconds: number): string {
  if (seconds < 59.5) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h} h ${m} min` : `${h} h`;
}

export function languageName(code: string | null | undefined): string | null {
  if (!code) return null;
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(code);
    return name && name !== code ? name : code;
  } catch {
    return code;
  }
}

function count(n: number): string {
  return n.toLocaleString("en-US");
}

export function transcriptName(audioName: string): string {
  const extension = extname(audioName);
  const base = extension ? audioName.slice(0, -extension.length) : audioName;
  return `${base || "recording"}.transcript.md`;
}

type Paragraph = { start: number; speaker: string | null; parts: string[] };

function paragraphs(words: LongWord[]): Paragraph[] {
  const out: Paragraph[] = [];
  let current: Paragraph | null = null;
  let lastWord = "";
  for (const item of words) {
    if (item.type === "audio_event") continue;
    if (item.type !== "word") {
      current?.parts.push(item.text);
      continue;
    }
    const speakerChanged = current !== null && item.speaker !== null && current.speaker !== null && item.speaker !== current.speaker;
    const long = current !== null && item.start - current.start >= PARAGRAPH_SECONDS && SENTENCE_END.test(lastWord);
    const tooLong = current !== null && item.start - current.start >= PARAGRAPH_MAX_SECONDS;
    if (current === null || speakerChanged || long || tooLong) {
      current = { start: item.start, speaker: item.speaker, parts: [] };
      out.push(current);
    }
    current.parts.push(item.text);
    lastWord = item.text;
  }
  return out;
}

export function formatTranscript(name: string, transcript: LongTranscript): { text: string; words: number; speakers: number } {
  const spoken = transcript.words.filter((word) => word.type === "word");
  const order: string[] = [];
  for (const word of spoken) if (word.speaker !== null && !order.includes(word.speaker)) order.push(word.speaker);
  const label = (speaker: string | null) => (order.length > 1 && speaker !== null ? `Speaker ${order.indexOf(speaker) + 1}: ` : "");
  const words = spoken.length || transcript.text.split(/\s+/).filter(Boolean).length;
  const facts = [
    transcript.duration ? `- Length: ${timestamp(transcript.duration)}` : null,
    transcript.language ? `- Language: ${languageName(transcript.language)}` : null,
    order.length > 1 ? `- Speakers: ${order.length} (told apart by the transcriber, who may mix them up)` : null,
    `- Words: ${count(words)}`,
  ].filter(Boolean);
  const body =
    spoken.length > 0
      ? paragraphs(transcript.words)
          .map((paragraph) => `[${timestamp(paragraph.start)}] ${label(paragraph.speaker)}${paragraph.parts.join("").replace(/\s+/g, " ").trim()}`)
          .join("\n\n")
      : transcript.text;
  return { text: `# Transcript of ${name}\n\n${facts.join("\n")}\n\n${body}\n`, words, speakers: order.length };
}

export function transcriptPath(filesDir: string, transcript: TranscriptInfo): string | null {
  return transcript.state === "done" && transcript.id && transcript.name ? join(filesDir, transcript.id, transcript.name) : null;
}

export function transcriptLine(file: Pick<Attachment, "name" | "duration" | "transcript">, filesDir: string): string | null {
  const transcript = file.transcript;
  if (!transcript || transcript.state === "pending") return null;
  if (transcript.state !== "done") return `(no transcript of ${file.name}: ${transcript.error ?? TRANSCRIPT_ERRORS.failed})`;
  const path = transcriptPath(filesDir, transcript);
  if (!path) return null;
  const seconds = file.duration ?? transcript.duration;
  const facts = [
    path,
    seconds ? durationLabel(seconds) : null,
    transcript.language ? languageName(transcript.language) : null,
    transcript.speakers && transcript.speakers > 1 ? `${transcript.speakers} speakers` : null,
    typeof transcript.words === "number" ? `${count(transcript.words)} words` : null,
  ].filter(Boolean);
  return `(transcript of ${file.name}: ${facts.join(" · ")})`;
}

export function heldIds(item: Pick<OutboxRow, "payload">): string[] {
  const ids = item.payload?.transcribing;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

function insertAfter(text: string, anchor: string, line: string): string {
  const lines = text.split("\n");
  const index = lines.indexOf(anchor);
  if (index < 0) return `${text}\n${line}`;
  lines.splice(index + 1, 0, line);
  return lines.join("\n");
}

function reason(error: unknown, timedOut: boolean): string {
  const status = (error as { status?: unknown } | null)?.status;
  if (timedOut) return TRANSCRIPT_ERRORS.timeout;
  if (status === 401 || status === 403) return TRANSCRIPT_ERRORS.refused;
  if (status === 400 || status === 413 || status === 422) return TRANSCRIPT_ERRORS.unreadable;
  return TRANSCRIPT_ERRORS.failed;
}

export function transcribeTimeoutMs(seconds: number | null, base: number = TRANSCRIBE_TIMEOUT_MS): number {
  return Math.max(base, Math.round((seconds ?? 0) * 500));
}

export type TranscriptsDeps = {
  store: Store;
  files: Files;
  chat: Chat;
  voice: () => VoiceProvider;
  kick(agentId: string): void;
  log(kind: string, agentId: string | null, detail: object): void;
  timeoutMs?: number;
};

export class Transcripts {
  private readonly deps: TranscriptsDeps;
  private readonly queue: string[] = [];
  private running: Promise<void> | null = null;
  private controller: AbortController | null = null;
  private stopped = false;

  constructor(deps: TranscriptsDeps) {
    this.deps = deps;
  }

  prepare(files: AttachedFile[]): { files: AttachedFile[]; pending: string[] } {
    const pending: string[] = [];
    const out = files.map((file) => {
      if (!this.transcribable(file)) return file;
      let row = this.deps.store.file(file.id);
      if (!row || (isVideo(row.mime, row.name) && !row.media?.audio)) return file;
      if (!row.transcript) {
        const tooLong = row.duration !== null && row.duration > TRANSCRIBE_MAX_SECONDS;
        row = this.deps.store.setFileTranscript(row.id, tooLong ? { state: "skipped", error: TRANSCRIPT_ERRORS.tooLong } : { state: "pending" }) ?? row;
      }
      if (row.transcript?.state === "pending") pending.push(row.id);
      return { ...file, ...toAttachment(row), path: file.path };
    });
    return { files: out, pending };
  }

  private transcribable(file: { mime: string; name: string }): boolean {
    return isAudio(file.mime, file.name) || (isVideo(file.mime, file.name) && this.deps.files.video !== null);
  }

  start(ids: string[]): void {
    if (this.stopped) return;
    for (const id of ids) if (!this.queue.includes(id)) this.queue.push(id);
    if (!this.running) this.running = this.pump().finally(() => (this.running = null));
  }

  resume(): void {
    this.stopped = false;
    const pending = new Set(this.deps.store.pendingTranscripts().map((row) => row.id));
    for (const item of this.deps.store.heldOutbox()) {
      for (const id of heldIds(item)) {
        if (pending.has(id)) continue;
        const row = this.deps.store.file(id);
        if (row) this.settle(row);
        else this.release(id, null);
      }
    }
    this.start([...pending]);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.queue.length = 0;
    this.controller?.abort();
    await this.running?.catch(() => {});
  }

  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async pump(): Promise<void> {
    for (;;) {
      const id = this.queue.shift();
      if (id === undefined || this.stopped) return;
      try {
        await this.run(id);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        this.deps.log("transcribe-file-error", null, { fileId: id, error: detail });
        try {
          const row = this.deps.store.file(id);
          if (row?.transcript?.state === "pending") this.fail(row, TRANSCRIPT_ERRORS.failed, detail);
          else this.release(id, row);
        } catch (again) {
          this.deps.log("transcribe-file-error", null, { fileId: id, error: again instanceof Error ? again.message : String(again) });
        }
      }
    }
  }

  private async run(id: string): Promise<void> {
    const row = this.deps.store.file(id);
    if (!row || row.transcript?.state !== "pending") {
      if (row) this.settle(row);
      return;
    }
    const voice = this.deps.voice();
    if (!voice.transcribeFile) return this.fail(row, TRANSCRIPT_ERRORS.noVoice, "voice provider cannot transcribe files");
    this.controller = new AbortController();
    const timeout = AbortSignal.timeout(transcribeTimeoutMs(row.duration, this.deps.timeoutMs));
    const signal = AbortSignal.any([this.controller.signal, timeout]);
    const started = Date.now();
    const video = isVideo(row.mime, row.name);
    const sound = this.deps.files.soundOf(row);
    let result: LongTranscript;
    try {
      if (video) {
        try {
          if (!this.deps.files.video) throw new Error("no ffmpeg");
          await this.deps.files.video.extractAudio(this.deps.files.pathOf(row), sound, signal);
        } catch (error) {
          if (this.stopped) return;
          return this.fail(row, timeout.aborted ? TRANSCRIPT_ERRORS.timeout : TRANSCRIPT_ERRORS.noSound, error instanceof Error ? error.message : String(error));
        }
      }
      result = await voice.transcribeFile(video ? sound : this.deps.files.pathOf(row), video ? "audio/mp4" : row.mime, signal);
    } catch (error) {
      if (this.stopped) return;
      return this.fail(row, reason(error, timeout.aborted), error instanceof Error ? error.message : String(error));
    } finally {
      this.controller = null;
      if (video) rmSync(sound, { force: true });
    }
    if (this.stopped) return;
    if (!result.text && result.words.every((word) => word.type !== "word")) return this.fail(row, TRANSCRIPT_ERRORS.silent, "no speech");
    const formatted = formatTranscript(row.name, result);
    const doc = this.deps.files.saveText(row.agentId, transcriptName(row.name), formatted.text, row.messageId);
    const info: TranscriptInfo = { state: "done", id: doc.id, name: doc.name, words: formatted.words };
    if (result.language) info.language = result.language;
    if (formatted.speakers > 0) info.speakers = formatted.speakers;
    if (result.duration) info.duration = Math.round(result.duration * 10) / 10;
    const updated = this.deps.store.setFileTranscript(row.id, info, row.duration ?? result.duration ?? null) ?? row;
    this.deps.log("transcribed", row.agentId, { fileId: row.id, seconds: result.duration, ms: Date.now() - started, words: formatted.words, speakers: formatted.speakers, language: result.language, bytes: row.size });
    this.settle(updated);
  }

  private fail(row: FileRow, error: string, detail: string): void {
    const updated = this.deps.store.setFileTranscript(row.id, { state: "failed", error }) ?? row;
    this.deps.log("transcribe-file-failed", row.agentId, { fileId: row.id, error: detail });
    this.settle(updated);
  }

  private settle(row: FileRow): void {
    if (row.messageId !== null) {
      const message = this.deps.store.message(row.messageId);
      const list = message?.body?.attachments;
      if (message && Array.isArray(list) && list.some((item: { id?: unknown }) => item?.id === row.id)) {
        const attachments = list.map((item: { id?: unknown }) => (item?.id === row.id ? toAttachment(row) : item));
        this.deps.chat.update(message.id, { ...message.body, attachments });
      }
    }
    this.release(row.id, row);
  }

  private release(id: string, row: FileRow | null): void {
    const kicked = new Set<string>();
    const line = row ? transcriptLine(toAttachment(row), this.deps.files.dir) : null;
    const anchor = row ? `(attached: ${this.deps.files.pathOf(row)})` : null;
    for (const item of this.deps.store.heldOutbox()) {
      const ids = heldIds(item);
      if (!ids.includes(id)) continue;
      const text = line && anchor ? insertAfter(item.text, anchor, line) : item.text;
      const rest = ids.filter((other) => other !== id);
      const payload: Record<string, unknown> = { ...item.payload, text };
      if (rest.length > 0) payload.transcribing = rest;
      else delete payload.transcribing;
      this.deps.store.updateOutbox(item.id, text, payload);
      kicked.add(item.agent_id);
    }
    for (const agentId of kicked) this.deps.kick(agentId);
  }
}
