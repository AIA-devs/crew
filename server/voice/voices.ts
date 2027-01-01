import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { cachedSpeech } from "./cache.ts";
import type { VoiceProvider } from "./provider.ts";

export type Gender = "female" | "male" | "neutral";
export type PreviewLanguage = "ru" | "en";
export type Voice = { id: string; name: string; gender: Gender; description: string; samples: Partial<Record<PreviewLanguage, string>> };
export type VoiceView = { id: string; name: string; gender: Gender; description: string; preview: string };

const GENDERS = new Set<string>(["female", "male", "neutral"]);
const LANGUAGES: PreviewLanguage[] = ["ru", "en"];

export const PREVIEW_TEXT: Record<PreviewLanguage, string> = {
  ru: "Привет! Так звучит мой голос.",
  en: "Hi! This is how my voice sounds.",
};

export function loadVoices(file: string, root: string): Voice[] {
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(raw)) throw new Error(`${file}: expected an array of voices`);
  const seen = new Set<string>();
  return raw.map((entry, index) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const id = String(item.id ?? "");
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) throw new Error(`${file}: voice ${index} has an invalid id`);
    if (seen.has(id)) throw new Error(`${file}: duplicate voice id ${id}`);
    seen.add(id);
    const name = String(item.name ?? "").trim();
    if (!name) throw new Error(`${file}: voice ${id} has no name`);
    const gender = String(item.gender ?? "");
    if (!GENDERS.has(gender)) throw new Error(`${file}: voice ${id} has an invalid gender`);
    const listed = (item.samples ?? {}) as Record<string, unknown>;
    const samples: Partial<Record<PreviewLanguage, string>> = {};
    for (const language of LANGUAGES) {
      const path = listed[language];
      if (typeof path === "string" && path.trim()) samples[language] = isAbsolute(path) ? path : resolve(root, path);
    }
    return { id, name, gender: gender as Gender, description: String(item.description ?? "").trim(), samples };
  });
}

export function previewUrl(voiceId: string): string {
  return `/voices/${encodeURIComponent(voiceId)}/preview`;
}

export function voiceViews(voices: Voice[]): VoiceView[] {
  return voices.map((voice) => ({ id: voice.id, name: voice.name, gender: voice.gender, description: voice.description, preview: previewUrl(voice.id) }));
}

export function pickVoice(voices: Voice[], taken: Iterable<string>, random: () => number = Math.random): string | null {
  if (voices.length === 0) return null;
  const used = new Set(taken);
  const free = voices.filter((voice) => !used.has(voice.id));
  const pool = free.length > 0 ? free : voices;
  const index = Math.min(pool.length - 1, Math.floor(random() * pool.length));
  return pool[index]!.id;
}

export function previewLanguage(value: string | null | undefined): PreviewLanguage {
  return value?.trim().toLowerCase() === "en" ? "en" : "ru";
}

export async function voicePreview(voices: Voice[], voice: VoiceProvider, home: string, voiceId: string, language: PreviewLanguage): Promise<Buffer | null> {
  const entry = voices.find((candidate) => candidate.id === voiceId);
  if (!entry) return null;
  const sample = entry.samples[language];
  if (sample) {
    const bytes = await readFile(sample).catch(() => null);
    if (bytes && bytes.length > 0) return bytes;
  }
  return cachedSpeech(voice, home, PREVIEW_TEXT[language], language, voiceId);
}
