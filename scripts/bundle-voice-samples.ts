import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { repoRoot } from "../server/config.ts";
import { loadVoices, type PreviewLanguage, type Voice } from "../server/voice/voices.ts";

export const VOICES_DIR = join(repoRoot, "ios", "App", "Voices");
export const LANGUAGES: PreviewLanguage[] = ["ru", "en"];

export function bundledName(voiceId: string, language: PreviewLanguage): string {
  return `voice-${voiceId}-${language}.mp3`;
}

export function bundledFiles(voices: Voice[]): string[] {
  return voices.flatMap((voice) => LANGUAGES.map((language) => bundledName(voice.id, language)));
}

export function bundleVoiceSamples(catalogue: string, root: string, target: string): { copied: number; bytes: number; missing: string[] } {
  const voices = loadVoices(catalogue, root);
  const missing: string[] = [];
  const plan: { from: string; to: string }[] = [];
  for (const voice of voices) {
    for (const language of LANGUAGES) {
      const from = voice.samples[language];
      const size = from ? statSync(from, { throwIfNoEntry: false })?.size ?? 0 : 0;
      if (!from || size === 0) missing.push(`${voice.name} ${language}: ${from ?? "no sample in the catalogue"}`);
      else plan.push({ from, to: join(target, bundledName(voice.id, language)) });
    }
  }
  if (missing.length > 0) return { copied: 0, bytes: 0, missing };
  mkdirSync(target, { recursive: true });
  const wanted = new Set(bundledFiles(voices));
  for (const file of readdirSync(target)) if (!wanted.has(file)) rmSync(join(target, file));
  let bytes = 0;
  for (const { from, to } of plan) {
    copyFileSync(from, to);
    bytes += statSync(to).size;
  }
  return { copied: plan.length, bytes, missing };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const root = resolve(process.argv[2] ?? repoRoot);
  const result = bundleVoiceSamples(join(repoRoot, "config", "voices.json"), root, VOICES_DIR);
  if (result.missing.length > 0) {
    console.error(`missing samples under ${root}:\n${result.missing.join("\n")}`);
    process.exit(1);
  }
  console.log(`copied ${result.copied} samples into ${VOICES_DIR}: ${(result.bytes / 1024 / 1024).toFixed(1)} MB`);
}
