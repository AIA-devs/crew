import fs from 'fs';
import path from 'path';
import { L, D, ic, avatar, sidebar, rail, hdrStatus, AGENTS, panel, RVN_SUBS, notice, bubble, voice, callRow, qcard, composer, chatHeader, chatCol, desktop, page, rvnMessages } from './lib.mjs';
const here = path.dirname(new URL(import.meta.url).pathname);

const rvnStatus = t => hdrStatus(t, 'wait', '2 questions · 3 sub-agents');
const mainRVN = (t, name, o = {}) => desktop(t, name, (o.rail ? rail : sidebar)(t, AGENTS({ RVN: { sel: true } })) + chatCol(t, chatHeader(t, 'RVN', 'RVN', rvnStatus(t), { panelOff: o.noPanel }), rvnMessages(t), composer(t, 'empty')) + (o.noPanel ? '' : panel(t, RVN_SUBS)));

const hbMessages = t => [
  notice(t, 'Today', false),
  bubble(t, 'me', 'Как дела с онбордингом?'),
  bubble(t, 'agent', `<div>Экран выбора целей почти готов. Осталось:</div><div style="padding:4px 0 4px 4px">• пустое состояние<br>• ошибка сети</div><div><b style="font-weight:600">Пуш-уведомления упали</b> на сборке — нужен профиль подписи из твоего аккаунта Apple.</div>`, { max: 460 }),
  callRow(t, 'missed', 'Missed call', '11:10 · профиль подписи iOS', { side: 'left' }),
  voice(t, 'agent', '0:22', '«Профиль нужен до вечера, иначе TestFlight уедет на завтра»'),
  qcard(t, { kind: 'answered', task: 'Экран онбординга', time: '11:04', q: 'Показывать «Пропустить» на шаге целей?', answer: 'Yes', note: 'Кнопка внизу, мелким текстом' }),
  `<div style="align-self:center;display:flex;align-items:center;gap:8px;padding:4px 6px 4px 10px;border-radius:10px;background:${t.waitSoft}">${ic('alert', 12, t.wait, 2)}<span class="d-caption" style="color:${t.wait}">Sub-agent “Пуш-уведомления iOS” is waiting in T3</span><div style="padding:2px 8px;border-radius:7px;background:${t.surface}"><span class="d-caption" style="color:${t.text};font-weight:600">Open in T3</span></div></div>`,
].join('');
const hbSubs = [
  { st: 'work', title: 'Экран онбординга', act: 'Собирает пустое состояние экрана целей', meta: 'working · 1 min' },
  { st: 'error', title: 'Пуш-уведомления iOS', act: 'Сборка упала: нет профиля подписи', meta: 'stopped · 42 min' },
];
const hbStatus = t => hdrStatus(t, 'work', '2 sub-agents');
const mainHB = (t, name) => desktop(t, name, sidebar(t, AGENTS({ HeartBit: { sel: true, preview: 'Профиль нужен до вечера', time: '11:12' } })) + chatCol(t, chatHeader(t, 'HeartBit', 'HeartBit', hbStatus(t)), hbMessages(t), composer(t, 'rec')) + panel(t, hbSubs, { count: '2 active', done: 'Completed · 7', mem: '8 decisions · 19 tasks closed' }));

const screens = [
  mainRVN(L, 'Desktop / RVN needs you — light'),
  mainRVN(D, 'Desktop / RVN needs you — dark'),
  mainHB(L, 'Desktop / HeartBit, recording a voice message — light'),
  mainHB(D, 'Desktop / HeartBit, recording a voice message — dark'),
  mainRVN(L, 'Desktop / Left panel collapsed to a rail — light', { rail: true }),
  mainRVN(L, 'Desktop / Right panel hidden — light', { noPanel: true }),
  mainRVN(D, 'Desktop / Rail and right panel hidden — dark', { rail: true, noPanel: true }),
];
fs.writeFileSync(path.join(here, 'desktop.html'), page('Crew — Desktop', screens));
console.log('desktop.html', screens.length);
