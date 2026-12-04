const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p",
  р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
  і: "i", ї: "yi", є: "ye", ґ: "g", ў: "u"
};

export const AGENT_NAME_MAX = 32;
export const AGENT_AREA_MAX = 4000;
export const AGENT_PERSONA_MAX = 1500;
const SLUG_MAX = 40;

export function foldName(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

export function folderSlug(name: string): string {
  const latin = [...foldName(name).toLowerCase()].map((ch) => CYRILLIC[ch] ?? ch).join("");
  return latin
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, "");
}

export function agentFolder(projectsDir: string, slug: string): string {
  const dir = projectsDir.replace(/\/+$/, "");
  return `${dir || "/"}${dir ? "/" : ""}${slug}`;
}
