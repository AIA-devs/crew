import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repoRoot } from "../server/config.ts";
import { CHIRP_FILE, CHIRP_SAMPLE_RATE, chirpSamples } from "../web/src/audio/chirp.ts";
import { encodeWav } from "../web/src/audio/wav.ts";

export const CHIRP_PATH = join(repoRoot, "ios", "App", "Sounds", CHIRP_FILE);

export function chirpWav(): Uint8Array {
  return new Uint8Array(encodeWav(chirpSamples(), CHIRP_SAMPLE_RATE));
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const wav = chirpWav();
  mkdirSync(dirname(CHIRP_PATH), { recursive: true });
  writeFileSync(CHIRP_PATH, wav);
  console.log(`wrote ${CHIRP_PATH}: ${((wav.length - 44) / 2 / CHIRP_SAMPLE_RATE).toFixed(3)} s, ${wav.length} bytes`);
}
