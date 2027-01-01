import { normalizeLanguage } from "./language.ts";
import { stripControl } from "../protocol.ts";
import { splitSentences, type SpeechChunk } from "./provider.ts";
import { WAV_MIME, wavMs } from "./wav.ts";

export type Part = { text: string; fixed: boolean };
export type PartTimes = { chars: number; mime: string | null; requestedAt: number; firstAt: number | null; doneAt: number | null; audioMs: number; chunks: number };

const TRAILING = new Set(["и", "а", "но", "или", "что", "чтобы", "чтоб", "по", "в", "во", "на", "с", "со", "к", "ко", "у", "о", "об", "для", "про", "за", "от", "до", "из", "ну", "вот", "это", "типа", "короче", "значит", "если", "когда", "потому", "как", "the", "and", "but", "or", "to", "of", "so", "because", "that", "with"]);
const FILLER = /^(э+|э-э(-э)*|м+|мм+|эм+|ну+|вот+|вооот|uh+|um+|erm|hmm+)$/u;
const MS_PER_CHAR = 75;
const MIN_PART_MS = 600;
const MP3_KBPS = 128;
const CYRILLIC_LANGUAGES = new Set(["ru", "uk", "be", "bg", "sr", "mk", "kk", "ky", "tg", "mn"]);

export function unfinished(text: string, turnProbability?: number): boolean {
  if (typeof turnProbability === "number") {
    if (turnProbability < 0.35) return true;
    if (turnProbability >= 0.6) return false;
  }
  const trimmed = text.trim();
  if (/(--|-|—|…|\.\.\.|,)$/u.test(trimmed)) return true;
  if (/[.!?]$/u.test(trimmed)) return false;
  const last = (trimmed.toLowerCase().replace(/ё/g, "е").match(/[\p{L}-]+/gu) ?? []).at(-1) ?? "";
  if (FILLER.test(last) || TRAILING.has(last)) return true;
  return /([аеиоуыэюяaeiou])\1{2,}$/u.test(last);
}

export function joinPieces(first: string, next: string): string {
  return `${first.trim().replace(/(\s*(--|—|-|…|\.\.\.))+$/u, "")} ${next.trim()}`.trim();
}

export function cleanReply(text: string): { said: string; hangup: boolean } {
  const { text: said, hangup } = stripControl(text);
  return { said, hangup };
}

export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, "")
    .replace(/^\s*#+\s*/gm, "")
    .replace(/[*_`~]+/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

export function speechLanguage(text: string, heard: string | null): string {
  if (/\p{Script=Cyrillic}/u.test(text)) return /[іїєґІЇЄҐ]/u.test(text) ? "uk" : "ru";
  const known = normalizeLanguage(heard);
  if (known && !CYRILLIC_LANGUAGES.has(known)) return known;
  return "en";
}

export function phraseLanguage(language: string | null): "ru" | "en" {
  return normalizeLanguage(language) === "en" ? "en" : "ru";
}

export function textLanguage(text: string | null): "ru" | "en" {
  if (!text || /\p{Script=Cyrillic}/u.test(text)) return "ru";
  return /\p{Script=Latin}/u.test(text) ? "en" : "ru";
}

export function meaningful(text: string): boolean {
  const bare = text.replace(/\([^)]*\)|\[[^\]]*\]/g, "").replace(/[^\p{L}\p{N}]/gu, "");
  return bare.length > 1;
}

export function words(text: string): string[] {
  return text.toLowerCase().replace(/ё/g, "е").match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function commonLength(a: string[], b: string[]): number {
  let previous = new Array<number>(b.length + 1).fill(0);
  for (const left of a) {
    const current = new Array<number>(b.length + 1).fill(0);
    for (let index = 1; index <= b.length; index += 1) {
      current[index] = left === b[index - 1] ? previous[index - 1]! + 1 : Math.max(previous[index]!, current[index - 1]!);
    }
    previous = current;
  }
  return previous[b.length]!;
}

export function plan(text: string): Part[] {
  return splitSentences(speakable(text)).map((sentence) => ({ text: sentence, fixed: false }));
}

export function estimateMs(text: string, rate = 1): number {
  return Math.max(MIN_PART_MS, text.length * MS_PER_CHAR) / rate;
}

export function chunkMs(chunk: SpeechChunk): number {
  return chunk.mime === WAV_MIME ? wavMs(chunk.bytes) : (chunk.bytes.length * 8) / MP3_KBPS;
}

export async function* timed(source: AsyncIterable<SpeechChunk>, times: PartTimes): AsyncGenerator<SpeechChunk> {
  try {
    for await (const chunk of source) {
      times.firstAt ??= Date.now();
      times.mime ??= chunk.mime;
      times.chunks += 1;
      times.audioMs += chunkMs(chunk);
      yield chunk;
    }
  } finally {
    times.doneAt = Date.now();
  }
}

export function rounded(value: number): number | null {
  return Number.isFinite(value) ? Math.round(value) : null;
}

export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}
