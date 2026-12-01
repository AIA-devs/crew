import fs from 'node:fs';
import path from 'node:path';
import { geo, geoCSS, RIG, AVATAR_VB } from './rig.mjs';
import { AGENTS, IDS, LIGHT, DARK, INK, WORD, WORD_W } from './styles.mjs';
import { ROOT } from './assets.mjs';
import { BASE_CSS, avatar } from './sheets.mjs';

const DIR = path.join(ROOT, 'geo-rig');
const SVG = path.join(DIR, 'svg');
const STATES = ['idle', 'listening', 'thinking', 'speaking'];
const cap = s => s[0].toUpperCase() + s.slice(1);
const styleTag = (css = geoCSS) => `<style><![CDATA[${css.trim()}]]></style>`;
const standalone = svg => svg.replace(/>\n<g class="fig">/, `>\n${styleTag()}\n<g class="fig">`) + '\n';

const MARK_VB = '20 12 76 102';
const huddle = (o = {}) => {
  const pal = o.palette || {};
  const b = (id, x, y, s, flip, d) => {
    const inner = geo(id, { palette: pal[id], delay: d }).replace(/<svg [^>]*>/, `<svg x="${flip ? 0 : x}" y="${y}" width="${s}" height="${s}" viewBox="0 0 120 120" class="crew geo" data-agent="${id}" data-state="idle" style="--d:${d}s">`);
    return flip ? `<g transform="translate(${x + s} 0) scale(-1 1)">${inner}</g>` : inner;
  };
  return `${b('heartbit', 2, 10, 120, true, 0)}${b('rvn', 118, 10, 120, false, 2.1)}${b('recapp', 56, 8, 132, false, 1.2)}`;
};
const HUDDLE_VB = '22 14 210 130';

const logo = (theme, mark = 'bird') => {
  const ink = theme === 'dark' ? '#FFFFFF' : INK;
  const h = 64;
  const [vx, vy, vw, vh] = (mark === 'bird' ? MARK_VB : HUDDLE_VB).split(' ').map(Number);
  const mw = h * vw / vh, gap = mark === 'bird' ? 10 : 14, ws = 1.05, W = mw + gap + WORD_W * ws;
  const inner = mark === 'bird' ? geo('crew', { viewBox: MARK_VB }).replace('<svg ', `<svg x="0" y="0" width="${mw.toFixed(1)}" height="${h}" `) : `<svg x="0" y="0" width="${mw.toFixed(1)}" height="${h}" viewBox="${HUDDLE_VB}">${huddle()}</svg>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W.toFixed(1)} ${h}" role="img" aria-label="Crew">${inner}<g transform="translate(${(mw + gap).toFixed(1)} ${(h - 41 * ws - 3).toFixed(1)}) scale(${ws})" stroke="${ink}">${WORD}</g></svg>`;
};

const icon = () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-label="Crew app icon"><defs><linearGradient id="icbg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7B79FF"/><stop offset="1" stop-color="#4338CA"/></linearGradient></defs><rect width="1024" height="1024" fill="url(#icbg)"/>${geo('crew', { palette: 'crewLight', viewBox: '0 0 120 120' }).replace('<svg ', '<svg x="54" y="15" width="940" height="940" ')}</svg>`;

export const writeRig = () => {
  fs.mkdirSync(SVG, { recursive: true });
  for (const id of IDS) {
    fs.writeFileSync(path.join(SVG, `${id}.svg`), standalone(geo(id)));
    fs.writeFileSync(path.join(SVG, `${id}-avatar.svg`), standalone(geo(id, { viewBox: AVATAR_VB })));
  }
  fs.writeFileSync(path.join(SVG, 'crew-bird.svg'), standalone(geo('crew', { viewBox: MARK_VB })));
  fs.writeFileSync(path.join(SVG, 'mark.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${HUDDLE_VB}" role="img" aria-label="Crew">${styleTag()}${huddle()}</svg>\n`);
  fs.writeFileSync(path.join(SVG, 'logo.svg'), logo('light').replace('role="img" aria-label="Crew">', `role="img" aria-label="Crew">${styleTag()}`) + '\n');
  fs.writeFileSync(path.join(SVG, 'logo-dark.svg'), logo('dark').replace('role="img" aria-label="Crew">', `role="img" aria-label="Crew">${styleTag()}`) + '\n');
  fs.writeFileSync(path.join(SVG, 'logo-flock.svg'), logo('light', 'huddle').replace('role="img" aria-label="Crew">', `role="img" aria-label="Crew">${styleTag()}`) + '\n');
  fs.writeFileSync(path.join(SVG, 'app-icon.svg'), icon().replace('<rect', `${styleTag()}<rect`) + '\n');
};

const PAGE_CSS = `
body{background:${LIGHT.canvas};color:${LIGHT.text}}
.wrap{max-width:1240px;margin:0 auto;padding:48px 28px 64px}
h1{font-size:44px;font-weight:700;letter-spacing:-.025em}
h1 small{font-size:17px;font-weight:500;color:${LIGHT.text3};letter-spacing:0;margin-left:12px}
h2{font-size:22px;font-weight:680;letter-spacing:-.015em;margin:44px 0 6px}
.sub{font-size:15.5px;line-height:1.55;color:${LIGHT.text2};max-width:860px}
.lead{font-size:18px;line-height:1.5;color:${LIGHT.text2};max-width:900px;margin-top:8px}
.card{background:#fff;border-radius:24px;box-shadow:inset 0 0 0 1px ${LIGHT.border}}
.top-grid{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:22px;margin-top:28px;align-items:start}
.stage{position:relative;border-radius:28px;overflow:hidden;background:radial-gradient(120% 75% at 50% 0%,#1C2442 0%,#101119 52%,#0A0A0D 100%);color:#fff;height:640px;--amp:0}
.stage .bar{position:absolute;left:22px;top:18px;display:flex;gap:8px;align-items:center;font-size:13px;font-weight:600}
.stage .bar i{width:7px;height:7px;border-radius:50%;background:#3DD68C}
.stage .bar span{color:#8E8E99;font-weight:500}
.area{position:absolute;left:50%;top:70px;width:330px;height:330px;transform:translateX(-50%)}
.halo{position:absolute;inset:-22%;border-radius:50%;background:radial-gradient(closest-side,var(--c) 0%,transparent 72%);opacity:calc(.14 + var(--amp) * .34);transition:opacity .5s}
.stage[data-state=listening] .halo{opacity:.3}
.ring{position:absolute;inset:4%;border-radius:50%;border:2px solid var(--c);opacity:0}
.stage[data-state=listening] .ring{animation:ring-in 2.4s ease-out infinite}
.stage[data-state=listening] .ring:nth-of-type(3){animation-delay:.8s}
.stage[data-state=listening] .ring:nth-of-type(4){animation-delay:1.6s}
.stage[data-state=speaking] .ring:nth-of-type(2){opacity:calc(.06 + var(--amp) * .45);transform:scale(calc(1.02 + var(--amp) * .06))}
.stage[data-state=speaking] .ring:nth-of-type(3){opacity:calc(.04 + var(--amp) * .3);transform:scale(calc(1.08 + var(--amp) * .1))}
.arc{position:absolute;inset:0;border-radius:50%;border:2.5px solid transparent;border-top-color:var(--c);border-right-color:var(--c);opacity:0;transition:opacity .4s}
.stage[data-state=thinking] .arc{opacity:.7;animation:spin 1.3s linear infinite}
.sfig{position:absolute;inset:0}
.sfig svg{width:100%;height:100%}
.stage .nm{position:absolute;left:0;right:0;top:420px;text-align:center;font-size:30px;font-weight:650;letter-spacing:-.015em}
.stage .ph{position:absolute;left:50%;top:466px;transform:translateX(-50%);display:flex;gap:8px;align-items:center;height:32px;padding:0 14px;border-radius:16px;background:rgba(255,255,255,.09);font-size:14px;font-weight:500}
.stage .ph i{width:8px;height:8px;border-radius:50%;background:var(--c)}
.stage[data-state=speaking] .ph i{transform:scale(calc(.8 + var(--amp) * .7))}
.stage[data-state=listening] .ph i,.stage[data-state=thinking] .ph i{animation:pulse 1s ease-in-out infinite}
.stage .btns{position:absolute;left:0;right:0;bottom:34px;display:flex;justify-content:center;gap:40px}
.stage .btns div{width:60px;height:60px;border-radius:50%;background:#2A2A30;display:grid;place-items:center}
.stage .btns div.end{background:#E5484D}
.ctl{display:flex;flex-direction:column;gap:12px;margin-top:14px}
.seg{display:inline-flex;gap:4px;background:#fff;border-radius:14px;padding:4px;box-shadow:inset 0 0 0 1px ${LIGHT.border};flex-wrap:wrap}
.seg button{font:inherit;font-size:14px;font-weight:550;border:0;background:transparent;color:${LIGHT.text2};padding:8px 13px;border-radius:10px;cursor:pointer}
.seg button.on{background:${LIGHT.text};color:#fff}
.note{font-size:13px;color:${LIGHT.text3};line-height:1.5}
.parts{padding:22px 22px 18px}
.parts .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px 6px}
.part{display:flex;flex-direction:column;align-items:center;text-align:center;padding-bottom:6px}
.part svg{width:150px;height:150px}
.part b{font-size:14px;font-weight:650}
.part code{font-size:12px;color:#4F46E5;margin-top:2px}
.part span{font-size:12.5px;color:${LIGHT.text2};line-height:1.4;margin-top:3px;max-width:200px}
.part svg :is(.crest,.body,.wing,.eyes,.beak,.feet){opacity:.13}
.part[data-part=crest] svg .crest,.part[data-part=body] svg :is(.body,.feet),.part[data-part=wing] svg .wing,.part[data-part=eyes] svg .eyes,.part[data-part=beak] svg .beak,.part[data-part=all] svg *{opacity:1}
.states{display:grid;grid-template-columns:110px repeat(4,1fr);gap:4px 8px;align-items:center;background:${DARK.canvas};border-radius:24px;padding:20px 26px 26px;color:#fff;margin-top:14px}
.states .h{font-size:12px;font-weight:600;letter-spacing:.07em;text-transform:uppercase;color:#8E8E99;text-align:center}
.states .n{font-size:16px;font-weight:650}
.states .c svg{width:100%;max-width:200px;margin:0 auto}
.two{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-top:14px}
.pan{border-radius:24px;padding:22px 24px}
.cap{font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;margin-bottom:14px}
.avrow{display:flex;align-items:center;gap:14px;margin-bottom:14px}
.avrow span{font-size:13px;margin-left:6px}
.li{display:flex;gap:12px;align-items:center;margin-top:12px}
.li b{font-size:15px;font-weight:650}
.li p{font-size:13.5px;margin-top:2px}
.brand{display:grid;grid-template-columns:1.1fr 1fr;gap:18px;margin-top:14px}
.brand .lt,.brand .dk{border-radius:24px;display:flex;align-items:center;justify-content:center;padding:34px 26px;gap:30px}
.brand .lt{background:#fff;box-shadow:inset 0 0 0 1px ${LIGHT.border}}
.brand .dk{background:${DARK.canvas}}
.brand .logo{height:76px}
.stack{display:flex;flex-direction:column;gap:18px}
pre{background:#16162A;color:#E7E7F3;border-radius:18px;padding:18px 20px;font-size:12.5px;line-height:1.6;overflow:auto;margin-top:14px}
pre i{color:#8F8FB5;font-style:normal}
@keyframes ring-in{0%{transform:scale(1.32);opacity:0}35%{opacity:.5}100%{transform:scale(1.02);opacity:0}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes pulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(.6);opacity:.5}}
@media (max-width:900px){.top-grid,.two,.brand{grid-template-columns:1fr}.states{grid-template-columns:70px repeat(4,1fr)}.parts .grid{grid-template-columns:repeat(2,1fr)}}
`;

const MIC = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/></svg>';
const END = '<svg width="26" height="26" viewBox="0 0 24 24" fill="#fff"><path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08a.956.956 0 0 1 0-1.36C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.72c.18.18.29.43.29.71 0 .28-.11.53-.29.71l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28a11.27 11.27 0 0 0-2.67-1.85.996.996 0 0 1-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z"/></svg>';

const JS = `
(function(){
var R=window.__rate||1,st=document.getElementById('stage'),figs=[].slice.call(st.querySelectorAll('.sfig')),state='idle',auto=true,timer=null,amp=0,target=0,next=0,mic=null,an=null,buf=null,last=performance.now();
var ORDER=[['idle',3200],['listening',3400],['thinking',2600],['speaking',5600]],si=0;
function cur(){return figs.filter(function(f){return !f.hidden})[0].querySelector('svg')}
function set(s){state=s;st.dataset.state=s;figs.forEach(function(f){var v=f.querySelector('svg');v.dataset.state=s;if(s==='speaking')v.setAttribute('data-live','');else v.removeAttribute('data-live')});document.getElementById('ph').textContent=s==='idle'?'On the line':s[0].toUpperCase()+s.slice(1);[].forEach.call(document.querySelectorAll('[data-set]'),function(b){b.classList.toggle('on',!auto&&b.dataset.set===s)});document.querySelector('[data-auto]').classList.toggle('on',auto)}
function loop(){if(!auto)return;var it=ORDER[si%ORDER.length];si++;set(it[0]);timer=setTimeout(loop,it[1]/R)}
function syllable(t){if(t<next)return;var r=Math.random();if(target>0.2){target=r<.25?0:.05+Math.random()*.15;next=t+(60+Math.random()*90)/R}else{target=r<.08?0:.35+Math.random()*.65;next=t+(r<.08?380:(80+Math.random()*130))/R}}
function tick(t){var dt=(t-last)*R;last=t;if(state==='speaking'){if(an){an.getFloatTimeDomainData(buf);var s=0;for(var i=0;i<buf.length;i++)s+=buf[i]*buf[i];target=Math.min(1,Math.max(0,(Math.sqrt(s/buf.length)-.012)*13))}else syllable(t)}else target=0;amp+=(target-amp)*(1-Math.exp(-dt/(target>amp?32:110)));st.style.setProperty('--amp',amp.toFixed(3));requestAnimationFrame(tick)}
[].forEach.call(document.querySelectorAll('[data-set]'),function(b){b.onclick=function(){auto=false;clearTimeout(timer);set(b.dataset.set)}});
document.querySelector('[data-auto]').onclick=function(){auto=true;clearTimeout(timer);si=0;loop()};
[].forEach.call(document.querySelectorAll('[data-pick]'),function(b){b.onclick=function(){figs.forEach(function(f){f.hidden=f.dataset.agent!==b.dataset.pick});st.style.setProperty('--c',b.dataset.c);document.getElementById('nm').textContent=b.dataset.name;document.getElementById('bn').textContent=b.dataset.name;[].forEach.call(document.querySelectorAll('[data-pick]'),function(x){x.classList.toggle('on',x===b)})}});
document.getElementById('mic').onclick=function(){var btn=this,note=document.getElementById('micnote');if(an){mic.getTracks().forEach(function(t){t.stop()});an=null;btn.classList.remove('on');note.textContent='The beak follows a simulated voice.';return}
if(!navigator.mediaDevices||!window.isSecureContext){note.textContent='The microphone needs https or localhost; the beak keeps the simulated voice.';return}
navigator.mediaDevices.getUserMedia({audio:true}).then(function(s){mic=s;var ac=new (window.AudioContext||window.webkitAudioContext)();an=ac.createAnalyser();an.fftSize=1024;buf=new Float32Array(an.fftSize);ac.createMediaStreamSource(s).connect(an);btn.classList.add('on');note.textContent='Speak: the beak follows your voice level. Pick Speaking to hold that state.';auto=false;clearTimeout(timer);set('speaking')}).catch(function(e){note.textContent='No microphone: '+e.message})};
window.__restart=function(){auto=true;clearTimeout(timer);si=0;loop()};
loop();requestAnimationFrame(tick);
})();`;

export const page = (font, film = false) => {
  const sv = n => `svg/${n}.svg`;
  const panel = theme => {
    const t = theme === 'dark' ? DARK : LIGHT;
    return `<div class="pan" style="background:${t.surface};color:${t.text2};${theme === 'light' ? `box-shadow:inset 0 0 0 1px ${t.border}` : ''}"><div class="cap" style="color:${t.text3}">${cap(theme)}</div>
${[28, 32, 40, 64].map(s => `<div class="avrow">${IDS.map(id => avatar(sv(`${id}-avatar`), id, s, theme)).join('')}<span>${s} px</span></div>`).join('')}
${IDS.map((id, i) => `<div class="li">${avatar(sv(`${id}-avatar`), id, 44, theme)}<div><b style="color:${t.text}">${AGENTS[id].name}</b><p><span style="color:${t[AGENTS[id].status]}">${{ work: 'working', quiet: 'quiet', wait: 'waiting for you' }[AGENTS[id].status]}</span> · ${['Building the goal picker screen', 'Onboarding demo video is ready', 'Ship the new export tonight?'][i]}</p></div></div>`).join('')}</div>`;
  };
  const part = (p, title, cls, text) => `<div class="part" data-part="${p}">${geo(p === 'beak' ? 'heartbit' : p === 'crest' ? 'recapp' : 'rvn', { state: p === 'beak' ? 'speaking' : 'idle', delay: 0.4 }).replace(p === 'beak' ? 'style="' : '@@', 'data-live style="--amp:.9;')}<b>${title}</b><code>${cls}</code><span>${text}</span></div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crew birds · Geo</title><style>${BASE_CSS.replace('FONT', font)}${geoCSS}${PAGE_CSS}${film ? '.wrap{padding-top:24px}' : ''}</style></head><body><div class="wrap">
<h1>Geo, redrawn <small>Crew birds v2 · the recommended style, animated</small></h1>
<p class="lead">Recraft drew the Geo idea (a circle body, pill eyes, a triangle beak, a teardrop wing, a big crest). Here it is redrawn by hand on top of that drawing as clean SVG: every part is its own group, so idle, listening, thinking and speaking are just CSS on <code>data-state</code>, and the beak follows <code>--amp</code>.</p>
<div class="top-grid">
<div>
<div class="stage" id="stage" data-state="idle" style="--c:${RIG.rvn.glow}"><div class="bar"><i></i><b id="bn">RVN</b><span>0:26</span></div>
<div class="area"><div class="halo"></div><div class="ring"></div><div class="ring"></div><div class="ring"></div><div class="arc"></div>
${IDS.map(id => `<div class="sfig" data-agent="${id}"${id === 'rvn' ? '' : ' hidden'}>${geo(id, { delay: 0.5 })}</div>`).join('')}</div>
<div class="nm" id="nm">RVN</div><div class="ph"><i></i><span id="ph">On the line</span></div>
<div class="btns"><div>${MIC}</div><div class="end">${END}</div></div></div>
<div class="ctl"><div class="seg">${IDS.map(id => `<button data-pick="${id}" data-c="${RIG[id].glow}" data-name="${AGENTS[id].name}" class="${id === 'rvn' ? 'on' : ''}">${AGENTS[id].name}</button>`).join('')}</div>
<div class="seg">${STATES.map(s => `<button data-set="${s}">${cap(s)}</button>`).join('')}<button data-auto class="on">Auto</button><button id="mic">Use microphone</button></div>
<div class="note" id="micnote">The beak follows a simulated voice. In the app, set <code>--amp</code> from the agent’s audio level every frame.</div></div>
</div>
<div class="card parts"><div class="grid">
${part('crest', 'Crest', '.crest', 'Who the agent is. Heart beats, REC light pulses (and rings while listening), the sail sways and fills with wind.')}
${part('eyes', 'Eyes', '.eyes > .eye', 'Two pills. Blink is scaleY on each; the whole pair moves to look.')}
${part('beak', 'Beak', '.bill .jaw .mouth', 'Upper bill stays, the jaw drops by --amp, the dark mouth opens behind it.')}
${part('body', 'Body and feet', '.body .feet', 'One circle. Breathing scales the whole bird from the feet.')}
${part('wing', 'Wing', '.wing', 'Teardrop; lifts a little with the voice.')}
${part('all', 'Groups', '.fig > .pose > .loop', 'fig breathes, pose holds the state (tilt), loop plays the state’s motion.')}
</div></div>
</div>
<h2>Four states</h2><p class="sub">Idle breathes and blinks; listening tilts the head and opens the eyes; thinking looks up with rising dots; speaking moves the beak with the voice level (held at a loud moment here). Everything is live.</p>
<div class="states"><span></span>${STATES.map(s => `<div class="h">${s}</div>`).join('')}
${IDS.map(id => `<div class="n">${AGENTS[id].name}</div>${STATES.map(s => `<div class="c">${s === 'speaking' ? geo(id, { state: s, delay: 0.8 }).replace('style="', 'data-live style="--amp:.85;') : geo(id, { state: s, delay: 0.8 })}</div>`).join('')}`).join('')}</div>
<h2>Avatars</h2><p class="sub">The same SVG with a tighter viewBox; the app clips it in a circle on the agent’s tint. The crest stays readable at 28 px; the status dot sits bottom-right.</p>
<div class="two">${panel('light')}${panel('dark')}</div>
<h2>Logo and icon</h2><p class="sub">The Crew bird: the same body in indigo, its crest made of three feathers in the agents’ colours. The flock lockup is the alternative.</p>
<div class="brand"><div class="stack"><div class="lt"><img class="logo" src="${sv('logo')}" alt="Crew"></div><div class="dk"><img class="logo" src="${sv('logo-dark')}" alt="Crew"></div><div class="lt"><img class="logo" src="${sv('logo-flock')}" alt="Crew"></div></div>
<div class="lt" style="flex-direction:column;gap:18px"><div class="icon" style="width:220px;height:220px"><img src="${sv('app-icon')}" alt=""></div><div style="display:flex;gap:18px;align-items:center"><div class="icon" style="width:60px;height:60px"><img src="${sv('app-icon')}" alt=""></div><div class="icon" style="width:40px;height:40px;border-radius:9px"><img src="${sv('app-icon')}" alt=""></div><span class="note">60 and 40 px</span></div></div></div>
<h2>Using it</h2><p class="sub">Inline the SVG so the CSS reaches it, set the state on the root, and for real speech set <code>data-live</code> plus <code>--amp</code> every frame.</p>
<pre>&lt;svg class="crew geo" data-agent="rvn" data-state="idle|listening|thinking|speaking" data-live style="--amp:.6"&gt;
  &lt;g class="fig"&gt;                 <i>breathing, origin at the feet</i>
    &lt;g class="feet"/&gt;
    &lt;g class="pose"&gt;&lt;g class="loop"&gt; <i>state pose (tilt) and state loop</i>
      &lt;g class="crest"/&gt;          <i>the agent's identity, behind the body</i>
      &lt;circle class="body"/&gt; &lt;path class="wing"/&gt;
      &lt;g class="face"&gt;             <i>look direction</i>
        &lt;g class="eyes"&gt;&lt;rect class="eye"/&gt;&lt;rect class="eye"/&gt;&lt;/g&gt;
        &lt;g class="beak"&gt;&lt;ellipse class="mouth"/&gt;&lt;path class="jaw"/&gt;&lt;path class="bill"/&gt;&lt;/g&gt;
      &lt;/g&gt;
      &lt;g class="dots"/&gt;           <i>thinking</i>
</pre>
</div>
<script>${film ? 'window.__rate=+(new URLSearchParams(location.search).get("rate")||1);' : ''}${JS}</script></body></html>`;
};

export const writeDemo = () => {
  writeRig();
  fs.writeFileSync(path.join(DIR, 'index.html'), page('../../fonts/inter-latin.woff2'));
  fs.writeFileSync(path.join(DIR, 'film.html'), page('../../fonts/inter-latin.woff2', true));
};
