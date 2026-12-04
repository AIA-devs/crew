export type LookShape = "round" | "tri";
export type LookColor = "pink" | "orange" | "brown" | "green" | "teal" | "blue" | "indigo" | "violet";
export type LookCrest = "heart" | "antenna" | "sail" | "fan" | "sprout" | "bubble" | "gear" | "tuft";
export type Look = { shape: LookShape; color: LookColor; crest: LookCrest };
export type LookColorEntry = { id: LookColor; label: string; base: string; deep: string; soft: string };
export type BirdFigure = "avatar" | "full";
export type BirdOptions = { figure: BirdFigure; css?: boolean; uid?: string; state?: string; label?: string; delay?: number };

export const BIRD_VERSION = 1;

export const LOOK_SHAPES: readonly { id: LookShape; label: string }[] = [
  { id: "round", label: "Round" },
  { id: "tri", label: "Triangle" },
];

export const LOOK_COLORS: readonly LookColorEntry[] = [
  { id: "pink", label: "Pink", base: "#FF5C7A", deep: "#E0365A", soft: "#FFD1DB" },
  { id: "orange", label: "Orange", base: "#FF9F1C", deep: "#E57A00", soft: "#FFE3BF" },
  { id: "brown", label: "Brown", base: "#B7794A", deep: "#8F5530", soft: "#F3DCC6" },
  { id: "green", label: "Green", base: "#2FBF71", deep: "#1E9A57", soft: "#CDF3DD" },
  { id: "teal", label: "Teal", base: "#14B8A6", deep: "#0B8F84", soft: "#C2F2EA" },
  { id: "blue", label: "Blue", base: "#3B82F6", deep: "#1D5BD6", soft: "#D3E4FF" },
  { id: "indigo", label: "Indigo", base: "#6366F1", deep: "#4646D6", soft: "#DEDFFF" },
  { id: "violet", label: "Violet", base: "#8B5CF6", deep: "#6A3FDB", soft: "#E4DAFF" },
];

export const LOOK_CRESTS: readonly { id: LookCrest; label: string }[] = [
  { id: "heart", label: "Pixel heart" },
  { id: "antenna", label: "Antenna" },
  { id: "sail", label: "Sail" },
  { id: "fan", label: "Fan" },
  { id: "sprout", label: "Sprout" },
  { id: "bubble", label: "Speech bubble" },
  { id: "gear", label: "Gear" },
  { id: "tuft", label: "Tuft" },
];

const SHAPE_IDS = new Set<string>(LOOK_SHAPES.map((s) => s.id));
const COLOR_IDS = new Set<string>(LOOK_COLORS.map((c) => c.id));
const CREST_IDS = new Set<string>(LOOK_CRESTS.map((c) => c.id));

export function parseLook(value: unknown): Look | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { shape, color, crest } = value as Record<string, unknown>;
  if (typeof shape !== "string" || !SHAPE_IDS.has(shape)) return null;
  if (typeof color !== "string" || !COLOR_IDS.has(color)) return null;
  if (typeof crest !== "string" || !CREST_IDS.has(crest)) return null;
  return { shape: shape as LookShape, color: color as LookColor, crest: crest as LookCrest };
}

export function lookKey(look: Look): string {
  return `${look.shape}-${look.color}-${look.crest}`;
}

export function lookFromKey(key: unknown): Look | null {
  if (typeof key !== "string") return null;
  const parts = key.split("-");
  if (parts.length !== 3) return null;
  return parseLook({ shape: parts[0], color: parts[1], crest: parts[2] });
}

export function sameLook(a: Look | null, b: Look | null): boolean {
  if (a === null || b === null) return a === b;
  return a.shape === b.shape && a.color === b.color && a.crest === b.crest;
}

function pick<T>(list: readonly T[], random: () => number): T {
  const index = Math.min(list.length - 1, Math.max(0, Math.floor(random() * list.length)));
  return list[index]!;
}

export function randomLook(random: () => number = Math.random): Look {
  return { shape: pick(LOOK_SHAPES, random).id, color: pick(LOOK_COLORS, random).id, crest: pick(LOOK_CRESTS, random).id };
}

const INK = "#16162A";
const BEAK = "#FFB21E";
const JAW = "#F08C00";
const SPROUT = { base: "#34C26B", deep: "#1F9E50" };

const f2 = (v: number): number => +v.toFixed(2);

type Point = [number, number];

function roundedTri(points: Point[], r: number): string {
  const normals = points.map((a, i) => {
    const b = points[(i + 1) % 3]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy);
    return [dy / l, -dx / l] as Point;
  });
  const at = (p: Point, k: number): string => `${f2(p[0] + normals[k]![0] * r)} ${f2(p[1] + normals[k]![1] * r)}`;
  let d = `M${at(points[0]!, 0)}`;
  for (let i = 0; i < 3; i++) d += ` L${at(points[(i + 1) % 3]!, i)} A${r} ${r} 0 0 1 ${at(points[(i + 1) % 3]!, (i + 1) % 3)}`;
  return d + " Z";
}

const TRI = roundedTri(
  [
    [60, 30],
    [98, 100],
    [22, 100],
  ],
  8,
);

function gearPath(cx: number, cy: number, ro: number, ri: number, n: number): string {
  let d = "";
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 - Math.PI / 2;
    const w = Math.PI / n;
    const pts: [number, number][] = [
      [ri, a - w * 0.62],
      [ro, a - w * 0.36],
      [ro, a + w * 0.36],
      [ri, a + w * 0.62],
    ];
    pts.forEach(([r, t], i) => {
      d += `${k === 0 && i === 0 ? "M" : "L"}${f2(cx + r * Math.cos(t))} ${f2(cy + r * Math.sin(t))} `;
    });
  }
  return d + "Z";
}

const HEART_CELLS = [".XX.XX.", "XXXXXXX", "XXXXXXX", ".XXXXX.", "..XXX..", "...X..."];

function heartCrest(c: LookColorEntry): string {
  const s = 4.2;
  const x0 = 58 - 3.5 * s;
  const y0 = 9;
  let r = "";
  HEART_CELLS.forEach((row, j) =>
    [...row].forEach((cell, i) => {
      if (cell === "X") r += `<rect x="${(x0 + i * s).toFixed(2)}" y="${(y0 + j * s).toFixed(2)}" width="${s + 0.25}" height="${s + 0.25}"/>`;
    }),
  );
  return `<g class="crest" fill="${c.deep}">${r}<rect x="${(x0 + s).toFixed(2)}" y="${(y0 + s).toFixed(2)}" width="${s}" height="${s}" fill="#FFFFFF" fill-opacity=".85"/></g>`;
}

const BUBBLE_BARS: [number, number][] = [
  [49.6, 5.5],
  [54.6, 11],
  [59.6, 7.5],
  [64.6, 12],
  [69.6, 5],
];

function crestSvg(crest: LookCrest, c: LookColorEntry): string {
  switch (crest) {
    case "heart":
      return heartCrest(c);
    case "antenna":
      return `<g class="crest"><path d="M57 38 C 55 26, 60 18, 70 15" fill="none" stroke="${c.deep}" stroke-width="5" stroke-linecap="round"/><g class="rec"><circle cx="71" cy="14" r="7.5" fill="#FF3B30"/><circle cx="68.6" cy="11.6" r="2.3" fill="#FFFFFF" fill-opacity=".9"/></g></g>`;
    case "sail":
      return `<g class="crest"><path d="M50 40 L50 17 C 43 25, 39 33, 38 40 Z" fill="${c.deep}" stroke="${c.deep}" stroke-width="2" stroke-linejoin="round"/><path d="M56 40 L56 6 C 66 15, 74 27, 78 40 Z" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/><path d="M56 40 L56 6" stroke="${c.deep}" stroke-width="2.4" stroke-linecap="round"/></g>`;
    case "fan":
      return `<g class="crest"><ellipse cx="58" cy="24" rx="5.5" ry="15" fill="${c.deep}" transform="rotate(-34 58 40)"/><ellipse cx="58" cy="24" rx="5.5" ry="15" fill="${BEAK}" transform="rotate(34 58 40)"/><ellipse cx="58" cy="22" rx="6" ry="16" fill="${c.base}"/><circle cx="58" cy="11" r="3" fill="#FFFFFF" fill-opacity=".8"/></g>`;
    case "sprout":
      return `<g class="crest"><path d="M58 40 C 58 30, 59 24, 61 18" fill="none" stroke="${SPROUT.deep}" stroke-width="3.5" stroke-linecap="round"/><path d="M60 22 C 64 10, 76 8, 82 11 C 80 20, 70 26, 60 22 Z" fill="${SPROUT.base}"/><path d="M59 27 C 54 18, 44 17, 39 20 C 42 28, 52 31, 59 27 Z" fill="${SPROUT.deep}"/></g>`;
    case "bubble":
      return `<g class="crest"><path d="M50.5 29.5 L53 38 L59.5 29.5 Z" fill="#FFFFFF" stroke="${c.deep}" stroke-width="2" stroke-linejoin="round"/><rect x="42" y="9" width="34" height="21.5" rx="8" fill="#FFFFFF" stroke="${c.deep}" stroke-width="2"/><path d="M51.2 28.6 L58.6 28.6" stroke="#FFFFFF" stroke-width="2.6"/><g class="bars" fill="${c.deep}">${BUBBLE_BARS.map(([x, h]) => `<rect x="${x - 1.5}" y="${f2(19.75 - h / 2)}" width="3" height="${h}" rx="1.5"/>`).join("")}</g></g>`;
    case "gear":
      return `<g class="crest"><g class="gear"><path d="${gearPath(58, 22, 14, 10.4, 8)}" fill="#FFFFFF" stroke="${c.deep}" stroke-width="2.2" stroke-linejoin="round"/><circle cx="58" cy="22" r="4.6" fill="${c.deep}"/></g></g>`;
    case "tuft":
      return `<g class="crest"><ellipse cx="54" cy="32" rx="4" ry="9" fill="${c.deep}" transform="rotate(-20 56 40)"/><ellipse cx="60" cy="30" rx="4" ry="10" fill="${c.base}" transform="rotate(12 58 40)"/></g>`;
  }
}

const CROP: Record<LookShape, [number, number, number]> = { round: [60, 38, 1.24], tri: [60, 30, 1.04] };

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function colorOf(id: LookColor): LookColorEntry {
  return LOOK_COLORS.find((c) => c.id === id) ?? LOOK_COLORS[0]!;
}

export function birdSvg(look: Look, options: BirdOptions): string {
  const a = colorOf(look.color);
  const tri = look.shape === "tri";
  const avatar = options.figure === "avatar";
  const uid = `bd-${lookKey(look)}${options.uid ?? ""}`;
  const crop = avatar ? CROP[look.shape] : null;
  const bg = avatar ? `<circle class="bg" cx="60" cy="60" r="60" fill="${a.base}" fill-opacity=".16"/>` : "";
  const viewBox = avatar ? "0 0 120 120" : "-8 -8 136 136";
  const size = avatar ? 120 : 512;
  const body = tri ? `<path class="body" d="${TRI}" fill="${a.base}"/>` : `<circle class="body" cx="58" cy="68" r="34" fill="${a.base}"/>`;
  const clip = tri ? `<path d="${TRI}"/>` : '<circle cx="58" cy="68" r="34"/>';
  const feet = tri ? '<path d="M50 106 v8 M46.5 114 h7"/><path d="M66 106 v8 M62.5 114 h7"/>' : '<path d="M51 99 v7 M47.5 106.5 h7"/><path d="M64 99 v7 M60.5 106.5 h7"/>';
  const tail = tri ? "M27 82 L6 72 C 5 81, 7 90, 12 97 L29 93 Z" : "M31 76 L9 67 C 8 76, 10 85, 15 92 L32 88 Z";
  const belly = tri ? '<ellipse cx="76" cy="98" rx="30" ry="20"' : '<ellipse cx="74" cy="92" rx="30" ry="24"';
  const wing = tri ? "M60 74 C 48 62, 28 70, 20 101 C 36 100, 50 96, 57 89 C 63 84, 63 78, 60 74 Z" : "M64 68 C 52 56, 30 62, 21 95 C 38 94, 52 90, 60 83 C 66 78, 67 72, 64 68 Z";
  const beak = tri ? ["M88 64 L106 70 L88 72 Z", "M88 72 L102 72 L88 78 Z"] : ["M87 55 L105 62 L87 64 Z", "M87 64 L101 64 L87 70 Z"];
  const eye = tri ? [72, 62, 9.5, 74.3, 62.5, 5.5, 76.2, 60.2, 1.9] : [75, 56, 10.5, 77.5, 56.5, 6, 79.6, 54, 2.1];
  const cr = crestSvg(look.crest, a);
  const label = options.label ? ` role="img" aria-label="${escapeAttr(options.label)}"` : "";
  const state = escapeAttr(options.state || "idle");
  return `<svg class="crew mx" data-shape="${look.shape}" data-crest="${look.crest}" data-state="${state}" viewBox="${viewBox}" width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg"${label} style="--d:${options.delay ?? 0}s">
${options.css ? `<style><![CDATA[${BIRD_CSS}]]></style>\n` : ""}<defs><clipPath id="${uid}-c">${clip}</clipPath><clipPath id="${uid}-d"><circle cx="60" cy="60" r="60"/></clipPath></defs>
${bg}
${crop ? `<g clip-path="url(#${uid}-d)"><g transform="translate(${crop[0]} ${crop[1]}) scale(${crop[2]}) translate(${-crop[0]} ${-crop[1]})">` : ""}<g class="fig">${crop ? "" : `<g class="feet" stroke="${BEAK}" stroke-width="3.6" stroke-linecap="round" fill="none">${feet}</g>`}<g class="pose"><g class="loop">
${tri ? `<g transform="translate(0 -6)">${cr}</g>` : cr}
<path class="tail" d="${tail}" fill="${a.deep}" stroke="${a.deep}" stroke-width="3" stroke-linejoin="round"/>
${body}
<g clip-path="url(#${uid}-c)">${belly} fill="${a.soft}"/></g>
<path class="wing" d="${wing}" fill="${a.deep}"/>
<g class="thinkdots" fill="${a.deep}"><circle cx="98" cy="36" r="2.6" opacity="0"/><circle cx="105" cy="27" r="3.2" opacity="0"/><circle cx="112.5" cy="17" r="3.8" opacity="0"/></g>
<g class="beak"><path d="${beak[0]}" fill="${BEAK}" stroke="${BEAK}" stroke-width="2.4" stroke-linejoin="round"/><path class="jaw" d="${beak[1]}" fill="${JAW}" stroke="${JAW}" stroke-width="2.4" stroke-linejoin="round"/></g>
<g class="eye"><circle cx="${eye[0]}" cy="${eye[1]}" r="${eye[2]}" fill="#FFFFFF"/><g class="pupil"><circle cx="${eye[3]}" cy="${eye[4]}" r="${eye[5]}" fill="${INK}"/><circle cx="${eye[6]}" cy="${eye[7]}" r="${eye[8]}" fill="#FFFFFF"/></g></g>
</g></g></g>${crop ? "</g></g>" : ""}
</svg>`;
}

export const BIRD_CSS = [
  "@property --amp{syntax:'<number>';inherits:true;initial-value:0}",
  ".crew.mx{overflow:visible;display:block}",
  ".mx .fig{transform-origin:58px 104px;animation:mx-breathe 3.8s cubic-bezier(.45,0,.55,1) infinite;animation-delay:calc(var(--d) * -1)}",
  ".mx .pose{transform-origin:58px 70px;transition:transform .6s cubic-bezier(.34,1.45,.55,1)}",
  ".mx .loop{transform-origin:58px 70px}",
  ".mx .eye{transform-origin:75px 56px;animation:mx-blink 5.6s infinite;animation-delay:calc(var(--d) * -1.7)}",
  ".mx .eye circle:first-child{transition:transform .4s cubic-bezier(.34,1.45,.55,1);transform-origin:75px 56px}",
  ".mx .pupil{transform-origin:77.5px 56.5px;transition:transform .45s cubic-bezier(.34,1.3,.55,1)}",
  ".mx .jaw{transform-origin:87px 64px;transform:rotate(calc(var(--amp) * 26deg))}",
  ".mx .crest{transform-origin:58px 40px;transition:transform .5s cubic-bezier(.34,1.45,.55,1)}",
  ".mx .thinkdots circle{opacity:0;transform-box:fill-box;transform-origin:center;transform:scale(.3);transition:opacity .3s,transform .3s}",
  ".mx[data-crest=heart] .crest{animation:mx-beat 1.9s cubic-bezier(.4,0,.6,1) infinite}",
  ".mx[data-crest=antenna] .rec{transform-box:fill-box;transform-origin:center;animation:mx-rec 2.4s ease-in-out infinite}",
  ".mx[data-crest=sail] .crest{animation:mx-sway 4.6s ease-in-out infinite}",
  ".mx[data-crest=sprout] .crest{animation:mx-sway 5.2s ease-in-out infinite}",
  ".mx[data-crest=fan] .crest{animation:mx-fan 3.2s ease-in-out infinite}",
  ".mx[data-state=listening] .pose{transform:rotate(-11deg)}",
  ".mx[data-state=listening] .loop{animation:mx-listen 2.8s ease-in-out infinite}",
  ".mx[data-state=listening] .eye circle:first-child{transform:scale(1.1)}",
  ".mx[data-state=listening] .pupil{transform:translate(1.5px,.5px) scale(1.12)}",
  ".mx[data-state=thinking] .pose{transform:rotate(5deg) translateY(-1px)}",
  ".mx[data-state=thinking] .pupil{animation:mx-ponder 3.2s ease-in-out infinite}",
  ".mx[data-state=thinking] .thinkdots circle{opacity:1;transform:scale(1);animation:mx-dots 1.5s ease-in-out infinite}",
  ".mx[data-state=thinking] .thinkdots circle:nth-child(2){animation-delay:.18s}",
  ".mx[data-state=thinking] .thinkdots circle:nth-child(3){animation-delay:.36s}",
  ".mx[data-state=speaking]{animation:mx-talk 2.6s linear infinite}",
  ".mx[data-state=speaking][data-live]{animation:none}",
  ".mx[data-state=speaking] .loop{transform:translateY(calc(var(--amp) * -2.5px)) scale(calc(1 + var(--amp) * .015))}",
  ".mx[data-state=speaking] .pupil{transform:translate(1px,0)}",
  ".mx[data-state=speaking] .rec{animation-duration:.9s}",
  "@keyframes mx-breathe{0%,100%{transform:scale(1,1)}50%{transform:scale(1.02,1.035)}}",
  "@keyframes mx-blink{0%,91%,97%,100%{transform:scaleY(1)}93.5%{transform:scaleY(.08)}}",
  "@keyframes mx-beat{0%,100%{transform:scale(1)}14%{transform:scale(1.12)}26%{transform:scale(.98)}38%{transform:scale(1.08)}55%{transform:scale(1)}}",
  "@keyframes mx-rec{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.55;transform:scale(.86)}}",
  "@keyframes mx-sway{0%,100%{transform:rotate(-3deg)}50%{transform:rotate(4deg)}}",
  "@keyframes mx-fan{0%,100%{transform:scale(1) rotate(0)}50%{transform:scale(1.06) rotate(2deg)}}",
  "@keyframes mx-listen{0%,100%{transform:rotate(0)}50%{transform:rotate(-2.5deg)}}",
  "@keyframes mx-ponder{0%,100%{transform:translate(-2px,-3.6px)}45%{transform:translate(1.8px,-3.8px)}70%{transform:translate(1.4px,-3.2px)}}",
  "@keyframes mx-dots{0%,100%{transform:translateY(0);opacity:.35}40%{transform:translateY(-2.5px);opacity:1}}",
  "@keyframes mx-talk{0%{--amp:0}6%{--amp:.85}12%{--amp:.3}18%{--amp:.95}25%{--amp:.15}31%{--amp:.7}36%{--amp:.05}44%{--amp:.9}50%{--amp:.4}55%{--amp:1}62%{--amp:.2}68%{--amp:.75}74%{--amp:0}82%{--amp:0}88%{--amp:.65}94%{--amp:.25}100%{--amp:0}}",
  "@media (prefers-reduced-motion:reduce){.mx *,.mx{animation:none!important;transition:none!important}}",
  ".mx[data-shape=tri] .fig{transform-origin:58px 114px}",
  ".mx[data-shape=tri] .pose,.mx[data-shape=tri] .loop{transform-origin:60px 74px}",
  ".mx[data-shape=tri] .eye,.mx[data-shape=tri] .eye circle:first-child{transform-origin:72px 62px}",
  ".mx[data-shape=tri] .pupil{transform-origin:74.3px 62.5px}",
  ".mx[data-shape=tri] .jaw{transform-origin:88px 72px}",
].join("\n");
