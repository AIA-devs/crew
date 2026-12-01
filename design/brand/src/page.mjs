import { AGENTS, MAIN, FUTURE } from './agents.mjs';
import { bird, flockCSS } from './flock.mjs';
import { orb, orbsCSS } from './orbs.mjs';
import { egg, ajarCSS } from './ajar.mjs';
import { iconSvg, lockup, markSvg } from './marks.mjs';

export const DIRS = {
  flock: {
    key: 'flock', folder: 'a-flock', letter: 'A', title: 'Flock', css: flockCSS,
    line: 'Round birds. Crew is a flock: every agent is a bird, and its crest shows its area.',
    recipe: 'Same round body, eye, yellow beak and feet. A new agent gets a colour and a crest shaped like its area.',
    big: (id, o = {}) => bird(id, { bg: false, pad: true, ...o }),
    disc: (id, o = {}) => bird(id, o),
    av: (id, o = {}) => bird(id, { crop: true, ...o }),
    traits: { heartbit: 'Pixel-heart crest that beats', recapp: 'Antenna with a REC light', rvn: 'Sail crest', marketing: 'Broadcast fan crest', life: 'Sprout crest' },
    motion: ['Idle: breathes, blinks, the crest moves (the heart beats, the REC light pulses, the sail sways).', 'Listening: tilts its head, eye opens wider.', 'Thinking: looks up, three dots rise.', 'Speaking: the beak opens with the voice level and the body bobs.'],
  },
  orbs: {
    key: 'orbs', folder: 'b-orbs', letter: 'B', title: 'Orbs', css: orbsCSS,
    line: 'Glowing spheres with two eyes. Calm, voice-first; the light reflection on each sphere is its area.',
    recipe: 'Same sphere, eyes and glow. A new agent gets a colour pair and a reflection shaped like its area.',
    big: (id, o = {}) => orb(id, o),
    disc: (id, o = {}) => orb(id, o),
    av: (id, o = {}) => orb(id, { avatar: true, ...o }),
    traits: { heartbit: 'Pixel-heart reflection', recapp: 'Play-button reflection', rvn: 'Sail reflection', marketing: 'Sparkle reflection', life: 'Leaf reflection' },
    motion: ['Idle: breathes, blinks, the glow and the reflection drift.', 'Listening: leans closer, eyes grow, the glow brightens.', 'Thinking: eyes look up and narrow, the reflection swings like the sphere is turning.', 'Speaking: a mouth appears and the sphere and glow pulse with the voice level.'],
  },
  peek: {
    key: 'peek', folder: 'c-peek', letter: 'C', title: 'Peek', css: ajarCSS,
    line: 'Eggs that peek out of their shell. The shell is the agent; the eyes in the gap are what is alive inside.',
    recipe: 'Same egg, crack and peeking eyes. A new agent gets a shell colour and a pattern. A new agent literally hatches.',
    big: (id, o = {}) => egg(id, { bg: false, pad: true, ...o }),
    disc: (id, o = {}) => egg(id, o),
    av: (id, o = {}) => egg(id, o),
    traits: { heartbit: 'Pixel hearts on the shell', recapp: 'Clapperboard cap and REC dot', rvn: 'Sailor stripes', marketing: 'Loud speckles', life: 'Sprout on top' },
    motion: ['Idle: breathes, blinks inside the gap.', 'Listening: the lid lifts higher, eyes grow.', 'Thinking: the lid tips far to one side and wobbles, eyes look around.', 'Speaking: the lid opens and closes with the voice level, like talking.'],
  },
};

const L = { canvas: '#F2F2EF', side: '#FAFAF8', surface: '#FFFFFF', sel: '#E9E9FB', border: '#E5E5E1', text: '#18181B', text2: '#6C6C74', text3: '#9E9EA6', wait: '#D98200', work: '#1E9E57', quiet: '#A3A3AB', badge: '#D98200' };
const D = { canvas: '#0E0E10', side: '#161618', surface: '#1E1E22', sel: '#25254A', border: '#2B2B30', text: '#EDEDEF', text2: '#A1A1AA', text3: '#6E6E77', wait: '#F5A524', work: '#3DD68C', quiet: '#63636B', badge: '#F5A524' };

export const withAmp = (svg, amp) => svg.replace('style="', `data-live style="--amp:${amp};`);

const ROWS = [
  { id: 'rvn', time: '11:21', st: 'wait', word: 'waiting for you', text: 'Ship the new export tonight?', badge: 2 },
  { id: 'heartbit', time: '11:08', st: 'work', word: 'working', text: 'Building the goal picker screen' },
  { id: 'recapp', time: 'Yesterday', st: 'quiet', word: 'quiet', text: 'Onboarding demo video is ready' },
];

export const avDot = (dir, id, s, st, t, ring, uid) => {
  const d = Math.max(8, Math.round(s * 0.28)), bw = s >= 40 ? 2.5 : 2, o = d + bw * 2;
  return `<div class="avd" style="width:${s}px;height:${s}px">${DIRS[dir].av(id, { size: s, uid: `${uid}`, delay: (s % 7) * 0.37 })}<i style="width:${o}px;height:${o}px;left:${s - o + 2}px;top:${s - o + 2}px;background:${ring};padding:${bw}px"><b style="background:${t[st]}"></b></i></div>`;
};

export const list = (dir, theme, uid, w = 320) => {
  const t = theme === 'dark' ? D : L;
  return `<div class="list" style="width:${w}px;background:${t.side};color:${t.text}">
<div class="list-h"><span>Crew</span></div>
${ROWS.map((r, i) => `<div class="li" style="background:${i === 0 ? t.sel : 'transparent'}">${avDot(dir, r.id, 44, r.st, t, i === 0 ? t.sel : t.side, `${uid}-l${i}`)}
<div class="li-b"><div class="li-t"><b>${AGENTS[r.id].name}</b><span style="color:${t.text3}">${r.time}</span></div>
<div class="li-s"><span style="color:${t[r.st]};font-weight:600">${r.word}</span><span style="color:${t.text2}"> · ${r.text}</span>${r.badge ? `<em style="background:${t.badge}">${r.badge}</em>` : ''}</div></div></div>`).join('')}
</div>`;
};

export const sizes = (dir, theme, uid, ids = MAIN, px = [28, 32, 40, 44]) => {
  const t = theme === 'dark' ? D : L;
  const st = { heartbit: 'work', recapp: 'quiet', rvn: 'wait', marketing: 'quiet', life: 'work' };
  return `<div class="sizes" style="background:${t.surface};color:${t.text2}">${px.map(s => `<div class="sz"><div class="sz-r">${ids.map((id, i) => avDot(dir, id, s, st[id], t, t.surface, `${uid}-${s}-${i}`)).join('')}</div><span>${s} px</span></div>`).join('')}</div>`;
};

const CALLCSS = `
.call{position:relative;overflow:hidden;border-radius:22px;background:radial-gradient(120% 75% at 50% 0%,#1C2442 0%,#101119 52%,#0A0A0D 100%);color:#fff;--amp:0}
.call .top{position:absolute;left:22px;top:18px;display:flex;gap:8px;align-items:center;font-size:13px;font-weight:600;color:#fff}
.call .top i{width:7px;height:7px;border-radius:50%;background:#3DD68C}
.call .top span{color:#8E8E99;font-weight:500}
.stage-area{position:absolute;left:50%;transform:translateX(-50%)}
.glow{position:absolute;inset:-26%;border-radius:50%;background:radial-gradient(closest-side,var(--c) 0%,transparent 72%);opacity:calc(.14 + var(--amp) * .32);transition:opacity .5s}
.call[data-state=listening] .glow{opacity:.3}
.ring{position:absolute;inset:-2%;border-radius:50%;border:2px solid var(--c);opacity:0;transition:opacity .45s,transform .3s}
.call[data-state=idle] .ring:nth-child(2){opacity:.12;transform:scale(1.06)}
.call[data-state=listening] .ring{animation:ring-in 2.4s cubic-bezier(.25,.6,.3,1) infinite}
.call[data-state=listening] .ring:nth-child(3){animation-delay:.8s}
.call[data-state=listening] .ring:nth-child(4){animation-delay:1.6s}
.call[data-state=speaking] .ring:nth-child(2){opacity:calc(.08 + var(--amp) * .5);transform:scale(calc(1.03 + var(--amp) * .06));transition:opacity .45s}
.call[data-state=speaking] .ring:nth-child(3){opacity:calc(.05 + var(--amp) * .34);transform:scale(calc(1.08 + var(--amp) * .1));transition:opacity .45s}
.call[data-state=speaking] .ring:nth-child(4){opacity:calc(.03 + var(--amp) * .2);transform:scale(calc(1.13 + var(--amp) * .14));transition:opacity .45s}
.arc{position:absolute;inset:-4%;border-radius:50%;border:2.5px solid transparent;border-top-color:var(--c);border-right-color:var(--c);opacity:0;transition:opacity .4s}
.call[data-state=thinking] .arc{opacity:.75;animation:spin 1.3s linear infinite}
.call[data-state=thinking] .arc.b{opacity:.3;animation:spin 2.6s linear infinite reverse;inset:-9%}
.stage-fig{position:absolute;inset:0}
.stage-fig svg{width:100%;height:100%}
.call .nm{position:absolute;left:0;right:0;text-align:center;font-size:30px;line-height:36px;font-weight:600;letter-spacing:-.015em}
.call .ph{position:absolute;left:50%;transform:translateX(-50%);display:flex;gap:8px;align-items:center;height:32px;padding:0 14px;border-radius:16px;background:rgba(255,255,255,.08);font-size:14px;font-weight:500;white-space:nowrap}
.call .ph i{width:8px;height:8px;border-radius:50%;background:var(--c)}
.call[data-state=listening] .ph i{animation:pulse 1.2s ease-in-out infinite}
.call[data-state=thinking] .ph i{animation:pulse .6s ease-in-out infinite}
.call[data-state=speaking] .ph i{transform:scale(calc(.8 + var(--amp) * .7))}
.call .tr{position:absolute;left:12%;right:12%;font-size:15px;line-height:22px;color:#D9D9E0}
.call .tr b{display:block;font-size:10px;letter-spacing:.06em;text-transform:uppercase;color:#8E8E99;font-weight:600;margin-top:10px}
.call .tr .me{color:#8E8E99}
.call .btns{position:absolute;left:0;right:0;display:flex;justify-content:center;gap:40px}
.call .btns div{width:60px;height:60px;border-radius:50%;background:#2A2A30;display:grid;place-items:center}
.call .btns div.end{background:#E5484D}
@keyframes ring-in{0%{transform:scale(1.32);opacity:0}35%{opacity:.5}100%{transform:scale(1.02);opacity:0}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes pulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(.6);opacity:.5}}
`;

const MIC = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/></svg>';
const END = '<svg width="26" height="26" viewBox="0 0 24 24" fill="#fff"><path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08a.956.956 0 0 1 0-1.36C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.72c.18.18.29.43.29.71 0 .28-.11.53-.29.71l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28a11.27 11.27 0 0 0-2.67-1.85.996.996 0 0 1-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z"/></svg>';

export const callScreen = (dir, o = {}) => {
  const D0 = DIRS[dir];
  const ids = o.ids || MAIN;
  const first = o.agent || ids[0];
  const W = o.w || 640, H = o.h || 620, S = o.fig || 250, top = o.top || 70;
  const figs = ids.map(id => `<div class="stage-fig" data-agent="${id}"${id === first ? '' : ' hidden'}>${D0.big(id, { uid: `${o.uid}-c-${id}`, delay: 0.5 })}</div>`).join('');
  const controls = o.controls === false ? '' : `<div class="ctl"><div class="seg">${ids.map(id => `<button data-pick="${id}" data-c="${AGENTS[id].glow}" data-name="${AGENTS[id].name}" class="${id === first ? 'on' : ''}">${AGENTS[id].name}</button>`).join('')}</div>
<div class="seg">${['idle', 'listening', 'thinking', 'speaking'].map(s => `<button data-set="${s}">${s[0].toUpperCase() + s.slice(1)}</button>`).join('')}<button data-auto class="on">Auto</button></div></div>`;
  return `<div class="callwrap" data-stage data-fstate="${o.fstate || 'speaking'}" style="--c:${AGENTS[first].glow}">${controls}
<div class="call" data-state="idle" style="width:${W}px;height:${H}px">
<div class="top"><i></i><b data-name>${AGENTS[first].name}</b><span>0:26</span></div>
<div class="stage-area" style="top:${top}px;width:${S}px;height:${S}px"><div class="glow"></div><div class="ring"></div><div class="ring"></div><div class="ring"></div><div class="arc"></div><div class="arc b"></div>${figs}</div>
<div class="nm" style="top:${top + S + 40}px" data-name>${AGENTS[first].name}</div>
<div class="ph" style="top:${top + S + 84}px"><i></i><span data-phase>On the line</span></div>
${o.transcript === false ? '' : `<div class="tr" style="top:${top + S + 132}px"><b>You</b><span class="me">How is the export, can we ship tonight?</span><b>Agent</b><span>November matched to the cent except two VAT lines, and the new version is right there. I would ship at seven.</span></div>`}
<div class="btns" style="top:${H - 92}px"><div>${MIC}</div><div class="end">${END}</div></div>
</div></div>`;
};

export const RUNTIME = `
(function(){
  var LABEL={idle:'On the line',listening:'Listening',thinking:'Thinking',speaking:'Speaking'};
  var SEQ=[['idle',1800],['listening',3200],['thinking',2600],['speaking',5600]];var R=window.__rate||1;
  var frozen=false;
  var stages=[].slice.call(document.querySelectorAll('[data-stage]'));
  stages.forEach(function(w){
    var call=w.querySelector('.call'),state='idle',auto=true,timer=null,amp=0,target=0,next=0,si=0;
    function figs(){return call.querySelectorAll('.stage-fig svg.crew')}
    function set(s){state=s;call.dataset.state=s;[].forEach.call(figs(),function(v){v.dataset.state=s;if(s==='speaking')v.setAttribute('data-live','');else v.removeAttribute('data-live')});
      w.querySelector('[data-phase]').textContent=LABEL[s];
      [].forEach.call(w.querySelectorAll('[data-set]'),function(b){b.classList.toggle('on',!auto&&b.dataset.set===s)});
      var a=w.querySelector('[data-auto]');if(a)a.classList.toggle('on',auto)}
    function step(){if(!auto||frozen)return;set(SEQ[si][0]);timer=setTimeout(step,SEQ[si][1]/R);si=(si+1)%SEQ.length}
    [].forEach.call(w.querySelectorAll('[data-set]'),function(b){b.onclick=function(){auto=false;clearTimeout(timer);set(b.dataset.set)}});
    var ab=w.querySelector('[data-auto]');if(ab)ab.onclick=function(){auto=true;si=0;clearTimeout(timer);step()};
    [].forEach.call(w.querySelectorAll('[data-pick]'),function(b){b.onclick=function(){
      [].forEach.call(call.querySelectorAll('.stage-fig'),function(f){f.hidden=f.dataset.agent!==b.dataset.pick});
      w.style.setProperty('--c',b.dataset.c);[].forEach.call(w.querySelectorAll('[data-name]'),function(n){n.textContent=b.dataset.name});
      [].forEach.call(w.querySelectorAll('[data-pick]'),function(x){x.classList.toggle('on',x===b)});set(state)}});
    var last=0;
    function tick(rt){var t=rt*R,dt=Math.min(64,last?t-last:16);last=t;if(!frozen){if(state==='speaking'){if(t>next){if(Math.random()<.16){target=0;next=t+220+Math.random()*380}else{target=.3+Math.random()*.7;next=t+70+Math.random()*130}}}else target=0;
      amp+=(target-amp)*(1-Math.exp(-dt/(target>amp?32:105)));call.style.setProperty('--amp',amp.toFixed(3))}requestAnimationFrame(tick)}
    requestAnimationFrame(tick);step();
    w.__restart=function(){auto=true;si=0;clearTimeout(timer);step()};
    w.__freeze=function(){auto=false;clearTimeout(timer);set(w.dataset.fstate);call.style.setProperty('--amp','.8')};
  });
  window.__freeze=function(){frozen=true;document.documentElement.classList.add('frozen');stages.forEach(function(w){w.__freeze()})};
  window.__restart=function(){stages.forEach(function(w){w.__restart()})};
})();`;

export const BASECSS = `
@font-face{font-family:Inter;src:url(../fonts/inter-latin.woff2) format('woff2');font-weight:100 900}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased;background:${L.canvas};color:${L.text}}
button{font:inherit;cursor:pointer}
.avd{position:relative;flex:none}
.avd>svg{width:100%;height:100%;display:block}
.avd>i{position:absolute;border-radius:50%;display:block}
.avd>i>b{display:block;width:100%;height:100%;border-radius:50%}
.list{border-radius:16px;padding:14px 10px 12px;flex:none}
.list-h{font-size:22px;font-weight:700;letter-spacing:-.015em;padding:4px 10px 12px}
.li{display:flex;gap:12px;align-items:center;padding:10px;border-radius:12px}
.li-b{flex:1;min-width:0}
.li-t{display:flex;justify-content:space-between;font-size:15px;line-height:20px}
.li-t span{font-size:12px}
.li-s{font-size:13px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center}
.li-s span:nth-child(2){overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0}
.li-s em{font-style:normal;min-width:20px;height:20px;border-radius:10px;color:#fff;font-size:12px;font-weight:600;display:grid;place-items:center;margin-left:8px;flex:none}
.sizes{display:flex;gap:28px;padding:18px 22px;border-radius:16px;align-items:flex-end}
.sz{display:flex;flex-direction:column;gap:10px;align-items:flex-start;font-size:12px}
.sz-r{display:flex;gap:12px;align-items:center}
.static,.static *{animation:none!important;transition:none!important}
.frozen .fl .eye,.frozen .ob .eyes,.frozen .aj .eyes{animation:none!important}
${CALLCSS}
`;

const PAGECSS = `
.wrap{max-width:1240px;margin:0 auto;padding:40px 32px 80px}
.nav{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:28px}
.nav a{padding:7px 12px;border-radius:9px;font-size:13px;font-weight:600;color:${L.text2};text-decoration:none;background:#E7E7E2}
.nav a.on{background:${L.text};color:#fff}
h1{font-size:40px;line-height:46px;letter-spacing:-.025em;font-weight:700}
h1 small{font-size:16px;color:${L.text3};font-weight:600;letter-spacing:0;margin-right:10px;vertical-align:middle}
.lead{font-size:18px;line-height:27px;color:${L.text2};max-width:760px;margin-top:10px}
h2{font-size:22px;letter-spacing:-.012em;font-weight:650;margin:56px 0 6px}
.sub{font-size:15px;line-height:22px;color:${L.text2};margin-bottom:18px;max-width:780px}
.card{background:#fff;border-radius:20px;padding:28px}
.card.dark{background:${D.canvas}}
.lineup{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
.ag{display:flex;flex-direction:column;align-items:center;text-align:center;gap:4px}
.ag .fig{width:200px;height:200px;margin-bottom:8px}
.ag .fig svg{width:100%;height:100%}
.ag b{font-size:17px}
.ag span{font-size:13px;color:${L.text2}}
.ag em{font-style:normal;font-size:12px;font-weight:600;color:${L.text3};margin-top:2px}
.future{display:flex;gap:28px;align-items:center;margin-top:28px;padding-top:24px;border-top:1px solid ${L.border}}
.future .ag .fig{width:120px;height:120px}
.future p{font-size:15px;line-height:22px;color:${L.text2};max-width:420px}
.two{display:flex;gap:20px;flex-wrap:wrap;align-items:flex-start}
.col{display:flex;flex-direction:column;gap:16px}
.ctl{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.seg{display:flex;background:#E7E7E2;border-radius:11px;padding:3px}
.seg button{border:0;background:transparent;padding:7px 12px;border-radius:8px;font-size:13px;font-weight:600;color:${L.text2}}
.seg button.on{background:#fff;color:${L.text};box-shadow:0 1px 2px rgba(0,0,0,.08)}
.states{display:grid;grid-template-columns:110px repeat(4,1fr);gap:26px 12px;align-items:center;background:${D.canvas};border-radius:20px;padding:22px 24px;color:#fff}
.states .h{font-size:12px;font-weight:600;color:${D.text2};text-transform:uppercase;letter-spacing:.06em;text-align:center}
.states .n{font-size:15px;font-weight:600}
.states .s{display:flex;justify-content:center}
.states .s svg{width:128px;height:128px}
.motion{font-size:14px;line-height:22px;color:${L.text2};margin-top:14px;padding-left:18px}
.icons{display:flex;gap:28px;align-items:flex-end;flex-wrap:wrap}
.ico{display:flex;flex-direction:column;align-items:center;gap:8px;font-size:12px;color:${L.text3}}
.ico div{overflow:hidden;box-shadow:0 6px 24px rgba(20,20,40,.18)}
.ico svg{width:100%;height:100%;display:block}
.lk{display:flex;gap:16px;flex-wrap:wrap;margin-top:24px}
.lk>div{border-radius:16px;padding:26px 30px}
.lk svg{height:56px;display:block}
.files{font:13px/21px ui-monospace,SFMono-Regular,Menlo,monospace;color:${L.text2};background:#fff;border-radius:16px;padding:18px 22px;white-space:pre-wrap}
`;

export const page = (dir) => {
  const D0 = DIRS[dir];
  const nav = ['<a href="../index.html">Overview</a>', ...Object.values(DIRS).map(d => `<a href="../${d.folder}/index.html" class="${d.key === dir ? 'on' : ''}">${d.letter} · ${d.title}</a>`)].join('');
  const stateGrid = `<div class="states"><span></span>${['Idle', 'Listening', 'Thinking', 'Speaking'].map(s => `<div class="h">${s}</div>`).join('')}
${MAIN.map(id => `<div class="n">${AGENTS[id].name}</div>${['idle', 'listening', 'thinking', 'speaking'].map(s => { const v = D0.big(id, { uid: `g-${id}-${s}`, state: s, delay: 0.8 }); return `<div class="s">${s === 'speaking' ? withAmp(v, 0.8) : v}</div>`; }).join('')}`).join('')}</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crew · ${D0.title}</title>
<style>${BASECSS}${PAGECSS}${D0.css}</style></head><body><div class="wrap">
<div class="nav">${nav}</div>
<h1><small>Direction ${D0.letter}</small>${D0.title}</h1>
<p class="lead">${D0.line}</p>

<h2>The crew</h2>
<p class="sub">One body for everyone. Each agent differs only by colour and one trait tied to its area.</p>
<div class="card"><div class="lineup">${MAIN.map((id, i) => `<div class="ag"><div class="fig">${D0.disc(id, { uid: `lu-${id}`, delay: i * 1.3 })}</div><b>${AGENTS[id].name}</b><span>${AGENTS[id].area}</span><em>${D0.traits[id]}</em></div>`).join('')}</div>
<div class="future">${FUTURE.map((id, i) => `<div class="ag"><div class="fig">${D0.disc(id, { uid: `fu-${id}`, delay: i * 0.9 + 0.4 })}</div><b>${AGENTS[id].name}</b><em>${D0.traits[id]}</em></div>`).join('')}<p><b>New agents, same recipe.</b><br>${D0.recipe}</p></div></div>

<h2>In the app</h2>
<p class="sub">Avatars at 28, 32, 40 and 44 px with the status dot (waiting, working, quiet), in light and dark, and the real chat list.</p>
<div class="two"><div class="col">${list(dir, 'light', 'pl')}</div><div class="col">${list(dir, 'dark', 'pd')}</div>
<div class="col">${sizes(dir, 'light', 'sl')}${sizes(dir, 'dark', 'sd')}${sizes(dir, 'light', 'sf', FUTURE.concat(['heartbit']))}</div></div>

<h2>On a call</h2>
<p class="sub">The agent is on the line. Auto plays idle, listening, thinking and speaking in a loop; the buttons hold one state. While speaking, the animation follows a voice level (here simulated; in the app it comes from the audio).</p>
<div class="two">${callScreen(dir, { uid: 'cs', h: 700, w: 660 })}
<div class="col" style="max-width:460px;padding-top:52px"><ul class="motion">${D0.motion.map(m => `<li>${m}</li>`).join('')}</ul></div></div>

<h2>States side by side</h2>
<p class="sub">Frozen frames of the four states.</p>
${stateGrid}

<h2>Logo and app icon</h2>
<p class="sub">The icon is the iPhone app icon (iOS rounds the corners itself; the file is a full square). The wordmark is drawn by hand in the same rounded line, so it needs no font.</p>
<div class="card"><div class="icons">${[180, 120, 60, 40].map(s => `<div class="ico"><div class="static" style="width:${s}px;height:${s}px;border-radius:${(s * 0.2237).toFixed(1)}px">${iconSvg(dir).replace(/(id="|url\(#)ic-/g, `$1i${s}-`)}</div>${s} px</div>`).join('')}</div>
<div class="lk"><div style="background:${L.canvas}">${lockup(dir, 'light', { uid: 'll' })}</div><div style="background:${D.canvas}">${lockup(dir, 'dark', { uid: 'ld' })}</div></div></div>

<h2>Files</h2>
<div class="files">svg/heartbit.svg, recapp.svg, rvn.svg, marketing.svg, life.svg   characters, animated; set data-state="idle|listening|thinking|speaking" on the root
svg/*-avatar.svg                                               the same, framed for 28–44 px avatars
svg/logo.svg, logo-dark.svg, mark.svg, app-icon.svg            lockups, the mark, the 1024 px icon
png/board.png, png/states.png, png/app-icon-1024.png           previews
Speaking with real audio: add data-live to the svg and set the CSS variable --amp (0…1) from the audio level every frame.</div>
</div><script>${RUNTIME}</script></body></html>`;
};

export const board = (dir, film = false) => {
  const D0 = DIRS[dir];
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASECSS}${D0.css}
body{background:#E9E9E4}
#board{width:1600px;height:1000px;display:grid;grid-template-columns:900px 700px;background:${L.canvas};overflow:hidden}
.L{padding:44px 44px 0;display:flex;flex-direction:column}
.R{background:${D.canvas};padding:36px 36px 0;display:flex;flex-direction:column;align-items:center}
.ttl{display:flex;align-items:baseline;gap:14px}
.ttl b{font-size:40px;letter-spacing:-.025em}
.ttl span{font-size:16px;font-weight:600;color:${L.text3}}
.ln{font-size:17px;line-height:25px;color:${L.text2};margin-top:6px;max-width:780px}
.lu{display:flex;gap:22px;margin-top:20px}
.lu .a{display:flex;flex-direction:column;align-items:center;gap:6px;width:250px}
.lu .a svg{width:200px;height:200px}
.lu b{font-size:17px}
.lu em{font-style:normal;font-size:13px;color:${L.text3};font-weight:600}
.row2{display:flex;gap:18px;margin-top:22px;align-items:flex-start}
.L .sizes{padding:14px 20px}
.ic2{display:flex;flex-direction:column;gap:14px;align-items:center}
.ic2 .i{width:150px;height:150px;border-radius:33.5px;overflow:hidden;box-shadow:0 8px 26px rgba(20,20,40,.2)}
.ic2 .i svg{width:100%;height:100%;display:block}
.ic2 .lk1 svg{height:40px;display:block}
.sts{display:flex;gap:4px;margin-top:20px}
.sts div{display:flex;flex-direction:column;align-items:center;gap:2px;font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:${D.text3}}
.sts svg{width:150px;height:150px}
.R .list{margin-top:18px}
</style></head><body><div id="board">
<div class="L"><div class="ttl"><span>Direction ${D0.letter}</span><b>${D0.title}</b></div><div class="ln">${D0.line}</div>
<div class="lu">${MAIN.map((id, i) => `<div class="a">${D0.disc(id, { uid: `b-${id}`, delay: i * 1.1 })}<b>${AGENTS[id].name}</b><em>${D0.traits[id]}</em></div>`).join('')}</div>
<div class="row2">${list(dir, 'light', 'bl', 396)}${list(dir, 'dark', 'bd', 396)}</div>
<div class="col" style="gap:12px;margin-top:16px;align-items:flex-start">${sizes(dir, 'light', 'bsl')}${sizes(dir, 'dark', 'bsd')}</div></div>
<div class="R">${callScreen(dir, { uid: 'bc', agent: 'rvn', controls: false, w: 628, h: 500, fig: 220, top: 46, transcript: false, fstate: 'speaking' })}
<div class="sts">${['idle', 'listening', 'thinking', 'speaking'].map(s => { const v = D0.big('heartbit', { uid: `bs-${s}`, state: s, delay: 0.6 }); return `<div>${s === 'speaking' && !film ? withAmp(v, 0.85) : v}${s}</div>`; }).join('')}</div>
<div style="display:flex;gap:22px;align-items:center;margin-top:16px"><div class="ic2"><div class="i static">${iconSvg(dir)}</div></div><div class="ic2"><div class="lk1">${lockup(dir, 'dark', { uid: 'bl' })}</div></div></div>
</div></div><script>${RUNTIME}</script></body></html>`;
};
