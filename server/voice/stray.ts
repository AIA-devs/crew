export type PhraseSound = { level: number | null; usual: number | null; background: number; voices: number; voiced: boolean };

const SCRIPTS = ["Latin", "Cyrillic", "Greek", "Armenian", "Georgian", "Hebrew", "Arabic", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Thai", "Lao", "Khmer", "Myanmar", "Tibetan", "Ethiopic", "Hangul", "Hiragana", "Katakana", "Han"].map((name) => ({ name, has: new RegExp(`\\p{Script=${name}}`, "u") }));

function scripts(text: string): Set<string> {
  return new Set((text.match(/\p{L}/gu) ?? []).map((letter) => SCRIPTS.find((script) => script.has.test(letter))?.name ?? "other"));
}

export function readSound(value: unknown): PhraseSound | null {
  if (typeof value !== "object" || value === null) return null;
  const { level, usual, background, voices, voiced } = value as Record<string, unknown>;
  const number = (entry: unknown) => (typeof entry === "number" && Number.isFinite(entry) ? entry : null);
  const place = number(background);
  if (place === null || typeof voiced !== "boolean") return null;
  return { level: number(level), usual: number(usual), background: place, voices: number(voices) ?? 0, voiced };
}

export function isNoise(text: string, sound: PhraseSound | null, spoken: string[]): boolean {
  if (sound === null || sound.voiced || spoken.length === 0) return false;
  const known = new Set(["Latin", "Cyrillic", ...scripts(spoken.join(" "))]);
  const used = [...scripts(text)];
  return used.length > 0 && used.every((script) => !known.has(script));
}
