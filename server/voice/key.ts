import { readFileSync } from "node:fs";

export function readElevenLabsKey(file: string | null = null): string | null {
  return readKey(process.env.ELEVENLABS_API_KEY, file);
}

export function readSpeechifyKey(file: string | null = null): string | null {
  return readKey(process.env.SPEECHIFY_API_KEY, file);
}

function readKey(value: string | undefined, file: string | null): string | null {
  const fromEnv = value?.trim();
  if (fromEnv) return fromEnv;
  if (!file) return null;
  try {
    return readFileSync(file, "utf8").trim() || null;
  } catch {
    return null;
  }
}
