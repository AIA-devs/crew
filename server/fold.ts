const FOLDED = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

export function fold(text: string): string {
  return text.replace(FOLDED, " ").replace(/[«»]/g, '"').replace(/\s+/g, " ").trim();
}

export function flat(text: string, max: number): string {
  const one = fold(text);
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}
