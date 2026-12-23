import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BIRD_CSS } from "../web/src/brand/bird.ts";
import { prepareSvg } from "../web/src/brand/svg.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const OUTPUT = join(ROOT, "ios", "App", "Call", "CallFigure.html");

const ALLOWED = new Set(["avatar", "avatar-art", "avatar-placeholder", "call-avatar", "call-stage", "rings", "rings-phone", "rings-ring", "rings-figure", "ring", "r1", "r2", "arc", "ph-connecting", "ph-offline", "ph-listening", "ph-thinking", "ph-speaking", "ph-muted", "ph-nomic", "is-img"]);
const KEYFRAMES = new Set(["ping", "breathe", "arc-run", "tilt"]);
const PHONE_MEDIA = "@media (max-width: 760px)";
const REDUCED_MEDIA = "@media (prefers-reduced-motion: reduce)";

type Block = { prelude: string; body: string };

function blocks(css: string): Block[] {
  const out: Block[] = [];
  let index = 0;
  while (index < css.length) {
    const open = css.indexOf("{", index);
    if (open < 0) break;
    let depth = 1;
    let at = open + 1;
    while (at < css.length && depth > 0) {
      if (css[at] === "{") depth += 1;
      else if (css[at] === "}") depth -= 1;
      at += 1;
    }
    out.push({ prelude: css.slice(index, open).replace(/\/\*[\s\S]*?\*\//g, "").trim(), body: css.slice(open + 1, at - 1) });
    index = at;
  }
  return out;
}

function figureSelector(selector: string): boolean {
  const classes = [...selector.matchAll(/\.([a-z0-9-]+)/g)].map((match) => match[1]!);
  if (classes.length === 0 || !classes.every((name) => ALLOWED.has(name))) return false;
  if (classes.includes("call-stage") && !selector.includes(':not([data-amp="live"])')) return false;
  return true;
}

function rules(list: Block[]): string[] {
  return list.filter((block) => !block.prelude.startsWith("@") && block.prelude.split(",").every((selector) => figureSelector(selector.trim()))).map((block) => `${block.prelude}{${block.body.trim()}}`);
}

export function figureCss(styles: string): string {
  const out: string[] = [];
  const root = /:root\s*\{([^}]*)\}/.exec(styles)?.[1] ?? "";
  const easing = [...root.matchAll(/(--ease-[a-z]+)\s*:\s*([^;]+);/g)].map((match) => `${match[1]}:${match[2]!.trim()}`);
  out.push(`:root{${easing.join(";")}}`);
  for (const block of blocks(styles)) {
    if (block.prelude.startsWith("@keyframes")) {
      if (KEYFRAMES.has(block.prelude.slice("@keyframes".length).trim())) out.push(`${block.prelude}{${block.body.trim()}}`);
    } else if (block.prelude === PHONE_MEDIA) {
      out.push(...rules(blocks(block.body)));
    } else if (block.prelude === REDUCED_MEDIA) {
      const inner = rules(blocks(block.body));
      if (inner.length > 0) out.push(`${REDUCED_MEDIA}{${inner.join("")}}`);
    } else if (!block.prelude.startsWith("@")) {
      out.push(...rules([block]));
    }
  }
  return out.join("\n");
}

export function figureArt(artDir: string): { figures: Record<string, { body: string; ids: string[] }>; css: string[] } {
  const figures: Record<string, { body: string; ids: string[] }> = {};
  const css: string[] = [];
  for (const file of readdirSync(artDir).filter((name) => name.endsWith(".svg")).sort()) {
    const key = file.replace(/\.svg$/, "").toLowerCase();
    if (key === "logo" || key === "logo-dark" || key === "mark" || key === "mark-dark" || key === "app-icon") continue;
    const svg = prepareSvg(key, readFileSync(join(artDir, file), "utf8"));
    for (const style of svg.css) if (!css.includes(style)) css.push(style);
    figures[key] = { body: svg.body, ids: svg.ids };
  }
  return { figures, css };
}

export function motionScript(source: string): string {
  return stripTypeScriptTypes(source, { mode: "transform" }).replace(/^export /gm, "").trim();
}

export function birdScript(bird: string, svg: string): string {
  return ["const BIRD = (() => {", motionScript(svg), motionScript(bird), "return { birdSvg, parseLook, lookKey, prepareSvg, svgTint };", "})();"].join("\n");
}

const PAGE_SCRIPT = String.raw`
const ORB = { offline: "idle", connecting: "idle", listening: "listening", thinking: "thinking", speaking: "speaking", muted: "idle", nomic: "idle" };
const SIZES = { phone: { rings: 216, figure: 156 }, ring: { rings: 220, figure: 156 }, picker: { rings: 0, figure: 160 } };
const stage = document.getElementById("stage");
const fit = document.getElementById("fit");
const levels = { mic: 0, playback: 0 };
let shown = { agentId: null, variant: null, key: null, phase: "connecting" };
let lookShown = null;

function artFor(agentId, state) {
  const id = String(agentId || "").toLowerCase();
  for (const key of [id + "-" + state, id, id + "-avatar-" + state, id + "-avatar"]) if (FIGURES[key]) return key;
  return null;
}

function tintFor(agentId) {
  if (lookShown) return BIRD.svgTint(BIRD.birdSvg(lookShown, { figure: "avatar" }));
  const avatar = FIGURES[String(agentId || "").toLowerCase() + "-avatar"];
  return avatar ? BIRD.svgTint(avatar.body) : null;
}

function escapeText(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

function lookHtml(look, size, state) {
  const art = BIRD.prepareSvg("look", BIRD.birdSvg(look, { figure: "full", state }));
  return '<span class="avatar avatar-art avatar-full call-avatar" style="width:' + size + "px;height:" + size + 'px" data-state="' + state + '" data-art="look">' + art.body + "</span>";
}

function figureHtml(key, initials, size, state) {
  if (lookShown) return lookHtml(lookShown, size, state);
  if (!key) {
    const text = initials || "?";
    const font = Math.round(size * (text.length > 2 ? 0.31 : 0.36));
    return '<span class="avatar avatar-placeholder" style="width:' + size + "px;height:" + size + "px;font-size:" + font + 'px" data-state="' + state + '">' + escapeText(text) + "</span>";
  }
  return '<span class="avatar avatar-art avatar-full call-avatar" style="width:' + size + "px;height:" + size + 'px" data-state="' + state + '" data-art="' + key + '">' + FIGURES[key].body + "</span>";
}

function layout() {
  const side = Math.min(window.innerWidth, window.innerHeight);
  if (shown.variant === "picker") {
    const fill = side / SIZES.picker.figure;
    fit.style.transform = "scale(" + (Number.isFinite(fill) && fill > 0 ? Math.min(2, fill) : 1) + ")";
    return;
  }
  const size = SIZES[shown.variant || "phone"].rings;
  const scale = Math.min(1, side / (size * 1.12));
  fit.style.transform = "scale(" + (Number.isFinite(scale) && scale > 0 ? scale : 1) + ")";
}

function set(options) {
  const variant = SIZES[options.variant] ? options.variant : "phone";
  const phase = ORB[options.phase] ? options.phase : "connecting";
  const state = ORB[phase];
  const look = BIRD.parseLook(options.look);
  lookShown = look;
  const key = look ? "look:" + BIRD.lookKey(look) : artFor(options.agentId, state);
  const sizes = SIZES[variant];
  if (shown.agentId !== options.agentId || shown.variant !== variant || shown.key !== key) {
    if (variant === "picker") {
      fit.innerHTML = '<div class="picker" style="width:' + sizes.figure + "px;height:" + sizes.figure + 'px">' + figureHtml(key, options.initials, sizes.figure, state) + "</div>";
    } else {
      fit.innerHTML = '<div class="rings rings-' + variant + " ph-" + phase + '"><span class="ring r1"></span><span class="ring r2"></span><svg class="arc" viewBox="0 0 100 100" aria-hidden="true"><rect x="2.3" y="2.3" width="95.4" height="95.4" rx="29.6" pathLength="100"></rect></svg><span class="rings-figure">' + figureHtml(key, options.initials, sizes.figure, state) + "</span></div>";
    }
    shown = { agentId: options.agentId, variant, key, phase };
    layout();
  }
  const rings = fit.firstElementChild;
  if (rings && variant !== "picker") {
    rings.className = "rings rings-" + variant + " ph-" + phase;
    const tint = tintFor(options.agentId);
    if (tint) rings.style.setProperty("--ft", tint);
    else rings.style.removeProperty("--ft");
  }
  const avatar = fit.querySelector(".avatar");
  if (avatar) avatar.dataset.state = state;
  const svg = fit.querySelector(".call-avatar > svg");
  if (svg) svg.dataset.state = state;
  shown.phase = phase;
  stage.dataset.phase = phase;
}

window.crewStage = {
  set,
  levels(mic, playback) {
    levels.mic = Number(mic) || 0;
    levels.playback = Number(playback) || 0;
  },
};
window.addEventListener("resize", layout);
if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
  stage.style.setProperty("--level", "0");
  stage.style.setProperty("--amp", "0");
} else {
  runFigureMotion(stage, () => ({ mic: levels.mic, playback: levels.playback, speaking: shown.phase === "speaking" }));
}
set({ agentId: null, initials: "", phase: "connecting", variant: "phone" });
`;

export function buildCallFigure(root = ROOT): string {
  const styles = readFileSync(join(root, "web", "src", "styles.css"), "utf8");
  const { figures, css } = figureArt(join(root, "web", "src", "brand", "art"));
  const motion = motionScript(readFileSync(join(root, "web", "src", "figureMotion.ts"), "utf8"));
  const bird = birdScript(readFileSync(join(root, "web", "src", "brand", "bird.ts"), "utf8"), readFileSync(join(root, "web", "src", "brand", "svg.ts"), "utf8"));
  const page = [
    "<!doctype html>",
    '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">',
    "<style>",
    "html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}",
    "#stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;--level:0;--amp:0;--rc:255,255,255;color:#fff;font-family:-apple-system,system-ui,sans-serif}",
    "#fit{display:flex;align-items:center;justify-content:center;transform-origin:center}",
    figureCss(styles),
    ...css,
    BIRD_CSS,
    "</style></head><body>",
    '<div id="stage" class="call-stage"><div id="fit"></div></div>',
    "<script>",
    `const FIGURES = ${JSON.stringify(figures).replace(/</g, "\\u003c")};`,
    motion,
    bird,
    PAGE_SCRIPT.trim(),
    "</script></body></html>",
    "",
  ];
  return page.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(OUTPUT, buildCallFigure());
  console.log(`wrote ${OUTPUT}`);
}
