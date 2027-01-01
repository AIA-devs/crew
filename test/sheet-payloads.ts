function useBomb(levels: number, fan: number): string {
  let s = '<defs><g id="b0"><rect width="1200" height="750" fill="#000" fill-opacity="0.01"/></g>';
  for (let i = 1; i <= levels; i += 1) s += `<g id="b${i}">${`<use href="#b${i - 1}"/>`.repeat(fan)}</g>`;
  return `${s}</defs><use href="#b${levels}"/>`;
}

function patternBomb(levels: number): string {
  let s = '<defs><pattern id="p0" width="2" height="2" patternUnits="userSpaceOnUse"><rect width="1" height="1" fill="red"/></pattern>';
  for (let i = 1; i <= levels; i += 1) s += `<pattern id="p${i}" width="${2 ** (i + 1)}" height="${2 ** (i + 1)}" patternUnits="userSpaceOnUse"><rect width="${2 ** (i + 1)}" height="${2 ** (i + 1)}" fill="url(#p${i - 1})"/></pattern>`;
  return `${s}</defs><rect width="1200" height="750" fill="url(#p${levels})"/>`;
}

function maskBomb(levels: number): string {
  let s = '<defs><mask id="m0"><rect width="1200" height="750" fill="#fff"/></mask>';
  for (let i = 1; i <= levels; i += 1) s += `<mask id="m${i}"><rect width="1200" height="750" fill="#fff" mask="url(#m${i - 1})"/><rect width="1200" height="750" fill="#fff" mask="url(#m${i - 1})"/></mask>`;
  return `${s}</defs><rect width="1200" height="750" fill="red" mask="url(#m${levels})"/>`;
}

function markerBomb(levels: number, fan: number): string {
  let s = '<defs><marker id="k0" overflow="visible"><circle r="3" fill="red"/></marker>';
  for (let i = 1; i <= levels; i += 1) s += `<marker id="k${i}" overflow="visible">${`<path d="M0 0 L1 1" marker-start="url(#k${i - 1})" marker-end="url(#k${i - 1})"/>`.repeat(fan)}</marker>`;
  return `${s}</defs><path d="M10 10 L500 500" marker-start="url(#k${levels})"/>`;
}

function clipBomb(levels: number): string {
  let s = '<defs><clipPath id="c0"><rect width="1200" height="750"/></clipPath>';
  for (let i = 1; i <= levels; i += 1) s += `<clipPath id="c${i}"><rect width="1200" height="750" clip-path="url(#c${i - 1})"/><rect width="1200" height="750" clip-path="url(#c${i - 1})"/></clipPath>`;
  return `${s}</defs><rect width="1200" height="750" fill="red" clip-path="url(#c${levels})"/>`;
}

export const RENDER_BOMBS: [string, string, string][] = [
  ["use bomb 10^3", useBomb(3, 10), "the element <use>"],
  ["use bomb 10^6", useBomb(6, 10), "the element <use>"],
  ["pattern bomb 8", patternBomb(8), "the element <pattern>"],
  ["mask bomb 2^16", maskBomb(16), "the element <mask>"],
  ["marker bomb 10^4", markerBomb(4, 10), "the element <marker>"],
  ["clip-path bomb 2^16", clipBomb(16), "the element <clipPath>"],
  ["blur x 40", '<rect width="1200" height="750" fill="red" style="filter:blur(400px) drop-shadow(0 0 300px blue) blur(300px)"/>'.repeat(40), "the attribute style"],
  ["filter attribute", '<rect width="1200" height="750" filter="blur(400px)"/>', "the attribute filter"],
  ["smil storm", '<rect width="9" height="9"><animate attributeName="x" values="0;1200" dur="0.01s" repeatCount="indefinite"/></rect>'.repeat(100), "the element <animate>"],
  ["dash set by SMIL", '<line class="line" x1="100" y1="100" x2="1100" y2="650"><set attributeName="stroke-dasharray" to="0.0001" begin="1s"/></line>', "the element <set>"],
  ["hide the stage", '<set href="#stage" attributeName="display" to="none"/>', "the element <set>"],
  ["shrink the stage", '<animate xlink:href="#stage" attributeName="viewBox" to="0 0 1 1" dur="1s" fill="freeze"/>', "the element <animate>"],
  ["huge stroke tiny dash", `<path d="M-1e7 -1e7 L1e7 1e7 ${"L1e7 -1e7 L-1e7 1e7 ".repeat(300)}" stroke-width="1e7" stroke-dasharray="0.01 0.01"/>`, 'stroke-dasharray="0.01 0.01"'],
  ["tiny dash 10000 segments", `<path class="line" d="M0 0 ${"L1200 750 L0 750 L1200 0 L0 0 ".repeat(300)}" stroke-dasharray="0.05 0.05"/>`, 'stroke-dasharray="0.05 0.05"'],
  ["dash 0.1 one line", '<line class="line" x1="100" y1="100" x2="1100" y2="650" stroke-dasharray="0.1"/>', 'stroke-dasharray="0.1"'],
  ["dash 0.0001 one line", '<line class="line" x1="100" y1="100" x2="1100" y2="650" stroke-dasharray="0.0001"/>', 'stroke-dasharray="0.0001"'],
];

export const STRUCTURE_BOMBS: [string, string, "elements" | "depth"][] = [
  ["deep g 2000", `${"<g>".repeat(2000)}<rect width="10" height="10"/>${"</g>".repeat(2000)}`, "depth"],
  ["deep g 9000", `${"<g>".repeat(9000)}<rect width="10" height="10"/>${"</g>".repeat(9000)}`, "depth"],
  ["9300 rects", "<rect/>".repeat(9300), "elements"],
  ["1500 dashed arrows", '<path class="arrow hl dash" d="M0 0h9"/>'.repeat(1500), "elements"],
  ["1900 arrows", '<path class="arrow" d="M0 0h9"/>'.repeat(1900), "elements"],
];

function zigzag(times: number, scale = 1): string {
  return `M0 0${` L${1200 * scale} ${750 * scale} L0 ${750 * scale} L${1200 * scale} 0 L0 0`.repeat(times)}`;
}

export const DASH_BOMBS: [string, string][] = [
  ["dash 1 on a path scaled down a thousand times", `<path class="line" transform="scale(0.001)" stroke-dasharray="1" d="${zigzag(250, 1000)}"/>`],
  ["dash 1 on a path of pathLength 1e9", `<path class="line" pathLength="1000000000" stroke-dasharray="1" d="${zigzag(300)}"/>`],
  ["dash 2 on a path far outside the stage", `<path class="line" stroke-dasharray="2" d="${zigzag(250, 10000)}"/>`],
  ["dash 1 with a non-scaling stroke scaled up", `<path class="line" vector-effect="non-scaling-stroke" transform="scale(100000)" stroke-dasharray="1" d="${zigzag(300, 0.01)}"/>`],
  ["dash 1 inherited from a group", `<g stroke-dasharray="1" transform="scale(0.001)">${`<path class="line" d="${zigzag(20, 1000)}"/>`.repeat(10)}</g>`],
  ["dashed text", `<text x="600" y="375" font-size="400" stroke="red" stroke-width="4" stroke-dasharray="1">${"W".repeat(3000)}</text>`],
  ["flow on a long path scaled down", `<path class="flow" transform="scale(0.001)" d="${zigzag(250, 1000)}"/>`],
];
