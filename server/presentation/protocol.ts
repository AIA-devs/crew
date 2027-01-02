import { checkSvg, svgElements } from "../sheet/svg.ts";

type Fields = Record<string, unknown>;
function fields(value: unknown, keys: string[]): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every((key) => keys.includes(key));
}

function name(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,31}$/.test(value);
}

function title(value: unknown) {
  return typeof value === "string" && value.length <= 160;
}

function layer(value: unknown): value is { id: string; svg: string } {
  return fields(value, ["id", "svg", "at"]) && name(value.id) && Number.isSafeInteger(value.at) &&
    typeof value.svg === "string" && Buffer.byteLength(value.svg) <= 16384 && checkSvg(value.svg).ok;
}

function sheet(value: unknown): boolean {
  if (!fields(value, ["kind", "title", "layers", "focus"]) || value.kind !== "drawing" || !title(value.title) ||
      !Array.isArray(value.layers) || value.layers.length > 120) return false;
  const ids = new Set<string>();
  let bytes = 0;
  let elements = 0;
  for (const entry of value.layers) {
    if (!layer(entry) || ids.has(entry.id)) return false;
    ids.add(entry.id);
    bytes += Buffer.byteLength(entry.svg);
    elements += svgElements(entry.svg);
    if (bytes > 524288 || elements > 4000) return false;
  }
  return value.focus === null || (name(value.focus) && ids.has(value.focus));
}

function operation(value: unknown) {
  if (!fields(value, ["kind", "id", "ids", "layer", "title"])) return false;
  switch (value.kind) {
    case "clear": return fields(value, ["kind"]);
    case "title": return fields(value, ["kind", "title"]) && title(value.title);
    case "focus": return fields(value, ["kind", "id"]) && (name(value.id) || value.id === null);
    case "erase": return fields(value, ["kind", "ids"]) && Array.isArray(value.ids) && value.ids.length <= 120 && value.ids.every(name);
    case "add":
    case "replace": return fields(value, ["kind", "layer"]) && layer(value.layer);
    default: return false;
  }
}

export type DemoInput = { epoch: number } & (
  | { op: "take" | "release" | "back" | "forward" }
  | { op: "click"; x: number; y: number }
  | { op: "scroll"; x: number; y: number; dy: number }
  | { op: "fill"; field: number; value: string }
);

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function validDemoInput(value: unknown): value is DemoInput {
  const base = ["epoch", "op"];
  if (!fields(value, [...base, "x", "y", "dy", "field", "value"]) || !positive(value.epoch)) return false;
  switch (value.op) {
    case "take": case "release": case "back": case "forward": return fields(value, base);
    case "fill": return fields(value, [...base, "field", "value"]) && positive(value.field) &&
      typeof value.value === "string" && value.value.length <= 256 && !value.value.includes("\0");
    case "click": case "scroll":
      if (typeof value.x !== "number" || !Number.isInteger(value.x) || value.x < 0 || value.x >= 960 ||
          typeof value.y !== "number" || !Number.isInteger(value.y) || value.y < 0 || value.y >= 600) return false;
      return value.op === "click" ? fields(value, [...base, "x", "y"]) : fields(value, [...base, "x", "y", "dy"]) &&
        typeof value.dy === "number" && Number.isInteger(value.dy) && value.dy !== 0 && Math.abs(value.dy) <= 1200;
    default: return false;
  }
}

export function validLocalData(value: unknown, output = false): value is Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { epoch, op } = value as Fields;
  const kinds = output ? ["bind", "run", "state", "back", "forward", "cancel", "response", "denied"]
    : ["ready", "edited", "active", "request", "loaded", "failed", "view", "take", "release", "back", "forward", "result"];
  return positive(epoch) && typeof op === "string" && kinds.includes(op) && Buffer.byteLength(JSON.stringify(value)) <= 160 * 1024;
}

function demo(value: unknown) {
  if (fields(value, ["local", "action", "paused", "caller", "epoch", "jpeg"]) && value.local === true) {
    return title(value.action) && typeof value.paused === "boolean" && typeof value.caller === "boolean" && positive(value.epoch) && value.jpeg === "";
  }
  if (!fields(value, ["action", "paused", "cursor", "jpeg", "caller", "epoch", "field", "fieldRules"]) || typeof value.paused !== "boolean" ||
      !title(value.action) || typeof value.jpeg !== "string" || value.jpeg.length > 700000 ||
      (value.jpeg && (!value.jpeg.startsWith("/9j/") || !/^[a-zA-Z0-9+/]+=*$/.test(value.jpeg)))) return false;
  if (value.epoch !== undefined || value.caller !== undefined || value.field !== undefined) {
    if (!positive(value.epoch) || typeof value.caller !== "boolean" ||
        (value.field !== undefined && (!value.caller || value.paused || !positive(value.field)))) return false;
  }
  const rules = value.fieldRules;
  if (rules !== undefined && (value.field === undefined || !fields(rules, ["maxLength", "numeric"]) ||
      typeof rules.numeric !== "boolean" || typeof rules.maxLength !== "number" ||
      !Number.isInteger(rules.maxLength) || rules.maxLength < 0 || rules.maxLength > 256)) return false;
  const p = value.cursor;
  return p === undefined || (fields(p, ["x", "y", "click"]) && Number.isSafeInteger(p.click) &&
    typeof p.x === "number" && p.x >= 0 && p.x <= 960 && typeof p.y === "number" && p.y >= 0 && p.y <= 600);
}

export function validPresentation(frame: unknown): boolean {
  if (fields(frame, ["t", "callId", "agentId", "id", "floorVersion", "data"]) && frame.t === "call.demo") {
    return typeof frame.id === "string" && frame.id.length > 0 && frame.id.length <= 64 && validLocalData(frame.data, true);
  }
  if (!fields(frame, ["t", "callId", "agentId", "floorVersion", "id", "rev", "event", "title", "kind", "item", "sheet", "demo", "op"])) return false;
  if (frame.t !== "call.presentation" || typeof frame.id !== "string" || frame.id.length > 64 || !title(frame.title) ||
      typeof frame.rev !== "number" || !Number.isSafeInteger(frame.rev) || frame.rev < 0 ||
      (frame.item !== undefined && !Number.isSafeInteger(frame.item))) return false;
  if (frame.event === "end") return !frame.demo && !frame.sheet && !frame.op;
  if (!frame.id || !frame.rev || typeof frame.event !== "string" || !["start", "update", "snapshot"].includes(frame.event)) return false;
  if (frame.kind === "demo") return !frame.sheet && !frame.op && demo(frame.demo);
  if (frame.kind !== "drawing" || frame.demo) return false;
  return frame.event === "update" ? !frame.sheet && operation(frame.op) : !frame.op && sheet(frame.sheet);
}
