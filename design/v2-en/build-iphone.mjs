import fs from 'fs';
import path from 'path';
import { L, D, ic, avatar, avatarDot, logo, DOT, notice, bubble, voice, callRow, page } from './lib.mjs';
import { phasePill, rings, trLines, ctl } from './build-call.mjs';
const here = path.dirname(new URL(import.meta.url).pathname);
const W = a => `rgba(255,255,255,${a})`;
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

const statusBar = (c, o = {}) => `<div class="row" style="position:absolute;left:0;top:0;width:393px;height:54px;padding:6px 30px 0 52px;justify-content:space-between;z-index:9">
  <div style="font-size:17px;line-height:22px;font-weight:600;letter-spacing:-0.02em;color:${c};${o.noTime ? 'opacity:0;' : ''}">9:41</div>
  <div class="row" style="gap:6px">
    <svg width="18" height="12" viewBox="0 0 18 12"><rect x="0" y="7.5" width="3.2" height="4.5" rx="1" fill="${c}"/><rect x="4.8" y="5" width="3.2" height="7" rx="1" fill="${c}"/><rect x="9.6" y="2.5" width="3.2" height="9.5" rx="1" fill="${c}"/><rect x="14.4" y="0" width="3.2" height="12" rx="1" fill="${c}"/></svg>
    <svg width="17" height="12" viewBox="0 0 17 12"><path d="M8.5 2.3c2.4 0 4.6.9 6.2 2.5l1.2-1.2C14 1.7 11.4.6 8.5.6S3 1.7 1.1 3.6l1.2 1.2C3.9 3.2 6.1 2.3 8.5 2.3zm0 3.4c1.5 0 2.8.6 3.8 1.5l1.2-1.2C12.2 4.8 10.4 4 8.5 4S4.8 4.8 3.5 6l1.2 1.2c1-.9 2.3-1.5 3.8-1.5zm0 3.4c.6 0 1.1.2 1.5.6L8.5 11.2 7 9.7c.4-.4.9-.6 1.5-.6z" fill="${c}"/></svg>
    <svg width="27" height="13" viewBox="0 0 27 13"><rect x="0.5" y="0.5" width="23" height="12" rx="3.8" stroke="${c}" stroke-opacity="0.4" fill="none"/><rect x="2" y="2" width="20" height="9" rx="2.5" fill="${c}"/><path d="M25 4.5v4c.8-.3 1.3-1.1 1.3-2s-.5-1.7-1.3-2z" fill="${c}" fill-opacity="0.45"/></svg>
  </div></div>
  <div style="position:absolute;left:133px;top:11px;width:126px;height:37px;border-radius:19px;background:#000000;z-index:10"></div>`;
const home = c => `<div style="position:absolute;left:129px;bottom:8px;width:135px;height:5px;border-radius:3px;background:${c};z-index:10"></div>`;
const phone = (t, name, inner, o = {}) => `<div class="screen ${t === D ? 't-dark' : 't-light'}" id="${name}" data-name="${name}" style="width:393px;height:852px;background:${o.bg || t.canvas}">${inner}${statusBar(o.sb || t.text, o)}${home(o.home || t.text)}</div>`;

const iRow = (t, r, last) => {
  const c = DOT(t)[r.st];
  return `<div class="row" style="height:76px;padding-left:16px;gap:12px">${avatarDot(r.ag, 52, c, t.canvas, 14)}
  <div class="col fill" style="height:76px;justify-content:center;gap:3px;padding-right:16px;${last ? '' : `border-bottom:0.5px solid ${t.borderStrong};`}">
    <div class="row" style="gap:8px"><div class="i-headline ellip fill">${r.name}</div><div class="i-sub" style="color:${t.text3};flex:none">${r.time}</div></div>
    <div class="row" style="gap:8px"><div class="i-sub ellip fill" style="color:${t.text2}">${r.preview}</div>${r.badge ? `<div style="min-width:22px;height:22px;padding:0 7px;border-radius:11px;background:${t.wait};display:flex;align-items:center;justify-content:center;flex:none"><span class="i-foot" style="color:#FFFFFF;font-weight:600">${r.badge}</span></div>` : ''}</div>
  </div></div>`;
};
const ROWS = [
  { ag: 'RVN', name: 'RVN', time: '11:21', st: 'wait', preview: 'Выкатывать новую выгрузку сегодня?', badge: '2' },
  { ag: 'HeartBit', name: 'HeartBit', time: '11:08', st: 'work', preview: 'Собирает экран выбора целей' },
  { ag: 'RECAPP', name: 'RECAPP', time: 'Yesterday', st: 'quiet', preview: 'Видео-демо онбординга готово' },
];
const listScreen = (t, name) => phone(t, name, `<div class="col" style="position:absolute;left:0;top:54px;width:393px;bottom:0">
  <div class="row" style="height:44px;padding:0 16px;justify-content:flex-end">${ic('settings', 22, t.accent)}</div>
  <div class="i-large" style="padding:2px 16px 0">Crew</div>
  <div style="padding:12px 16px 8px"><div class="row" style="gap:10px;padding:11px 14px;border-radius:14px;background:${t.waitSoft}"><div style="width:8px;height:8px;border-radius:4px;background:${t.wait}"></div><div class="i-sub-s fill" style="color:${t.wait}">2 open questions</div>${ic('chevron-right', 18, t.wait, 2.2)}</div></div>
  <div class="col">${ROWS.map((r, i) => iRow(t, r, i === ROWS.length - 1)).join('')}</div>
  <div class="fill"></div>
  <div class="col" style="gap:8px;padding:0 32px 44px;align-items:center"><div class="i-cap" style="color:${t.text3}">Claude · 62% of weekly limit</div><div style="width:120px;height:4px;border-radius:2px;background:${t.muted}"><div style="width:74px;height:4px;border-radius:2px;background:${t.text3}"></div></div></div></div>`);

const iCard = (t, o = {}) => `<div class="col" style="align-self:stretch;border-radius:20px;background:${t.surface};border:1px solid ${t.border};box-shadow:${t.shadow}">
  <div class="row" style="gap:8px;padding:14px 16px 0"><div style="padding:3px 7px;border-radius:6px;background:${t.accentSoft};flex:none"><span class="d-label" style="color:${t.accentText}">Question</span></div><div class="i-foot ellip fill" style="color:${t.text2};font-weight:600">Миграция отчётов на новый API</div><div class="i-cap" style="color:${t.text3}">11:21</div></div>
  <div class="col" style="gap:6px;padding:8px 16px 0"><div class="i-headline">Выкатывать новую выгрузку сегодня вечером?</div><div class="i-sub" style="color:${t.text2}">Тесты зелёные, ноябрь сошёлся до копейки, кроме двух строк с НДС — новая версия считает правильно.</div></div>
  <div style="padding:12px 12px 0"><div class="col" style="gap:10px;padding:12px;border-radius:16px;background:${t.accentSoft}"><div class="col" style="gap:2px;padding:0 4px"><div class="d-label" style="color:${t.accentText}">Recommended</div><div class="i-sub">Выкатить в 19:00, старую выгрузку оставить на неделю запасной</div></div><div style="height:44px;border-radius:12px;background:${t.accent};display:flex;align-items:center;justify-content:center"><span class="i-headline" style="color:#FFFFFF">Yes</span></div></div></div>
  <div class="row" style="gap:8px;padding:10px 12px 0;flex-wrap:wrap">${['Подождать сверки', 'Только для меня'].map(x => `<div style="padding:8px 12px;border-radius:12px;border:1px solid ${t.borderStrong}"><span class="i-foot" style="color:${t.text}">${x}</span></div>`).join('')}<div class="row" style="gap:6px;padding:8px 12px;border-radius:12px;background:${t.muted}">${ic('mic', 15, t.text2)}<span class="i-foot" style="color:${t.text}">Voice</span></div></div>
  <div class="row" style="gap:6px;padding:10px 16px 14px">${ic('clock', 12, t.text3)}<div class="i-cap fill" style="color:${t.text3}"><span style="font-weight:600">If no answer:</span> выкачу завтра в 10:00 с запасной</div></div></div>`;

const chatNav = (t, o = {}) => `<div class="row" style="position:absolute;left:0;top:0;width:393px;height:110px;padding:54px 12px 0 8px;background:${t.bar};backdrop-filter:blur(20px) saturate(180%);-webkit-backdrop-filter:blur(20px) saturate(180%);border-bottom:0.5px solid ${t.borderStrong};z-index:4">
  <div class="row" style="gap:2px;width:96px">${ic('chevron-left', 28, t.accent, 2.2)}<span class="i-body" style="color:${t.accent}">Crew</span></div>
  <div class="col fill" style="align-items:center"><div class="i-headline">RVN</div><div class="row" style="gap:5px"><div style="width:7px;height:7px;border-radius:4px;background:${o.call ? t.work : t.wait}"></div><div class="i-foot" style="color:${t.text2}">${o.call ? '3:42' : '2 questions · 3 sub-agents'}</div></div></div>
  <div class="row" style="gap:14px;width:96px;justify-content:flex-end">${ic('phone', 22, t.accent, 2)}${avatar('RVN', 36)}</div></div>`;
const chatComposer = t => `<div class="row" style="position:absolute;left:0;bottom:0;width:393px;padding:8px 12px 42px;gap:10px;background:${t.bar};backdrop-filter:blur(20px) saturate(180%);-webkit-backdrop-filter:blur(20px) saturate(180%);border-top:0.5px solid ${t.borderStrong};z-index:4">
  <div class="row fill" style="height:38px;padding:0 14px;border-radius:19px;background:${t.surface};border:1px solid ${t.borderStrong}"><span class="i-body" style="color:${t.text3}">Message</span></div>
  <div style="width:38px;height:38px;border-radius:19px;background:${t.accentSoft};display:flex;align-items:center;justify-content:center;flex:none">${ic('mic', 20, t.accent, 2)}</div></div>`;
const chatBody = t => `<div class="col" style="position:absolute;left:0;top:110px;width:393px;bottom:88px;padding:12px 16px;gap:6px;justify-content:flex-end;overflow:hidden">
  ${notice(t, 'Today', false)}
  ${bubble(t, 'me', 'Что с выгрузкой отчётов? Хочу выкатить до пятницы.', { max: 290, cls: 'i-body', pad: '8px 13px 9px' })}
  ${bubble(t, 'agent', 'Перенёс все три эндпоинта на новый API, тесты зелёные. Сверяю ноябрь со старой выгрузкой.', { max: 300, cls: 'i-body', pad: '8px 13px 9px' })}
  ${voice(t, 'me', '0:14', '«И проверь, чтобы НДС считался как раньше»', { max: 300, n: 24, trCls: 'i-foot' })}
  ${callRow(t, 'out', 'Outgoing call', '3:42 · transcript')}
  ${iCard(t)}</div>`;
const chatScreen = (t, name) => phone(t, name, chatBody(t) + chatNav(t) + chatComposer(t));

const sheetScreen = (t, name) => phone(t, name, `<div style="position:absolute;inset:0">${chatBody(t)}${chatNav(t)}${chatComposer(t)}</div>
  <div style="position:absolute;left:0;top:0;width:393px;height:852px;background:rgba(0,0,0,0.38);z-index:7"></div>
  <div class="col" style="position:absolute;left:0;top:58px;width:393px;bottom:0;border-radius:14px 14px 0 0;background:${t.surface};z-index:8;padding:0 20px">
    <div style="align-self:center;width:36px;height:5px;border-radius:3px;background:${t.borderStrong};margin-top:6px"></div>
    <div class="row" style="gap:10px;padding:14px 0 0">${avatar('RVN', 36)}<div class="col fill"><div class="i-headline">RVN</div><div class="i-foot" style="color:${t.text2}">Миграция отчётов на новый API · 11:21</div></div><div style="width:30px;height:30px;border-radius:15px;background:${t.muted};display:flex;align-items:center;justify-content:center">${ic('x', 16, t.text2, 2.4)}</div></div>
    <div class="i-title2" style="padding-top:22px">Выкатывать новую выгрузку сегодня вечером?</div>
    <div class="i-callout" style="color:${t.text2};padding-top:10px">Все три эндпоинта перенесены, тесты зелёные. Ноябрь совпал со старой выгрузкой до копейки, кроме двух строк с НДС — в новой версии округление правильное.</div>
    <div class="col" style="gap:4px;margin-top:20px;padding:14px 16px;border-radius:16px;background:${t.accentSoft}"><div class="d-label" style="color:${t.accentText}">Recommended</div><div class="i-body">Выкатить сегодня в 19:00, старую выгрузку оставить на неделю запасной</div></div>
    <div style="margin-top:16px;height:52px;border-radius:14px;background:${t.accent};display:flex;align-items:center;justify-content:center"><span class="i-headline" style="color:#FFFFFF">Yes</span></div>
    ${['Подождать сверки с бухгалтерией', 'Выкатить только для меня'].map(x => `<div style="margin-top:8px;height:48px;border-radius:14px;background:${t.muted};display:flex;align-items:center;justify-content:center"><span class="i-body" style="color:${t.text}">${x}</span></div>`).join('')}
    <div class="row" style="gap:8px;margin-top:8px"><div class="row fill" style="height:48px;gap:8px;justify-content:center;border-radius:14px;border:1px solid ${t.borderStrong}">${ic('mic', 18, t.accent, 2)}<span class="i-body" style="color:${t.accent}">Reply by voice</span></div><div class="row fill" style="height:48px;justify-content:center;border-radius:14px;border:1px solid ${t.borderStrong}"><span class="i-body" style="color:${t.accent}">Type a reply</span></div></div>
    <div class="row" style="gap:6px;margin-top:16px;justify-content:center">${ic('clock', 13, t.text3)}<span class="i-foot" style="color:${t.text3}"><span style="font-weight:600">If no answer:</span> подожду до завтра 10:00</span></div>
  </div>`, { sb: '#FFFFFF' });

const SUBC = t => ({ wait: [t.wait, t.waitSoft, t.wait], work: [t.work, t.workSoft, t.text3], queue: [t.quiet, t.muted, t.text3] });
const iSub = (t, s, last) => { const [dot, soft, mc] = SUBC(t)[s.st]; return `<div class="row" style="gap:12px;padding:12px 0 0 14px;align-items:flex-start"><div style="width:30px;height:30px;border-radius:15px;background:${soft};display:flex;align-items:center;justify-content:center;flex:none"><div style="width:9px;height:9px;border-radius:5px;background:${dot}"></div></div><div class="row fill" style="gap:8px;padding:0 14px 12px 0;align-items:center;${last ? '' : `border-bottom:0.5px solid ${t.borderStrong};`}"><div class="col fill" style="gap:2px"><div class="i-sub-s ellip">${s.title}</div><div class="i-foot" style="color:${t.text2}">${s.act}</div><div class="i-cap" style="color:${mc}">${s.meta}</div></div>${ic('chevron-right', 16, t.text3, 2)}</div></div>`; };
const profileScreen = (t, name) => phone(t, name, `<div class="col" style="position:absolute;left:0;top:54px;width:393px;bottom:0;padding:0 16px">
  <div class="row" style="height:44px;margin-left:-8px">${ic('chevron-left', 28, t.accent, 2.2)}<span class="i-body" style="color:${t.accent}">Chat</span></div>
  <div class="col" style="align-items:center;gap:4px;padding-top:4px">${avatar('RVN', 88)}<div class="i-title2" style="margin-top:8px">RVN</div><div class="row" style="gap:6px"><div style="width:8px;height:8px;border-radius:4px;background:${t.wait}"></div><div class="i-sub" style="color:${t.text2}">2 questions · 3 sub-agents</div></div></div>
  <div class="row" style="gap:8px;margin-top:18px">${[['phone', 'Call'], ['external', 'Open in T3'], ['memory', 'Memory']].map(([i, l]) => `<div class="col fill" style="height:62px;gap:5px;align-items:center;justify-content:center;border-radius:14px;background:${t.surface}">${ic(i, 22, t.accent, 2)}<span class="i-cap" style="color:${t.accent};font-weight:500">${l}</span></div>`).join('')}</div>
  <div class="i-foot" style="color:${t.text2};padding:22px 14px 7px;text-transform:uppercase;letter-spacing:0.02em">Sub-agents · 3 active</div>
  <div class="col" style="border-radius:14px;background:${t.surface};overflow:hidden">${[
    { st: 'wait', title: 'Миграция отчётов на новый API', act: 'Ждёт твоего ответа: выкатывать ли сегодня', meta: 'needs you · 3 min' },
    { st: 'work', title: 'Письмо клиенту по счёту', act: 'Правит тон черновика после твоих замечаний', meta: 'working · 26 min' },
    { st: 'queue', title: 'Сверка выгрузки с бухгалтерией', act: 'Начнёт после миграции', meta: 'queued' }].map((s, i) => iSub(t, s, false)).join('')}
    <div class="row" style="height:46px;padding:0 14px 0 56px"><div class="i-sub fill">Completed</div><span class="i-sub" style="color:${t.text3};margin-right:6px">4</span>${ic('chevron-right', 16, t.text3, 2)}</div></div>
  <div class="i-foot" style="color:${t.text2};padding:22px 14px 7px;text-transform:uppercase;letter-spacing:0.02em">Memory</div>
  <div class="col" style="border-radius:14px;background:${t.surface};padding:12px 14px;gap:2px"><div class="i-sub-s">12 decisions · 31 tasks closed</div><div class="i-foot" style="color:${t.text3}">Updated today at 10:02</div></div>
  </div>`);

const callBg = ag => { const a = '#5B5BD6', b = '#7B7BEF'; return `radial-gradient(130% 60% at 50% 0%, ${rgba(a, 0.55)} 0%, rgba(11,11,14,0) 100%), radial-gradient(80% 40% at 50% 100%, ${rgba(b, 0.18)} 0%, rgba(11,11,14,0) 100%), #0B0B0E`; };
const incoming = name => phone(D, name, `<div class="col" style="position:absolute;inset:0;align-items:center">
  <div class="i-sub" style="color:${W(0.6)};margin-top:112px">Crew Audio</div>
  <div style="font-size:38px;line-height:44px;font-weight:600;letter-spacing:-0.02em;color:#FFFFFF;margin-top:6px">HeartBit</div>
  <div class="i-callout" style="color:${W(0.72)};margin-top:8px;text-align:center;padding:0 40px">Нужен профиль подписи iOS из твоего аккаунта Apple</div>
  <div style="margin-top:44px">${rings('HeartBit', 'listen', { box: 220, size: 112 }).replace(/61,214,140/g, '255,255,255')}</div>
  <div class="fill"></div>
  <div class="row" style="width:393px;justify-content:space-between;padding:0 58px 30px">${ctl('alarm', 'Remind Me', { size: 50, icon: 22, labelCls: 'i-foot' })}${ctl('message', 'Message', { size: 50, icon: 22, labelCls: 'i-foot' })}</div>
  <div class="row" style="width:393px;justify-content:space-between;padding:0 46px 84px">${ctl('hangup', 'Decline', { look: 'red', size: 76, icon: 34, labelCls: 'i-sub' })}${ctl('phone-fill', 'Accept', { look: 'green', size: 76, icon: 30, labelCls: 'i-sub' })}</div>
  </div>`, { bg: callBg('HeartBit'), sb: '#FFFFFF', home: '#FFFFFF' });

const inCall = (name, o) => phone(D, name, `<div class="col" style="position:absolute;inset:0;align-items:center">
  <div class="row" style="width:393px;padding:64px 16px 0;justify-content:space-between">${ic('minimize', 22, W(0.8), 2)}<div style="width:22px"></div></div>
  <div style="font-size:34px;line-height:41px;font-weight:600;letter-spacing:-0.015em;color:#FFFFFF;margin-top:6px">RVN</div>
  <div class="i-callout" style="color:${W(0.6)};margin-top:2px">${o.time}</div>
  <div style="margin-top:22px">${rings('RVN', o.phase, o.small ? { box: 160, size: 96 } : { box: 216, size: 104 })}</div>
  <div style="margin-top:14px">${phasePill(o.phase)}</div>
  <div class="col fill" style="min-height:0;justify-content:flex-end;padding:0 24px 28px;gap:14px;align-items:center">${o.body}</div>
  <div class="row" style="gap:28px;padding-bottom:22px">${o.row}</div>
  <div style="padding-bottom:58px">${ctl('hangup', '', { look: 'red', size: 72, icon: 32 })}</div>
  </div>`, { bg: callBg('RVN'), sb: '#FFFFFF', home: '#FFFFFF' });
const row3 = (muted, spk) => [ctl('speaker', 'Speaker', { look: spk ? 'white' : 'glass', size: 72, icon: 28, labelCls: 'i-foot' }), muted ? ctl('mic-off', 'Mute', { look: 'white', size: 72, icon: 28, labelCls: 'i-foot' }) : ctl('mic', 'Mute', { size: 72, icon: 28, labelCls: 'i-foot' }), ctl('message', 'Chat', { size: 72, icon: 26, labelCls: 'i-foot' })].join('');

const wall = 'linear-gradient(165deg, #1E2457 0%, #3E3A8C 38%, #8E5FB0 72%, #E3A1B8 100%)';
const appBadge = `<div style="position:absolute;right:-3px;bottom:-3px;width:18px;height:18px;border-radius:5px;background:#C9CBD1;border:1.5px solid rgba(250,250,252,0.9)"></div>`;
const notif = (o = {}) => `<div class="col" style="width:${o.w || 361}px;padding:13px 14px 14px;border-radius:22px;background:rgba(246,246,250,0.82);gap:2px">
  <div class="row" style="gap:12px;align-items:flex-start"><div style="position:relative;flex:none;margin-top:2px">${avatar(o.ag || 'RVN', 38)}${appBadge}</div>
  <div class="col fill" style="gap:1px"><div class="row"><div class="i-sub-s fill" style="color:#111113">${o.title}</div><span class="i-foot" style="color:rgba(17,17,19,0.5)">${o.when || 'now'}</span></div><div class="i-sub" style="color:#111113">${o.body}</div></div></div></div>`;
const lockScreen = name => phone(D, name, `<div class="col" style="position:absolute;inset:0;align-items:center">
  <svg width="14" height="18" viewBox="0 0 14 18" style="margin-top:58px"><rect x="1" y="7.5" width="12" height="9.5" rx="2.5" fill="#FFFFFF"/><path d="M3.8 7.5V5a3.2 3.2 0 0 1 6.4 0v2.5" stroke="#FFFFFF" stroke-width="1.8" fill="none"/></svg>
  <div style="font-size:20px;line-height:25px;font-weight:600;color:${W(0.85)};margin-top:12px">Tuesday, December 1</div>
  <div style="font-size:96px;line-height:100px;font-weight:600;letter-spacing:-0.03em;color:${W(0.92)}">9:41</div>
  <div class="fill"></div>
  <div class="col" style="align-items:center;gap:0;padding-bottom:150px">
    ${notif({ title: 'RVN · Question', body: 'Выкатывать новую выгрузку сегодня вечером?<br><span style="font-weight:600">Recommended:</span> выкатить в 19:00, старую оставить запасной' })}
    <div style="width:341px;height:10px;border-radius:0 0 16px 16px;background:rgba(246,246,250,0.55)"></div>
    <div style="width:321px;height:8px;border-radius:0 0 14px 14px;background:rgba(246,246,250,0.35)"></div>
    <div class="i-foot" style="color:${W(0.7)};margin-top:10px">2 more notifications</div>
  </div>
  <div class="row" style="position:absolute;left:0;bottom:48px;width:393px;justify-content:space-between;padding:0 46px">${['flashlight', 'camera'].map(i => `<div style="width:50px;height:50px;border-radius:25px;background:rgba(20,20,30,0.35);display:flex;align-items:center;justify-content:center">${ic(i, 22, '#FFFFFF', 1.8)}</div>`).join('')}</div>
  </div>`, { bg: wall, sb: '#FFFFFF', home: '#FFFFFF', noTime: true });
const expanded = name => phone(D, name, `<div style="position:absolute;inset:0;background:rgba(20,18,40,0.55)"></div><div class="col" style="position:absolute;left:16px;top:150px;width:361px;gap:10px">
  <div class="col" style="padding:16px;border-radius:24px;background:rgba(246,246,250,0.94);gap:12px">
    <div class="row" style="gap:10px"><div style="position:relative">${avatar('RVN', 32)}${appBadge}</div><div class="col fill"><div class="i-sub-s" style="color:#111113">RVN</div><div class="i-foot" style="color:rgba(17,17,19,0.55)">Миграция отчётов на новый API</div></div><span class="i-foot" style="color:rgba(17,17,19,0.5)">now</span></div>
    <div class="i-headline" style="color:#111113">Выкатывать новую выгрузку сегодня вечером?</div>
    <div class="i-sub" style="color:rgba(17,17,19,0.7)">Тесты зелёные, ноябрь сошёлся до копейки. Две строки с НДС отличаются — новая версия считает правильно.</div>
    <div class="col" style="gap:2px;padding:10px 12px;border-radius:12px;background:#ECECFC"><div class="d-label" style="color:#4747C2">Recommended</div><div class="i-sub" style="color:#111113">Выкатить в 19:00, старую оставить запасной</div></div>
  </div>
  <div class="col" style="border-radius:14px;background:rgba(246,246,250,0.94);overflow:hidden">${[['Yes', 'check', '#4747C2', true], ['Подождать сверки', 'clock', '#111113'], ['Reply by Voice', 'mic', '#111113'], ['Open in Crew', 'chevron-right', '#111113']].map(([l, i, c, b], k) => `<div class="row" style="height:48px;padding:0 16px;${k ? 'border-top:0.5px solid rgba(17,17,19,0.14);' : ''}"><span class="i-body fill" style="color:${c};${b ? 'font-weight:600;' : ''}">${l}</span>${ic(i, 20, c, 2)}</div>`).join('')}</div>
  </div>`, { bg: wall, sb: '#FFFFFF', home: '#FFFFFF' });

const noMic = `<div class="col" style="width:345px;align-items:center;text-align:center;gap:6px;padding:18px 20px;border-radius:22px;background:${W(0.08)};border:1px solid ${W(0.1)}"><div class="i-headline" style="color:#FFFFFF">No microphone access</div><div class="i-sub" style="color:${W(0.6)}">Turn it on in Settings → Crew → Microphone</div><div style="margin-top:10px;height:40px;padding:0 18px;border-radius:20px;background:#FFFFFF;display:flex;align-items:center"><span class="i-sub-s" style="color:#18181B">Open Settings</span></div></div>`;

const screens = [
  listScreen(L, 'iPhone / Agents — light'),
  listScreen(D, 'iPhone / Agents — dark'),
  chatScreen(L, 'iPhone / Chat with a question — light'),
  chatScreen(D, 'iPhone / Chat with a question — dark'),
  sheetScreen(L, 'iPhone / Question sheet'),
  profileScreen(L, 'iPhone / Agent and sub-agents'),
  incoming('iPhone / Incoming call'),
  inCall('iPhone / Call — speaking', { phase: 'speak', time: '3:42', row: row3(false), body: trLines([{ who: 'You', text: 'Можно сегодня выкатывать?', s: 'old' }, { who: 'RVN', text: 'Ноябрь сошёлся до копейки. Я бы выкатил в 19:00', s: 'live' }], { w: 345 }) }),
  inCall('iPhone / Call — listening', { phase: 'listen', time: '0:12', row: row3(false), body: trLines([{ who: 'RVN', text: 'Да, слушаю.', s: 'old' }, { who: 'You', text: 'Как там выгрузка, можно сегодня выка', s: 'live' }], { w: 345 }) }),
  inCall('iPhone / Call — no microphone', { small: true, phase: 'nomic', time: '0:03', row: row3(true), body: noMic }),
  lockScreen('iPhone / Question notification'),
  expanded('iPhone / Notification — answer without opening'),
];
fs.writeFileSync(path.join(here, 'iphone.html'), page('Crew — iPhone', screens));
console.log('iphone.html', screens.length);
