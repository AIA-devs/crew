import fs from 'node:fs';
import path from 'node:path';
import { bird, flockCSS } from '../../src/flock.mjs';
import { AGENTS as FLOCK, INK, BEAK } from '../../src/agents.mjs';
import { WORD, WORD_W } from './styles.mjs';
import { ROOT } from './assets.mjs';

export const IDS = ['heartbit', 'recapp', 'rvn', 'yourproblemsuka', 'claude-workers', 'chats'];

export const MIX = {
  heartbit: { ...FLOCK.heartbit, shape: 'round', crestName: 'Pixel heart' },
  recapp: { ...FLOCK.recapp, shape: 'tri', crestName: 'Antenna with a REC light' },
  rvn: { ...FLOCK.rvn, shape: 'tri', crestName: 'Sail' },
  yourproblemsuka: { name: 'Yourproblemsuka', area: 'Telegram chats, answered by voice and text', base: '#2FBF71', deep: '#1E9A57', soft: '#CDF3DD', shape: 'round', crestName: 'Speech bubble with a voice wave' },
  'claude-workers': { name: 'Claude Workers', area: 'Builds Crew, the messenger of this flock', base: '#8B5CF6', deep: '#6A3FDB', soft: '#E4DAFF', shape: 'tri', crestName: 'Gear' },
  chats: { name: 'Chats', area: 'His life: talks it through and keeps his plans', base: '#FF9F1C', deep: '#E57A00', soft: '#FFE3BF', shape: 'round', crestName: 'Sprout', crestFrom: 'life' },
};

const JAW = '#F08C00';
const f2 = v => +v.toFixed(2);

const roundedTri = (P, r) => {
  const n = P.map((A, i) => {
    const B = P[(i + 1) % 3], dx = B[0] - A[0], dy = B[1] - A[1], l = Math.hypot(dx, dy);
    return [dy / l, -dx / l];
  });
  const at = (p, k) => `${f2(p[0] + n[k][0] * r)} ${f2(p[1] + n[k][1] * r)}`;
  let d = `M${at(P[0], 0)}`;
  for (let i = 0; i < 3; i++) d += ` L${at(P[(i + 1) % 3], i)} A${r} ${r} 0 0 1 ${at(P[(i + 1) % 3], (i + 1) % 3)}`;
  return d + ' Z';
};
const TRI = roundedTri([[60, 30], [98, 100], [22, 100]], 8);

const gear = (cx, cy, ro, ri, n) => {
  let d = '';
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 - Math.PI / 2, w = Math.PI / n;
    const pts = [[ri, a - w * 0.62], [ro, a - w * 0.36], [ro, a + w * 0.36], [ri, a + w * 0.62]];
    pts.forEach(([r, t], i) => { d += `${k === 0 && i === 0 ? 'M' : 'L'}${f2(cx + r * Math.cos(t))} ${f2(cy + r * Math.sin(t))} `; });
  }
  return d + 'Z';
};

const crest = (id, a) => {
  const from = a.crestFrom || id;
  if (FLOCK[from]) {
    const src = bird(from, { bg: false });
    return src.slice(src.indexOf('<g class="crest"'), src.indexOf('\n<path class="tail"'));
  }
  if (id === 'yourproblemsuka') {
    const bars = [[49.6, 5.5], [54.6, 11], [59.6, 7.5], [64.6, 12], [69.6, 5]];
    return `<g class="crest"><path d="M50.5 29.5 L53 38 L59.5 29.5 Z" fill="#FFFFFF" stroke="${a.deep}" stroke-width="2" stroke-linejoin="round"/><rect x="42" y="9" width="34" height="21.5" rx="8" fill="#FFFFFF" stroke="${a.deep}" stroke-width="2"/><path d="M51.2 28.6 L58.6 28.6" stroke="#FFFFFF" stroke-width="2.6"/><g class="bars" fill="${a.deep}">${bars.map(([x, h]) => `<rect x="${x - 1.5}" y="${f2(19.75 - h / 2)}" width="3" height="${h}" rx="1.5"/>`).join('')}</g></g>`;
  }
  if (id === 'claude-workers') {
    return `<g class="crest"><g class="gear"><path d="${gear(58, 22, 14, 10.4, 8)}" fill="#FFFFFF" stroke="${a.deep}" stroke-width="2.2" stroke-linejoin="round"/><circle cx="58" cy="22" r="4.6" fill="${a.deep}"/></g></g>`;
  }
  return '';
};

const CROP = { round: [60, 38, 1.24], tri: [60, 30, 1.04] };

export const figure = (id, o = {}) => {
  const a = MIX[id], tri = a.shape === 'tri';
  const uid = `mx-${id}${o.uid || ''}`;
  const crop = o.crop ? CROP[a.shape] : null;
  const bg = o.bg === false ? '' : `<circle class="bg" cx="60" cy="60" r="60" fill="${a.base}" fill-opacity=".16"/>`;
  const vb = o.viewBox || (o.pad ? '-8 -8 136 136' : '0 0 120 120');
  const body = tri ? `<path class="body" d="${TRI}" fill="${a.base}"/>` : `<circle class="body" cx="58" cy="68" r="34" fill="${a.base}"/>`;
  const clip = tri ? `<path d="${TRI}"/>` : '<circle cx="58" cy="68" r="34"/>';
  const feet = tri ? '<path d="M50 106 v8 M46.5 114 h7"/><path d="M66 106 v8 M62.5 114 h7"/>' : '<path d="M51 99 v7 M47.5 106.5 h7"/><path d="M64 99 v7 M60.5 106.5 h7"/>';
  const tail = tri ? 'M27 82 L6 72 C 5 81, 7 90, 12 97 L29 93 Z' : 'M31 76 L9 67 C 8 76, 10 85, 15 92 L32 88 Z';
  const belly = tri ? '<ellipse cx="76" cy="98" rx="30" ry="20"' : '<ellipse cx="74" cy="92" rx="30" ry="24"';
  const wing = tri ? 'M60 74 C 48 62, 28 70, 20 101 C 36 100, 50 96, 57 89 C 63 84, 63 78, 60 74 Z' : 'M64 68 C 52 56, 30 62, 21 95 C 38 94, 52 90, 60 83 C 66 78, 67 72, 64 68 Z';
  const beak = tri ? ['M88 64 L106 70 L88 72 Z', 'M88 72 L102 72 L88 78 Z'] : ['M87 55 L105 62 L87 64 Z', 'M87 64 L101 64 L87 70 Z'];
  const eye = tri ? [72, 62, 9.5, 74.3, 62.5, 5.5, 76.2, 60.2, 1.9] : [75, 56, 10.5, 77.5, 56.5, 6, 79.6, 54, 2.1];
  const cr = crest(id, a);
  return `<svg class="crew mx" data-agent="${id}" data-shape="${a.shape}" data-state="${o.state || 'idle'}" viewBox="${vb}"${o.size ? ` width="${o.size}" height="${o.size}"` : ''} xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${a.name}" style="--d:${o.delay ?? 0}s">
${o.css ? `<style><![CDATA[${MIX_CSS}]]></style>\n` : ''}<defs><clipPath id="${uid}-c">${clip}</clipPath><clipPath id="${uid}-d"><circle cx="60" cy="60" r="60"/></clipPath></defs>
${bg}
${crop ? `<g clip-path="url(#${uid}-d)"><g transform="translate(${crop[0]} ${crop[1]}) scale(${crop[2]}) translate(${-crop[0]} ${-crop[1]})">` : ''}<g class="fig">${crop ? '' : `<g class="feet" stroke="${BEAK}" stroke-width="3.6" stroke-linecap="round" fill="none">${feet}</g>`}<g class="pose"><g class="loop">
${tri ? `<g transform="translate(0 -6)">${cr}</g>` : cr}
<path class="tail" d="${tail}" fill="${a.deep}" stroke="${a.deep}" stroke-width="3" stroke-linejoin="round"/>
${body}
<g clip-path="url(#${uid}-c)">${belly} fill="${a.soft}"/></g>
<path class="wing" d="${wing}" fill="${a.deep}"/>
<g class="thinkdots" fill="${a.deep}"><circle cx="98" cy="36" r="2.6" opacity="0"/><circle cx="105" cy="27" r="3.2" opacity="0"/><circle cx="112.5" cy="17" r="3.8" opacity="0"/></g>
<g class="beak"><path d="${beak[0]}" fill="${BEAK}" stroke="${BEAK}" stroke-width="2.4" stroke-linejoin="round"/><path class="jaw" d="${beak[1]}" fill="${JAW}" stroke="${JAW}" stroke-width="2.4" stroke-linejoin="round"/></g>
<g class="eye"><circle cx="${eye[0]}" cy="${eye[1]}" r="${eye[2]}" fill="#FFFFFF"/><g class="pupil"><circle cx="${eye[3]}" cy="${eye[4]}" r="${eye[5]}" fill="${INK}"/><circle cx="${eye[6]}" cy="${eye[7]}" r="${eye[8]}" fill="#FFFFFF"/></g></g>
</g></g></g>${crop ? '</g></g>' : ''}
</svg>`;
};

export const MIX_CSS = flockCSS.trim().replace(/\.fl\b/g, '.mx').replace(/\bfl-/g, 'mx-') + `
.mx[data-shape=tri] .fig{transform-origin:58px 114px}
.mx[data-shape=tri] .pose,.mx[data-shape=tri] .loop{transform-origin:60px 74px}
.mx[data-shape=tri] .eye,.mx[data-shape=tri] .eye circle:first-child{transform-origin:72px 62px}
.mx[data-shape=tri] .pupil{transform-origin:74.3px 62.5px}
.mx[data-shape=tri] .jaw{transform-origin:88px 72px}
.mx[data-agent=chats] .crest{animation:mx-sway 5.2s ease-in-out infinite}`.replace(/\n/g, '');

const strip = s => s.replace(/ xmlns="http:\/\/www.w3.org\/2000\/svg"/, '').replace(/ role="img" aria-label="[^"]*"/, '');
const FEET = { round: 108.3, tri: 115.8 };
const place = (id, x, wireY, w, flip, uid, d) => {
  const y = f2(wireY - FEET[MIX[id].shape] * w / 120);
  const inner = strip(figure(id, { bg: false, uid, delay: d })).replace('<svg ', `<svg x="${flip ? -w / 2 : x}" y="${y}" width="${w}" height="${w}" `);
  return flip ? `<g transform="translate(${x + w / 2} 0) scale(-1 1)">${inner}</g>` : inner;
};
const TRIO = [['heartbit', 0, false, 0], ['recapp', 92, false, 1.3], ['rvn', 188, true, 2.1]];

export const mark = (o = {}) => `<svg viewBox="0 0 300 150" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Crew" overflow="visible">
${o.css === false ? '' : `<style><![CDATA[${MIX_CSS}]]></style>\n`}<path d="M-4 128 Q 150 146 304 128" fill="none" stroke="${o.wire || '#9A9AB0'}" stroke-width="3.5" stroke-linecap="round"/>
${TRIO.map(([id, x, flip, d]) => place(id, x, 128.5, 112, flip, `mk${o.uid || ''}`, d)).join('\n')}
</svg>`;

export const logo = theme => {
  const ink = theme === 'dark' ? '#FFFFFF' : INK;
  const m = mark({ css: false, wire: theme === 'dark' ? '#5A5A70' : '#B4B4C4', uid: theme });
  const h = 64, mw = 300 * h / 150, gap = 18, ws = 1.05, W = mw + gap + WORD_W * ws;
  return `<svg viewBox="0 0 ${f2(W)} ${h}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Crew" overflow="visible">
<style><![CDATA[${MIX_CSS}]]></style>
${strip(m).replace('<svg ', `<svg x="0" y="0" width="${f2(mw)}" height="${h}" `)}
<g transform="translate(${f2(mw + gap)} ${f2(h / 2 - 20 * ws + 2)}) scale(${ws})" stroke="${ink}">${WORD}</g>
</svg>`;
};

export const icon = (o = {}) => `<svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Crew">
${o.css === false ? '' : `<style><![CDATA[${MIX_CSS}]]></style>\n`}<defs><linearGradient id="ic-mx" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7B79FF"/><stop offset="1" stop-color="#4338CA"/></linearGradient></defs>
<rect width="1024" height="1024" fill="url(#ic-mx)"/>
<path d="M-20 704 Q 512 792 1044 704" fill="none" stroke="#FFFFFF" stroke-opacity=".8" stroke-width="13" stroke-linecap="round"/>
${place('heartbit', 18, 742, 400, false, 'ic1', 0)}
${place('recapp', 300, 754, 400, false, 'ic2', 0)}
${place('rvn', 606, 742, 400, true, 'ic3', 0)}
</svg>`;

const xml = s => `<?xml version="1.0" encoding="UTF-8"?>\n${s}\n`;

export const writeMix = () => {
  const dir = path.join(ROOT, 'mix', 'svg');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const id of IDS) {
    fs.writeFileSync(path.join(dir, `${id}.svg`), xml(figure(id, { bg: false, pad: true, size: 512, css: true })));
    fs.writeFileSync(path.join(dir, `${id}-avatar.svg`), xml(figure(id, { crop: true, size: 120, css: true })));
  }
  fs.writeFileSync(path.join(dir, 'mark.svg'), xml(mark()));
  fs.writeFileSync(path.join(dir, 'logo.svg'), xml(logo('light')));
  fs.writeFileSync(path.join(dir, 'logo-dark.svg'), xml(logo('dark')));
  fs.writeFileSync(path.join(dir, 'app-icon.svg'), xml(icon()));
  return dir;
};
