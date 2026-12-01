import fs from 'fs';
import path from 'path';
const here = path.dirname(new URL(import.meta.url).pathname);
const b64 = f => fs.readFileSync(path.join(here, f)).toString('base64');

export const L = { canvas:'#F2F2EF', sidebar:'#FAFAF8', surface:'#FFFFFF', elevated:'#FFFFFF', muted:'#EDEDEA', selected:'#E9E9FB', border:'#E5E5E1', borderStrong:'#D4D4CF', text:'#18181B', text2:'#6C6C74', text3:'#9E9EA6', accent:'#5B5BD6', accentSoft:'#ECECFC', accentText:'#4747C2', on:'#FFFFFF', me:'#E4E4FA', agent:'#FFFFFF', wait:'#D98200', waitSoft:'#FDF2DF', work:'#1E9E57', workSoft:'#E2F4E9', quiet:'#A3A3AB', urgent:'#E5484D', urgentSoft:'#FDECEC', green:'#30A46C', red:'#E5484D', shadow:'0 1px 2px rgba(0,0,0,0.04), 0 6px 20px rgba(0,0,0,0.05)', bar:'rgba(250,250,248,0.78)', meWave:'#BDBDEE' };
export const D = { canvas:'#0E0E10', sidebar:'#161618', surface:'#1E1E22', elevated:'#27272C', muted:'#2A2A2F', selected:'#25254A', border:'#2B2B30', borderStrong:'#3A3A40', text:'#EDEDEF', text2:'#A1A1AA', text3:'#6E6E77', accent:'#7B7BEF', accentSoft:'#26264D', accentText:'#A9A9FF', on:'#FFFFFF', me:'#30305E', agent:'#1F1F24', wait:'#F5A524', waitSoft:'#3A2A0E', work:'#3DD68C', workSoft:'#113021', quiet:'#63636B', urgent:'#FF6369', urgentSoft:'#3C1719', green:'#30A46C', red:'#E5484D', shadow:'none', bar:'rgba(22,22,24,0.78)', meWave:'#5A5AA0' };

const vars = t => Object.entries(t).filter(([k]) => k !== 'shadow').map(([k, v]) => `--${k}:${v};`).join('');

export const CSS = `
@font-face{font-family:Inter;src:url(data:font/woff2;base64,${b64('inter-latin.woff2')}) format('woff2');font-weight:100 900;unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;}
@font-face{font-family:Inter;src:url(data:font/woff2;base64,${b64('inter-cyr.woff2')}) format('woff2');font-weight:100 900;unicode-range:U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116;}
*{box-sizing:border-box;margin:0;padding:0}
body{background:#D9D9D4;font-family:Inter,sans-serif;-webkit-font-smoothing:antialiased;padding:48px;display:flex;flex-wrap:wrap;gap:80px;align-items:flex-start}
.screen{position:relative;overflow:hidden;flex:none;color:var(--text);font-family:Inter,sans-serif}
.t-light{${vars(L)}}
.t-dark{${vars(D)}}
.row{display:flex;flex-direction:row;align-items:center}
.col{display:flex;flex-direction:column}
.fill{flex:1 1 0;min-width:0}
.ellip{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.d-heading{font-size:22px;line-height:28px;font-weight:600;letter-spacing:-0.012em}
.d-title{font-size:17px;line-height:22px;font-weight:600;letter-spacing:-0.006em}
.d-body{font-size:15px;line-height:21px;font-weight:400;letter-spacing:-0.006em}
.d-body-s{font-size:15px;line-height:21px;font-weight:600;letter-spacing:-0.006em}
.d-callout{font-size:13px;line-height:18px;font-weight:400;letter-spacing:-0.004em}
.d-callout-s{font-size:13px;line-height:18px;font-weight:600;letter-spacing:-0.004em}
.d-caption{font-size:12px;line-height:16px;font-weight:400}
.d-label{font-size:11px;line-height:14px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase}
.i-large{font-size:34px;line-height:41px;font-weight:700;letter-spacing:-0.015em}
.i-title2{font-size:22px;line-height:28px;font-weight:600;letter-spacing:-0.01em}
.i-title3{font-size:20px;line-height:25px;font-weight:600;letter-spacing:-0.01em}
.i-headline{font-size:17px;line-height:22px;font-weight:600;letter-spacing:-0.008em}
.i-body{font-size:17px;line-height:22px;font-weight:400;letter-spacing:-0.008em}
.i-callout{font-size:16px;line-height:21px;font-weight:400;letter-spacing:-0.008em}
.i-sub{font-size:15px;line-height:20px;font-weight:400;letter-spacing:-0.006em}
.i-sub-s{font-size:15px;line-height:20px;font-weight:600;letter-spacing:-0.006em}
.i-foot{font-size:13px;line-height:18px;font-weight:400}
.i-cap{font-size:12px;line-height:16px;font-weight:400}
.c-name{font-size:32px;line-height:38px;font-weight:600;letter-spacing:-0.015em;color:#FFFFFF}
.c-phase{font-size:15px;line-height:20px;font-weight:500}
.c-tr{font-size:17px;line-height:24px;font-weight:400;letter-spacing:-0.006em}
`;

const P = {
  phone: ['M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z'],
  'phone-outgoing': ['M16 2h6v6', 'M22 2l-6 6', 'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z'],
  'phone-incoming': ['M16 2v6h6', 'M22 2l-6 6', 'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z'],
  mic: ['M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v3'],
  'mic-off': ['M2 2l20 20', 'M18.89 13.23A7.12 7.12 0 0 0 19 12v-2', 'M5 10v2a7 7 0 0 0 12 5', 'M15 9.34V5a3 3 0 0 0-5.68-1.33', 'M9 9v3a3 3 0 0 0 5.12 2.12', 'M12 19v3'],
  'arrow-up': ['M12 19V5', 'M5 12l7-7 7 7'],
  'chevron-right': ['M9 18l6-6-6-6'], 'chevron-left': ['M15 18l-6-6 6-6'], 'chevron-down': ['M6 9l6 6 6-6'],
  external: ['M15 3h6v6', 'M10 14L21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  'panel-right': ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M15 3v18'],
  'panel-left': ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M9 3v18'],
  check: ['M20 6L9 17l-5-5'], x: ['M18 6L6 18', 'M6 6l12 12'],
  speaker: ['M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z', 'M16 9a5 5 0 0 1 0 6', 'M19.4 18.4a9 9 0 0 0 0-12.8'],
  alert: ['M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z', 'M12 9v4', 'M12 17h.01'],
  minimize: ['M4 14h6v6', 'M20 10h-6V4', 'M14 10l7-7', 'M3 21l7-7'],
  maximize: ['M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7'],
  message: ['M7.9 20A9 9 0 1 0 4 16.1L2 22z'],
  users: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  'wifi-off': ['M12 20h.01', 'M8.5 16.43a5 5 0 0 1 7 0', 'M2 8.82a15 15 0 0 1 4.18-2.65', 'M22 8.82a15 15 0 0 0-11.29-3.76', 'M16.85 13A10 10 0 0 0 15 11.8', 'M5 12.86a10 10 0 0 1 5.17-2.69', 'M2 2l20 20'],
  sparkle: ['M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9z'],
  clock: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
  settings: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M2 14h4', 'M10 8h4', 'M18 16h4'],
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0'],
  memory: ['M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z', 'M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z', 'M12 5v13'],
  alarm: ['M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'M12 9v4l2 2', 'M5 3L2 6', 'M22 6l-3-3'],
  flashlight: ['M18 6c0 2-2 2-2 4v10a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V10c0-2-2-2-2-4V2h12z', 'M6 6h12', 'M12 12v.01'],
  camera: ['M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z', 'M12 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  refresh: ['M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8', 'M21 3v5h-5', 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16', 'M8 16H3v5'],
};
const FILLED = {
  hangup: ['M2.6 14.6c-.85-.85-.8-2.25.13-3.02C5.2 9.5 8.5 8.3 12 8.3s6.8 1.2 9.27 3.28c.93.77.98 2.17.13 3.02l-1.25 1.25c-.68.68-1.76.76-2.53.18l-1.62-1.2a1.9 1.9 0 0 1-.77-1.53v-1.55a10.6 10.6 0 0 0-6.46 0v1.55c0 .6-.29 1.17-.77 1.53l-1.62 1.2c-.77.58-1.85.5-2.53-.18z'],
  'phone-fill': ['M20.5 15.9l-3.3-.4a1.9 1.9 0 0 0-1.6.55l-2.1 2.1a15.4 15.4 0 0 1-6.6-6.6l2.1-2.1a1.9 1.9 0 0 0 .55-1.6L9.1 4.5A1.9 1.9 0 0 0 7.2 2.8H4.9c-1.1 0-2 .9-1.9 2A17.3 17.3 0 0 0 19.2 21c1.1.07 2-.82 2-1.9v-2.3a1.9 1.9 0 0 0-1.7-1.9z'],
  play: ['M7 4.8v14.4c0 .8.86 1.28 1.53.86l11.3-7.2a1 1 0 0 0 0-1.72L8.53 3.94C7.86 3.52 7 4 7 4.8z'],
  pause: ['M6 4h4v16H6z', 'M14 4h4v16h-4z'],
};
export const ic = (name, size = 20, color = '#18181B', sw = 1.8) => {
  if (FILLED[name]) return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="flex:none">${FILLED[name].map(d => `<path d="${d}" fill="${color}"/>`).join('')}</svg>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="flex:none">${P[name].map(d => `<path d="${d}" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`).join('')}</svg>`;
};

export const AG = { RVN: 'RVN', HeartBit: 'HB', RECAPP: 'RC' };
const FS = { 20: 8, 28: 11, 32: 12, 36: 13, 38: 14, 44: 15, 52: 18, 64: 22, 88: 30, 96: 32, 104: 35, 112: 38 };
export const avatar = (ag, s) => `<div class="avatar-slot" data-agent="${ag}" style="width:${s}px;height:${s}px;border-radius:50%;background:linear-gradient(180deg,#A9AEB9 0%,#858A95 100%);display:flex;align-items:center;justify-content:center;flex:none"><span style="color:#FFFFFF;font-weight:600;font-size:${FS[s]}px;line-height:1;letter-spacing:-0.02em">${AG[ag]}</span></div>`;
export const logo = (t, s = 24) => `<div class="logo-slot" style="width:${s}px;height:${s}px;border-radius:${Math.round(s * 0.28)}px;background:${t === undefined ? '#C9CBD1' : t.borderStrong};flex:none"></div>`;
export const avatarDot = (ag, s, dot, ring, dotSize) => { const d = dotSize || Math.round(s * 0.27); const bw = 2.5; const o = d + bw * 2; return `<div style="position:relative;width:${s}px;height:${s}px;flex:none">${avatar(ag, s)}<div style="position:absolute;left:${s - o + 2}px;top:${s - o + 2}px;width:${o}px;height:${o}px;border-radius:50%;background:${ring};padding:${bw}px"><div style="width:${d}px;height:${d}px;border-radius:50%;background:${dot}"></div></div></div>`; };

export const DOT = t => ({ wait: t.wait, work: t.work, quiet: t.quiet, call: t.work, ring: t.work });

export const badge = (n, bg) => `<div class="badge" style="min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:${bg};display:flex;align-items:center;justify-content:center;flex:none"><span class="d-callout-s" style="color:#FFFFFF">${n}</span></div>`;

export const hdrStatus = (t, st, text) => `<div style="width:7px;height:7px;border-radius:4px;background:${DOT(t)[st]};margin-right:3px;flex:none"></div>${st === 'call' ? ic('phone', 12, t.work, 2.2) : ''}<span class="d-callout" style="color:${st === 'call' ? t.work : t.text2}">${text}</span>`;

export const agentRow = (t, r) => {
  const c = DOT(t)[r.st];
  const line2 = r.st === 'call'
    ? `<div class="row fill" style="gap:5px">${ic('phone', 13, t.work, 2.2)}<span class="d-callout" style="color:${t.work}">${r.preview}</span></div>`
    : `${r.st === 'ring' ? ic('phone', 13, t.work, 2.2) : ''}<div class="d-callout ellip fill preview" style="color:${t.text2}">${r.preview}</div>`;
  return `<div class="row agent-row" data-agent="${r.ag}" style="gap:12px;padding:10px 12px 10px 10px;border-radius:14px;height:64px;${r.sel ? `background:${t.selected};` : ''}">
  ${avatarDot(r.ag, 44, c, r.sel ? t.selected : t.sidebar, 12)}
  <div class="col fill" style="gap:2px">
    <div class="row" style="gap:8px"><div class="d-body-s ellip fill">${r.name}</div><div class="d-caption" style="color:${t.text3};flex:none">${r.time}</div></div>
    <div class="row" style="gap:6px">${line2}${r.badge ? badge(r.badge, t.wait) : ''}</div>
  </div></div>`;
};

export const AGENTS = (over = {}) => [
  { ag: 'RVN', name: 'RVN', time: '11:21', st: 'wait', preview: 'Выкатывать новую выгрузку сегодня?', badge: '2', ...(over.RVN || {}) },
  { ag: 'HeartBit', name: 'HeartBit', time: '11:08', st: 'work', preview: 'Собирает экран выбора целей', ...(over.HeartBit || {}) },
  { ag: 'RECAPP', name: 'RECAPP', time: 'Yesterday', st: 'quiet', preview: 'Видео-демо онбординга готово', ...(over.RECAPP || {}) },
];

const iconBtn = (name, color, o = {}) => `<div class="${o.cls || ''}" style="width:${o.s || 32}px;height:${o.s || 32}px;border-radius:${(o.s || 32) / 2}px;${o.bg ? `background:${o.bg};` : ''}display:flex;align-items:center;justify-content:center;flex:none">${ic(name, o.i || 18, color)}</div>`;

export const sidebar = (t, rows) => `<div class="col" style="width:320px;height:100%;background:${t.sidebar};border-right:1px solid ${t.border};flex:none">
  <div class="row" style="height:64px;padding:0 14px 0 20px;gap:10px;flex:none">${logo(t, 24)}<div class="d-heading fill">Crew</div>${iconBtn('panel-left', t.text2, { cls: 'btn-rail' })}</div>
  <div class="col" style="gap:2px;padding:4px 12px 0">${rows.map(r => agentRow(t, r)).join('')}</div>
  <div class="fill"></div>
  <div class="row" style="gap:12px;padding:16px 14px 18px 22px;flex:none">
    <div class="col fill" style="gap:8px"><div class="row"><div class="d-caption fill" style="color:${t.text2}">Claude · weekly limit</div><div class="d-caption" style="color:${t.text2}">62%</div></div>
    <div style="height:4px;border-radius:2px;background:${t.muted}"><div style="width:62%;height:4px;border-radius:2px;background:${t.text3}"></div></div></div>
    ${iconBtn('settings', t.text2)}
  </div></div>`;


export const railItem = (t, r) => {
  const c = DOT(t)[r.st];
  return `<div class="rail-item" data-agent="${r.ag}" style="position:relative;width:56px;height:56px;border-radius:16px;${r.sel ? `background:${t.selected};` : ''}display:flex;align-items:center;justify-content:center;flex:none">
    ${avatarDot(r.ag, 44, c, r.sel ? t.selected : t.sidebar, 12)}
    ${r.badge ? `<div style="position:absolute;right:-5px;top:-1px;padding:2px;border-radius:12px;background:${r.sel ? t.selected : t.sidebar}">${badge(r.badge, t.wait)}</div>` : ''}
    ${r.st === 'call' ? `<div style="position:absolute;right:2px;top:4px;width:20px;height:20px;border-radius:10px;background:${t.work};border:2px solid ${r.sel ? t.selected : t.sidebar};display:flex;align-items:center;justify-content:center">${ic('phone', 10, '#FFFFFF', 2.6)}</div>` : ''}
  </div>`;
};
export const rail = (t, rows) => `<div class="col" style="width:76px;height:100%;background:${t.sidebar};border-right:1px solid ${t.border};flex:none;align-items:center">
  <div class="row" style="height:64px;justify-content:center;flex:none">${logo(t, 28)}</div>
  <div class="col" style="gap:6px;padding-top:4px;align-items:center">${rows.map(r => railItem(t, r)).join('')}</div>
  <div class="fill"></div>
  <div class="col" style="gap:10px;padding-bottom:18px;align-items:center">${iconBtn('settings', t.text2)}${iconBtn('panel-left', t.text2, { bg: t.muted, cls: 'btn-open' })}</div></div>`;

const SUB = t => ({
  wait: [t.wait, t.waitSoft, t.wait], work: [t.work, t.workSoft, t.text3], queue: [t.quiet, t.muted, t.text3], error: [t.urgent, t.urgentSoft, t.urgent], done: [t.text3, t.muted, t.text3],
});
export const subRow = (t, s) => {
  const [dot, soft, metaC] = SUB(t)[s.st];
  const ind = s.st === 'done' ? ic('check', 14, t.text3, 2) : `<div class="sub-dot" style="width:8px;height:8px;border-radius:50%;background:${dot}"></div>`;
  return `<div class="row sub" data-st="${s.st}" style="gap:12px;padding:12px;border-radius:14px;align-items:flex-start;${s.bg ? `background:${s.bg};` : ''}">
  <div class="sub-ind" style="width:28px;height:28px;border-radius:14px;background:${soft};display:flex;align-items:center;justify-content:center;flex:none">${ind}</div>
  <div class="col fill" style="gap:2px">
    <div class="d-callout-s ellip" style="color:${s.st === 'done' ? t.text2 : t.text}">${s.title}</div>
    <div class="d-callout sub-act" style="color:${t.text2}">${s.act}</div>
    <div class="d-caption sub-meta" style="color:${metaC}">${s.meta}</div>
  </div>${ic('external', 16, t.text3)}</div>`;
};

export const panel = (t, subs, o = {}) => `<div class="col" style="width:320px;height:100%;background:${t.sidebar};border-left:1px solid ${t.border};flex:none">
  <div class="row" style="height:64px;padding:0 18px 0 22px;gap:8px;flex:none"><div class="d-title fill">Sub-agents</div><div style="padding:2px 8px;border-radius:10px;background:${t.muted}"><span class="d-caption" style="color:${t.text2}">${o.count || '3 active'}</span></div></div>
  <div class="col" style="gap:4px;padding:4px 12px 0">${subs.map(s => subRow(t, s)).join('')}
    <div class="row" style="padding:10px 16px 10px 52px;gap:6px"><div class="d-callout fill" style="color:${t.text2}">${o.done || 'Completed · 4'}</div>${ic('chevron-down', 16, t.text3)}</div>
  </div>
  <div class="fill"></div>
  <div style="padding:0 12px 16px;flex:none"><div class="col" style="gap:4px;padding:14px 16px;border-radius:14px;background:${t.surface};border:1px solid ${t.border}">
    <div class="d-label" style="color:${t.text3}">Memory</div>
    <div class="d-callout-s" style="color:${t.text}">${o.mem || '12 decisions · 31 tasks closed'}</div>
    <div class="d-caption" style="color:${t.text3}">Updated today at 10:02</div>
  </div></div></div>`;

export const RVN_SUBS = [
  { st: 'wait', title: 'Миграция отчётов на новый API', act: 'Ждёт твоего ответа: выкатывать ли сегодня', meta: 'needs you · 3 min' },
  { st: 'work', title: 'Письмо клиенту по счёту', act: 'Правит тон черновика после твоих замечаний', meta: 'working · 26 min' },
  { st: 'queue', title: 'Сверка выгрузки с бухгалтерией', act: 'Начнёт после миграции', meta: 'queued' },
];

export const notice = (t, text, icon = true) => `<div style="align-self:center;display:flex;align-items:center;gap:6px;padding:4px 10px;border-radius:10px;background:${t.muted}">${icon ? ic('sparkle', 12, t.text3) : ''}<span class="d-caption" style="color:${t.text2}">${text}</span></div>`;

export const bubble = (t, side, html, o = {}) => {
  const me = side === 'me';
  return `<div class="${o.cls || 'd-body'}" style="align-self:${me ? 'flex-end' : 'flex-start'};max-width:${o.max || 480}px;padding:${o.pad || '9px 14px 10px'};border-radius:${me ? '18px 18px 6px 18px' : '18px 18px 18px 6px'};background:${me ? t.me : t.agent};color:${t.text};${me ? '' : `box-shadow:${t.shadow};`}">${html}</div>`;
};

const WAVE = [6, 10, 14, 8, 18, 22, 12, 16, 24, 20, 10, 14, 26, 18, 12, 8, 16, 22, 14, 10, 18, 12, 8, 14, 20, 16, 10, 6, 12, 8, 14, 10];
export const wave = (played, a, b, n = 32, scale = 1) => `<div class="row" style="gap:2px;height:28px">${WAVE.slice(0, n).map((h, i) => `<div style="width:3px;height:${Math.round(h * scale)}px;border-radius:2px;background:${i < played ? a : b};flex:none"></div>`).join('')}</div>`;
export const voice = (t, side, dur, tr, o = {}) => {
  const me = side === 'me';
  return `<div class="col" style="align-self:${me ? 'flex-end' : 'flex-start'};gap:6px;padding:10px 14px 10px 10px;border-radius:${me ? '18px 18px 6px 18px' : '18px 18px 18px 6px'};background:${me ? t.me : t.agent};${me ? '' : `box-shadow:${t.shadow};`}max-width:${o.max || 340}px">
  <div class="row" style="gap:10px"><div style="width:36px;height:36px;border-radius:18px;background:${t.accent};display:flex;align-items:center;justify-content:center;flex:none">${ic('play', 16, '#FFFFFF')}</div>${wave(11, t.accent, me ? t.meWave : t.text3, o.n || 32)}<span class="d-caption" style="color:${t.text2};flex:none">${dur}</span></div>
  <div class="${o.trCls || 'd-callout'}" style="padding-left:46px;color:${t.text2}">${tr}</div></div>`;
};

export const callRow = (t, type, title, meta, o = {}) => {
  const map = { out: ['phone-outgoing', t.work, t.workSoft], in: ['phone-incoming', t.work, t.workSoft], missed: ['phone-incoming', t.urgent, t.urgentSoft], live: ['phone', t.work, t.workSoft] };
  const [icn, c, soft] = map[type];
  return `<div class="row" style="align-self:${o.side === 'left' ? 'flex-start' : 'flex-end'};gap:12px;padding:10px 14px 10px 10px;border-radius:18px;background:${t.agent};border:1px solid ${t.border}">
  <div style="width:36px;height:36px;border-radius:18px;background:${soft};display:flex;align-items:center;justify-content:center;flex:none">${ic(icn, 18, c)}</div>
  <div class="col" style="gap:1px"><div class="d-callout-s" style="color:${t.text}">${title}</div><div class="d-caption" style="color:${type === 'live' ? t.work : t.text2}">${meta}</div></div>${ic('chevron-down', 16, t.text3)}</div>`;
};

export const qcard = (t, d, o = {}) => {
  const w = o.w || 560;
  const urgent = d.kind === 'urgent';
  const tag = urgent ? [t.urgentSoft, t.urgent, 'Urgent'] : d.kind === 'answered' ? [t.muted, t.text3, 'Question'] : [t.accentSoft, t.accentText, 'Question'];
  const head = `<div class="row" style="gap:8px;padding:16px 18px 0"><div style="padding:3px 7px;border-radius:6px;background:${tag[0]};flex:none"><span class="d-label" style="color:${tag[1]}">${tag[2]}</span></div><div class="d-callout-s ellip fill" style="color:${t.text2}">${d.task}</div><div class="d-caption" style="color:${t.text3};flex:none">${d.time}</div></div>`;
  const shell = inner => `<div class="col" style="align-self:flex-start;width:${w}px;border-radius:20px;background:${t.surface};border:${urgent ? `1.5px solid ${t.urgent}` : `1px solid ${t.border}`};box-shadow:${t.shadow}">${head}${inner}</div>`;
  if (d.kind === 'answered') return shell(`<div class="col" style="gap:10px;padding:8px 18px 16px"><div class="d-body-s" style="color:${t.text2}">${d.q}</div><div class="row" style="gap:8px"><div style="width:20px;height:20px;border-radius:10px;background:${t.workSoft};display:flex;align-items:center;justify-content:center;flex:none">${ic('check', 12, t.work, 2.4)}</div><div class="d-callout fill" style="color:${t.text}">You answered <b style="font-weight:600">${d.answer}</b></div></div>${d.note ? `<div class="d-callout" style="color:${t.text2};padding-left:28px;margin-top:-6px">${d.note}</div>` : ''}</div>`);
  return shell(`<div class="col" style="gap:8px;padding:8px 18px 0"><div class="d-body" style="color:${t.text2}">${d.ctx}</div><div class="d-title" style="color:${t.text}">${d.q}</div></div>
  <div style="padding:14px 18px 0"><div class="row" style="gap:16px;padding:12px 12px 12px 16px;border-radius:14px;background:${t.accentSoft}"><div class="col fill" style="gap:2px"><div class="d-label" style="color:${t.accentText}">Recommended</div><div class="d-body" style="color:${t.text}">${d.rec}</div></div><div class="yes-btn" style="height:40px;min-width:88px;padding:0 24px;border-radius:12px;background:${t.accent};display:flex;align-items:center;justify-content:center;flex:none"><span class="d-body-s yes-label" style="color:#FFFFFF">Yes</span></div></div></div>
  <div class="row" style="gap:8px;padding:10px 18px 0;flex-wrap:wrap">${d.opts.map(x => `<div style="padding:7px 12px;border-radius:10px;border:1px solid ${t.borderStrong}"><span class="d-callout" style="color:${t.text}">${x}</span></div>`).join('')}</div>
  <div style="padding:10px 18px 0"><div class="row" style="height:40px;padding:0 4px 0 14px;gap:8px;border-radius:12px;background:${t.muted}"><div class="d-callout fill" style="color:${t.text3}">Reply in your own words</div><div style="width:32px;height:32px;display:flex;align-items:center;justify-content:center">${ic('mic', 18, t.text2)}</div></div></div>
  <div class="row" style="gap:6px;padding:12px 18px 16px">${ic('clock', 13, t.text3)}<div class="d-caption fill" style="color:${t.text3}"><span style="font-weight:600">If no answer:</span> ${d.fallback}</div></div>`);
};

export const Q_RVN = { kind: 'q', task: 'Миграция отчётов на новый API', time: '11:21', ctx: 'Все три эндпоинта перенесены, тесты зелёные. Ноябрь совпал со старой выгрузкой до копейки, кроме двух строк с НДС — в новой версии округление правильное.', q: 'Выкатывать новую выгрузку сегодня вечером?', rec: 'Выкатить сегодня в 19:00, старую выгрузку оставить на неделю запасной', opts: ['Подождать сверки', 'Выкатить только для меня'], fallback: 'подожду до завтра 10:00 и выкачу с запасной выгрузкой' };

export const composer = (t, st, o = {}) => {
  const w = o.w || 680;
  let field;
  if (st === 'rec') {
    field = `<div class="row fill" style="height:44px;padding:0 6px;gap:10px;border-radius:22px;background:${t.surface};border:1px solid ${t.border}">
      <div style="width:32px;height:32px;border-radius:16px;background:${t.muted};display:flex;align-items:center;justify-content:center;flex:none">${ic('x', 16, t.text2)}</div>
      <div style="width:8px;height:8px;border-radius:4px;background:${t.urgent};flex:none"></div><span class="d-body-s" style="flex:none">0:07</span>
      <div class="row fill" style="gap:2px;height:24px;overflow:hidden">${[4,6,10,14,8,12,18,10,6,4,8,12,16,20,12,8,6,10,14,8,4].map(h => `<div style="width:3px;height:${h}px;border-radius:2px;background:${t.accent};flex:none"></div>`).join('')}${Array.from({ length: 60 }, () => `<div style="width:3px;height:3px;border-radius:2px;background:${t.borderStrong};flex:none"></div>`).join('')}</div>
      <div style="width:32px;height:32px;border-radius:16px;background:${t.accent};display:flex;align-items:center;justify-content:center;flex:none">${ic('arrow-up', 18, '#FFFFFF', 2.2)}</div></div>`;
  } else {
    const typed = st === 'text';
    field = `<div class="row fill" style="height:44px;padding:0 6px 0 18px;gap:10px;border-radius:22px;background:${t.surface};border:1px solid ${t.border}">
      <div class="d-body ellip fill" style="color:${typed ? t.text : t.text3}">${o.text || 'Message RVN'}</div>
      ${typed ? `<div style="width:32px;height:32px;border-radius:16px;background:${t.accent};display:flex;align-items:center;justify-content:center;flex:none">${ic('arrow-up', 18, '#FFFFFF', 2.2)}</div>` : `<div style="width:32px;height:32px;display:flex;align-items:center;justify-content:center;flex:none">${ic('mic', 20, t.text2)}</div>`}</div>`;
  }
  return `<div class="row" style="width:${w}px;gap:10px">${field}<div style="width:44px;height:44px;border-radius:22px;background:${t.accentSoft};display:flex;align-items:center;justify-content:center;flex:none;${st === 'rec' || o.callOff ? 'opacity:0.4;' : ''}">${ic('phone', 20, t.accent)}</div></div>`;
};

export const chatHeader = (t, ag, name, statusHtml, o = {}) => `<div class="row" style="height:64px;padding:0 16px 0 24px;gap:12px;border-bottom:1px solid ${t.border};flex:none">${avatar(ag, 32)}<div class="col fill"><div class="d-title">${name}</div><div class="row" style="gap:4px">${statusHtml}</div></div>
  <div style="width:36px;height:36px;display:flex;align-items:center;justify-content:center">${ic('external', 18, t.text2)}</div>
  <div style="width:36px;height:36px;border-radius:18px;background:${o.panelOff ? 'transparent' : t.muted};display:flex;align-items:center;justify-content:center">${ic('panel-right', 18, t.text)}</div></div>`;

export const chatCol = (t, header, messages, comp, o = {}) => `<div class="col fill" style="height:100%;background:${t.canvas};position:relative">${header}${o.bar || ''}
  <div class="col fill" style="min-height:0;overflow:hidden;justify-content:flex-end;align-items:center;padding:16px 0 8px"><div class="col" style="width:680px;gap:8px">${messages}</div></div>
  <div class="row" style="justify-content:center;padding:8px 0 20px;flex:none">${comp}</div>${o.overlay || ''}</div>`;

export const desktop = (t, name, inner) => `<div class="screen ${t === D ? 't-dark' : 't-light'}" id="${name}" data-name="${name}" style="width:1440px;height:900px;display:flex;background:${t.canvas}">${inner}</div>`;

export const page = (title, screens) => `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${title}</title><style>${CSS}</style></head><body>${screens.join('\n')}</body></html>`;

export const rvnMessages = (t, o = {}) => [
  o.bar ? '' : notice(t, 'Today', false),
  bubble(t, 'me', 'Что с выгрузкой отчётов? Хочу выкатить до пятницы.'),
  bubble(t, 'agent', 'Перенёс все три эндпоинта на новый API, тесты зелёные. Сверяю ноябрь со старой выгрузкой — напишу, как закончу.'),
  voice(t, 'me', '0:14', '«И проверь, чтобы НДС считался как раньше»'),
  notice(t, 'Sub-agent “Сверка выгрузки” queued'),
  o.live ? callRow(t, 'live', 'Call in progress', '3:42 · RVN is speaking') : callRow(t, 'out', 'Outgoing call', '3:42 · transcript'),
  qcard(t, Q_RVN),
].join('');
