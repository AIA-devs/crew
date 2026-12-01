import { AGENTS, INK, BEAK } from './agents.mjs';

const heartCells = ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'];

const crest = (id, a) => {
  if (id === 'heartbit') {
    const s = 4.2, x0 = 58 - 3.5 * s, y0 = 9;
    let r = '';
    heartCells.forEach((row, j) => [...row].forEach((c, i) => {
      if (c === 'X') r += `<rect x="${(x0 + i * s).toFixed(2)}" y="${(y0 + j * s).toFixed(2)}" width="${s + 0.25}" height="${s + 0.25}"/>`;
    }));
    return `<g class="crest" fill="${a.deep}">${r}<rect x="${(x0 + s).toFixed(2)}" y="${(y0 + s).toFixed(2)}" width="${s}" height="${s}" fill="#FFFFFF" fill-opacity=".85"/></g>`;
  }
  if (id === 'recapp') {
    return `<g class="crest"><path d="M57 38 C 55 26, 60 18, 70 15" fill="none" stroke="${a.deep}" stroke-width="5" stroke-linecap="round"/><g class="rec"><circle cx="71" cy="14" r="7.5" fill="#FF3B30"/><circle cx="68.6" cy="11.6" r="2.3" fill="#FFFFFF" fill-opacity=".9"/></g></g>`;
  }
  if (id === 'rvn') {
    return `<g class="crest"><path d="M50 40 L50 17 C 43 25, 39 33, 38 40 Z" fill="${a.deep}" stroke="${a.deep}" stroke-width="2" stroke-linejoin="round"/><path d="M56 40 L56 6 C 66 15, 74 27, 78 40 Z" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/><path d="M56 40 L56 6" stroke="${a.deep}" stroke-width="2.4" stroke-linecap="round"/></g>`;
  }
  if (id === 'marketing') {
    return `<g class="crest"><ellipse cx="58" cy="24" rx="5.5" ry="15" fill="${a.deep}" transform="rotate(-34 58 40)"/><ellipse cx="58" cy="24" rx="5.5" ry="15" fill="${BEAK}" transform="rotate(34 58 40)"/><ellipse cx="58" cy="22" rx="6" ry="16" fill="${a.base}"/><circle cx="58" cy="11" r="3" fill="#FFFFFF" fill-opacity=".8"/></g>`;
  }
  if (id === 'life') {
    return `<g class="crest"><path d="M58 40 C 58 30, 59 24, 61 18" fill="none" stroke="${a.deep}" stroke-width="3.5" stroke-linecap="round"/><path d="M60 22 C 64 10, 76 8, 82 11 C 80 20, 70 26, 60 22 Z" fill="${a.base}"/><path d="M59 27 C 54 18, 44 17, 39 20 C 42 28, 52 31, 59 27 Z" fill="${a.deep}"/></g>`;
  }
  return `<g class="crest"><ellipse cx="54" cy="32" rx="4" ry="9" fill="${a.deep}" transform="rotate(-20 56 40)"/><ellipse cx="60" cy="30" rx="4" ry="10" fill="${a.base}" transform="rotate(12 58 40)"/></g>`;
};

export const bird = (id, o = {}) => {
  const a = AGENTS[id];
  const uid = `fl-${id}${o.uid || ''}`;
  const crop = o.crop === true ? 1.24 : o.crop || 0;
  const bg = o.bg === false ? '' : `<circle class="bg" cx="60" cy="60" r="60" fill="${a.base}" fill-opacity=".16"/>`;
  return `<svg class="crew fl${o.cls ? ' ' + o.cls : ''}" data-agent="${id}" data-state="${o.state || 'idle'}" viewBox="${o.pad ? '-8 -8 136 136' : '0 0 120 120'}" ${o.size ? `width="${o.size}" height="${o.size}"` : ''} xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${a.name}" style="--d:${o.delay ?? 0}s">
<defs><clipPath id="${uid}-c"><circle cx="58" cy="68" r="34"/></clipPath><clipPath id="${uid}-d"><circle cx="60" cy="60" r="60"/></clipPath></defs>
${bg}
${crop ? `<g clip-path="url(#${uid}-d)"><g transform="translate(60 38) scale(${crop}) translate(-60 -38)">` : ''}<g class="fig">${crop ? '' : `<g class="feet" stroke="${BEAK}" stroke-width="3.6" stroke-linecap="round" fill="none"><path d="M51 99 v7 M47.5 106.5 h7"/><path d="M64 99 v7 M60.5 106.5 h7"/></g>`}<g class="pose"><g class="loop">
${crest(id, a)}
<path class="tail" d="M31 76 L9 67 C 8 76, 10 85, 15 92 L32 88 Z" fill="${a.deep}" stroke="${a.deep}" stroke-width="3" stroke-linejoin="round"/>
<circle class="body" cx="58" cy="68" r="34" fill="${a.base}"/>
<g clip-path="url(#${uid}-c)"><ellipse cx="74" cy="92" rx="30" ry="24" fill="${a.soft}"/></g>
<path class="wing" d="M64 68 C 52 56, 30 62, 21 95 C 38 94, 52 90, 60 83 C 66 78, 67 72, 64 68 Z" fill="${a.deep}"/>
<g class="thinkdots" fill="${a.deep}"><circle cx="98" cy="36" r="2.6" opacity="0"/><circle cx="105" cy="27" r="3.2" opacity="0"/><circle cx="112.5" cy="17" r="3.8" opacity="0"/></g>
<g class="beak"><path d="M87 55 L105 62 L87 64 Z" fill="${BEAK}" stroke="${BEAK}" stroke-width="2.4" stroke-linejoin="round"/><path class="jaw" d="M87 64 L101 64 L87 70 Z" fill="#F08C00" stroke="#F08C00" stroke-width="2.4" stroke-linejoin="round"/></g>
<g class="eye"><circle cx="75" cy="56" r="10.5" fill="#FFFFFF"/><g class="pupil"><circle cx="77.5" cy="56.5" r="6" fill="${INK}"/><circle cx="79.6" cy="54" r="2.1" fill="#FFFFFF"/></g></g>
</g></g></g>${crop ? '</g></g>' : ''}
</svg>`;
};

export const flockCSS = `
@property --amp{syntax:'<number>';inherits:true;initial-value:0}
.crew.fl{overflow:visible;display:block}
.fl .fig{transform-origin:58px 104px;animation:fl-breathe 3.8s cubic-bezier(.45,0,.55,1) infinite;animation-delay:calc(var(--d) * -1)}
.fl .pose{transform-origin:58px 70px;transition:transform .6s cubic-bezier(.34,1.45,.55,1)}
.fl .loop{transform-origin:58px 70px}
.fl .eye{transform-origin:75px 56px;animation:fl-blink 5.6s infinite;animation-delay:calc(var(--d) * -1.7)}
.fl .eye circle:first-child{transition:transform .4s cubic-bezier(.34,1.45,.55,1);transform-origin:75px 56px}
.fl .pupil{transform-origin:77.5px 56.5px;transition:transform .45s cubic-bezier(.34,1.3,.55,1)}
.fl .jaw{transform-origin:87px 64px;transform:rotate(calc(var(--amp) * 26deg))}
.fl .crest{transform-origin:58px 40px;transition:transform .5s cubic-bezier(.34,1.45,.55,1)}
.fl .thinkdots circle{opacity:0;transform-box:fill-box;transform-origin:center;transform:scale(.3);transition:opacity .3s,transform .3s}
.fl[data-agent=heartbit] .crest{animation:fl-beat 1.9s cubic-bezier(.4,0,.6,1) infinite}
.fl[data-agent=recapp] .rec{transform-box:fill-box;transform-origin:center;animation:fl-rec 2.4s ease-in-out infinite}
.fl[data-agent=rvn] .crest{animation:fl-sway 4.6s ease-in-out infinite}
.fl[data-agent=life] .crest{animation:fl-sway 5.2s ease-in-out infinite}
.fl[data-agent=marketing] .crest{animation:fl-fan 3.2s ease-in-out infinite}

.fl[data-state=listening] .pose{transform:rotate(-11deg)}
.fl[data-state=listening] .loop{animation:fl-listen 2.8s ease-in-out infinite}
.fl[data-state=listening] .eye circle:first-child{transform:scale(1.1)}
.fl[data-state=listening] .pupil{transform:translate(1.5px,.5px) scale(1.12)}

.fl[data-state=thinking] .pose{transform:rotate(5deg) translateY(-1px)}
.fl[data-state=thinking] .pupil{animation:fl-ponder 3.2s ease-in-out infinite}
.fl[data-state=thinking] .thinkdots circle{opacity:1;transform:scale(1);animation:fl-dots 1.5s ease-in-out infinite}
.fl[data-state=thinking] .thinkdots circle:nth-child(2){animation-delay:.18s}
.fl[data-state=thinking] .thinkdots circle:nth-child(3){animation-delay:.36s}

.fl[data-state=speaking]{animation:fl-talk 2.6s linear infinite}
.fl[data-state=speaking][data-live]{animation:none}
.fl[data-state=speaking] .loop{transform:translateY(calc(var(--amp) * -2.5px)) scale(calc(1 + var(--amp) * .015))}
.fl[data-state=speaking] .pupil{transform:translate(1px,0)}
.fl[data-state=speaking] .rec{animation-duration:.9s}

@keyframes fl-breathe{0%,100%{transform:scale(1,1)}50%{transform:scale(1.02,1.035)}}
@keyframes fl-blink{0%,91%,97%,100%{transform:scaleY(1)}93.5%{transform:scaleY(.08)}}
@keyframes fl-beat{0%,100%{transform:scale(1)}14%{transform:scale(1.12)}26%{transform:scale(.98)}38%{transform:scale(1.08)}55%{transform:scale(1)}}
@keyframes fl-rec{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.55;transform:scale(.86)}}
@keyframes fl-sway{0%,100%{transform:rotate(-3deg)}50%{transform:rotate(4deg)}}
@keyframes fl-fan{0%,100%{transform:scale(1) rotate(0)}50%{transform:scale(1.06) rotate(2deg)}}
@keyframes fl-listen{0%,100%{transform:rotate(0)}50%{transform:rotate(-2.5deg)}}
@keyframes fl-ponder{0%,100%{transform:translate(-2px,-3.6px)}45%{transform:translate(1.8px,-3.8px)}70%{transform:translate(1.4px,-3.2px)}}
@keyframes fl-dots{0%,100%{transform:translateY(0);opacity:.35}40%{transform:translateY(-2.5px);opacity:1}}
@keyframes fl-talk{0%{--amp:0}6%{--amp:.85}12%{--amp:.3}18%{--amp:.95}25%{--amp:.15}31%{--amp:.7}36%{--amp:.05}44%{--amp:.9}50%{--amp:.4}55%{--amp:1}62%{--amp:.2}68%{--amp:.75}74%{--amp:0}82%{--amp:0}88%{--amp:.65}94%{--amp:.25}100%{--amp:0}}
@media (prefers-reduced-motion:reduce){.fl *,.fl{animation:none!important;transition:none!important}}
`;
