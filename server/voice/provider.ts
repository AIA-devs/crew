import { readElevenLabsKey } from "./key.ts";
import { type LiveTranscription, openLiveTranscription } from "./live.ts";
import { guessLanguage, normalizeLanguage } from "./language.ts";
import { elevenLabsTranscribeFile, fakeTranscribeFile, type LongTranscript } from "./longform.ts";
import { silentMp3, silentWav } from "./silence.ts";
import { speechifyAudio } from "./speechify.ts";
import { pcmToWav, WAV_MIME } from "./wav.ts";

export type VoiceConfig = {
  mode: "elevenlabs" | "speechify" | "fake";
  voiceId: string;
  ttsModel: string;
  fallbackModel?: string;
  sttModel: string;
  sttLiveModel?: string;
  home: string;
  keyFile?: string;
  speechifyKeyFile?: string;
  api?: string;
};

export type SpeechChunk = { mime: string; bytes: Buffer };

export interface VoiceProvider {
  transcribe(audio: Buffer, mime: string): Promise<{ text: string; language: string | null }>;
  speak(text: string, language: string | null, voiceId?: string | null, signal?: AbortSignal): Promise<Buffer>;
  speakStream?(text: string, language: string | null, voiceId?: string | null, signal?: AbortSignal): AsyncIterable<SpeechChunk>;
  liveTranscription?(): LiveTranscription | null;
  transcribeFile?(path: string, mime: string, signal?: AbortSignal): Promise<LongTranscript>;
}

type IdentifiedVoice = VoiceProvider & { identity: string; defaultVoiceId: string };

export const MP3_MIME = "audio/mpeg";
export const LIVE_MODEL = "scribe_v3_live";
export const STREAM_SAMPLE_RATE = 24_000;
const API = "https://api.elevenlabs.io";
const OUTPUT_FORMAT = "mp3_44100_128";
const STREAM_FORMAT = `pcm_${STREAM_SAMPLE_RATE}`;
const FIRST_CHUNK_BYTES = (STREAM_SAMPLE_RATE * 2) / 10;
const SPEECHIFY_FIRST_CHUNK_BYTES = (STREAM_SAMPLE_RATE * 2) / 5;
const STREAM_CHUNK_BYTES = (STREAM_SAMPLE_RATE * 2) / 4;
const TIMEOUT_MS = 30_000;
const BUSY_RETRY_MS = 800;
const FAKE_CHUNK_MS = 120;
const degradedAudio = new WeakSet<Buffer>();

export function isDegraded(audio: Buffer): boolean {
  return degradedAudio.has(audio);
}
const FAKE_PREFIX = "FAKE:";
const FAKE_TEXT = "тестовая фраза";

export function createVoiceProvider(cfg: VoiceConfig): VoiceProvider {
  if (cfg.mode === "fake") return fakeVoice();
  return cfg.mode === "speechify" ? speechifyVoice(cfg) : elevenLabsVoice(cfg);
}

export function waitPhrase(language: string | null, busy: boolean): string {
  if (normalizeLanguage(language) === "en") return busy ? "One second, I'm here, just finishing something." : "One second, I'm here.";
  return busy ? "Секунду, я тут, доделываю одно дело." : "Секунду, я тут.";
}

const ABBREVIATIONS = new Set(["e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "prof", "st", "approx", "т.е", "т.к", "т.н", "напр", "см", "стр", "им", "ул"]);

function endsWithAbbreviation(chunk: string): boolean {
  const word = /(\S+)\.$/u.exec(chunk)?.[1]?.replace(/^[«"'(\[]+/u, "");
  if (!word) return false;
  return ABBREVIATIONS.has(word.toLowerCase()) || /^\p{Lu}$/u.test(word);
}

const SENTENCE_END = /[.!?…]+[»"')\]]*(?=\s+[^\s\[(])/gu;
const LEADING_MARKERS = /^\s*(?:\[\[[^\]\n]*\]\]\s*)*/u;

export function finishedSentences(text: string, from = 0): number {
  let start = from;
  if (from === 0) {
    start = LEADING_MARKERS.exec(text)![0].length;
    if (text.startsWith("[[", start)) return 0;
  }
  let end = from;
  let since = start;
  const fences = [...text.matchAll(/```/g)].map((fence) => fence.index);
  const openFence = fences.length % 2 === 1 ? fences.at(-1)! : Infinity;
  const pattern = new RegExp(SENTENCE_END.source, "gu");
  pattern.lastIndex = start;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const stop = match.index + match[0].length;
    if (stop > openFence) break;
    if (endsWithAbbreviation(text.slice(since, stop)) || !/\p{L}/u.test(text.slice(since, stop))) continue;
    end = stop;
    since = stop;
  }
  return end;
}

export function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  for (const line of text.split(/\n+/)) {
    const parts = line.split(/(?<=[.!?…]+[»"')\]]*)\s+/u);
    let current = "";
    for (const part of parts) {
      current = current ? `${current} ${part}` : part;
      if (endsWithAbbreviation(current)) continue;
      push(sentences, current);
      current = "";
    }
    push(sentences, current);
  }
  return sentences;
}

function push(sentences: string[], chunk: string): void {
  const trimmed = chunk.trim();
  if (trimmed === "") return;
  if (!/[\p{L}\p{N}]/u.test(trimmed) && sentences.length > 0) {
    sentences[sentences.length - 1] = `${sentences[sentences.length - 1]} ${trimmed}`;
    return;
  }
  sentences.push(trimmed);
}

function fakeVoice(): IdentifiedVoice {
  return {
    identity: "fake",
    defaultVoiceId: "fake",
    async transcribe(audio) {
      const head = audio.subarray(0, FAKE_PREFIX.length).toString("latin1");
      if (head === FAKE_PREFIX) {
        const text = audio.subarray(FAKE_PREFIX.length).toString("utf8").trim();
        return { text, language: text ? guessLanguage(text) : null };
      }
      return { text: FAKE_TEXT, language: "ru" };
    },
    async speak() {
      return silentMp3();
    },
    transcribeFile(path, _mime, signal) {
      return fakeTranscribeFile(path, signal);
    },
    liveTranscription() {
      const parts: Buffer[] = [];
      let closed = false;
      const voice = this;
      return {
        push(pcm: Buffer) {
          if (!closed) parts.push(pcm);
        },
        async commit() {
          closed = true;
          return voice.transcribe(Buffer.concat(parts), "audio/pcm");
        },
        close() {
          closed = true;
        },
      };
    },
    async *speakStream() {
      yield { mime: WAV_MIME, bytes: silentWav(FAKE_CHUNK_MS, STREAM_SAMPLE_RATE) };
      yield { mime: WAV_MIME, bytes: silentWav(FAKE_CHUNK_MS, STREAM_SAMPLE_RATE) };
    },
  };
}

async function elevenLabsKey(file: string | null): Promise<string> {
  const key = readElevenLabsKey(file);
  if (!key) throw new Error(`ElevenLabs key not found: set ELEVENLABS_API_KEY or put the key in ${file ?? "CREW_ELEVENLABS_KEY_FILE"}`);
  return key;
}

async function refusal(response: Response, what: string): Promise<Error> {
  const body = await response.text().catch(() => "");
  let reason = body.slice(0, 300);
  try {
    const parsed = JSON.parse(body) as { detail?: { message?: string } | string };
    reason = typeof parsed.detail === "string" ? parsed.detail : (parsed.detail?.message ?? reason);
  } catch {}
  const error = new Error(`ElevenLabs refused ${what}: ${response.status} ${reason}`) as Error & { status?: number };
  error.status = response.status;
  return error;
}

function retryable(status: number): boolean {
  return status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 429;
}

function extension(mime: string): string {
  const base = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base.includes("wav")) return "wav";
  if (base.includes("webm")) return "webm";
  if (base.includes("ogg")) return "ogg";
  if (base.includes("mp4") || base.includes("m4a") || base.includes("aac")) return "m4a";
  if (base.includes("mpeg") || base.includes("mp3")) return "mp3";
  return "bin";
}

type SpeechRequest = { key: string; voiceId: string; model: string; text: string; code: string | null; stream: boolean; signal?: AbortSignal };

function within(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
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

async function requestSpeech(request: SpeechRequest): Promise<Response> {
  const { key, voiceId, model, text, code, stream, signal } = request;
  const path = stream ? `/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=${STREAM_FORMAT}` : `/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${OUTPUT_FORMAT}`;
  const send = (withLanguage: boolean) => {
    const body: Record<string, unknown> = { text, model_id: model };
    if (withLanguage && code) body.language_code = code;
    return fetch(`${API}${path}`, {
      method: "POST",
      headers: { "xi-api-key": key, "content-type": "application/json", accept: stream ? "*/*" : "audio/mpeg" },
      body: JSON.stringify(body),
      signal: within(signal),
    });
  };
  let response = await send(true);
  if (response.status === 429) {
    await response.body?.cancel().catch(() => {});
    await pause(BUSY_RETRY_MS, signal);
    response = await send(true);
  }
  if (!response.ok && code && retryable(response.status)) {
    await response.body?.cancel().catch(() => {});
    response = await send(false);
  }
  if (!response.ok) throw await refusal(response, "to speak");
  return response;
}

async function* pcmChunks(response: Response, firstBytes = FIRST_CHUNK_BYTES): AsyncGenerator<SpeechChunk> {
  if (!response.body) throw new Error("Empty speech stream");
  const reader = response.body.getReader();
  let pending = Buffer.alloc(0);
  let sent = 0;
  const take = (): SpeechChunk => {
    const even = pending.length - (pending.length % 2);
    const pcm = Buffer.from(pending.subarray(0, even));
    pending = Buffer.from(pending.subarray(even));
    sent += pcm.length;
    return { mime: WAV_MIME, bytes: pcmToWav(pcm, STREAM_SAMPLE_RATE) };
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      pending = pending.length > 0 ? Buffer.concat([pending, value]) : Buffer.from(value);
      if (pending.length >= (sent === 0 ? firstBytes : STREAM_CHUNK_BYTES)) yield take();
    }
    if (pending.length >= 2) yield take();
    if (sent === 0) throw new Error("Empty speech stream");
  } finally {
    reader.cancel().catch(() => {});
  }
}

function statusOf(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

function canFallBack(error: unknown, signal: AbortSignal | undefined): boolean {
  return !signal?.aborted && statusOf(error) !== 401;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function speechifyVoice(cfg: VoiceConfig): IdentifiedVoice {
  return {
    ...scribe(cfg),
    identity: `speechify:${cfg.ttsModel}`,
    defaultVoiceId: cfg.voiceId,
    async speak(text, language, voiceId, signal) {
      const response = await speechifyAudio(cfg, text, language, voiceId, "mp3_24000_128", within(signal));
      const audio = Buffer.from(await response.arrayBuffer());
      if (!audio.length) throw new Error("Speechify answered without audio");
      return audio;
    },
    async *speakStream(text, language, voiceId, signal) {
      const response = await speechifyAudio(cfg, text, language, voiceId, STREAM_FORMAT, within(signal));
      yield* pcmChunks(response, SPEECHIFY_FIRST_CHUNK_BYTES);
    },
  };
}

function elevenLabsVoice(cfg: VoiceConfig): IdentifiedVoice {
  const fallbackModel = cfg.fallbackModel && cfg.fallbackModel !== cfg.ttsModel ? cfg.fallbackModel : null;

  const speakFull = async (text: string, language: string | null, voiceId: string | null | undefined, signal: AbortSignal | undefined): Promise<Buffer> => {
    const key = await elevenLabsKey(cfg.keyFile ?? null);
    const base = { key, voiceId: voiceId || cfg.voiceId, text, code: normalizeLanguage(language), stream: false, signal };
    const fetchAudio = async (model: string) => {
      const response = await requestSpeech({ ...base, model });
      const audio = Buffer.from(await response.arrayBuffer());
      if (audio.length === 0) throw new Error("ElevenLabs answered without audio");
      return audio;
    };
    try {
      return await fetchAudio(cfg.ttsModel);
    } catch (error) {
      if (!fallbackModel || !canFallBack(error, signal)) throw error;
      console.error(`voice: ${cfg.ttsModel} failed (${message(error)}), speaking with ${fallbackModel}`);
      const audio = await fetchAudio(fallbackModel);
      degradedAudio.add(audio);
      return audio;
    }
  };

  return {
    ...scribe(cfg),
    identity: `elevenlabs:${cfg.ttsModel}`,
    defaultVoiceId: cfg.voiceId,

    speak(text, language, voiceId, signal) {
      return speakFull(text, language, voiceId, signal);
    },

    async *speakStream(text, language, voiceId, signal) {
      const key = await elevenLabsKey(cfg.keyFile ?? null);
      let started = false;
      try {
        const response = await requestSpeech({ key, voiceId: voiceId || cfg.voiceId, model: cfg.ttsModel, text, code: normalizeLanguage(language), stream: true, signal });
        for await (const chunk of pcmChunks(response)) {
          started = true;
          yield chunk;
        }
        return;
      } catch (error) {
        if (started || !canFallBack(error, signal)) throw error;
        console.error(`voice: streaming ${cfg.ttsModel} failed (${message(error)}), using the full request`);
      }
      yield { mime: MP3_MIME, bytes: await speakFull(text, language, voiceId, signal) };
    },
  };
}

function scribe(cfg: VoiceConfig): Pick<VoiceProvider, "transcribe" | "transcribeFile" | "liveTranscription"> {
  return {
    async transcribe(audio, mime) {
      const key = await elevenLabsKey(cfg.keyFile ?? null);
      const form = new FormData();
      form.append("model_id", cfg.sttModel);
      form.append("tag_audio_events", "false");
      form.append("file", new Blob([new Uint8Array(audio)], { type: mime }), `speech.${extension(mime)}`);
      const response = await fetch(`${API}/v1/speech-to-text`, {
        method: "POST",
        headers: { "xi-api-key": key },
        body: form,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw await refusal(response, "to transcribe");
      const parsed = (await response.json()) as { text?: unknown; language_code?: unknown };
      const text = typeof parsed.text === "string" ? parsed.text.trim() : "";
      return { text, language: normalizeLanguage(parsed.language_code) };
    },

    async transcribeFile(path, mime, signal) {
      const key = await elevenLabsKey(cfg.keyFile ?? null);
      return elevenLabsTranscribeFile({ key, model: cfg.sttModel, path, mime, signal, api: cfg.api });
    },

    liveTranscription() {
      const model = cfg.sttLiveModel ?? LIVE_MODEL;
      return model === "off" ? null : openLiveTranscription({ key: () => elevenLabsKey(cfg.keyFile ?? null), model });
    },
  };
}
