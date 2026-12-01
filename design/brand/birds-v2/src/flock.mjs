import fs from 'node:fs';
import path from 'node:path';
import { bird } from '../../src/flock.mjs';
import { AGENTS, INK, BEAK } from '../../src/agents.mjs';
import { ROOT } from './assets.mjs';

const IDS = ['heartbit', 'recapp', 'rvn'];
const f = v => +v.toFixed(2);

const roundedTri = (P, r) => {
  const n = P.map((A, i) => {
    const B = P[(i + 1) % 3], dx = B[0] - A[0], dy = B[1] - A[1], l = Math.hypot(dx, dy);
    return [dy / l, -dx / l];
  });
  const at = (p, k) => `${f(p[0] + n[k][0] * r)} ${f(p[1] + n[k][1] * r)}`;
  let d = `M${at(P[0], 0)}`;
  for (let i = 0; i < 3; i++) {
    const B = P[(i + 1) % 3], j = (i + 1) % 3;
    d += ` L${at(B, i)} A${r} ${r} 0 0 1 ${at(B, j)}`;
  }
  return d + ' Z';
};

const BODY = roundedTri([[60, 30], [98, 100], [22, 100]], 8);

export const tri = id => {
  const a = AGENTS[id];
  const src = bird(id, { bg: false });
  const crest = src.slice(src.indexOf('<g class="crest"'), src.indexOf('\n<path class="tail"'));
  return `<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${a.name}">
<defs><clipPath id="tri-${id}-c"><path d="${BODY}"/></clipPath></defs>
<g class="feet" stroke="${BEAK}" stroke-width="3.6" stroke-linecap="round" fill="none"><path d="M50 106 v8 M46.5 114 h7"/><path d="M66 106 v8 M62.5 114 h7"/></g>
<g transform="translate(0 -6)">${crest}</g>
<path class="tail" d="M27 82 L6 72 C 5 81, 7 90, 12 97 L29 93 Z" fill="${a.deep}" stroke="${a.deep}" stroke-width="3" stroke-linejoin="round"/>
<path class="body" d="${BODY}" fill="${a.base}"/>
<g clip-path="url(#tri-${id}-c)"><ellipse cx="76" cy="98" rx="30" ry="20" fill="${a.soft}"/></g>
<path class="wing" d="M60 74 C 48 62, 28 70, 20 101 C 36 100, 50 96, 57 89 C 63 84, 63 78, 60 74 Z" fill="${a.deep}"/>
<g class="beak"><path d="M88 64 L106 70 L88 72 Z" fill="${BEAK}" stroke="${BEAK}" stroke-width="2.4" stroke-linejoin="round"/><path class="jaw" d="M88 72 L102 72 L88 78 Z" fill="#F08C00" stroke="#F08C00" stroke-width="2.4" stroke-linejoin="round"/></g>
<g class="eye"><circle cx="72" cy="62" r="9.5" fill="#FFFFFF"/><g class="pupil"><circle cx="74.3" cy="62.5" r="5.5" fill="${INK}"/><circle cx="76.2" cy="60.2" r="1.9" fill="#FFFFFF"/></g></g>
</svg>`;
};

const round = id => bird(id, { bg: false }).replace(/ data-state="[^"]*"/, '');
const BOX = { round: [7, 5, 107, 109], tri: [4, 0, 108, 116] };
const FAMILIES = {
  'flock-orig': { heartbit: 'round', recapp: 'round', rvn: 'round' },
  'flock-tri': { heartbit: 'tri', recapp: 'tri', rvn: 'tri' },
  'flock-mix': { heartbit: 'round', recapp: 'tri', rvn: 'tri' },
};

for (const [key, shapes] of Object.entries(FAMILIES)) {
  const dir = path.join(ROOT, key, 'svg');
  fs.mkdirSync(dir, { recursive: true });
  const meta = {};
  IDS.forEach(id => {
    fs.writeFileSync(path.join(dir, `${id}.svg`), (shapes[id] === 'tri' ? tri(id) : round(id)) + '\n');
    meta[id] = { viewBox: [0, 0, 120], bbox: BOX[shapes[id]] };
  });
  fs.writeFileSync(path.join(dir, 'frame.json'), JSON.stringify(meta, null, 1) + '\n');
}
