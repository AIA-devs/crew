import fs from 'node:fs';
import path from 'node:path';
import { IDS, MIX, writeMix } from './mix.mjs';
import { ROOT } from './assets.mjs';
import { LIGHT, DARK } from './styles.mjs';

const dir = writeMix();
const out = path.join(ROOT, 'mix');
const sv = n => `svg/${n}.svg`;
const STATUS = { heartbit: 'work', recapp: 'quiet', rvn: 'wait', yourproblemsuka: 'work', 'claude-workers': 'quiet', chats: 'wait' };
const av = (id, s, t) => {
  const d = Math.max(8, Math.round(s * 0.28)), bw = s >= 48 ? 3 : 2, o = d + bw * 2;
  return `<div class="av" style="width:${s}px;height:${s}px"><img src="${sv(`${id}-avatar`)}" alt=""><i style="width:${o}px;height:${o}px;left:${s - o + 2}px;top:${s - o + 2}px;background:${t.surface};padding:${bw}px"><b style="background:${t[STATUS[id]]}"></b></i></div>`;
};
const panel = (theme) => {
  const t = theme === 'dark' ? DARK : LIGHT;
  return `<div class="pan" style="background:${t.surface};color:${t.text2}${theme === 'light' ? `;box-shadow:inset 0 0 0 1px ${t.border}` : ''}"><div class="cap" style="color:${t.text3}">${theme}</div>
${[32, 64].map(s => `<div class="r">${IDS.map(id => av(id, s, t)).join('')}<span>${s} px</span></div>`).join('')}
${['chats', 'claude-workers', 'yourproblemsuka'].map(id => `<div class="li">${av(id, 40, t)}<div><b style="color:${t.text}">${MIX[id].name}</b><p>${MIX[id].area}</p></div></div>`).join('')}</div>`;
};
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Crew mix</title><style>
@font-face{font-family:Inter;src:url(../../fonts/inter-latin.woff2) format('woff2');font-weight:100 900}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Inter,system-ui,sans-serif;background:${LIGHT.canvas};color:${LIGHT.text};width:1700px;padding:50px 56px 56px;-webkit-font-smoothing:antialiased}
h1{font-size:42px;font-weight:700;letter-spacing:-.025em}
.lead{font-size:17px;color:${LIGHT.text2};margin-top:6px}
.fam{margin-top:24px;background:#fff;border-radius:24px;box-shadow:inset 0 0 0 1px ${LIGHT.border};padding:26px 20px 22px;display:grid;grid-template-columns:repeat(6,1fr)}
.fam figure{display:flex;flex-direction:column;align-items:center}
.fam img{width:250px;height:250px}
.fam figcaption{text-align:center;font-size:17px;font-weight:650}
.fam figcaption span{display:block;font-size:13px;font-weight:500;color:${LIGHT.text3};margin-top:2px}
.row{display:grid;grid-template-columns:1fr 1fr 300px;gap:18px;margin-top:18px}
.pan{border-radius:24px;padding:20px 22px}
.cap{font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;margin-bottom:12px}
.r{display:flex;align-items:center;gap:14px;margin-bottom:14px}
.r span{font-size:13px;margin-left:6px}
.av{position:relative;flex:none}
.av img{width:100%;height:100%;display:block;border-radius:50%}
.av i{position:absolute;border-radius:50%}
.av i b{display:block;width:100%;height:100%;border-radius:50%}
.li{display:flex;gap:12px;align-items:center;margin-top:12px}
.li b{font-size:15px;font-weight:650}
.li p{font-size:13px;margin-top:2px}
.call{border-radius:24px;background:radial-gradient(120% 70% at 50% 0%,#1C2442 0%,#101119 55%,#0A0A0D 100%);color:#fff;display:flex;flex-direction:column;align-items:center;padding-top:22px}
.call img{width:230px;height:230px}
.call b{font-size:24px;font-weight:650;margin-top:4px}
.call span{font-size:13px;margin-top:8px;padding:6px 12px;border-radius:14px;background:rgba(255,255,255,.09)}
.brand{display:grid;grid-template-columns:1fr 1fr 200px;gap:18px;margin-top:18px}
.brand>div{border-radius:24px;display:flex;align-items:center;justify-content:center;padding:26px}
.lt{background:#fff;box-shadow:inset 0 0 0 1px ${LIGHT.border}}
.dk{background:${DARK.canvas}}
.brand .logo{height:80px}
.icon{width:150px;height:150px;border-radius:22.37%;overflow:hidden;box-shadow:0 8px 24px rgba(40,40,90,.2)}
.icon img{width:100%;height:100%;display:block}
</style></head><body>
<h1>Crew flock · the mix</h1>
<p class="lead">Round for the soft, human agents; triangle for the builders and the tech. Each bird has its own colour and a crest that shows its area.</p>
<div class="fam">${IDS.map(id => `<figure><img src="${sv(id)}" alt=""><figcaption>${MIX[id].name}<span>${MIX[id].crestName} · ${MIX[id].shape === 'tri' ? 'triangle' : 'round'}</span></figcaption></figure>`).join('')}</div>
<div class="row">${panel('light')}${panel('dark')}<div class="call"><img src="${sv('claude-workers')}" alt=""><b>Claude Workers</b><span>Speaking</span></div></div>
<div class="brand"><div class="lt"><img class="logo" src="${sv('logo')}" alt=""></div><div class="dk"><img class="logo" src="${sv('logo-dark')}" alt=""></div><div class="lt"><div class="icon"><img src="${sv('app-icon')}" alt=""></div></div></div>
</body></html>`;
fs.writeFileSync(path.join(out, 'board.html'), html);
fs.writeFileSync(path.join(out, 'icon-180.html'), '<!doctype html><html><head><meta charset="utf-8"><style>*{margin:0}img{display:block;width:180px;height:180px}</style></head><body><img src="svg/app-icon.svg" alt=""></body></html>\n');
console.log(dir);
