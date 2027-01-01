import { UserError } from "../errors.ts";
import { checkSvg, svgElements } from "../sheet/svg.ts";

export type Layer = { id: string; svg: string; at: number };
export type Drawing = { kind: "drawing"; title: string; layers: Layer[]; focus: string | null };
export type DrawOp =
  | { kind: "add" | "replace"; layer: Layer }
  | { kind: "title"; title: string }
  | { kind: "focus"; id: string | null }
  | { kind: "erase"; ids: string[] }
  | { kind: "clear" };

function title(value: unknown): string {
  if (value != null && typeof value !== "string") throw new UserError("Supply a drawing title.");
  return [...(value ?? "").replace(/\s+/g, " ").trim()].slice(0, 80).join("") || "Drawing";
}

export class Board {
  sheet: Drawing;
  private next = 1;

  constructor(name: unknown) {
    this.sheet = { kind: "drawing", title: title(name), layers: [], focus: null };
  }

  copy(): Board {
    const board = new Board(this.sheet.title);
    board.sheet = { ...this.sheet, layers: this.sheet.layers.slice() };
    board.next = this.next;
    return board;
  }

  draw(body: Record<string, unknown>): DrawOp {
    const { layers, focus } = this.sheet;
    const known = (id: unknown): string => {
      if (typeof id !== "string" || !layers.some((layer) => layer.id === id)) throw new UserError("Unknown drawing layer.");
      return id;
    };
    switch (body.op) {
      case "focus": {
        const id = body.id === null ? null : known(body.id);
        this.sheet.focus = id;
        return { kind: "focus", id };
      }
      case "title":
        this.sheet.title = title(body.title);
        return { kind: "title", title: this.sheet.title };
      case "clear":
        this.sheet.layers = [];
        this.sheet.focus = null;
        return { kind: "clear" };
      case "erase": {
        if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 120) throw new UserError("Supply layer names to erase.");
        const ids = body.ids.map(known);
        this.sheet.layers = layers.filter((layer) => !ids.includes(layer.id));
        if (focus && ids.includes(focus)) this.sheet.focus = null;
        return { kind: "erase", ids };
      }
      case "add":
        return this.add(body.svg, body.as);
      default:
        throw new UserError("Unknown drawing operation.");
    }
  }

  private add(svg: unknown, name: unknown): DrawOp {
    if (typeof svg !== "string" || !svg.trim() || Buffer.byteLength(svg) > 16384) throw new UserError("Supply a plain SVG layer of at most 16 KiB.");
    const checked = checkSvg(svg);
    if (!checked.ok) throw new UserError("limit" in checked ? "Use fewer, less deeply nested SVG shapes and put words in text elements." : `Not allowed in a drawing: ${checked.what.slice(0, 80)}`);
    const layers = this.sheet.layers;
    if (name == null) {
      do name = `l${this.next++}`;
      while (layers.some((layer) => layer.id === name));
    }
    if (typeof name !== "string" || name === "off" || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)) throw new UserError("Choose a short lowercase layer name.");
    const index = layers.findIndex((layer) => layer.id === name);
    let bytes = Buffer.byteLength(svg);
    let elements = svgElements(svg);
    for (const layer of layers) {
      if (layer.id === name) continue;
      bytes += Buffer.byteLength(layer.svg);
      elements += svgElements(layer.svg);
    }
    if (bytes > 524288 || elements > 4000 || (index < 0 && layers.length >= 120)) throw new UserError("Drawing full. Start a new drawing.");
    const layer = { id: name, svg, at: Date.now() };
    if (index >= 0) {
      layers[index] = layer;
      return { kind: "replace", layer };
    }
    this.sheet.focus = null;
    layers.push(layer);
    return { kind: "add", layer };
  }
}
