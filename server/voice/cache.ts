import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDegraded, type VoiceProvider } from "./provider.ts";

const inflight = new Map<string, Promise<Buffer>>();

export function voiceIdentity(voice: VoiceProvider, voiceId: string | null = null): string {
  const named = voice as { identity?: unknown; defaultVoiceId?: unknown };
  const identity = typeof named.identity === "string" ? named.identity : "custom";
  const chosen = voiceId || (typeof named.defaultVoiceId === "string" ? named.defaultVoiceId : "default");
  return `${identity}\n${chosen}`;
}

export function cachePath(home: string, voice: VoiceProvider, text: string, language: string | null, voiceId: string | null = null): string {
  const hash = createHash("sha256").update(`${voiceIdentity(voice, voiceId)}\n${language ?? ""}\n${text}`).digest("hex").slice(0, 40);
  return join(home, "audio-cache", `${hash}.mp3`);
}

export function cachedSpeech(voice: VoiceProvider, home: string, text: string, language: string | null, voiceId: string | null = null): Promise<Buffer> {
  const file = cachePath(home, voice, text, language, voiceId);
  const running = inflight.get(file);
  if (running) return running;
  const work = (async () => {
    const existing = await readFile(file).catch(() => null);
    if (existing && existing.length > 0) return existing;
    const audio = await voice.speak(text, language, voiceId);
    if (isDegraded(audio)) return audio;
    await mkdir(join(home, "audio-cache"), { recursive: true });
    const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(temp, audio);
    await rename(temp, file);
    return audio;
  })().finally(() => inflight.delete(file));
  inflight.set(file, work);
  return work;
}
