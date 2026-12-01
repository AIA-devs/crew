import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function elevenLabsKeyFile(): string {
  return join(homedir(), ".recapp", "elevenlabs.key");
}

export function readElevenLabsKey(): string | null {
  const fromEnv = process.env.ELEVENLABS_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  try {
    return readFileSync(elevenLabsKeyFile(), "utf8").trim() || null;
  } catch {
    return null;
  }
}
