import { UserError } from "../errors.ts";
import { svgAttributeProblem } from "../sheet/svg.ts";

type Options = Record<string, unknown>;
type Point = { x: number; y: number };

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

function object(name: string, svg: string, fallback = name): string {
  name = name.trim().replace(/\s+/gu, " ");
  if (svgAttributeProblem("data-object", name)) name = fallback;
  const escaped = name.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<g data-object="${escaped}">${svg}</g>`;
}

function label(value: unknown, x: number, y: number, width: number, color = "", size = 48, caption = false): string {
  const clean = typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
  if (!clean || clean.length > 36 || [...clean].length > Math.ceil(width / 20) || /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/u.test(clean)) {
    throw new UserError("Use a short label that fits. Explain details by voice.");
  }
  const escaped = clean.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const anchor = caption ? ` data-caption="${x},${y}"` : "";
  return `<text class="t ${color}" font-size="${size}" font-weight="600" data-fit="${width}" x="${x}" y="${y}"${anchor}>${escaped}</text>`;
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

function connection(raw: unknown, fallback: string): string {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 4 || raw[0] === raw[1]) throw new UserError("Connect two different slots with [from, to, label?, tone?].");
  const [from, to, caption, ink] = raw;
  const a = slot(from);
  const b = slot(to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const color = tone(ink ?? fallback);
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

function grid(input: unknown): string {
  const p = options(input, ["nodes", "links", "tone", "note"]);
  const nodes = options(p.nodes ?? {}, ["1","2","3","4","5","6","7","8","9"]);
  const links = p.links ?? [];
  if (!Array.isArray(links) || links.length > 10 || (!Object.keys(nodes).length && !links.length && !p.note)) {
    throw new UserError("Place nodes in slots 1 to 9 or connect them with up to ten links.");
  }
  const color = tone(p.tone);
  const parts: string[] = [];
  for (const [id, value] of Object.entries(nodes)) {
    const { x, y } = slot(Number(id));
    const box = `x="${x-136}" y="${y-55}" width="272" height="110" rx="20"`;
    parts.push(object(`node ${id}`, `<rect class="soft ${color}" ${box}/><rect class="box ${color}" stroke-width="4" ${box}/>` +
      label(value, x, y, 246, "", 50)));
  }
  for (const link of links) {
    const shape = connection(link, color);
    const [a, b] = link;
    parts.push(object(`link ${nodes[a] ?? a} → ${nodes[b] ?? b}`, shape, `link ${a} → ${b}`));
  }
  if (p.note !== undefined) {
    if (!Array.isArray(p.note) || p.note.length !== 2) throw new UserError("Place a note with [slot, label].");
    const point = slot(p.note[0]);
    if (Object.hasOwn(nodes, p.note[0])) throw new UserError("Choose an empty slot for a note.");
    parts.push(label(p.note[1], point.x, point.y, point.x === 600 ? 508 : 320, color, 48));
  }
  return parts.join("");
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
  if (key === "strip") return strip(input);
  if (key === "grid") return grid(input);
  if (key === "table") return table(input);
  return null;
}
