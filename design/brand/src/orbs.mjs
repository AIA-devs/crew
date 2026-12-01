import { AGENTS } from './agents.mjs';

const heartCells = ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'];

const emblem = (id) => {
  if (id === 'heartbit') {
    const s = 3.1, x0 = 30, y0 = 27;
    let r = '';
    heartCells.forEach((row, j) => [...row].forEach((c, i) => {
      if (c === 'X') r += `<rect x="${(x0 + i * s).toFixed(2)}" y="${(y0 + j * s).toFixed(2)}" width="${s + 0.2}" height="${s + 0.2}"/>`;
    }));
    return r;
  }
  if (id === 'recapp') return `<path d="M33 26.5 C 33 24.6, 35 23.6, 36.6 24.6 L 49 32.4 C 50.5 33.3, 50.5 35.3, 49 36.2 L 36.6 44 C 35 45, 33 44, 33 42 Z"/>`;
  if (id === 'rvn') return `<path d="M40 22 L40 44 L28 44 C 30 36, 34 28, 40 22 Z"/><path d="M43 20 C 50 26, 54 35, 55 44 L 43 44 Z"/>`;
  if (id === 'marketing') return `<path d="M40 22 C 41 30, 44 33, 52 34 C 44 35, 41 38, 40 46 C 39 38, 36 35, 28 34 C 36 33, 39 30, 40 22 Z"/>`;
  if (id === 'life') return `<path d="M30 44 C 29 32, 38 24, 52 23 C 52 37, 43 45, 30 44 Z"/><path d="M31 43 L 44 31" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none" opacity=".35"/>`;
  return `<ellipse cx="40" cy="33" rx="11" ry="7.5" transform="rotate(-35 40 33)"/>`;
};

export const orb = (id, o = {}) => {
  const a = AGENTS[id];
  const u = `ob-${id}${o.uid || ''}`;
  const vb = o.avatar ? '7 7 106 106' : '-14 -14 148 148';
  return `<svg class="crew ob${o.avatar ? ' av' : ''}${o.cls ? ' ' + o.cls : ''}" data-agent="${id}" data-state="${o.state || 'idle'}" viewBox="${vb}" ${o.size ? `width="${o.size}" height="${o.size}"` : ''} xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${a.name}" style="--d:${o.delay ?? 0}s;color:${a.deep}">
<defs>
<radialGradient id="${u}-b" cx="36%" cy="30%" r="78%"><stop offset="0" stop-color="${a.soft}"/><stop offset=".38" stop-color="${a.glow}"/><stop offset=".72" stop-color="${a.base}"/><stop offset="1" stop-color="${a.deep}"/></radialGradient>
<radialGradient id="${u}-r" cx="64%" cy="102%" r="70%"><stop offset="0" stop-color="${a.tint}" stop-opacity=".95"/><stop offset=".5" stop-color="${a.tint}" stop-opacity=".35"/><stop offset="1" stop-color="${a.tint}" stop-opacity="0"/></radialGradient>
<radialGradient id="${u}-h" cx="50%" cy="50%" r="50%"><stop offset=".5" stop-color="${a.glow}" stop-opacity=".55"/><stop offset="1" stop-color="${a.glow}" stop-opacity="0"/></radialGradient>
<radialGradient id="${u}-e" cx="50%" cy="40%" r="60%"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#F3F1FF"/></radialGradient>
<clipPath id="${u}-c"><circle cx="60" cy="60" r="53"/></clipPath>
</defs>
<circle class="halo" cx="60" cy="60" r="72" fill="url(#${u}-h)"/>
<g class="fig"><g class="pose"><g class="loop">
<circle class="sphere" cx="60" cy="60" r="53" fill="url(#${u}-b)"/>
<g clip-path="url(#${u}-c)"><circle class="rim" cx="60" cy="60" r="53" fill="url(#${u}-r)"/>
<g class="spin"><g class="emblem" fill="#FFFFFF" fill-opacity=".92">${emblem(id)}</g></g></g>
<g class="face"><g class="eyes"><rect class="e1" x="44" y="54" width="11" height="20" rx="5.5" fill="url(#${u}-e)"/><rect class="e2" x="65" y="54" width="11" height="20" rx="5.5" fill="url(#${u}-e)"/></g>
<rect class="mouth" x="52" y="80" width="16" height="11" rx="5.5" fill="#FFFFFF" fill-opacity=".95" opacity="0"/></g>
</g></g></g>
</svg>`;
};

export const orbsCSS = `
@property --amp{syntax:'<number>';inherits:true;initial-value:0}
.crew.ob{overflow:visible;display:block}
.ob.av .halo{display:none}
.ob .halo{transform-origin:60px 60px;opacity:.75;animation:ob-halo 3.8s cubic-bezier(.45,0,.55,1) infinite;animation-delay:calc(var(--d) * -1);transition:opacity .5s}
.ob .fig{transform-origin:60px 110px;animation:ob-breathe 3.8s cubic-bezier(.45,0,.55,1) infinite;animation-delay:calc(var(--d) * -1)}
.ob .pose{transform-origin:60px 60px;transition:transform .7s cubic-bezier(.34,1.35,.5,1)}
.ob .face{transition:transform .55s cubic-bezier(.34,1.35,.5,1)}
.ob .eyes{transform-origin:60px 62px;animation:ob-blink 6s infinite;animation-delay:calc(var(--d) * -2.3)}
.ob .eyes rect{transform-box:fill-box;transform-origin:center bottom;transition:transform .45s cubic-bezier(.34,1.35,.5,1)}
.ob .spin{transform-origin:60px 60px;animation:ob-drift 9s ease-in-out infinite;animation-delay:calc(var(--d) * -3)}
.ob .mouth{transform-box:fill-box;transform-origin:center top;transform:scale(calc(.4 + var(--amp) * .7),calc(var(--amp) * 1.1));opacity:0;transition:opacity .25s}

.ob[data-state=listening] .pose{transform:scale(1.045)}
.ob[data-state=listening] .face{transform:translate(-1px,2px)}
.ob[data-state=listening] .eyes rect{transform:scale(1.08,1.12)}
.ob[data-state=listening] .halo{opacity:1}

.ob[data-state=thinking] .face{transform:translate(3px,-6px)}
.ob[data-state=thinking] .eyes rect{transform:scaleY(.62)}
.ob[data-state=thinking] .spin{animation:ob-orbit 2.6s ease-in-out infinite}
.ob[data-state=thinking] .pose{animation:ob-tilt 2.6s ease-in-out infinite}

.ob[data-state=speaking]{animation:ob-talk 2.6s linear infinite}
.ob[data-state=speaking][data-live]{animation:none}
.ob[data-state=speaking] .mouth{opacity:1}
.ob[data-state=speaking] .face{transform:translateY(-3px)}
.ob[data-state=speaking] .loop{transform-origin:60px 112px;transform:scale(calc(1 + var(--amp) * .035),calc(1 + var(--amp) * .05))}
.ob[data-state=speaking] .halo{animation:none;opacity:calc(.55 + var(--amp) * .45);transform:scale(calc(1 + var(--amp) * .1))}

@keyframes ob-breathe{0%,100%{transform:scale(1,1)}50%{transform:scale(1.018,1.03)}}
@keyframes ob-halo{0%,100%{transform:scale(1);opacity:.6}50%{transform:scale(1.06);opacity:.85}}
@keyframes ob-blink{0%,92%,97%,100%{transform:scaleY(1)}94.5%{transform:scaleY(.1)}}
@keyframes ob-drift{0%,100%{transform:rotate(0)}50%{transform:rotate(-7deg)}}
@keyframes ob-orbit{0%,100%{transform:rotate(-8deg)}50%{transform:rotate(26deg)}}
@keyframes ob-tilt{0%,100%{transform:rotate(-2deg)}50%{transform:rotate(2deg)}}
@keyframes ob-talk{0%{--amp:0}6%{--amp:.85}12%{--amp:.3}18%{--amp:.95}25%{--amp:.15}31%{--amp:.7}36%{--amp:.05}44%{--amp:.9}50%{--amp:.4}55%{--amp:1}62%{--amp:.2}68%{--amp:.75}74%{--amp:0}82%{--amp:0}88%{--amp:.65}94%{--amp:.25}100%{--amp:0}}
@media (prefers-reduced-motion:reduce){.ob *,.ob{animation:none!important;transition:none!important}}
`;
