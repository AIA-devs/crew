import { AGENTS, INK } from './agents.mjs';

const EGG = 'M60 13 C 83 13, 97 46, 97 70 C 97 93, 81 107, 60 107 C 39 107, 23 93, 23 70 C 23 46, 37 13, 60 13 Z';
const ZIG = [[8, 50], [20, 56], [32, 47], [44, 56], [56, 47], [68, 56], [80, 47], [91, 55], [101, 48], [112, 52]];
const zig = ZIG.map(([x, y]) => `${x} ${y}`).join(' L ');
const CAP = `M8 0 L112 0 L112 55 L ${[...ZIG].reverse().map(([x, y]) => `${x} ${y}`).join(' L ')} Z`;
const BASE = `M ${zig} L112 55 L112 120 L8 120 Z`;
const heartCells = ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'];
const pxHeart = (cx, cy, s, fill) => {
  let r = '';
  heartCells.forEach((row, j) => [...row].forEach((c, i) => { if (c === 'X') r += `<rect x="${(cx - 3.5 * s + i * s).toFixed(2)}" y="${(cy - 3 * s + j * s).toFixed(2)}" width="${(s + 0.15).toFixed(2)}" height="${(s + 0.15).toFixed(2)}"/>`; }));
  return `<g fill="${fill}">${r}</g>`;
};

const shell = (id, a, u) => {
  const shellFill = id === 'rvn' ? '#FFFFFF' : a.base;
  if (id === 'crew-light') return { shellFill: '#F7F6FF', capFill: AGENTS.crew.base, capArt: `<path d="M60 20 l2.6 6.4 6.4 2.6 -6.4 2.6 -2.6 6.4 -2.6 -6.4 -6.4 -2.6 6.4 -2.6 Z" fill="#FFFFFF"/>`, baseArt: '', top: '' };
  let capArt = '', baseArt = '', top = '';
  if (id === 'heartbit') {
    capArt = pxHeart(60, 31, 2.6, '#FFFFFF') ;
    baseArt = pxHeart(38, 80, 1.9, a.deep) + pxHeart(80, 92, 1.6, a.deep) + pxHeart(74, 70, 1.3, a.soft);
  }
  if (id === 'recapp') {
    let st = '';
    for (let i = -4; i < 9; i++) st += `<path d="M${10 + i * 14} 56 L${24 + i * 14} 0 L${31 + i * 14} 0 L${17 + i * 14} 56 Z"/>`;
    capArt = `<rect x="0" y="34" width="120" height="30" fill="${INK}"/><g fill="#FFFFFF">${st.replace(/<path/g, '<path clip-path="url(#' + u + '-band)"')}</g>`;
    baseArt = `<circle cx="78" cy="82" r="6.5" fill="#FF3B30"/><circle cx="76" cy="80" r="2" fill="#FFFFFF" fill-opacity=".9"/>`;
  }
  if (id === 'rvn') {
    capArt = '';
    baseArt = [66, 78, 90, 102].map(y => `<rect x="0" y="${y}" width="120" height="6" fill="${a.base}"/>`).join('');
  }
  if (id === 'marketing') {
    capArt = [[46, 30, 4], [70, 24, 2.6], [62, 40, 3.2], [80, 42, 2.2]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${a.deep}"/>`).join('');
    baseArt = [[36, 72, 4.5], [52, 90, 3], [80, 76, 5], [70, 98, 2.6], [88, 92, 2.2], [44, 100, 2]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${a.deep}"/>`).join('');
  }
  if (id === 'life') {
    top = `<g class="sprout" transform="translate(0 3)"><path d="M60 15 C 60 12, 60.5 10, 61.5 6" fill="none" stroke="${INK}" stroke-width="3.4" stroke-linecap="round"/><path d="M61 8 C 64 0, 74 -1, 80 1 C 78 8, 70 12, 61 8 Z" fill="${a.base}" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/><path d="M60.5 10 C 56 3, 48 2, 42 4 C 44 10, 52 13, 60.5 10 Z" fill="${a.deep}" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/></g>`;
    baseArt = `<path d="M30 84 C 44 78, 60 90, 74 84 S 92 80, 96 82" fill="none" stroke="${a.deep}" stroke-width="3.5" stroke-linecap="round"/>`;
  }
  if (id === 'crew') {
    capArt = `<path d="M60 22 l2.4 6 6 2.4 -6 2.4 -2.4 6 -2.4 -6 -6 -2.4 6 -2.4 Z" fill="#FFFFFF"/>`;
  }
  return { shellFill, capFill: id === 'rvn' ? a.deep : shellFill, capArt, baseArt, top };
};

export const egg = (id, o = {}) => {
  const a = AGENTS[id] || AGENTS.crew;
  const u = `aj-${id}${o.uid || ''}`;
  const { shellFill, capFill, capArt, baseArt, top } = shell(id, a, u);
  const bg = o.bg === false ? '' : `<circle class="bg" cx="60" cy="60" r="60" fill="${a.base}" fill-opacity=".16"/>`;
  const sw = o.stroke || 3.6;
  return `<svg class="crew aj${o.cls ? ' ' + o.cls : ''}" data-agent="${id}" data-state="${o.state || 'idle'}" viewBox="${o.pad ? '-8 -10 136 136' : '0 0 120 120'}" ${o.size ? `width="${o.size}" height="${o.size}"` : ''} xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${a.name}" style="--d:${o.delay ?? 0}s">
<defs>
<clipPath id="${u}-egg"><path d="${EGG}"/></clipPath>
<clipPath id="${u}-cap"><path d="${CAP}"/></clipPath>
<clipPath id="${u}-base"><path d="${BASE}"/></clipPath>
<linearGradient id="${u}-in" x1="0" y1="0" x2="0" y2="1"><stop offset=".3" stop-color="${INK}"/><stop offset=".6" stop-color="${a.deep}" stop-opacity=".9"/></linearGradient>
<clipPath id="${u}-band"><rect x="0" y="34" width="120" height="30"/></clipPath>
</defs>
${bg}
<g class="fig"><g class="pose">
<g class="inside"><path d="${EGG}" fill="url(#${u}-in)" clip-path="url(#${u}-band)"/>
<g class="eyes"><g class="look" transform="translate(0 -2)"><ellipse class="ey" cx="44" cy="50" rx="4.4" ry="5.4" fill="#FFFFFF"/><ellipse class="ey" cx="67.5" cy="50" rx="4.4" ry="5.4" fill="#FFFFFF"/></g></g></g>
<g class="base"><g clip-path="url(#${u}-base)"><path d="${EGG}" fill="${shellFill}"/><g clip-path="url(#${u}-egg)">${baseArt}<path d="M30 92 C 36 100, 46 104, 56 104" fill="none" stroke="#000" stroke-opacity=".12" stroke-width="5" stroke-linecap="round"/></g><path d="${EGG}" fill="none" stroke="${INK}" stroke-width="${sw}"/><path d="M ${zig}" fill="none" stroke="${INK}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round" clip-path="url(#${u}-egg)"/></g></g>
<g class="cap" transform="translate(0 -4) rotate(9 96 52)"><g class="capin">${top}<g clip-path="url(#${u}-cap)"><path d="${EGG}" fill="${capFill}"/><g clip-path="url(#${u}-egg)">${capArt}<path d="M44 24 C 48 19, 53 17, 57 17" fill="none" stroke="#FFFFFF" stroke-opacity=".55" stroke-width="4" stroke-linecap="round"/></g><path d="${EGG}" fill="none" stroke="${INK}" stroke-width="${sw}"/><path d="M ${zig}" fill="none" stroke="${INK}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round" clip-path="url(#${u}-egg)"/></g></g></g>
</g></g>
</svg>`;
};

export const ajarCSS = `
@property --amp{syntax:'<number>';inherits:true;initial-value:0}
.crew.aj{overflow:visible;display:block}
.aj .fig{transform-origin:60px 107px;animation:aj-breathe 3.6s cubic-bezier(.45,0,.55,1) infinite;animation-delay:calc(var(--d) * -1)}
.aj .pose{transform-origin:60px 107px;transition:transform .6s cubic-bezier(.34,1.4,.5,1)}
.aj .cap{transform-origin:96px 52px;transform:translateY(-4px) rotate(9deg);transition:transform .55s cubic-bezier(.34,1.5,.5,1)}
.aj .capin{transform-origin:96px 52px}
.aj .eyes{transform-origin:59px 49px;animation:aj-blink 5.4s infinite;animation-delay:calc(var(--d) * -2.1)}
.aj .look{transition:transform .45s cubic-bezier(.34,1.3,.5,1);transform:translateY(-2px)}
.aj .ey{transform-box:fill-box;transform-origin:center;transition:transform .4s cubic-bezier(.34,1.4,.5,1)}
.aj[data-agent=life] .sprout{transform-origin:62px 15px;animation:aj-sway 4.4s ease-in-out infinite}
@keyframes aj-sway{0%,100%{transform:translateY(3px) rotate(-4deg)}50%{transform:translateY(3px) rotate(5deg)}}

.aj[data-state=listening] .cap{transform:translateY(-8px) rotate(13deg)}
.aj[data-state=listening] .look{transform:translateY(-4px)}
.aj[data-state=listening] .ey{transform:scale(1.18)}
.aj[data-state=listening] .pose{transform:rotate(-3deg)}

.aj[data-state=thinking] .cap{transform:translateY(-2px) rotate(18deg)}
.aj[data-state=thinking] .look{animation:aj-ponder 3s ease-in-out infinite}
.aj[data-state=thinking] .ey{transform:scale(.9,.7)}
.aj[data-state=thinking] .capin{animation:aj-wobble 1.6s ease-in-out infinite}

.aj[data-state=speaking]{animation:aj-talk 2.6s linear infinite}
.aj[data-state=speaking][data-live]{animation:none}
.aj[data-state=speaking] .cap{transition:none;transform:translateY(calc(-3px - var(--amp) * 7px)) rotate(calc(6deg + var(--amp) * 9deg))}
.aj[data-state=speaking] .look{transform:translateY(calc(-2px - var(--amp) * 3px))}

@keyframes aj-breathe{0%,100%{transform:scale(1,1)}50%{transform:scale(1.02,1.03)}}
@keyframes aj-blink{0%,91%,96%,100%{transform:scaleY(1)}93.5%{transform:scaleY(.08)}}
@keyframes aj-ponder{0%,100%{transform:translate(-4px,-4px)}50%{transform:translate(4px,-5px)}}
@keyframes aj-wobble{0%,100%{transform:rotate(0)}50%{transform:rotate(3deg)}}
@keyframes aj-talk{0%{--amp:0}6%{--amp:.85}12%{--amp:.3}18%{--amp:.95}25%{--amp:.15}31%{--amp:.7}36%{--amp:.05}44%{--amp:.9}50%{--amp:.4}55%{--amp:1}62%{--amp:.2}68%{--amp:.75}74%{--amp:0}82%{--amp:0}88%{--amp:.65}94%{--amp:.25}100%{--amp:0}}
@media (prefers-reduced-motion:reduce){.aj *,.aj{animation:none!important;transition:none!important}}
`;
