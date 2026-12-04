export const AGENT_NAME_MAX = 32;
export const AGENT_AREA_MAX = 4000;
export const AGENT_PERSONA_MAX = 1500;
export const AGENT_ID_MAX = 40;

const CYRILLIC: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
  і: "i",
  ї: "yi",
  є: "ye",
  ґ: "g",
  ў: "u",
};

export function cleanAgentName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function agentNameValid(name: string): boolean {
  const length = [...name].length;
  return length >= 1 && length <= AGENT_NAME_MAX;
}

export function agentSlug(name: string): string {
  let out = "";
  for (const char of name.toLowerCase()) {
    const latin = CYRILLIC[char];
    if (latin !== undefined) out += latin;
    else if (/^[a-z0-9]$/.test(char)) out += char;
    else out += "-";
  }
  return out.replace(/-+/g, "-").replace(/^-+/, "").slice(0, AGENT_ID_MAX).replace(/-+$/, "");
}
