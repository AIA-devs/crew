import { setTimeout as delay } from "node:timers/promises";
import { readSpeechifyKey } from "./key.ts";
import { normalizeLanguage } from "./language.ts";
import type { VoiceConfig } from "./provider.ts";

const STREAM_URL = "https://api.speechify.ai/v1/audio/stream";

export async function speechifyAudio(
  cfg: VoiceConfig,
  text: string,
  language: string | null,
  voiceId: string | null | undefined,
  outputFormat: string,
  signal: AbortSignal,
): Promise<Response> {
  signal.throwIfAborted();
  const key = readSpeechifyKey(cfg.speechifyKeyFile);
  if (!key) throw new Error("Speechify key not found");
  const body = JSON.stringify({
    input: text,
    model: cfg.ttsModel,
    voice_id: voiceId || cfg.voiceId,
    language: normalizeLanguage(language) ?? undefined,
    output_format: outputFormat,
  });
  const send = () => fetch(STREAM_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body,
    redirect: "error",
    signal,
  });

  let response = await send();
  if (response.status === 429) {
    const seconds = Number(response.headers.get("retry-after") ?? 1);
    if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 2) {
      await response.body?.cancel().catch(() => {});
      await delay(Math.max(100, seconds * 1000), undefined, { signal });
      response = await send();
    }
  }
  const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const pcm = outputFormat.startsWith("pcm_");
  const expected = pcm ? mime === "audio/l16" || mime === "audio/pcm" : mime === "audio/mpeg";
  if (!response.ok || !expected) {
    await response.body?.cancel().catch(() => {});
    throw new Error(response.ok ? "Unexpected Speechify audio format" : `Speechify refused speech synthesis (HTTP ${response.status})`);
  }
  return response;
}
