export const RIG = {
  heartbit: { name: 'HeartBit', body: '#F0566F', wing: '#E2475F', deep: '#9A2C45', crest: '#E1204A', glow: '#FF8FA6' },
  recapp: { name: 'RECAPP', body: '#1CC0CD', wing: '#14AEBB', deep: '#0B7F8A', crest: '#FF3B30', glow: '#5EEAD4' },
  rvn: { name: 'RVN', body: '#3F59ED', wing: '#3449DA', deep: '#2235A8', crest: '#FFFFFF', glow: '#7DB3FF' },
  crew: { name: 'Crew', body: '#4F46E5', wing: '#4338CA', deep: '#2E2A8F', crest: '#FFFFFF', glow: '#A5A6FF' },
  crewLight: { name: 'Crew', body: '#FFFFFF', wing: '#ECEBFF', deep: '#2E2A8F', crest: '#FFFFFF', glow: '#A5A6FF' },
};

export const BEAK = '#FCD34D';
export const JAW = '#F2A93B';
export const EYE = '#1B1A22';
export const MOUTH = '#4A1A2A';

const HEART = ['.XX...XX.', 'XXXX.XXXX', 'XXXXXXXXX', 'XXXXXXXXX', '.XXXXXXX.', '..XXXXX..', '...XXX...', '....X....'];

const runs = (rows, s, x0, y0) => {
  let d = '';
  rows.forEach((row, j) => {
    let i = 0;
    while (i < row.length) {
      if (row[i] !== 'X') { i++; continue; }
      let k = i;
      while (k < row.length && row[k] === 'X') k++;
      d += `M${(x0 + i * s).toFixed(2)} ${(y0 + j * s).toFixed(2)}h${((k - i) * s).toFixed(2)}v${s.toFixed(2)}h${(-(k - i) * s).toFixed(2)}z`;
      i = k;
    }
  });
  return d;
};

const FEATHER = 'M0 0 L-4.6 -15.5 A5.2 5.2 0 1 1 4.6 -15.5 Z';

const crest = (id, c) => {
  if (id === 'heartbit') {
    const s = 4.6, x0 = 56 - 4.5 * s, y0 = 4.4;
    return `<g class="crest"><path class="heart" d="${runs(HEART, s, x0, y0)}" fill="${c.crest}"/><path d="${runs(['X'], s, x0 + s, y0 + s)}" fill="#FFFFFF" fill-opacity=".82"/></g>`;
  }
  if (id === 'recapp') {
    return `<g class="crest"><path d="M56 42 C 56 28, 62 17, 75.5 13.6" fill="none" stroke="${c.deep}" stroke-width="2.6" stroke-linecap="round"/><g class="rec"><circle class="ring" cx="78.5" cy="12.8" r="4.8" fill="none" stroke="${c.crest}" stroke-width="1.6"/><circle cx="78.5" cy="12.8" r="4.8" fill="${c.crest}"/><circle cx="76.9" cy="11.2" r="1.5" fill="#FFFFFF" fill-opacity=".85"/></g></g>`;
  }
  if (id === 'rvn') {
    return `<g class="crest"><path d="M58.5 42 V5.2" stroke="${c.deep}" stroke-width="2.2" stroke-linecap="round"/><path class="pennant" d="M59.6 5.6 L69.5 8.4 L59.6 11.2 Z" fill="${BEAK}" stroke="${c.deep}" stroke-width="1.1" stroke-linejoin="round"/><path class="sail" d="M57 9 A24 24 0 0 0 33 33 H57 Z" fill="${c.crest}" stroke="${c.deep}" stroke-width="1.4" stroke-linejoin="round"/></g>`;
  }
  const f = (a, col) => `<path d="${FEATHER}" transform="translate(56 43) rotate(${a}) scale(1.32)" fill="${col}" stroke="${c.deep}" stroke-width="1" stroke-linejoin="round"/>`;
  return `<g class="crest">${f(-30, RIG.heartbit.body)}${f(30, RIG.rvn.body)}${f(0, RIG.recapp.body)}</g>`;
};

export const geo = (id, o = {}) => {
  const c = RIG[o.palette || id];
  const vb = o.viewBox || '0 0 120 120';
  return `<svg class="crew geo${o.cls ? ' ' + o.cls : ''}" data-agent="${id}" data-state="${o.state || 'idle'}" viewBox="${vb}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${c.name}"${o.size ? ` width="${o.size}" height="${o.size}"` : ''} style="--d:${o.delay ?? 0}s">
<g class="fig">
<g class="feet" stroke="${c.deep}" stroke-width="1.7" stroke-linecap="round" fill="none"><path d="M51 100 V111.5 H44"/><path d="M62.5 100 V111.5 H55.5"/></g>
<g class="pose"><g class="loop">
${crest(id, c)}
<circle class="body" cx="56" cy="70" r="31" fill="${c.body}" stroke="${c.deep}" stroke-width="1.3"/>
<path class="wing" d="M79.4 74.7 L91.9 105.4 L64 87.4 A10.5 10.5 0 1 1 79.4 74.7 Z" fill="${c.wing}" stroke="${c.deep}" stroke-width="1.3" stroke-linejoin="round"/>
<g class="face">
<g class="eyes" fill="${EYE}"><g class="eye"><rect x="35.6" y="52.4" width="5.4" height="10.8" rx="2.7"/><circle cx="37.5" cy="55" r="1.15" fill="#FFFFFF"/></g><g class="eye"><rect x="47.4" y="52.4" width="5.4" height="10.8" rx="2.7"/><circle cx="49.3" cy="55" r="1.15" fill="#FFFFFF"/></g></g>
<g class="beak"><ellipse class="mouth" cx="44.3" cy="64.8" rx="4" ry="2.6" fill="${MOUTH}"/><path class="jaw" d="M40.4 63.4 L48.2 63.4 L44.3 69.6 Z" fill="${JAW}" stroke="${c.deep}" stroke-width="1" stroke-linejoin="round"/><path class="bill" d="M38.8 61 L49.8 61 L44.3 67.4 Z" fill="${BEAK}" stroke="${c.deep}" stroke-width="1" stroke-linejoin="round"/></g>
</g>
<g class="dots" fill="${c.deep}"><circle cx="93" cy="40" r="2.4"/><circle cx="100" cy="31" r="3"/><circle cx="108" cy="21" r="3.6"/></g>
</g></g>
</g>
</svg>`;
};

export const geoCSS = `
@property --amp{syntax:'<number>';inherits:true;initial-value:0}
.crew.geo{overflow:visible;display:block}
.geo .fig{transform-origin:56px 111px;animation:geo-breathe 3.8s cubic-bezier(.45,0,.55,1) infinite;animation-delay:calc(var(--d) * -1)}
.geo .pose{transform-origin:56px 72px;transition:transform .6s cubic-bezier(.34,1.45,.55,1)}
.geo .loop{transform-origin:56px 72px}
.geo .face{transition:transform .45s cubic-bezier(.34,1.3,.55,1)}
.geo .eyes{transform-origin:44.2px 57.8px;transition:transform .4s cubic-bezier(.34,1.45,.55,1)}
.geo .eye{transform-box:fill-box;transform-origin:center;animation:geo-blink 5.4s infinite;animation-delay:calc(var(--d) * -1.7)}
.geo .jaw{transform:translateY(calc(var(--amp) * 5px))}
.geo .mouth{transform-box:fill-box;transform-origin:50% 0;transform:scaleY(calc(1 + var(--amp) * 1.1));opacity:calc(var(--amp) * 5)}
.geo .wing{transform-origin:72px 79px;transform:rotate(calc(var(--amp) * -7deg))}
.geo .crest{transform-origin:56px 41px;transition:transform .5s cubic-bezier(.34,1.45,.55,1)}
.geo .dots circle{opacity:0;transform-box:fill-box;transform-origin:center;transform:scale(.3);transition:opacity .3s,transform .3s}
.geo[data-agent=heartbit] .heart{transform-origin:56px 41px;animation:geo-beat 1.9s cubic-bezier(.4,0,.6,1) infinite}
.geo[data-agent=recapp] .rec{transform-box:fill-box;transform-origin:center;animation:geo-rec 2.4s ease-in-out infinite}
.geo[data-agent=recapp] .ring{transform-box:fill-box;transform-origin:center;opacity:0}
.geo[data-agent=rvn] .crest{transform-origin:58.5px 41px;animation:geo-sway 4.6s ease-in-out infinite}
.geo[data-agent=rvn] .pennant{transform-origin:59.6px 8.4px;animation:geo-flutter .9s ease-in-out infinite}
.geo[data-agent=rvn] .sail{transform-origin:57px 33px;transform:scale(calc(1 + var(--amp) * .07))}
.geo[data-agent=crew] .crest{animation:geo-fan 3.4s ease-in-out infinite}

.geo[data-state=listening] .pose{transform:rotate(-9deg)}
.geo[data-state=listening] .loop{animation:geo-listen 2.8s ease-in-out infinite}
.geo[data-state=listening] .eyes{transform:scale(1.14)}
.geo[data-state=listening] .face{transform:translate(-1.2px,.6px)}
.geo[data-state=listening][data-agent=recapp] .rec{animation:none}
.geo[data-state=listening][data-agent=recapp] .ring{animation:geo-ring 1.4s ease-out infinite}
.geo[data-state=listening][data-agent=heartbit] .heart{animation-duration:1.3s}

.geo[data-state=thinking] .pose{transform:rotate(5deg) translateY(-1px)}
.geo[data-state=thinking] .face{transform:translate(2.6px,-3.2px)}
.geo[data-state=thinking] .eyes{animation:geo-ponder 3.2s ease-in-out infinite}
.geo[data-state=thinking] .dots circle{opacity:1;transform:scale(1);animation:geo-dots 1.5s ease-in-out infinite}
.geo[data-state=thinking] .dots circle:nth-child(2){animation-delay:.18s}
.geo[data-state=thinking] .dots circle:nth-child(3){animation-delay:.36s}
.geo[data-state=thinking] .crest{transform:rotate(6deg)}
.geo[data-state=thinking][data-agent=rvn] .crest{animation-duration:7s}

.geo[data-state=speaking]{animation:geo-talk 2.6s linear infinite}
.geo[data-state=speaking][data-live]{animation:none}
.geo[data-state=speaking] .loop{transform:translateY(calc(var(--amp) * -2.4px)) rotate(calc(var(--amp) * -2deg))}
.geo[data-state=speaking] .eyes{transform:scaleY(calc(1 - var(--amp) * .18))}
.geo[data-state=speaking][data-agent=heartbit] .heart{animation:none;transform:scale(calc(1 + var(--amp) * .12))}
.geo[data-state=speaking][data-agent=recapp] .rec{animation-duration:.9s}

@keyframes geo-breathe{0%,100%{transform:scale(1,1)}50%{transform:scale(1.018,1.034)}}
@keyframes geo-blink{0%,90%,96%,100%{transform:scaleY(1)}93%{transform:scaleY(.1)}}
@keyframes geo-beat{0%,100%{transform:scale(1)}14%{transform:scale(1.11)}26%{transform:scale(.98)}38%{transform:scale(1.07)}55%{transform:scale(1)}}
@keyframes geo-rec{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.5;transform:scale(.84)}}
@keyframes geo-ring{0%{opacity:.9;transform:scale(1)}100%{opacity:0;transform:scale(2.3)}}
@keyframes geo-sway{0%,100%{transform:rotate(-3deg)}50%{transform:rotate(3.5deg)}}
@keyframes geo-flutter{0%,100%{transform:scaleX(1) skewY(0)}50%{transform:scaleX(.82) skewY(-6deg)}}
@keyframes geo-fan{0%,100%{transform:scale(1)}50%{transform:scale(1.06) rotate(-2deg)}}
@keyframes geo-listen{0%,100%{transform:rotate(0)}50%{transform:rotate(-2.5deg)}}
@keyframes geo-ponder{0%,100%{transform:translate(0,0)}45%{transform:translate(-2.4px,0)}70%{transform:translate(-1.6px,.4px)}}
@keyframes geo-dots{0%,100%{transform:translateY(0);opacity:.35}40%{transform:translateY(-2.5px);opacity:1}}
@keyframes geo-talk{0%{--amp:0}6%{--amp:.85}12%{--amp:.3}18%{--amp:.95}25%{--amp:.15}31%{--amp:.7}36%{--amp:.05}44%{--amp:.9}50%{--amp:.4}55%{--amp:1}62%{--amp:.2}68%{--amp:.75}74%{--amp:0}82%{--amp:0}88%{--amp:.65}94%{--amp:.25}100%{--amp:0}}
@media (prefers-reduced-motion:reduce){.geo *,.geo{animation:none!important;transition:none!important}}
`;

export const STATIC_CSS = '.geo *{animation:none!important;transition:none!important}';

export const AVATAR_VB = '18 2 80 80';
