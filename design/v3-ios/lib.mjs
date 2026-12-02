import fs from 'fs';
import path from 'path';

const here = path.dirname(new URL(import.meta.url).pathname);
const artDir = path.join(here, '../../web/src/brand/art');
const art = f => fs.readFileSync(path.join(artDir, f), 'utf8');
const uri = s => `data:image/svg+xml;base64,${Buffer.from(s).toString('base64')}`;
const freeze = (s, state = 'idle', delay = '0s') => s
  .replace('data-state="idle"', `data-state="${state}"`)
  .replace('style="--d:0s"', `style="--d:0s;animation-delay:${delay}"`)
  .replace(']]></style>', '.mx,.mx *{animation-play-state:paused!important}]]></style>');

export const AG = {
  rvn: { name: 'RVN', tint: '#3B82F6' },
  heartbit: { name: 'HeartBit', tint: '#FF5C7A' },
  recapp: { name: 'RECAPP', tint: '#14B8A6' },
  'claude-workers': { name: 'Claude Workers', tint: '#8B5CF6' },
  chats: { name: 'Chats', tint: '#FF9F1C' },
  yourproblemsuka: { name: 'Yourproblemsuka', tint: '#2FBF71' },
};

const artCss = () => {
  let css = '';
  for (const id of Object.keys(AG)) css += `.av-${id}{background-image:url("${uri(freeze(art(`${id}-avatar.svg`)))}")}\n`;
  const talk = { listening: '0s', thinking: '0s', speaking: '-0.47s', idle: '0s' };
  for (const st of Object.keys(talk)) css += `.fig-rvn-${st}{background-image:url("${uri(freeze(art('rvn.svg'), st, talk[st]))}")}\n`;
  css += `.logo-l{background-image:url("${uri(freeze(art('logo.svg')))}")}\n`;
  css += `.logo-d{background-image:url("${uri(freeze(art('logo-dark.svg')))}")}\n`;
  css += `.appicon{background-image:url("${uri(freeze(art('app-icon.svg')))}")}\n`;
  return css;
};

const gearPath = (() => {
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    for (const [r, d] of [[7.3, -0.39], [9.6, -0.2], [9.6, 0.2], [7.3, 0.39]]) pts.push([12 + r * Math.cos(a + d), 12 + r * Math.sin(a + d)]);
  }
  return 'M' + pts.map(p => p.map(v => v.toFixed(2)).join(' ')).join('L') + 'Z';
})();

const F = 'fill="currentColor" stroke="none"';
const P = {
  back: '<path d="M14.8 4.5 7.3 12l7.5 7.5"/>',
  chevR: '<path d="M9.5 5.5 16 12l-6.5 6.5"/>',
  chevD: '<path d="M5.5 9 12 15.5 18.5 9"/>',
  arrowUp: '<path d="M12 19.5V5M6 11l6-6 6 6"/>',
  phone: `<path ${F} d="M21.6 16.9v2.9a2 2 0 0 1-2.2 2 19.6 19.6 0 0 1-8.5-3 19.3 19.3 0 0 1-6-6 19.6 19.6 0 0 1-3-8.6A2 2 0 0 1 3.9 2h2.9a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L7.8 9.8a16 16 0 0 0 6 6l1.2-1.2a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2.1Z"/>`,
  mic: '<rect x="8.75" y="2.75" width="6.5" height="11.5" rx="3.25"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  micFill: `<rect ${F} x="8.5" y="2.5" width="7" height="12" rx="3.5"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>`,
  micSlash: '<rect x="8.75" y="2.75" width="6.5" height="11.5" rx="3.25"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M4 3.5l16 17"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',
  filter: '<path d="M4 7h16M7 12h10M10 17h4"/>',
  moon: '<path d="M19.6 14.4A8.2 8.2 0 0 1 9.6 4.4a8.2 8.2 0 1 0 10 10Z"/>',
  moonFill: `<path ${F} d="M19.6 14.4A8.2 8.2 0 0 1 9.6 4.4a8.2 8.2 0 1 0 10 10Z"/>`,
  gear: `<path d="${gearPath}"/><circle cx="12" cy="12" r="3.1"/>`,
  pin: `<g transform="rotate(40 12 12)"><path ${F} d="M8.8 3h6.4l-.9 5.8 3 3V13.5H6.7v-1.7l3-3z"/><path d="M12 13.5v7.5"/></g>`,
  bellSlash: '<path d="M12 3.5a5.5 5.5 0 0 0-5.5 5.5v3.4L4.6 16h14.8l-1.9-3.6V9A5.5 5.5 0 0 0 12 3.5Z"/><path d="M9.8 19a2.2 2.2 0 0 0 4.4 0M4 3.5l16 17"/>',
  bellFill: `<path ${F} d="M12 3a5.7 5.7 0 0 0-5.7 5.7v3.6l-2 3.7h15.4l-2-3.7V8.7A5.7 5.7 0 0 0 12 3Z"/><path d="M9.8 19a2.2 2.2 0 0 0 4.4 0"/>`,
  reply: '<path d="M9.5 6 4 11.5 9.5 17M4.5 11.5H14a6 6 0 0 1 6 6V19"/>',
  copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5"/><path d="M15.5 8.5V6.5A2.5 2.5 0 0 0 13 4H6.5A2.5 2.5 0 0 0 4 6.5V13a2.5 2.5 0 0 0 2.5 2.5h2"/>',
  share: '<path d="M12 3.5v11M8 7.5l4-4 4 4M8.5 10.5H7a2 2 0 0 0-2 2V19a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6.5a2 2 0 0 0-2-2h-1.5"/>',
  select: '<path d="M4 6.5h10M4 11.5h8M4 16.5h6"/><path d="M17.5 6v13M15.5 6h4M15.5 19h4"/>',
  speaker: `<path ${F} d="M3.5 9.2v5.6c0 .6.4 1 1 1h2.8l4.2 3.6c.6.5 1.5.1 1.5-.7V5.3c0-.8-.9-1.2-1.5-.7L7.3 8.2H4.5c-.6 0-1 .4-1 1Z"/><path d="M16 9a4.2 4.2 0 0 1 0 6M18.8 6.3a8 8 0 0 1 0 11.4"/>`,
  textBubble: '<path d="M12 4c-4.7 0-8.5 3.1-8.5 7 0 2.2 1.2 4.1 3.1 5.4L6 20l4-1.9c.6.1 1.3.2 2 .2 4.7 0 8.5-3.1 8.5-7S16.7 4 12 4Z"/><path d="M8.5 10h7M8.5 13h4.5"/>',
  bubbleFill: `<path ${F} d="M12 3.5c-4.9 0-8.8 3.3-8.8 7.3 0 2.3 1.3 4.3 3.3 5.7L5.8 20.5l4.3-2.1c.6.1 1.2.2 1.9.2 4.9 0 8.8-3.3 8.8-7.3S16.9 3.5 12 3.5Z"/>`,
  xmark: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  play: `<path ${F} d="M8 5.6v12.8a1 1 0 0 0 1.5.9l10.2-6.4a1 1 0 0 0 0-1.8L9.5 4.7A1 1 0 0 0 8 5.6Z"/>`,
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  checkFill: `<circle ${F} cx="12" cy="12" r="9.5"/><path d="M7.8 12.2l2.9 2.9 5.6-5.8" stroke="#fff"/>`,
  external: '<rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M10 14l5-5M10.5 9H15v4.5"/>',
  cameraFill: `<path ${F} d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.7l1.3-2h5l1.3 2h1.7A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z"/><circle cx="12" cy="12.5" r="3.3" stroke="rgba(0,0,0,.55)"/>`,
  flash: `<path ${F} d="M8 3h8v3.5l-2 3V20a1.5 1.5 0 0 1-1.5 1.5h-1A1.5 1.5 0 0 1 10 20V9.5l-2-3z"/>`,
  alarm: '<circle cx="12" cy="13" r="7"/><path d="M12 9.5V13l2.5 1.5M5.5 4.5 3.5 6.5M18.5 4.5l2 2"/>',
  halfCircle: `<circle cx="12" cy="12" r="8.5"/><path ${F} d="M12 3.5a8.5 8.5 0 0 1 0 17z"/>`,
  textSize: '<path d="M3 18 7.5 6 12 18M4.7 14h5.6M14 18l3-8 3 8M15 15.5h4"/>',
  lock: `<rect ${F} x="5.5" y="10.5" width="13" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>`,
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.5 3.5 5.5 3.5 8.5s-1 6-3.5 8.5c-2.5-2.5-3.5-5.5-3.5-8.5s1-6 3.5-8.5Z"/>',
  shift: '<path d="M12 4.5 4.5 12.5h4V19h7v-6.5h4z"/>',
  del: '<path d="M9 5.5h10a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H9L3.5 12z"/><path d="M11.5 9.5l5 5M16.5 9.5l-5 5"/>',
  emoji: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.3c.8 1.2 2 1.9 3.5 1.9s2.7-.7 3.5-1.9"/><circle cx="9.3" cy="10" r=".9" fill="currentColor" stroke="none"/><circle cx="14.7" cy="10" r=".9" fill="currentColor" stroke="none"/>',
  sparkle: '<path d="M12 3.5l1.7 5 5 1.7-5 1.7-1.7 5-1.7-5-5-1.7 5-1.7z"/>',
  waveform: '<path d="M3.5 12h1M7 8v8M10.5 5v14M14 9v6M17.5 7v10M21 11v2"/>',
};

export const ic = (n, s = 22, sw = 1.9, style = '') => `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"${style ? ` style="${style}"` : ''}>${P[n]}</svg>`;

export const ticks = st => {
  if (st === 'sending') return `<svg class="tk" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--tick)" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>`;
  const col = st === 'read' ? 'var(--accent)' : 'var(--tick)';
  if (st === 'sent') return `<svg class="tk" width="16" height="12" viewBox="0 0 18 12" fill="none" stroke="${col}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 6.4l3.1 3.1 6.6-7.2"/></svg>`;
  return `<svg class="tk" width="18" height="12" viewBox="0 0 18 12" fill="none" stroke="${col}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M1.2 6.4l3.1 3.1 6.6-7.2M7.3 8.9l.6.6 6.6-7.2"/></svg>`;
};

export const statusBar = (time = '9:41') => `<div class="sb"><div class="sb-time">${time}</div><div class="sb-right"><svg width="19" height="12" viewBox="0 0 19 12" fill="currentColor"><rect x="0" y="7.6" width="3.2" height="4.4" rx="1"/><rect x="5" y="5.1" width="3.2" height="6.9" rx="1"/><rect x="10" y="2.6" width="3.2" height="9.4" rx="1"/><rect x="15" y="0" width="3.2" height="12" rx="1"/></svg><svg width="17" height="12" viewBox="0 0 17 12" fill="currentColor"><path d="M8.5 2.3c2.4 0 4.6.9 6.3 2.5l1.2-1.3A10.6 10.6 0 0 0 8.5.5 10.6 10.6 0 0 0 1 3.5l1.2 1.3a8.9 8.9 0 0 1 6.3-2.5Zm0 3.5c1.4 0 2.7.5 3.8 1.5l1.2-1.3a7.2 7.2 0 0 0-10 0l1.2 1.3a5.5 5.5 0 0 1 3.8-1.5Zm0 3.4c.5 0 1 .2 1.3.5L8.5 11.2 7.2 9.7c.3-.3.8-.5 1.3-.5Z"/></svg><svg width="27" height="13" viewBox="0 0 27 13" fill="currentColor"><rect x=".5" y=".5" width="23" height="12" rx="3.8" fill="none" stroke="currentColor" opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2.4"/><path d="M25 4.4v4.2c.8-.3 1.4-1.1 1.4-2.1s-.6-1.8-1.4-2.1Z" opacity=".45"/></svg></div></div>`;

export const island = (inner = '', wide = false) => `<div class="island${wide ? ' wide' : ''}">${inner}</div>`;
export const home = () => '<div class="home"></div>';

export const avatar = (id, size, status = null, ring = 'var(--canvas)') => {
  const d = Math.max(10, Math.round(size * 0.24));
  const r = Math.max(2, Math.round(size * 0.045));
  const c = size * 0.8536;
  const dot = status ? `<i class="dot ${status}" style="width:${d}px;height:${d}px;left:${(c - d / 2).toFixed(1)}px;top:${(c - d / 2).toFixed(1)}px;box-shadow:0 0 0 ${r}px ${ring}"></i>` : '';
  return `<div class="av av-${id}" style="width:${size}px;height:${size}px">${dot}</div>`;
};

export const waveBars = (n, seed, played = 0, h = 26) => {
  let x = seed;
  let out = '';
  for (let i = 0; i < n; i++) {
    x = (x * 9301 + 49297) % 233280;
    const env = Math.sin((i / (n - 1)) * Math.PI) * 0.6 + 0.4;
    const v = Math.max(0.16, (x / 233280) * env);
    out += `<i style="height:${Math.round(v * h)}px"${i < played ? ' class="on"' : ''}></i>`;
  }
  return out;
};

export const keyboard = (rows, opts = {}) => {
  const r = rows.map((row, i) => {
    const keys = row.split(' ').map(k => `<b>${k}</b>`).join('');
    if (i === 2) return `<div class="kr"><b class="k2 ks">${ic('shift', 22, 1.7)}</b>${keys}<b class="k2 ks">${ic('del', 22, 1.7)}</b></div>`;
    return `<div class="kr">${keys}</div>`;
  }).join('');
  return `<div class="kbd">${r}<div class="kr"><b class="k2 kw">123</b><b class="k2 kw">${ic('emoji', 22, 1.7)}</b><b class="ksp">${opts.space || 'Пробел'}</b><b class="k2 kret">${opts.ret || 'Ввод'}</b></div><div class="kfoot">${ic('globe', 25, 1.6)}${ic('mic', 25, 1.7)}</div></div>`;
};

export const fontCss = `
@font-face{font-family:Inter;src:url(../v2-en/inter-latin.woff2) format('woff2');font-weight:100 900;unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}
@font-face{font-family:Inter;src:url(../v2-en/inter-cyr.woff2) format('woff2');font-weight:100 900;unicode-range:U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116}
`;

export { artCss };
