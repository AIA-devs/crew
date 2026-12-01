import fs from 'fs';
import path from 'path';
import { L, ic, avatar, AG, sidebar, AGENTS, panel, RVN_SUBS, chatHeader, chatCol, composer, desktop, page, rvnMessages } from './lib.mjs';
const here = path.dirname(new URL(import.meta.url).pathname);
const t = L;
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
const W = a => `rgba(255,255,255,${a})`;

export const PH = {
  connect: { c: '#A1A1AA', label: 'соединяю…', ind: 'dots' },
  listen: { c: '#3DD68C', label: 'слушаю', ind: 'level' },
  think: { c: '#F5C451', label: 'думаю', ind: 'dots' },
  speak: { c: '#A9A9FF', label: 'говорю', ind: 'wave' },
  mute: { c: '#A1A1AA', label: 'микрофон выключен', ind: 'line' },
  nomic: { c: '#FF6369', label: 'нет микрофона', ind: 'line' },
};
export const phasePill = (p, o = {}) => {
  const { c, label, ind } = PH[p];
  let i = '';
  if (ind === 'dots') i = [1, 0.6, 0.3].map(a => `<div style="width:5px;height:5px;border-radius:3px;background:${rgba(c, a)}"></div>`).join('');
  if (ind === 'level') i = [6, 12, 16, 10, 6].map(h => `<div style="width:2.5px;height:${h}px;border-radius:2px;background:${c}"></div>`).join('');
  if (ind === 'wave') i = [10, 16, 8, 14, 6].map(h => `<div style="width:2.5px;height:${h}px;border-radius:2px;background:${c}"></div>`).join('');
  if (ind === 'line') i = `<div style="width:12px;height:2.5px;border-radius:2px;background:${c}"></div>`;
  return `<div class="row" style="gap:8px;padding:7px 14px 7px 12px;border-radius:16px;background:${o.bg || W(0.1)}"><div class="row" style="gap:${ind === 'dots' ? 4 : 2}px;width:22px;height:16px;justify-content:center">${i}</div><span class="c-phase" style="color:${p === 'nomic' ? '#FF8A8E' : W(0.92)}">${label}</span></div>`;
};
export const ctl = (kind, label, o = {}) => {
  const s = o.size || 64;
  const looks = { glass: [W(0.14), '#FFFFFF'], white: ['#FFFFFF', '#18181B'], red: ['#E5484D', '#FFFFFF'], green: ['#30A46C', '#FFFFFF'] };
  const [bg, fg] = looks[o.look || 'glass'];
  return `<div class="col" style="gap:8px;align-items:center;width:${Math.max(s, 76)}px;${o.dim ? 'opacity:0.4;' : ''}"><div style="width:${s}px;height:${s}px;border-radius:${s / 2}px;background:${bg};display:flex;align-items:center;justify-content:center">${ic(kind, o.icon || 28, fg, 2)}</div><span class="${o.labelCls || 'd-callout'}" style="color:${W(0.75)}">${label}</span></div>`;
};
export const rings = (ag, p, o = {}) => {
  const size = o.size || 112;
  const box = o.box || 248;
  const col = { connect: '#FFFFFF', listen: '#3DD68C', think: '#F5C451', speak: '#A9A9FF', mute: '#FFFFFF', nomic: '#FF6369' }[p];
  const a1 = { connect: 0.04, listen: 0.08, think: 0.05, speak: 0.1, mute: 0.0, nomic: 0.05 }[p];
  const a2 = { connect: 0.07, listen: 0.16, think: 0.08, speak: 0.18, mute: 0.05, nomic: 0.08 }[p];
  const mid = (box - size) / 2;
  const arc = p === 'think' ? `<svg width="${size + 28}" height="${size + 28}" viewBox="0 0 ${size + 28} ${size + 28}" style="position:absolute;left:${mid - 14}px;top:${mid - 14}px"><circle cx="${(size + 28) / 2}" cy="${(size + 28) / 2}" r="${(size + 22) / 2}" stroke="${rgba(col, 0.18)}" stroke-width="3" fill="none"/><path d="M ${(size + 28) / 2} 3 A ${(size + 22) / 2} ${(size + 22) / 2} 0 0 1 ${size + 25} ${(size + 28) / 2}" stroke="${col}" stroke-width="3" stroke-linecap="round" fill="none"/></svg>` : '';
  return `<div style="position:relative;width:${box}px;height:${box}px;flex:none">
    <div style="position:absolute;left:0;top:0;width:${box}px;height:${box}px;border-radius:50%;background:${rgba(col, a1)}"></div>
    <div style="position:absolute;left:${mid / 2}px;top:${mid / 2}px;width:${box - mid}px;height:${box - mid}px;border-radius:50%;background:${rgba(col, a2)}"></div>
    ${arc}<div style="position:absolute;left:${mid}px;top:${mid}px">${avatar(ag, size)}</div></div>`;
};
export const trLines = (lines, o = {}) => `<div class="col" style="gap:14px;width:${o.w || 560}px">${lines.map(l => {
  const lab = l.s === 'old' ? W(0.32) : W(0.5);
  const txt = l.s === 'old' ? W(0.5) : W(0.93);
  return `<div class="col" style="gap:3px"><div class="d-label" style="color:${lab}">${l.who}</div><div class="${o.cls || 'c-tr'}" style="color:${txt}">${l.text}${l.s === 'live' ? `<span style="display:inline-block;width:2px;height:18px;background:${W(0.9)};margin-left:3px;vertical-align:-3px"></span>` : ''}</div></div>`;
}).join('')}</div>`;

const stage = (o) => {
  const [a] = AG[o.ag];
  return `<div class="col" style="width:800px;height:100%;flex:none;position:relative;background:radial-gradient(90% 55% at 50% 0%, ${rgba(a, 0.34)} 0%, rgba(13,14,18,0) 100%), #0D0E12">
  <div class="row" style="height:64px;padding:0 20px 0 24px;flex:none"><div style="width:8px;height:8px;border-radius:4px;background:${o.phase === 'connect' ? '#A1A1AA' : '#3DD68C'};margin-right:10px"></div><span class="d-callout-s" style="color:${W(0.85)}">${o.ag}</span><span class="d-callout" style="color:${W(0.5)};margin-left:8px">${o.time}</span><div class="fill"></div><div style="width:36px;height:36px;border-radius:18px;background:${W(0.1)};display:flex;align-items:center;justify-content:center">${ic('minimize', 18, W(0.85))}</div></div>
  <div class="col" style="align-items:center;padding-top:28px;flex:none">${rings(o.ag, o.phase)}<div class="c-name" style="margin-top:4px">${o.ag}</div><div style="margin-top:12px">${phasePill(o.phase)}</div>${o.sub ? `<div class="d-callout" style="color:${W(0.5)};margin-top:10px">${o.sub}</div>` : ''}</div>
  <div class="col fill" style="min-height:0;justify-content:flex-end;align-items:center;padding-bottom:28px;gap:16px">${o.banner || ''}${o.body || ''}</div>
  <div class="row" style="justify-content:center;gap:36px;padding-bottom:40px;flex:none">${o.controls}</div></div>`;
};

const callScreen = (name, o) => desktop(t, name, sidebar(t, AGENTS({ RVN: { sel: true, st: o.phase === 'connect' ? 'ring' : 'call', preview: o.time, badge: '2' } }).map(r => r.ag === 'RVN' && o.phase === 'connect' ? { ...r, st: 'call', preview: 'соединяю…' } : r)) + stage({ ag: 'RVN', ...o }) + panel(t, RVN_SUBS));

const CTL = (o = {}) => [o.muted ? ctl('mic-off', 'Включить', { look: 'white' }) : ctl('mic', 'Без звука', { dim: o.dimMic }), ctl('hangup', o.cancel ? 'Отменить' : 'Завершить', { look: 'red' })].join('');

const trListen = trLines([{ who: 'RVN', text: 'Да, слушаю.', s: 'old' }, { who: 'Ты', text: 'Как там выгрузка, можно сегодня выка', s: 'live' }]);
const trThink = trLines([{ who: 'RVN', text: 'Да, слушаю.', s: 'old' }, { who: 'Ты', text: 'Как там выгрузка, можно сегодня выкатывать?', s: 'cur' }]);
const trSpeak = trLines([{ who: 'Ты', text: 'Как там выгрузка, можно сегодня выкатывать?', s: 'old' }, { who: 'RVN', text: 'Ноябрь сошёлся до копейки, кроме двух строк с НДС — там новая версия считает правильно. Я бы выкатил сегодня в 19:00', s: 'live' }]);
const trMute = trLines([{ who: 'Ты', text: 'Как там выгрузка, можно сегодня выкатывать?', s: 'old' }, { who: 'RVN', text: 'Я бы выкатил сегодня в 19:00, старую оставил бы запасной. Выкатываю?', s: 'cur' }]);

const alertCard = `<div class="col" style="width:440px;align-items:center;text-align:center;gap:6px;padding:24px 24px 20px;border-radius:22px;background:${W(0.07)};border:1px solid ${W(0.1)}">
  <div style="width:44px;height:44px;border-radius:22px;background:rgba(255,99,105,0.16);display:flex;align-items:center;justify-content:center;margin-bottom:6px">${ic('mic-off', 22, '#FF8A8E', 2)}</div>
  <div class="d-title" style="color:#FFFFFF">Нет доступа к микрофону</div>
  <div class="d-body" style="color:${W(0.6)}">Разреши микрофон для Crew в настройках браузера — пока я тебя не слышу.</div>
  <div class="row" style="gap:10px;margin-top:12px"><div class="row" style="gap:6px;height:36px;padding:0 16px;border-radius:18px;background:#FFFFFF">${ic('refresh', 16, '#18181B', 2)}<span class="d-callout-s" style="color:#18181B">Повторить</span></div><div class="row" style="height:36px;padding:0 16px;border-radius:18px;background:${W(0.12)}"><span class="d-callout-s" style="color:#FFFFFF">Написать в чат</span></div></div></div>`;
const downBanner = `<div class="row" style="gap:8px;padding:8px 14px;border-radius:14px;background:rgba(245,165,36,0.12);border:1px solid rgba(245,165,36,0.28)">${ic('wifi-off', 16, '#F5A524', 2)}<span class="d-callout" style="color:#F5C451">Не получается распознать речь — сказанное сохраню и отправлю сообщением</span></div>`;

const toast = `<div class="col" style="position:absolute;top:80px;right:24px;width:368px;gap:14px;padding:16px;border-radius:22px;background:#1C1C21;box-shadow:0 24px 60px rgba(0,0,0,0.28), 0 2px 8px rgba(0,0,0,0.12)">
  <div class="row" style="gap:12px"><div style="position:relative;width:56px;height:56px;flex:none"><div style="position:absolute;left:0;top:0;width:56px;height:56px;border-radius:28px;background:rgba(61,214,140,0.18)"></div><div style="position:absolute;left:6px;top:6px">${avatar('HeartBit', 44)}</div></div>
  <div class="col fill" style="gap:2px"><div style="font-size:17px;line-height:22px;font-weight:600;color:#FFFFFF">HeartBit</div><div class="row" style="gap:6px">${ic('phone', 13, '#3DD68C', 2.2)}<span class="d-callout" style="color:#3DD68C">звонит тебе</span></div></div></div>
  <div class="d-body" style="color:${W(0.82)}">«Сборка iOS упала: нужен профиль подписи из твоего аккаунта Apple. Это пара минут.»</div>
  <div class="row" style="gap:10px"><div class="row fill" style="height:44px;gap:8px;justify-content:center;border-radius:22px;background:#E5484D">${ic('hangup', 20, '#FFFFFF')}<span class="d-body-s" style="color:#FFFFFF">Отклонить</span></div><div class="row fill" style="height:44px;gap:8px;justify-content:center;border-radius:22px;background:#30A46C">${ic('phone-fill', 18, '#FFFFFF')}<span class="d-body-s" style="color:#FFFFFF">Принять</span></div></div>
  <div class="row" style="justify-content:center"><span class="d-callout" style="color:${W(0.5)}">Ответить сообщением</span></div></div>`;

const rvnStatus = `<span class="d-callout-s" style="color:${t.wait}">ждёт тебя</span><span class="d-callout" style="color:${t.text2}">· 2 вопроса · 3 саб-агента</span>`;
const incoming = desktop(t, 'Call / Входящий от HeartBit', sidebar(t, AGENTS({ RVN: { sel: true }, HeartBit: { st: 'ring', preview: 'профиль подписи iOS' } })) + chatCol(t, chatHeader(t, 'RVN', 'RVN', rvnStatus), rvnMessages(t), composer(t, 'empty'), { overlay: toast }) + panel(t, RVN_SUBS));

const bar = `<div class="row" style="height:48px;padding:0 12px 0 24px;gap:10px;background:${t.workSoft};border-bottom:1px solid ${t.border};flex:none">
  <div style="width:8px;height:8px;border-radius:4px;background:${t.work}"></div><span class="d-callout-s" style="color:${t.work}">Звонок с RVN</span><span class="d-callout" style="color:${t.text2}">3:42</span>
  <div class="row" style="gap:2px;margin-left:6px">${[8, 14, 6, 12, 5].map(h => `<div style="width:2.5px;height:${h}px;border-radius:2px;background:${t.accent}"></div>`).join('')}</div><span class="d-callout" style="color:${t.text2}">говорит</span>
  <div class="fill"></div>
  <div style="width:32px;height:32px;border-radius:16px;background:${t.surface};border:1px solid ${t.border};display:flex;align-items:center;justify-content:center">${ic('mic', 16, t.text)}</div>
  <div style="width:32px;height:32px;border-radius:16px;background:${t.red};display:flex;align-items:center;justify-content:center">${ic('hangup', 18, '#FFFFFF')}</div>
  <div style="width:32px;height:32px;border-radius:16px;display:flex;align-items:center;justify-content:center">${ic('maximize', 16, t.text2)}</div></div>`;
const minimized = desktop(t, 'Call / Свёрнутый звонок — полоса над чатом', sidebar(t, AGENTS({ RVN: { sel: true, st: 'call', preview: '3:42', badge: '2' } })) + chatCol(t, chatHeader(t, 'RVN', 'RVN', `<span class="d-callout-s" style="color:${t.work}">в звонке</span><span class="d-callout" style="color:${t.text2}">· 2 вопроса · 3 саб-агента</span>`), rvnMessages(t, { live: true }), composer(t, 'empty', { callOff: true }), { bar }) + panel(t, RVN_SUBS));

const screens = [
  incoming,
  callScreen('Call / Исходящий — соединяю', { phase: 'connect', time: '0:00', body: `<div class="d-callout" style="color:${W(0.45)}">Можно говорить сразу — RVN дослушает</div>`, controls: CTL({ cancel: true }) }),
  callScreen('Call / Слушаю', { phase: 'listen', time: '0:12', body: trListen, controls: CTL() }),
  callScreen('Call / Думаю', { phase: 'think', time: '0:19', sub: 'смотрю, что у саб-агентов', body: trThink, controls: CTL() }),
  callScreen('Call / Говорю', { phase: 'speak', time: '0:26', body: trSpeak, controls: CTL() }),
  callScreen('Call / Без звука', { phase: 'mute', time: '1:04', body: trMute, controls: CTL({ muted: true }) }),
  callScreen('Call / Нет доступа к микрофону', { phase: 'nomic', time: '0:03', body: alertCard, controls: CTL({ dimMic: true }) }),
  callScreen('Call / Речь не распознаётся', { phase: 'listen', time: '2:10', banner: downBanner, body: trLines([{ who: 'RVN', text: 'Да, слушаю.', s: 'old' }, { who: 'Ты', text: '…', s: 'cur' }]), controls: CTL() }),
  minimized,
];
fs.writeFileSync(path.join(here, 'call.html'), page('Crew — Call', screens));
console.log('call.html', screens.length);
