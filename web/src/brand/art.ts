import { BIRD_CSS, birdSvg, lookKey, type Look } from "./bird.ts";
import { prepareSvg, svgTint } from "./svg.ts";

const svgFiles = import.meta.glob("./art/*.svg", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const imageFiles = import.meta.glob("./art/*.{png,webp,jpg,jpeg,gif,avif}", { query: "?url", import: "default", eager: true }) as Record<string, string>;

export type Figure = "avatar" | "full";
export type ArtState = "idle" | "listening" | "thinking" | "speaking";

type Svg = { kind: "svg"; key: string; body: string; ids: string[]; ratio: number };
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
  const { body, ids, ratio, css } = prepareSvg(key, raw);
  for (const style of css) styles.add(style);
  return { kind: "svg", key, body, ids, ratio };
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

const added = new Set<string>();

function injectStyles(): void {
  if (typeof document === "undefined") return;
  if (injected && added.size === styles.size) return;
  injected = true;
  for (const css of styles) {
    if (added.has(css)) continue;
    added.add(css);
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

const birds = new Map<string, Svg>();

export function lookArt(look: Look, figure: Figure): Svg {
  const key = `look-${lookKey(look)}-${figure}`;
  let art = birds.get(key);
  if (!art) {
    styles.add(BIRD_CSS);
    art = prepare(key, birdSvg(look, { figure, css: false }));
    birds.set(key, art);
  }
  return art;
}

export function agentTint(agentId: string, look: Look | null): string | null {
  const art = look ? lookArt(look, "avatar") : agentArt(agentId, "avatar", "idle");
  return art?.kind === "svg" ? svgTint(art.body) : null;
}

export function logoArt(kind: "lockup" | "mark", dark: boolean): Art | null {
  if (kind === "mark") return first(dark ? ["mark-dark", "mark"] : ["mark"]);
  return first(dark ? ["logo-dark", "logo"] : ["logo"]);
}

export type { Art, Image as ImageArt, Svg as SvgArt };
