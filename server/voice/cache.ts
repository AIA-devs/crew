import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { VoiceProvider } from "./provider.ts";

const inflight = new Map<string, Promise<Buffer>>();

export function voiceIdentity(voice: VoiceProvider): string {
  const identity = (voice as { identity?: unknown }).identity;
  return typeof identity === "string" ? identity : "custom";
}

export function cachePath(home: string, voice: VoiceProvider, text: string, language: string | null): string {
  const hash = createHash("sha256").update(`${voiceIdentity(voice)}\n${language ?? ""}\n${text}`).digest("hex").slice(0, 40);
  return join(home, "audio-cache", `${hash}.mp3`);
}

export function cachedSpeech(voice: VoiceProvider, home: string, text: string, language: string | null): Promise<Buffer> {
  const file = cachePath(home, voice, text, language);
  const running = inflight.get(file);
  if (running) return running;
  const work = (async () => {
    const existing = await readFile(file).catch(() => null);
    if (existing && existing.length > 0) return existing;
    const audio = await voice.speak(text, language);
    await mkdir(join(home, "audio-cache"), { recursive: true });
    const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(temp, audio);
    await rename(temp, file);
    return audio;
  })().finally(() => inflight.delete(file));
  inflight.set(file, work);
  return work;
}
