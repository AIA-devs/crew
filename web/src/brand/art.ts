const svgFiles = import.meta.glob("./art/*.svg", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const imageFiles = import.meta.glob("./art/*.{png,webp,jpg,jpeg,gif,avif}", { query: "?url", import: "default", eager: true }) as Record<string, string>;

export type Figure = "avatar" | "full";
export type ArtState = "idle" | "listening" | "thinking" | "speaking";

type Svg = { kind: "svg"; key: string; body: string; ids: string[]; ratio: number; color: string | null };
type Image = { kind: "img"; key: string; url: string };
type Art = Svg | Image;

const arts = new Map<string, Art>();
const styles = new Set<string>();

function baseName(path: string): string {
  return path
    .split("/")
    .pop()!
    .replace(/\.[^.]+$/, "")
    .toLowerCase();
}

function prepare(key: string, raw: string): Svg {
  let body = raw
    .replace(/<\?xml[^>]*\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .trim();
  body = body.replace(/<style[^>]*>(?:\s*<!\[CDATA\[)?([\s\S]*?)(?:\]\]>\s*)?<\/style>/g, (_all, css: string) => {
    styles.add(css.replace(/\[data-agent\b/g, "[data-figure"));
    return "";
  });
  body = body.replace(/\sdata-agent=/g, " data-figure=");
  const open = /^<svg\b[^>]*>/.exec(body)?.[0] ?? "";
  const viewBox = /viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/.exec(open);
  const ratio = viewBox ? Number(viewBox[1]) / Number(viewBox[2]) : 1;
  const cleaned = open
    .replace(/\s(?:role|aria-label|width|height)="[^"]*"/g, "")
    .replace(/^<svg/, '<svg width="100%" height="100%" aria-hidden="true" focusable="false"');
  body = cleaned + body.slice(open.length);
  const ids = [...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const color = /style="[^"]*\bcolor:\s*(#[0-9a-fA-F]{3,8})/.exec(open)?.[1] ?? /class="bg"[^>]*fill="(#[0-9a-fA-F]{3,8})"/.exec(body)?.[1] ?? null;
  return { kind: "svg", key, body, ids, ratio: Number.isFinite(ratio) && ratio > 0 ? ratio : 1, color };
}

for (const [path, url] of Object.entries(imageFiles)) {
  const key = baseName(path);
  arts.set(key, { kind: "img", key, url });
}
for (const [path, raw] of Object.entries(svgFiles)) {
  const key = baseName(path);
  arts.set(key, prepare(key, raw));
}

let injected = false;

function injectStyles(): void {
  if (injected || typeof document === "undefined") return;
  injected = true;
  for (const css of styles) {
    const el = document.createElement("style");
    el.dataset.brand = "";
    el.textContent = css;
    document.head.appendChild(el);
  }
}

let counter = 0;

export function instantiate(art: Svg): string {
  injectStyles();
  if (art.ids.length === 0) return art.body;
  const suffix = `-u${++counter}`;
  let out = art.body;
  for (const id of art.ids) out = out.split(`"${id}"`).join(`"${id}${suffix}"`).split(`#${id})`).join(`#${id}${suffix})`).split(`"#${id}"`).join(`"#${id}${suffix}"`);
  return out;
}

function first(names: string[]): Art | null {
  for (const n of names) {
    const art = arts.get(n);
    if (art) return art;
  }
  return null;
}

export function agentArt(agentId: string, figure: Figure, state: ArtState): Art | null {
  const id = agentId.toLowerCase();
  const avatar = [`${id}-avatar-${state}`, `${id}-avatar`];
  const full = [`${id}-${state}`, id];
  return first(figure === "avatar" ? [...avatar, ...full] : [...full, ...avatar]);
}

export function agentColor(agentId: string): string | null {
  const art = agentArt(agentId, "avatar", "idle");
  return art?.kind === "svg" ? art.color : null;
}

export function logoArt(kind: "lockup" | "mark", dark: boolean): Art | null {
  if (kind === "mark") return first(dark ? ["mark-dark", "mark"] : ["mark"]);
  return first(dark ? ["logo-dark", "logo"] : ["logo"]);
}

export type { Art, Image as ImageArt, Svg as SvgArt };
