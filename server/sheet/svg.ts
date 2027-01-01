export const SVG_ELEMENTS: ReadonlySet<string> = new Set([
  "g",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "title",
  "desc",
  "defs",
  "linearGradient",
  "radialGradient",
  "stop",
]);
export const SVG_TEXT_ELEMENTS: ReadonlySet<string> = new Set(["text", "tspan", "title", "desc"]);
export const SVG_REFUSED_ATTRIBUTES: ReadonlySet<string> = new Set(["style", "filter"]);
export const SVG_PREFIXED_ATTRIBUTES: ReadonlySet<string> = new Set(["xlink:href", "xml:space", "xml:lang"]);
export const SVG_FORBIDDEN_WORDS: readonly string[] = ["javascript:", "data:", "@import", "expression(", "image-set(", "image(", "cross-fade(", "element(", "src("];
export const SVG_DASH_UNITS: readonly string[] = ["px", "pt", "pc", "cm", "mm", "in", "%"];
export const SVG_RESERVED_ID = /^(?:stage$|crew-)/i;
export const SVG_MAX_ELEMENTS = 400;
export const SVG_MAX_DEPTH = 32;
export const SVG_MIN_DASH = 1;

export type SvgLimit = "elements" | "depth" | "words";
export type SvgCheck = { ok: true } | { ok: false; what: string } | { ok: false; limit: SvgLimit };

const NAME = /[A-Za-z_:][A-Za-z0-9_:.-]*/y;
const SPACE = /[ \t\r\n]*/y;
const BLANK = /^[ \t\r\n]*$/;
const ENTITY = /&(?:(amp|lt|gt|quot|apos)|#([0-9]{1,7})|#x([0-9A-Fa-f]{1,6}));/y;
const ENTITY_SHOWN = /&[^;\s<&"']{0,16};?/y;
const INVALID_CHAR = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const FRAGMENT_REF = /^#[\w.:-]+$/;
const URL_REF = /^url\((['"]?)#[\w.:-]+\1\)/;
const DASH = /^(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?([a-z%]*)$/i;
const START_TAG = /<[A-Za-z_:]/g;
const SNIPPET_MAX = 40;
const VALUE_MAX = 48;
const WHAT_MAX = 80;

type Step<T> = { ok: true; at: number; value: T } | { ok: false; what: string } | { ok: false; limit: SvgLimit };
export type SvgNode = { name: string; attributes: Map<string, string>; content: (string | SvgNode)[]; parent?: SvgNode };
type Count = { elements: number; nodes?: SvgNode[]; path?: SvgNode[] };

function fail<T>(what: string): Step<T> {
  return { ok: false, what };
}

function over<T>(limit: SvgLimit): Step<T> {
  return { ok: false, limit };
}

function matchAt(pattern: RegExp, source: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(source);
}

function skipSpace(source: string, at: number): number {
  return matchAt(SPACE, source, at)![0].length + at;
}

function flat(text: string): string {
  return text.replace(/\s+/g, " ");
}

function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

function snippet(source: string, at: number): string {
  const close = source.indexOf(">", at);
  const end = close === -1 ? source.length : close + 1;
  const piece = flat(source.slice(at, Math.min(end, at + SNIPPET_MAX)));
  return `the markup «${piece}${end > at + SNIPPET_MAX ? "…" : ""}»`;
}

function validCode(code: number): boolean {
  return code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);
}

function decodeEntities(source: string, from: number, to: number): Step<string> {
  const part = source.slice(from, to);
  let out = "";
  let at = 0;
  while (at < part.length) {
    const amp = part.indexOf("&", at);
    if (amp === -1) {
      out += part.slice(at);
      break;
    }
    out += part.slice(at, amp);
    const entity = matchAt(ENTITY, part, amp);
    if (!entity) {
      const named = matchAt(ENTITY_SHOWN, part, amp)![0];
      return fail(named === "&" ? "a bare & (write &amp;)" : `the entity ${named}`);
    }
    if (entity[1]) out += NAMED[entity[1]];
    else {
      const code = entity[2] ? Number(entity[2]) : Number.parseInt(entity[3]!, 16);
      if (!validCode(code)) return fail(`the entity ${entity[0]}`);
      out += String.fromCodePoint(code);
    }
    at = amp + entity[0].length;
  }
  return { ok: true, at: to, value: out };
}

function squeeze(value: string): string {
  return value.replace(/[\s\u0000-\u001f\u007f]+/g, "").toLowerCase();
}

function dashAllowed(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === "none") return true;
  return trimmed.split(/[\s,]+/).every((part) => {
    const match = DASH.exec(part);
    return match !== null && SVG_DASH_UNITS.includes(match[3]!.toLowerCase() || "px") && Number.parseFloat(part) >= SVG_MIN_DASH;
  });
}

function urlsAllowed(squeezed: string): boolean {
  let at = squeezed.indexOf("url(");
  while (at !== -1) {
    if (!URL_REF.test(squeezed.slice(at))) return false;
    at = squeezed.indexOf("url(", at + 4);
  }
  return true;
}

function nameProblem(name: string): string | null {
  const lower = name.toLowerCase();
  if (lower.startsWith("on") || lower === "xmlns" || lower.startsWith("xmlns:") || SVG_REFUSED_ATTRIBUTES.has(lower)) return `the attribute ${name}`;
  if (name.includes(":") && !SVG_PREFIXED_ATTRIBUTES.has(name)) return `the attribute ${name}`;
  return null;
}

function valueProblem(name: string, value: string): string | null {
  const lower = name.toLowerCase();
  const pair = `${name}="${cut(flat(value), VALUE_MAX)}"`;
  if ((lower === "href" || lower === "xlink:href") && !FRAGMENT_REF.test(value)) return pair;
  if (lower === "id" && SVG_RESERVED_ID.test(value.trim())) return pair;
  if (lower === "stroke-dasharray" && !dashAllowed(value)) return pair;
  if (value.includes("\\")) return pair;
  const squeezed = squeeze(value);
  if (SVG_FORBIDDEN_WORDS.some((word) => squeezed.includes(word))) return pair;
  if (!urlsAllowed(squeezed)) return pair;
  return null;
}

export function svgAttributeProblem(name: string, value: string): string | null {
  return nameProblem(name) ?? valueProblem(name, value);
}

function checkText(source: string, from: number, to: number, parent: string | undefined, path?: SvgNode[]): Step<null> {
  if (from === to) return { ok: true, at: to, value: null };
  if (source.slice(from, to).includes("]]>")) return fail("the markup «]]>»");
  const decoded = decodeEntities(source, from, to);
  if (!decoded.ok) return decoded;
  if ((parent === undefined || !SVG_TEXT_ELEMENTS.has(parent)) && !BLANK.test(decoded.value)) return over("words");
  if (path && parent && SVG_TEXT_ELEMENTS.has(parent)) path.at(-1)?.content.push(decoded.value);
  return { ok: true, at: to, value: null };
}

function readAttribute(source: string, at: number, tagStart: number): Step<{ name: string; value: string }> {
  const name = matchAt(NAME, source, at);
  if (!name) return fail(snippet(source, tagStart));
  const named = nameProblem(name[0]);
  if (named) return fail(named);
  let cursor = skipSpace(source, at + name[0].length);
  if (source[cursor] !== "=") return fail(snippet(source, tagStart));
  cursor = skipSpace(source, cursor + 1);
  const quote = source[cursor];
  if (quote !== '"' && quote !== "'") return fail(snippet(source, tagStart));
  const close = source.indexOf(quote, cursor + 1);
  if (close === -1) return fail(snippet(source, tagStart));
  if (source.slice(cursor + 1, close).includes("<")) return fail(snippet(source, tagStart));
  const decoded = decodeEntities(source, cursor + 1, close);
  if (!decoded.ok) return decoded;
  const problem = valueProblem(name[0], decoded.value);
  if (problem) return fail(problem);
  return { ok: true, at: close + 1, value: { name: name[0], value: decoded.value } };
}

function readStartTag(source: string, at: number, attributes?: Map<string, string>): Step<{ name: string; closed: boolean }> {
  const name = matchAt(NAME, source, at + 1);
  if (!name) return fail(snippet(source, at));
  if (name[0] === "svg") return fail("an <svg> wrapper");
  if (!SVG_ELEMENTS.has(name[0])) return fail(`the element <${name[0]}>`);
  const seen = new Set<string>();
  let cursor = at + 1 + name[0].length;
  for (;;) {
    const spaced = skipSpace(source, cursor);
    if (source.startsWith("/>", spaced)) return { ok: true, at: spaced + 2, value: { name: name[0], closed: true } };
    if (source[spaced] === ">") return { ok: true, at: spaced + 1, value: { name: name[0], closed: false } };
    if (spaced === cursor || spaced >= source.length) return fail(snippet(source, at));
    const attribute = readAttribute(source, spaced, at);
    if (!attribute.ok) return attribute;
    if (seen.has(attribute.value.name)) return fail(`the attribute ${attribute.value.name} twice`);
    seen.add(attribute.value.name);
    attributes?.set(attribute.value.name, attribute.value.value);
    cursor = attribute.at;
  }
}

function readEndTag(source: string, at: number, stack: string[]): Step<null> {
  const name = matchAt(NAME, source, at + 2);
  if (!name) return fail(snippet(source, at));
  const cursor = skipSpace(source, at + 2 + name[0].length);
  if (source[cursor] !== ">") return fail(snippet(source, at));
  const open = stack.at(-1);
  if (open === undefined) return fail(`</${name[0]}> without its <${name[0]}>`);
  if (open !== name[0]) return fail(`</${name[0]}> before </${open}>`);
  stack.pop();
  return { ok: true, at: cursor + 1, value: null };
}

function readMarkup(source: string, at: number, stack: string[], count: Count): Step<null> {
  if (source.startsWith("<!--", at)) return fail("a comment");
  if (source.startsWith("<![CDATA[", at)) return fail("CDATA");
  if (source.startsWith("<!", at)) return fail(/^<!doctype/i.test(source.slice(at, at + 9)) ? "a doctype" : "a declaration");
  if (source.startsWith("<?", at)) return fail(/^<\?xml(?:[\s?]|$)/i.test(source.slice(at, at + 6)) ? "an XML declaration" : "a processing instruction");
  if (source.startsWith("</", at)) {
    count.path?.pop();
    return readEndTag(source, at, stack);
  }
  const attributes = count.nodes ? new Map<string, string>() : undefined;
  const tag = readStartTag(source, at, attributes);
  if (!tag.ok) return tag;
  count.elements += 1;
  if (count.elements > SVG_MAX_ELEMENTS) return over("elements");
  if (stack.length + 1 > SVG_MAX_DEPTH) return over("depth");
  if (attributes && count.nodes && count.path) {
    const node: SvgNode = { name: tag.value.name, attributes, content: [], parent: count.path.at(-1) };
    node.parent?.content.push(node);
    count.nodes.push(node);
    if (!tag.value.closed) count.path.push(node);
  }
  if (!tag.value.closed) stack.push(tag.value.name);
  return { ok: true, at: tag.at, value: null };
}

function scan(source: string, nodes?: SvgNode[]): Step<null> {
  if (INVALID_CHAR.test(source)) return fail("an invalid character");
  const stack: string[] = [];
  const count: Count = { elements: 0, nodes, path: nodes && [] };
  let at = 0;
  while (at < source.length) {
    const open = source.indexOf("<", at);
    const textEnd = open === -1 ? source.length : open;
    const text = checkText(source, at, textEnd, stack.at(-1), count.path);
    if (!text.ok) return text;
    if (open === -1) break;
    const step = readMarkup(source, open, stack, count);
    if (!step.ok) return step;
    at = step.at;
  }
  const unclosed = stack.at(-1);
  if (unclosed !== undefined) return fail(`<${unclosed}> without its </${unclosed}>`);
  if (count.elements === 0) return over("words");
  return { ok: true, at: source.length, value: null };
}

export function svgNodes(source: string): SvgNode[] {
  const nodes: SvgNode[] = [];
  return scan(source, nodes).ok ? nodes : [];
}

export function checkSvg(source: string): SvgCheck {
  const result = scan(source);
  if (result.ok) return { ok: true };
  if ("limit" in result) return { ok: false, limit: result.limit };
  return { ok: false, what: cut(result.what, WHAT_MAX) };
}

export function svgElements(source: string): number {
  return source.match(START_TAG)?.length ?? 0;
}
