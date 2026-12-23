export type PreparedSvg = { key: string; body: string; ids: string[]; ratio: number; css: string[] };

export function svgTint(svg: string): string | null {
  const hex = /class="bg"[^>]*\sfill="#([0-9a-fA-F]{6})"/.exec(svg)?.[1];
  return hex ? [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ") : null;
}

export function prepareSvg(key: string, raw: string): PreparedSvg {
  const css: string[] = [];
  let body = raw
    .replace(/<\?xml[^>]*\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .trim();
  body = body.replace(/<style[^>]*>(?:\s*<!\[CDATA\[)?([\s\S]*?)(?:\]\]>\s*)?<\/style>/g, (_all, style: string) => {
    css.push(style.replace(/\[data-agent\b/g, "[data-figure"));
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
  const ids = [...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!);
  return { key, body, ids, ratio: Number.isFinite(ratio) && ratio > 0 ? ratio : 1, css };
}
