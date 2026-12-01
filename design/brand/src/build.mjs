import fs from 'fs';
import path from 'path';
import { AGENTS, MAIN, FUTURE } from './agents.mjs';
import { DIRS, page, board, BASECSS, RUNTIME, sizes, list, callScreen } from './page.mjs';
import { iconSvg, lockup, markSvg } from './marks.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const w = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const standalone = (svg, css) => `<?xml version="1.0" encoding="UTF-8"?>\n` + svg.replace(/(<svg[^>]*>)/, `$1\n<style><![CDATA[${css.replace(/\n/g, '')}]]></style>`);

for (const D0 of Object.values(DIRS)) {
  const dir = path.join(root, D0.folder);
  w(path.join(dir, 'index.html'), page(D0.key));
  w(path.join(dir, 'board.html'), board(D0.key));
  w(path.join(dir, 'film.html'), board(D0.key, true).replace('<script>', '<script>window.__rate=+(new URLSearchParams(location.search).get("rate")||1);</script><script>'));
  for (const id of [...MAIN, ...FUTURE]) {
    w(path.join(dir, 'svg', `${id}.svg`), standalone(D0.big(id, { size: 512, uid: 'f' }), D0.css));
    w(path.join(dir, 'svg', `${id}-avatar.svg`), standalone(D0.av(id, { size: 120, uid: 'a' }), D0.css));
  }
  w(path.join(dir, 'svg', 'logo.svg'), standalone(lockup(D0.key, 'light', { uid: 'x' }), D0.css));
  w(path.join(dir, 'svg', 'logo-dark.svg'), standalone(lockup(D0.key, 'dark', { uid: 'x' }), D0.css));
  w(path.join(dir, 'svg', 'mark.svg'), standalone(markSvg(D0.key, { uid: 'x' }), D0.css));
  w(path.join(dir, 'svg', 'app-icon.svg'), `<?xml version="1.0" encoding="UTF-8"?>\n` + iconSvg(D0.key).replace('<svg ', '<svg width="1024" height="1024" '));
  w(path.join(dir, 'icon.html'), `<!doctype html><meta charset="utf-8"><style>body{margin:0}#i{width:1024px;height:1024px}#i svg{width:100%;height:100%;display:block}</style><div id="i">${iconSvg(D0.key)}</div>`);
  w(path.join(dir, 'states.html'), `<!doctype html><html><head><meta charset="utf-8"><style>${BASECSS}${D0.css}body{background:#0E0E10}#s{width:1280px;padding:30px 30px 40px;background:#0E0E10;color:#fff;display:grid;grid-template-columns:120px repeat(4,1fr);gap:34px 10px;align-items:center}#s .h{padding-bottom:4px}#s .h{font-size:13px;font-weight:600;color:#8E8E99;text-transform:uppercase;letter-spacing:.06em;text-align:center}#s .n{font-size:16px;font-weight:600}#s .c{display:flex;justify-content:center}#s .c svg{width:240px;height:240px}</style></head><body><div id="s"><span></span>${['Idle', 'Listening', 'Thinking', 'Speaking'].map(s => `<div class="h">${s}</div>`).join('')}${MAIN.map(id => `<div class="n">${AGENTS[id].name}</div>${['idle', 'listening', 'thinking', 'speaking'].map(s => { const v = D0.big(id, { uid: `s-${id}-${s}`, state: s, delay: 0.8 }); return `<div class="c">${s === 'speaking' ? v.replace('style="', 'data-live style="--amp:.85;') : v}</div>`; }).join('')}`).join('')}</div><script>window.__freeze=function(){document.documentElement.classList.add('frozen')}</script></body></html>`);
}

const allCSS = Object.values(DIRS).map(d => d.css).join('\n');
w(path.join(root, 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crew · brand directions</title>
<style>${BASECSS.replace(/\.\.\/fonts/g, 'fonts')}${allCSS}
body{background:#E9E9E4}
#cmp{width:1680px;margin:0 auto;padding:36px 32px 40px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px}
.hd{grid-column:1/-1;display:flex;align-items:baseline;gap:16px;margin-bottom:4px}
.hd b{font-size:34px;letter-spacing:-.02em}
.hd span{font-size:16px;color:#6C6C74}
.dc{background:#FFFFFF;border-radius:22px;padding:26px 26px 22px;display:flex;flex-direction:column;gap:16px;color:#18181B;text-decoration:none}
.dc h3{font-size:26px;letter-spacing:-.02em;display:flex;gap:10px;align-items:baseline}
.dc h3 small{font-size:14px;color:#9E9EA6;font-weight:600}
.dc p{font-size:15px;line-height:22px;color:#6C6C74;min-height:66px}
.tri{display:flex;justify-content:space-between}
.tri svg{width:150px;height:150px}
.dk{background:#0E0E10;border-radius:16px;padding:16px;display:flex;justify-content:space-between;align-items:center}
.dk .ic{width:96px;height:96px;border-radius:21.5px;overflow:hidden}
.dk .ic svg{width:100%;height:100%;display:block}
.dk .lk svg{height:40px;display:block}
.dc .sizes{padding:14px 16px;gap:16px}
.mini{display:flex;justify-content:center}
.dc .open{font-size:14px;font-weight:600;color:#4747C2}
</style></head><body><div id="cmp"><div class="hd"><b>Crew · three directions</b><span>Same three agents and the logo in each. Open a direction for sizes, the call screen and the states.</span></div>
${Object.values(DIRS).map(D0 => `<a class="dc" href="${D0.folder}/index.html"><h3><small>${D0.letter}</small>${D0.title}</h3><p>${D0.line}</p>
<div class="tri">${MAIN.map((id, i) => D0.disc(id, { uid: `o-${D0.key}-${id}`, delay: i * 1.2 })).join('')}</div>
${sizes(D0.key, 'light', `o-${D0.key}-s`, MAIN, [28, 32, 40])}${sizes(D0.key, 'dark', `o-${D0.key}-d`, MAIN, [28, 32, 40])}
<div class="dk"><div class="ic static">${iconSvg(D0.key).replace(/(id="|url\(#)ic-/g, `$1o${D0.key}-`)}</div><div class="lk">${lockup(D0.key, 'dark', { uid: `o-${D0.key}` })}</div></div>
<span class="open">Open direction ${D0.letter} →</span></a>`).join('')}
</div><script>${RUNTIME}</script></body></html>`);
console.log('built');
