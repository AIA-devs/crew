import { AGENTS, INK } from './agents.mjs';
import { bird } from './flock.mjs';
import { orb } from './orbs.mjs';
import { egg } from './ajar.mjs';

const strip = s => s.replace(/ xmlns="http:\/\/www.w3.org\/2000\/svg"/, '').replace(/ role="img" aria-label="[^"]*"/, '');
const place = (svg, x, y, w, flip) => {
  const inner = strip(svg).replace('<svg ', `<svg x="${flip ? -w / 2 : x}" y="${y}" width="${w}" height="${w}" `);
  return flip ? `<g transform="translate(${x + w / 2} 0) scale(-1 1)">${inner}</g>` : inner;
};

export const WORD = `<g fill="none" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"><path d="M32.3 9.7 A16 16 0 1 0 32.3 30.3"/><path d="M47 40 V4"/><path d="M47 23 C 47 11, 54 4.5, 65 5"/><path d="M73 20.5 H 103.5 A 15.5 15.5 0 1 0 98.8 31.6"/><path d="M114 4 L 122.5 37 L 132 11 L 141.5 37 L 150 4"/></g>`;
export const WORD_W = 155;

export const markSvg = (dir, o = {}) => {
  if (dir === 'flock') {
    const s = o.static ? ' static' : '';
    return `<svg viewBox="0 0 300 150" xmlns="http://www.w3.org/2000/svg" class="mark${s}" overflow="visible">
<path d="M-4 128 Q 150 146 304 128" fill="none" stroke="${o.wire || '#9A9AB0'}" stroke-width="3.5" stroke-linecap="round"/>
${place(bird('heartbit', { bg: false, uid: 'mk1' + (o.uid || ''), delay: 0 }), 0, 24, 112)}
${place(bird('recapp', { bg: false, uid: 'mk2' + (o.uid || ''), delay: 1.3 }), 92, 22, 112)}
${place(bird('rvn', { bg: false, uid: 'mk3' + (o.uid || ''), delay: 2.1 }), 188, 24, 112, true)}
</svg>`;
  }
  if (dir === 'orbs') {
    const c = AGENTS.crew, rc = o.ring || c.glow;
    return `<svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" class="mark" overflow="visible">
<g transform="rotate(-18 100 104)" fill="none" stroke="${rc}" stroke-width="5" stroke-linecap="round"><path d="M 8 104 A 92 34 0 0 1 192 104" stroke-opacity=".55"/></g>
${place(orb('crew', { avatar: true, uid: 'mk' + (o.uid || ''), delay: 0.4 }), 46, 46, 108)}
<g transform="rotate(-18 100 104)" fill="none" stroke="${rc}" stroke-width="5" stroke-linecap="round"><path d="M 192 104 A 92 34 0 0 1 8 104"/></g>
${place(orb('heartbit', { avatar: true, uid: 'mk2' + (o.uid || ''), delay: 1.2 }), 6.5, 121.8, 46)}
${place(orb('recapp', { avatar: true, uid: 'mk3' + (o.uid || ''), delay: 2.2 }), 151.5, 44.2, 38)}
</svg>`;
  }
  return `<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" class="mark" overflow="visible">${place(egg('crew', { bg: false, uid: 'mk' + (o.uid || ''), delay: 0.6 }), 0, 0, 120)}</svg>`;
};

export const lockup = (dir, theme = 'light', o = {}) => {
  const ink = theme === 'dark' ? '#FFFFFF' : INK;
  const m = markSvg(dir, { ...o, wire: theme === 'dark' ? '#5A5A70' : '#B4B4C4' });
  const mvb = m.match(/viewBox="0 0 (\d+) (\d+)"/);
  const mw = +mvb[1], mh = +mvb[2];
  const h = 64, mwScaled = mw * h / mh, gap = 18, ws = 1.05;
  const W = mwScaled + gap + WORD_W * ws;
  return `<svg viewBox="0 0 ${W.toFixed(1)} ${h}" xmlns="http://www.w3.org/2000/svg" class="lockup" overflow="visible">
${m.replace('<svg ', `<svg x="0" y="0" width="${mwScaled.toFixed(1)}" height="${h}" `)}
<g transform="translate(${(mwScaled + gap).toFixed(1)} ${(h / 2 - 20 * ws + 2).toFixed(1)}) scale(${ws})" stroke="${ink}">${WORD}</g>
</svg>`;
};

export const iconSvg = (dir) => {
  const c = AGENTS.crew;
  if (dir === 'flock') {
    return `<svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" class="icon">
<defs><linearGradient id="ic-fl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7B79FF"/><stop offset="1" stop-color="#4338CA"/></linearGradient></defs>
<rect width="1024" height="1024" fill="url(#ic-fl)"/>
<path d="M-20 704 Q 512 792 1044 704" fill="none" stroke="#FFFFFF" stroke-opacity=".8" stroke-width="13" stroke-linecap="round"/>
${place(bird('heartbit', { bg: false, uid: 'ic1' }), 18, 352, 400)}
${place(bird('recapp', { bg: false, uid: 'ic2' }), 300, 378, 400)}
${place(bird('rvn', { bg: false, uid: 'ic3' }), 606, 352, 400, true)}
</svg>`;
  }
  if (dir === 'orbs') {
    return `<svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" class="icon">
<defs><radialGradient id="ic-ob" cx="50%" cy="38%" r="75%"><stop offset="0" stop-color="#2B2A63"/><stop offset=".6" stop-color="#14132E"/><stop offset="1" stop-color="#0A0A17"/></radialGradient>
<radialGradient id="ic-obg" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="${c.glow}" stop-opacity=".5"/><stop offset="1" stop-color="${c.glow}" stop-opacity="0"/></radialGradient></defs>
<rect width="1024" height="1024" fill="url(#ic-ob)"/>
<circle cx="512" cy="530" r="420" fill="url(#ic-obg)"/>
<g transform="rotate(-16 512 540)" fill="none" stroke="${c.glow}" stroke-width="16" stroke-linecap="round"><path d="M 62 540 A 450 150 0 0 1 962 540" stroke-opacity=".45"/></g>
${place(orb('crew', { avatar: true, uid: 'ic0' }), 272, 290, 480)}
<g transform="rotate(-16 512 540)" fill="none" stroke="${c.glow}" stroke-width="16" stroke-linecap="round"><path d="M 962 540 A 450 150 0 0 1 62 540" stroke-opacity=".95"/></g>
${place(orb('heartbit', { avatar: true, uid: 'ic1' }), 63, 624, 190)}
${place(orb('recapp', { avatar: true, uid: 'ic2' }), 791, 285, 150)}
</svg>`;
  }
  return `<svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" class="icon">
<defs><linearGradient id="ic-aj" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7B79FF"/><stop offset="1" stop-color="#4338CA"/></linearGradient></defs>
<rect width="1024" height="1024" fill="url(#ic-aj)"/>
<ellipse cx="512" cy="905" rx="250" ry="34" fill="#16162A" fill-opacity=".28"/>
${place(egg('crew-light', { bg: false, uid: 'ic0', stroke: 3.2 }), 152, 120, 720)}
<path d="M816 214 l12 30 30 12 -30 12 -12 30 -12 -30 -30 -12 30 -12 Z" fill="#FFFFFF"/>
<path d="M190 300 l7 17 17 7 -17 7 -7 17 -7 -17 -17 -7 17 -7 Z" fill="#FFFFFF" fill-opacity=".7"/>
</svg>`;
};
