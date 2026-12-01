import { readElevenLabsKey } from "./key.ts";
import { guessLanguage, normalizeLanguage } from "./language.ts";
import { silentMp3 } from "./silence.ts";

export type VoiceConfig = { mode: "elevenlabs" | "fake"; voiceId: string; ttsModel: string; sttModel: string; home: string };

export interface VoiceProvider {
  transcribe(audio: Buffer, mime: string): Promise<{ text: string; language: string | null }>;
  speak(text: string, language: string | null): Promise<Buffer>;
}

type IdentifiedVoice = VoiceProvider & { identity: string };

const API = "https://api.elevenlabs.io";
const OUTPUT_FORMAT = "mp3_44100_128";
const TIMEOUT_MS = 30_000;
const BUSY_RETRY_MS = 800;
const FAKE_PREFIX = "FAKE:";
const FAKE_TEXT = "тестовая фраза";

export function createVoiceProvider(cfg: VoiceConfig): VoiceProvider {
  return cfg.mode === "fake" ? fakeVoice() : elevenLabsVoice(cfg);
}

export function fillerPhrase(language: string | null): string {
  return normalizeLanguage(language) === "en" ? "One moment, let me check." : "Секунду, смотрю.";
}

const ABBREVIATIONS = new Set(["e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "prof", "st", "approx", "т.е", "т.к", "т.н", "напр", "см", "стр", "им", "ул"]);

function endsWithAbbreviation(chunk: string): boolean {
  const word = /(\S+)\.$/u.exec(chunk)?.[1]?.replace(/^[«"'(\[]+/u, "");
  if (!word) return false;
  return ABBREVIATIONS.has(word.toLowerCase()) || /^\p{Lu}$/u.test(word);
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
  };
}

async function elevenLabsKey(): Promise<string> {
  const key = readElevenLabsKey();
  if (!key) throw new Error("ElevenLabs key not found: set ELEVENLABS_API_KEY or create ~/.recapp/elevenlabs.key");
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

function elevenLabsVoice(cfg: VoiceConfig): IdentifiedVoice {
  return {
    identity: `elevenlabs:${cfg.voiceId}:${cfg.ttsModel}`,

    async transcribe(audio, mime) {
      const key = await elevenLabsKey();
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

    async speak(text, language) {
      const key = await elevenLabsKey();
      const code = normalizeLanguage(language);
      const send = (withLanguage: boolean) => {
        const body: Record<string, unknown> = { text, model_id: cfg.ttsModel };
        if (withLanguage && code) body.language_code = code;
        return fetch(`${API}/v1/text-to-speech/${encodeURIComponent(cfg.voiceId)}?output_format=${OUTPUT_FORMAT}`, {
          method: "POST",
          headers: { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      };
      let response = await send(true);
      if (response.status === 429) {
        await response.body?.cancel().catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
        response = await send(true);
      }
      if (!response.ok && code && retryable(response.status)) {
        await response.body?.cancel().catch(() => {});
        response = await send(false);
      }
      if (!response.ok) throw await refusal(response, "to speak");
      const audio = Buffer.from(await response.arrayBuffer());
      if (audio.length === 0) throw new Error("ElevenLabs answered without audio");
      return audio;
    },
  };
}
