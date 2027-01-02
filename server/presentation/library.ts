import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "../errors.ts";
import { layout, nodeKind, sublabel } from "./scene.ts";
import { checkSvg } from "../sheet/svg.ts";

const SIZES = { node: [200, 100], decision: [200, 144], arrow: [160, 0], stack: [180, 130], bar: [240, 56], flow: [160, 0] } as const;
const TONES = ["ink", "c1", "c2", "c3", "c4", "mute"];
const PART_FIELDS = ["shape", "x", "y", "w", "h", "tone"];
const CAPACITY = 128;
const MAX_BYTES = 128 * 1024;
type Shape = keyof typeof SIZES;
type Part = { shape: Shape; x: number; y: number; w: number; h: number; tone: string };
type Definition = { parts: Part[] };

function fields(input: unknown, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !allowed.includes(key))) {
    throw new UserError(`Allowed visual fields: ${allowed.join(", ")}.`);
  }
  return input as Record<string, unknown>;
}

function dimension(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new UserError("Use integer dimensions inside the 1200 × 750 canvas.");
  return value;
}

function color(value: unknown = "ink"): string {
  if (typeof value !== "string" || !TONES.includes(value)) throw new UserError("Use a theme tone: ink, c1, c2, c3, c4 or mute.");
  return value;
}

function part(value: unknown): Part {
  const item = fields(value, PART_FIELDS);
  if (typeof item.shape !== "string" || !Object.hasOwn(SIZES, item.shape)) throw new UserError("Choose a built-in shape.");
  const shape = item.shape as Shape;
  const [width, height] = SIZES[shape];
  const line = shape === "arrow" || shape === "flow";
  const x = dimension(item.x, 0, 0, 1200);
  const y = dimension(item.y, 0, 0, 750);
  const w = dimension(item.w, width, line ? -1200 : 1, 1200);
  const h = dimension(item.h, height, line ? -750 : 1, 750);
  return { shape, x, y, w, h, tone: color(item.tone) };
}

function fit({ x, y, w, h }: Part): void {
  if ((!w && !h) || x > 1200 || y > 750 || x + w < 0 || x + w > 1200 || y + h < 0 || y + h > 750) throw new UserError("Fit every shape inside the 1200 × 750 canvas.");
}

function definition(input: unknown): Definition {
  const { parts } = fields(input, ["parts"]);
  if (!Array.isArray(parts) || !parts.length || parts.length > 12) throw new UserError("Save between one and twelve shapes.");
  const parsed = Array.from(parts, part);
  parsed.forEach(fit);
  return { parts: parsed };
}

function keyOf(item: Definition): string {
  return `v-${createHash("sha256").update(JSON.stringify(item)).digest("hex").slice(0, 20)}`;
}

function text(value: unknown): string {
  if (typeof value !== "string" || value.length > 72 || [...value].length > 36) throw new UserError("Keep each visual label to 36 characters.");
  return value.trim().replace(/\s+/gu, " ").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function draw({ shape, x, y, w, h, tone }: Part, label: string, override?: string, kind?: string, detail?: unknown): string {
  const line = shape === "arrow" || shape === "flow";
  const cx = x + w / 2;
  const cy = y + h / 2;
  const right = x + w;
  const bottom = y + h;
  const rim = Math.min(20, h / 6);
  let body: string;
  if (line) {
    body = `<path class="${shape === "flow" ? "arrow flow" : "arrow"}" d="M${x} ${y}l${w} ${h}"/>`;
  } else if (shape === "decision") {
    body = `<path class="line" d="M${cx} ${y}L${right} ${cy} ${cx} ${bottom} ${x} ${cy}Z"/>`;
  } else if (shape === "stack") {
    body = `<path class="line" d="M${x} ${y + rim}a${w / 2} ${rim} 0 1 1 ${w} 0v${h - 2 * rim}a${w / 2} ${rim} 0 0 1 ${-w} 0ZM${x} ${y + rim}a${w / 2} ${rim} 0 0 0 ${w} 0"/>`;
  } else {
    body = `<rect class="${shape === "bar" ? "soft" : "box"}" x="${x}" y="${y}" width="${w}" height="${h}"/>`;
  }
  if (detail !== undefined && !label) throw new UserError("Supply the main label with a sublabel.");
  if (label) {
    const vertical = line && Math.abs(h) > Math.abs(w);
    const side = cx < 960 ? 1 : -1;
    const shift = vertical ? side * 126 : 0;
    const labelX = cx + shift;
    const labelY = line ? Math.min(714, Math.max(36, cy + (vertical ? side * 36 : cy >= 88 ? -52 : 52))) : cy + (shape === "stack" ? rim / 2 : 0);
    const space = line ? (vertical ? 196 : Math.max(140, Math.abs(w) - 16)) : shape === "decision" ? w * .68 : w - 24;
    const fit = Math.floor(Math.min(space, 2 * Math.min(labelX, 1200 - labelX) - 16));
    const scale = Math.min(1, h / 100);
    const sub = sublabel(detail, cx, cy + 26 * scale, fit, scale);
    const size = sub ? 42 * scale : line || h >= 56 ? 48 : 38;
    body += `<text class="${line ? "s" : "t"}" x="${labelX}" y="${sub ? cy - 18 * scale : labelY}" font-size="${size}" data-fit="${fit}">${label}</text>` + sub;
  }
  const shade = override ?? tone;
  const attrs = `data-object="${shape}"` + (kind ? ` data-kind="${kind}"` : "") + (shade !== "ink" ? ` data-tone="${shade}"` : "");
  body = label ? `<g ${attrs}>${body}</g>` : body.replace(" ", ` ${attrs} `);
  return shade === "ink" ? body : `<g class="${shade}">${body}</g>`;
}

function checked(svg: string): string {
  if (Buffer.byteLength(svg) > 16384 || !checkSvg(svg).ok) throw new UserError("Use short, plain labels.");
  return svg;
}

export class VisualLibrary {
  private readonly path: string;
  private readonly home: string;
  private objects = new Map<string, Definition>();
  private version: string | null = null;

  constructor(home: string) {
    this.home = home;
    this.path = join(home, "visual-library.json");
  }

  private read(): Map<string, Definition> {
    try {
      const file = lstatSync(this.path, { throwIfNoEntry: false });
      if (!file) {
        this.objects.clear();
        this.version = null;
        return this.objects;
      }
      if (!file.isFile() || file.size > MAX_BYTES) throw new Error();
      const version = `${file.ino}-${file.ctimeMs}-${file.size}`;
      if (this.version === version) return this.objects;
      const data: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      if (!Array.isArray(data) || data.length > CAPACITY) throw new Error();
      const validated = new Map<string, Definition>();
      for (const raw of data) {
        const item = definition(raw);
        validated.set(keyOf(item), item);
      }
      this.objects = validated;
      this.version = version;
      return validated;
    } catch {
      throw new UserError("Cannot load this visual library.", 500);
    }
  }

  exportDefinitions(): unknown[] {
    return structuredClone([...this.read().values()]);
  }

  list(query = ""): string {
    if (typeof query !== "string" || query.length > 128) throw new UserError("Use a short visual search.");
    const words = query.toLowerCase().trim().split(/\s+/);
    const entries = Object.keys(SIZES);
    for (const [key, { parts }] of this.read()) entries.push(`${key} ${parts.map((p) => p.shape).join(" ")}`);
    return entries.filter((entry) => words.every((word) => entry.includes(word))).join("\n");
  }

  save(input: unknown): string {
    return this.importDefinitions([input])[0]!;
  }

  importDefinitions(input: unknown): string[] {
    if (!Array.isArray(input) || input.length > CAPACITY) throw new UserError("Supply at most 128 visual objects.");
    const definitions = Array.from(input, definition);
    const keys = definitions.map(keyOf);
    const objects = this.read();
    const merged = new Map(objects);
    definitions.forEach((item, index) => merged.set(keys[index]!, item));
    if (merged.size === objects.size) return keys;
    const json = JSON.stringify([...merged.values()]);
    if (merged.size > CAPACITY || Buffer.byteLength(json) > MAX_BYTES) throw new UserError("The visual library is full.", 409);
    const tmp = `${this.path}.${randomUUID()}.tmp`;
    try {
      mkdirSync(this.home, { recursive: true, mode: 0o700 });
      writeFileSync(tmp, json, { flag: "wx", mode: 0o600 });
      renameSync(tmp, this.path);
    } catch {
      try { rmSync(tmp, { force: true }); } catch {}
      throw new UserError("Cannot save this visual library.", 500);
    }
    return keys;
  }

  render(key: string, params: unknown = {}): string {
    if (typeof key !== "string" || key.length > 64) throw new UserError("Choose a visual key.");
    const scene = layout(key, params);
    if (scene !== null) return checked(scene);
    const builtIn = Object.hasOwn(SIZES, key);
    const allowed = ["x", "y", "scale", "tone", "label", "labels"];
    if (builtIn) allowed.push("w", "h");
    if (key === "node") allowed.push("kind", "sublabel");
    const options = fields(params, allowed);
    const x = dimension(options.x, 0, 0, 1200);
    const y = dimension(options.y, 0, 0, 750);
    const scale = options.scale === undefined ? 1 : options.scale;
    if (typeof scale !== "number" || !Number.isFinite(scale) || scale < 0.1 || scale > 4) throw new UserError("Use a visual scale between 0.1 and 4.");
    const tone = options.tone === undefined ? undefined : color(options.tone);
    const parts = builtIn ? [part({ shape: key, x, y, w: options.w, h: options.h })] : this.read().get(key)?.parts;
    if (!parts) throw new UserError("Unknown visual key.", 404);
    const labels = options.labels === undefined ? (options.label === undefined ? [] : [options.label]) : options.labels;
    if (!Array.isArray(labels) || labels.length > parts.length || (options.label !== undefined && options.labels !== undefined)) {
      throw new UserError("Use one label or a list of labels in shape order.");
    }
    const svg = parts.map((p, index) => {
      const placed = { ...p, x: builtIn ? x : x + p.x * scale, y: builtIn ? y : y + p.y * scale, w: p.w * scale, h: p.h * scale };
      fit(placed);
      return draw(placed, index < labels.length ? text(labels[index]) : "", tone, nodeKind(options.kind), options.sublabel);
    }).join("");
    return checked(svg);
  }
}
