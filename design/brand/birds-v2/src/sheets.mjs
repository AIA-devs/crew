import { AGENTS, IDS, STYLES, LIGHT, DARK } from './styles.mjs';

const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
};

export const BASE_CSS = `
@font-face{font-family:Inter;src:url(FONT) format('woff2');font-weight:100 900}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased;color:${LIGHT.text}}
.av{position:relative;flex:none;border-radius:50%}
.av .disc{position:absolute;inset:0;border-radius:50%;overflow:hidden}
.av .disc img{width:100%;height:100%;display:block}
.av i{position:absolute;border-radius:50%;display:grid;place-items:center}
.av i b{display:block;width:100%;height:100%;border-radius:50%}
.call{position:relative;overflow:hidden;border-radius:28px;display:flex;flex-direction:column;align-items:center}
.call.dark{background:radial-gradient(120% 70% at 50% 0%,#1C2442 0%,#101119 55%,#0A0A0D 100%);color:#fff}
.call.light{background:radial-gradient(120% 70% at 50% 0%,#FFFFFF 0%,#F1F1F6 60%,#E9E9F1 100%);color:${LIGHT.text};box-shadow:inset 0 0 0 1px ${LIGHT.border}}
.call .top{align-self:flex-start;display:flex;gap:8px;align-items:center;font-size:13px;font-weight:600;padding:18px 20px 0}
.call .top i{width:7px;height:7px;border-radius:50%;background:#3DD68C}
.call .top span{opacity:.55;font-weight:500}
.call .hero{position:relative;display:grid;place-items:center}
.call .hero::before{content:'';position:absolute;inset:-8%;border-radius:50%;background:radial-gradient(closest-side,var(--c) 0%,transparent 70%);opacity:.28}
.call.light .hero::before{opacity:.22}
.call .hero img{position:relative;width:100%;height:100%}
.call .nm{font-size:28px;font-weight:650;letter-spacing:-.015em;margin-top:6px}
.call .ph{display:flex;gap:8px;align-items:center;height:30px;padding:0 13px;border-radius:15px;font-size:13px;font-weight:500;margin-top:10px}
.call.dark .ph{background:rgba(255,255,255,.09)}
.call.light .ph{background:rgba(20,20,40,.06)}
.call .ph i{width:8px;height:8px;border-radius:50%;background:var(--c)}
.call .btns{display:flex;gap:36px;margin-top:auto;margin-bottom:30px}
.call .btns div{width:56px;height:56px;border-radius:50%;display:grid;place-items:center}
.call.dark .btns div{background:#2A2A30}
.call.light .btns div{background:#E3E3EA}
.call .btns div.end{background:#E5484D}
.icon{border-radius:22.37%;overflow:hidden;flex:none;box-shadow:0 1px 2px rgba(0,0,0,.08),0 8px 24px rgba(40,40,90,.18)}
.icon img{width:100%;height:100%;display:block}
`;

const MIC = c => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/></svg>`;
const END = '<svg width="24" height="24" viewBox="0 0 24 24" fill="#fff"><path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08a.956.956 0 0 1 0-1.36C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.72c.18.18.29.43.29.71 0 .28-.11.53-.29.71l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28a11.27 11.27 0 0 0-2.67-1.85.996.996 0 0 1-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z"/></svg>';

export const avatar = (src, id, s, theme) => {
  const t = theme === 'dark' ? DARK : LIGHT;
  const d = Math.max(8, Math.round(s * 0.28)), bw = s >= 48 ? 3 : 2, o = d + bw * 2;
  const tint = rgba(AGENTS[id].base, theme === 'dark' ? 0.26 : 0.17);
  return `<div class="av" style="width:${s}px;height:${s}px"><div class="disc" style="background:${tint}"><img src="${src}" alt=""></div><i style="width:${o}px;height:${o}px;left:${s - o + 2}px;top:${s - o + 2}px;background:${t.surface};padding:${bw}px"><b style="background:${t[AGENTS[id].status]}"></b></i></div>`;
};

export const call = (src, id, theme, w, h, state = 'Speaking') => {
  const a = AGENTS[id];
  const hs = Math.round(w * 0.74);
  return `<div class="call ${theme}" style="width:${w}px;height:${h}px;--c:${a.base}"><div class="top"><i></i>${a.name}<span>0:26</span></div>
<div class="hero" style="width:${hs}px;height:${hs}px;margin-top:${Math.round(h * 0.06)}px"><img src="${src}" alt=""></div>
<div class="nm">${a.name}</div><div class="ph"><i></i>${state}</div>
<div class="btns"><div>${MIC(theme === 'dark' ? '#fff' : '#18181B')}</div><div class="end">${END}</div></div></div>`;
};

export const sheet = (key, font) => {
  const st = STYLES[key];
  const sv = n => `svg/${n}.svg`;
  const panel = theme => {
    const t = theme === 'dark' ? DARK : LIGHT;
    return `<div class="pan" style="background:${t.surface};color:${t.text2};${theme === 'light' ? `box-shadow:inset 0 0 0 1px ${t.border}` : ''}">
<div class="cap" style="color:${t.text3}">${theme === 'dark' ? 'Dark' : 'Light'}</div>
<div class="avrow">${IDS.map(id => avatar(sv(`${id}-avatar`), id, 32, theme)).join('')}<span>32 px</span></div>
<div class="avrow">${IDS.map(id => avatar(sv(`${id}-avatar`), id, 64, theme)).join('')}<span>64 px</span></div>
<div class="list">${IDS.map((id, i) => `<div class="li">${avatar(sv(`${id}-avatar`), id, 40, theme)}<div><b style="color:${t.text}">${AGENTS[id].name}</b><p><span style="color:${t[AGENTS[id].status]}">${{ work: 'working', quiet: 'quiet', wait: 'waiting for you' }[AGENTS[id].status]}</span> · ${['Building the goal picker screen', 'Onboarding demo video is ready', 'Ship the new export tonight?'][i]}</p></div></div>`).join('')}</div>
</div>`;
  };
  return `<!doctype html><html><head><meta charset="utf-8"><title>${st.title} contact sheet</title><style>${BASE_CSS.replace('FONT', font)}
body{background:${LIGHT.canvas};width:1600px;padding:56px 60px 60px}
h1{font-size:46px;font-weight:700;letter-spacing:-.025em;display:flex;align-items:baseline;gap:16px}
h1 small{font-size:18px;font-weight:500;color:${LIGHT.text3};letter-spacing:0}
.lead{font-size:18px;color:${LIGHT.text2};margin-top:8px;max-width:1100px;line-height:1.45}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:28px}
.fam{grid-column:1/3;background:#fff;border-radius:24px;padding:28px 32px 26px;display:flex;align-items:flex-end;gap:28px;box-shadow:inset 0 0 0 1px ${LIGHT.border}}
.fam figure{display:flex;flex-direction:column;align-items:center;gap:6px}
.fam figure img{width:250px;height:250px}
.fam figcaption{text-align:center;font-size:17px;font-weight:650}
.fam figcaption span{display:block;font-size:13px;font-weight:500;color:${LIGHT.text3};margin-top:2px}
.fam .mk{margin-left:auto;padding-left:28px;border-left:1px solid ${LIGHT.border}}
.fam .mk img{height:210px;width:auto}
.pan{border-radius:24px;padding:22px 26px 24px}
.cap{font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;margin-bottom:14px}
.avrow{display:flex;align-items:center;gap:16px;margin-bottom:16px}
.avrow span{font-size:13px;margin-left:8px}
.list{margin-top:6px;display:flex;flex-direction:column;gap:14px}
.li{display:flex;gap:12px;align-items:center}
.li b{font-size:15px;font-weight:650}
.li p{font-size:13.5px;margin-top:2px}
.row2{grid-column:1/3;display:flex;gap:20px;align-items:stretch}
.calls{display:flex;gap:20px}
.brand{flex:1;display:grid;grid-template-rows:1.4fr 1fr 1fr;gap:20px}
.brand>div{border-radius:24px;display:flex;align-items:center;justify-content:center;gap:34px;padding:24px}
.brand .lt{background:#fff;box-shadow:inset 0 0 0 1px ${LIGHT.border}}
.brand .dk{background:${DARK.canvas}}
.brand .lt>img,.brand .dk>img{height:74px}
.home{width:150px;height:150px;border-radius:22px;background:linear-gradient(160deg,#F7B267 0%,#F4845F 40%,#7B5EA7 100%);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:#fff;font-size:12px;font-weight:500}
</style></head><body>
<h1>${st.title} <small>Style ${st.n} · Crew birds v2</small></h1>
<p class="lead">${st.line}</p>
<div class="grid">
<div class="fam">${IDS.map(id => `<figure><img src="${sv(id)}" alt=""><figcaption>${AGENTS[id].name}<span>${AGENTS[id].crest}</span></figcaption></figure>`).join('')}
<figure class="mk"><img src="${sv('mark')}" alt=""><figcaption>Crew mark<span>The flock huddled together</span></figcaption></figure></div>
${panel('light')}${panel('dark')}
<div class="row2"><div class="calls">${call(sv('rvn'), 'rvn', 'dark', 330, 560)}${call(sv('heartbit'), 'heartbit', 'light', 330, 560, 'Listening')}</div>
<div class="brand"><div class="lt"><div class="icon" style="width:170px;height:170px"><img src="${sv('app-icon')}" alt=""></div><div class="home"><div class="icon" style="width:62px;height:62px"><img src="${sv('app-icon')}" alt=""></div>Crew</div></div>
<div class="lt"><img src="${sv('logo')}" alt=""></div>
<div class="dk"><img src="${sv('logo-dark')}" alt=""></div></div></div>
</div></body></html>`;
};

export const compare = (keys, font, extra = {}) => {
  const row = key => {
    const st = STYLES[key];
    const sv = n => `${key}/svg/${n}.svg`;
    return `<div class="row">
<div class="lab"><b>${st.n}</b><h2>${st.title}</h2><p>${st.line}</p>${extra[key] || ''}</div>
<div class="cell fam">${IDS.map(id => `<img src="${sv(id)}" alt="">`).join('')}</div>
<div class="cell avs lt">${[32, 64].map(s => `<div class="r">${IDS.map(id => avatar(sv(`${id}-avatar`), id, s, 'light')).join('')}</div>`).join('')}</div>
<div class="cell avs dk">${[32, 64].map(s => `<div class="r">${IDS.map(id => avatar(sv(`${id}-avatar`), id, s, 'dark')).join('')}</div>`).join('')}</div>
<div class="cell hero"><div class="call dark" style="width:200px;height:216px;border-radius:20px;--c:${AGENTS.rvn.base}"><div class="hero" style="width:176px;height:176px;margin-top:20px"><img src="${sv('rvn')}" alt=""></div></div></div>
<div class="cell ic"><div class="icon" style="width:124px;height:124px"><img src="${sv('app-icon')}" alt=""></div></div>
</div>`;
  };
  return `<!doctype html><html><head><meta charset="utf-8"><title>Crew birds v2 comparison</title><style>${BASE_CSS.replace('FONT', font)}
body{background:${LIGHT.canvas};width:2000px;padding:50px 50px 40px}
h1{font-size:42px;font-weight:700;letter-spacing:-.025em}
.lead{font-size:17px;color:${LIGHT.text2};margin:6px 0 22px}
.hd{display:grid;grid-template-columns:330px 520px 230px 230px 216px 1fr;gap:14px;font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:${LIGHT.text3};padding:0 0 8px}
.row{display:grid;grid-template-columns:330px 520px 230px 230px 216px 1fr;gap:14px;align-items:stretch;margin-bottom:14px}
.lab{padding:8px 6px 0 0;position:relative}
.lab b{font-size:13px;color:${LIGHT.text3}}
.lab h2{font-size:28px;font-weight:700;letter-spacing:-.02em;margin-top:2px}
.lab p{font-size:14px;line-height:1.45;color:${LIGHT.text2};margin-top:6px}
.lab em{display:inline-block;font-style:normal;font-size:12px;font-weight:650;color:#fff;background:#4F46E5;border-radius:10px;padding:3px 9px;margin-top:10px}
.cell{border-radius:20px;display:flex;align-items:center;justify-content:center}
.fam{background:#fff;box-shadow:inset 0 0 0 1px ${LIGHT.border};gap:4px;padding:8px}
.fam img{width:166px;height:166px}
.avs{flex-direction:column;gap:14px;padding:14px}
.avs .r{display:flex;gap:12px;align-items:center}
.lt{background:#fff;box-shadow:inset 0 0 0 1px ${LIGHT.border}}
.dk{background:${DARK.surface}}
.hero{background:transparent}
.ic{background:#fff;box-shadow:inset 0 0 0 1px ${LIGHT.border}}
</style></head><body>
<h1>Crew birds v2 · Flock, round and triangle</h1>
<p class="lead">Same three agents in every style: HeartBit (pixel heart), RECAPP (antenna with a REC light), RVN (sail). Avatars at 32 and 64 px with the status dot, the call-screen size on dark, and the app icon.</p>
<div class="hd"><span>Style</span><span>Family</span><span>Avatars, light</span><span>Avatars, dark</span><span>Call screen</span><span>App icon</span></div>
${keys.map(row).join('')}
</body></html>`;
};
