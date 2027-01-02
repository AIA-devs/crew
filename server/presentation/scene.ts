import { UserError } from "../errors.ts";
import { svgAttributeProblem } from "../sheet/svg.ts";

type Options = Record<string, unknown>;
type Point = { x: number; y: number };
type NodeSpec = { label: string; kind?: string; sublabel?: unknown; inside?: NodeSpec[] };
type Parent = { id: number; label: string };
const KINDS = ["user", "client", "service", "function", "worker", "agent", "database", "cache", "storage", "queue", "file", "external", "generic", "decision", "success", "error"];

function options(input: unknown, allowed: string[]): Options {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k => !allowed.includes(k))) {
    throw new UserError(`Allowed layout fields: ${allowed.join(", ")}.`);
  }
  return input as Options;
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new UserError(`Use an integer between ${min} and ${max}.`);
  return value;
}

function tone(value: unknown = "c1"): string {
  if (typeof value !== "string" || !["c1", "c2", "c3", "c4", "mute"].includes(value)) throw new UserError("Choose c1, c2, c3, c4 or mute.");
  return value;
}

function object(name: string, svg: string, fallback = name, attributes = ""): string {
  name = name.trim().replace(/\s+/gu, " ");
  if (svgAttributeProblem("data-object", name)) name = fallback;
  const escaped = name.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<g data-object="${escaped}"${attributes}>${svg}</g>`;
}

function shortText(value: unknown, max: number): string {
  const clean = typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
  if (!clean || clean.length > 36 || [...clean].length > max || /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/u.test(clean)) {
    throw new UserError("Use a short label that fits. Explain details by voice.");
  }
  return clean;
}

function escapeText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function label(value: unknown, x: number, y: number, width: number, color = "", size = 48, caption = false): string {
  const escaped = escapeText(shortText(value, Math.ceil(width / 20)));
  const anchor = caption ? ` data-caption="${x},${y}"` : "";
  return `<text class="t ${color}" font-size="${size}" font-weight="600" data-fit="${width}" x="${x}" y="${y}"${anchor}>${escaped}</text>`;
}

export function nodeKind(value: unknown): string | undefined {
  if (value === undefined) return;
  if (typeof value !== "string" || !KINDS.includes(value)) throw new UserError(`Choose a node kind from ${KINDS.join(", ")}.`);
  return value;
}

export function sublabel(value: unknown, x: number, y: number, width: number, scale = 1): string {
  if (value === undefined) return "";
  if (typeof value !== "string") throw new UserError("Supply a short text sublabel.");
  return `<text class="s" data-sub="1" font-size="${34 * scale}" data-fit="${width}" x="${x}" y="${y}">${escapeText(shortText(value, 18))}</text>`;
}

function strip(input: unknown): string {
  const p = options(input, ["items", "row", "at", "index", "tag", "tone"]);
  const items = p.items;
  if (!Array.isArray(items) || !items.length || items.length > 9 || items.every(v => v === null)) throw new UserError("Place one to nine items. Use null to skip an empty slot.");
  if (p.index !== undefined && typeof p.index !== "boolean") throw new UserError("Set index to true or false.");
  const center = 375 + (integer(p.row ?? 2, 1, 3) - 2) * 242;
  const at = p.at === undefined ? -1 : integer(p.at, 0, items.length - 1);
  if (at >= 0 && items[at] === null) throw new UserError("Mark a nonempty slot.");
  const color = tone(p.tone);
  const width = Math.min(352, Math.floor(1116 / items.length));
  const left = 600 - width * items.length / 2;
  const parts: string[] = [];
  for (const [i, value] of items.entries()) {
    if (value === null) continue;
    const x = left + (i + 0.5) * width;
    const box = `x="${x - width / 2 + 5}" y="${center - 47}" width="${width - 10}" height="94" rx="18"`;
    const fill = i === at ? `<rect class="soft ${color}" ${box}/>` : "";
    const outline = `<rect class="box ${i === at ? color : "mute"}" ${box} stroke-width="${i === at ? 6 : 3}"/>`;
    const index = p.index ? label(i, x, center - 82, width - 28, i === at ? color : "mute", 48) : "";
    parts.push(object(`index ${i}`, fill + outline + label(value, x, center, width - 28, i === at ? color : "", 54) + index));
  }
  if (p.tag !== undefined) {
    const target = at < 0 ? 600 : left + (at + 0.5) * width;
    const space = typeof p.tag === "string" ? Math.min(912, Math.max(100, [...p.tag].length * 34)) : 220;
    const x = Math.max(30 + space / 2, Math.min(1170 - space / 2, target));
    parts.push(label(p.tag, x, center + 90, space, color));
  }
  return parts.join("");
}

function slot(id: number): Point {
  const pos = integer(id, 1, 9) - 1;
  return { x: 180 + (pos % 3) * 420, y: 125 + Math.floor(pos / 3) * 250 };
}

function connection(a: Point, b: Point, caption: unknown, color: string): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const wide = Math.abs(dx) === 840;
  const xInset = (dy ? (wide ? 100 : 48) : 145) * Math.sign(dx);
  const yInset = 68 * Math.sign(dy);
  const xShift = 20 * Math.sign(dy);
  const yShift = dy ? 0 : -20 * Math.sign(dx);
  const start = [a.x + xShift + xInset, a.y + yShift + yInset];
  const end = [b.x + xShift - xInset, b.y + yShift - yInset];
  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2;
  const route = dy && Math.abs(dx) > 2 * Math.abs(dy) ? `Q${midX + xShift} ${midY - 38 * Math.sign(dy)} ` : "L";
  const path = `<path data-link="1" class="arrow ${color}" stroke-width="5" d="M${start.join(" ")}${route}${end.join(" ")}"/>`;
  if (caption === undefined || caption === "") return path;
  const side = a.x === 1020 ? -1 : a.x === 180 ? 1 : Math.sign(dy);
  const vertical = !dx;
  const x = vertical ? midX + side * 124 : !dy ? midX : a.x + (wide ? 110 : -82) * Math.sign(dx);
  const y = vertical ? midY - 12 * Math.sign(dy) : !dy ? midY + yShift * 3.2 : midY + (wide ? 0 : 34 * Math.sign(dy));
  const width = vertical ? 156 : !dy ? (wide ? 370 : 144) : 152;
  return path + label(caption, x, y, width, color, 48, true);
}

function sequence(input: unknown): unknown[] {
  if (!Array.isArray(input) || input.length < 2 || input.length > 3) throw new UserError("Supply two or three steps in order.");
  return input;
}

function nodeSpec(value: unknown, nested = false): NodeSpec {
  if (typeof value === "number" || typeof value === "string") return { label: shortText(value, 13) };
  const allowed = ["label", "kind", "sublabel"];
  if (!nested) allowed.push("inside");
  const node = options(value, allowed);
  const inside = nested || node.inside === undefined ? undefined : Array.from(sequence(node.inside), child => nodeSpec(child, true));
  return { label: shortText(node.label, 13), kind: nodeKind(node.kind), sublabel: node.sublabel, inside };
}

function gridNode(node: NodeSpec, id: number, { x, y }: Point, { explicit, active, parent }: { explicit?: string; active?: boolean; parent?: Parent }): string {
  const color = explicit ?? "c1";
  const box = `x="${x-136}" y="${y-55}" width="272" height="110" rx="20"`;
  const sub = sublabel(node.sublabel, x, y + 26, 246);
  const body = `<rect class="soft ${color}" ${box}/><rect class="box ${color}" stroke-width="${active ? 6 : 4}" ${box}/>` +
    label(node.label, x, sub ? y - 18 : y, 246, "", sub ? 42 : 50) + sub;
  const attrs = ` data-slot="${id}" data-cx="${x}" data-cy="${y}"` + (node.kind ? ` data-kind="${node.kind}"` : "") +
    (explicit ? ` data-tone="${explicit}"` : "") + (active ? ' data-active="1"' : "") + (node.inside ? ` data-opens="${id}"` : "");
  return parent ? object(`step ${id} in ${parent.label}`, body, `step ${id} in node ${parent.id}`, attrs) :
    object(`node ${id}`, body, `node ${id}`, attrs);
}

function edge(from: number, to: number, names: Map<number, string>, svg: string, details: { color?: string; ordered?: boolean; parent?: Parent }): string {
  const { color, ordered, parent } = details;
  const endpoint = (id: number) => {
    const name = names.get(id);
    if (!name) return id;
    return [...names.values()].filter(value => value === name).length > 1 ? `${name} (${id})` : name;
  };
  const attrs = ` data-from="${from}" data-to="${to}"` + (color ? ` data-tone="${color}"` : "") + (ordered || parent ? ' data-flow="1"' : "");
  const name = `link ${endpoint(from)} → ${endpoint(to)}` + (parent ? ` in ${parent.label}` : "");
  const fallback = `link ${from} → ${to}` + (parent ? ` in node ${parent.id}` : "");
  return object(name, svg, fallback, attrs);
}

function preview(owner: Parent, steps: NodeSpec[]): string {
  const places = steps.map((_, i) => ({ x: 180 + i * 840 / (steps.length - 1), y: 1025 }));
  const parts = [`<g data-inside="${owner.id}">`,
    '<rect data-frame="1" data-decoration="" class="soft mute" x="8" y="820" width="1184" height="310" rx="28"/>',
    `<text data-decoration="" data-heading="1" class="t l" font-size="46" font-weight="600" x="48" y="890">${escapeText(owner.label)}</text>`];
  const names = new Map(steps.map((step, i) => [i + 1, step.label]));
  steps.forEach((step, i) => parts.push(gridNode(step, i + 1, places[i]!, { parent: owner })));
  for (let i = 1; i < steps.length; i++) {
    const shape = connection(places[i - 1]!, places[i]!, undefined, "c1");
    parts.push(edge(i, i + 1, names, shape, { parent: owner }));
  }
  return parts.join("") + "</g>";
}

function grid(input: unknown, ordered = false): string {
  const p = options(input, ["nodes", "links", "tone", "note", "at"]);
  const nodes = options(p.nodes ?? {}, ["1","2","3","4","5","6","7","8","9"]);
  const links = p.links ?? [];
  if (!Array.isArray(links) || links.length > 10 || (!Object.keys(nodes).length && !links.length && !p.note)) {
    throw new UserError("Place nodes in slots 1 to 9 or connect them with up to ten links.");
  }
  const explicit = p.tone === undefined ? undefined : tone(p.tone);
  const at = p.at === undefined ? undefined : integer(p.at, 1, 9);
  if (at && !Object.hasOwn(nodes, at)) throw new UserError("Mark a slot with a node.");
  const parts: string[] = [];
  const names = new Map<number, string>();
  let inside = "";
  for (const [id, value] of Object.entries(nodes)) {
    const n = Number(id);
    const node = nodeSpec(value);
    names.set(n, node.label);
    parts.push(gridNode(node, n, slot(n), { explicit, active: n === at }));
    if (node.inside) {
      if (inside) throw new UserError("Open one node per diagram.");
      inside = preview({ id: n, label: node.label }, node.inside);
    }
  }
  for (const link of links) {
    if (!Array.isArray(link) || link.length < 2 || link.length > 4 || link[0] === link[1]) throw new UserError("Connect two different slots with [from, to, label?, tone?].");
    const [a, b, caption, ink] = link;
    const color = ink == null ? explicit : tone(ink);
    const shape = connection(slot(a), slot(b), caption, color ?? "c1");
    parts.push(edge(a, b, names, shape, { color, ordered }));
  }
  if (p.note !== undefined) {
    if (!Array.isArray(p.note) || p.note.length !== 2) throw new UserError("Place a note with [slot, label].");
    const point = slot(p.note[0]);
    if (Object.hasOwn(nodes, p.note[0])) throw new UserError("Choose an empty slot for a note.");
    parts.push(label(p.note[1], point.x, point.y, point.x === 600 ? 508 : 320, explicit ?? "c1", 48));
  }
  return parts.join("") + inside;
}

function flow(input: unknown): string {
  const p = options(input, ["items", "labels", "at", "tone"]);
  const items = sequence(p.items);
  const labels = p.labels === undefined ? [] : p.labels;
  if (!Array.isArray(labels) || labels.length >= items.length) throw new UserError("Supply one label per connection.");
  const slots = items.length === 2 ? [4, 6] : [4, 5, 6];
  const nodes = Object.fromEntries(slots.map((slot, i) => [slot, items[i]]));
  const links = slots.slice(1).map((slot, i) => [slots[i], slot, labels[i]]);
  const at = p.at === undefined ? undefined : slots[integer(p.at, 1, slots.length) - 1];
  return grid({ nodes, links, at, tone: p.tone }, true);
}

function table(input: unknown): string {
  const p = options(input, ["head", "rows", "at", "tone", "tag"]);
  if (!Array.isArray(p.head) || p.head.length < 2 || p.head.length > 4) throw new UserError("Supply two to four short column headings.");
  if (!Array.isArray(p.rows) || p.rows.length < 1 || p.rows.length > 5) throw new UserError("Supply one to five rows.");
  const columns = p.head.length;
  const width = Math.min(402, Math.floor(1100 / columns));
  const left = 600 - width * columns / 2;
  const at = p.at === undefined ? -1 : integer(p.at, 0, p.rows.length - 1);
  const color = tone(p.tone);
  const parts: string[] = [];
  for (const [i, row] of [p.head, ...p.rows].entries()) {
    if (!Array.isArray(row) || row.length !== columns) throw new UserError("Match each row to the column count.");
    const y = 90 + i * 100;
    const active = i === at + 1 && i > 0;
    if (active) parts.push(`<rect data-decoration="" class="soft ${color}" x="${left}" y="${y-45}" width="${width * columns}" height="90"/>`);
    for (const [j, value] of row.entries()) {
      const shade = i === 0 || value === null ? "mute" : active ? color : "";
      const cell = label(value === null && i > 0 ? "NULL" : value, left + (j + 0.5) * width, y, width - 34, shade, i === 0 ? 48 : 54);
      parts.push(object(i ? `row ${i}${j ? ` (${row[0] ?? "NULL"})` : ""}, ${p.head[j]}` : `column ${j + 1}`, cell, `row ${i}, column ${j + 1}`));
    }
    if (i < p.rows.length) parts.push(`<path data-decoration="" class="line mute" stroke-width="${i ? 2 : 4}" opacity="${i ? 0.38 : 0.9}" d="M${left} ${y+50}h${width*columns}"/>`);
  }
  if (p.tag !== undefined) parts.push(label(p.tag, 600, 210 + p.rows.length * 100, 920, color));
  return parts.join("");
}

export function layout(key: string, input: unknown): string | null {
  if (key === "flow" && input != null && Object.hasOwn(input, "items")) return flow(input);
  if (key === "strip") return strip(input);
  if (key === "grid") return grid(input);
  if (key === "table") return table(input);
  return null;
}
