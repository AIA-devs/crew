import fs from 'fs';
import path from 'path';
import { L, D, ic, avatar, AG, sidebar, AGENTS, panel, RVN_SUBS, notice, bubble, voice, callRow, qcard, composer, chatHeader, chatCol, desktop, page, rvnMessages } from './lib.mjs';
const here = path.dirname(new URL(import.meta.url).pathname);

const rvnStatus = t => `<span class="d-callout-s" style="color:${t.wait}">ждёт тебя</span><span class="d-callout" style="color:${t.text2}">· 2 вопроса · 3 саб-агента</span>`;
const mainRVN = (t, name) => desktop(t, name, sidebar(t, AGENTS({ RVN: { sel: true } })) + chatCol(t, chatHeader(t, 'RVN', 'RVN', rvnStatus(t)), rvnMessages(t), composer(t, 'empty')) + panel(t, RVN_SUBS));

const hbMessages = t => [
  notice(t, 'Сегодня', false),
  bubble(t, 'me', 'Как дела с онбордингом?'),
  bubble(t, 'agent', `<div>Экран выбора целей почти готов. Осталось:</div><div style="padding:4px 0 4px 4px">• пустое состояние<br>• ошибка сети</div><div><b style="font-weight:600">Пуш-уведомления упали</b> на сборке — нужен профиль подписи из твоего аккаунта Apple.</div>`, { max: 460 }),
  callRow(t, 'missed', 'Пропущенный звонок', 'HeartBit · профиль подписи iOS', { side: 'left' }),
  voice(t, 'agent', '0:22', '«Профиль нужен до вечера, иначе TestFlight уедет на завтра»'),
  qcard(t, { kind: 'answered', task: 'Экран онбординга', time: '11:04', q: 'Показывать «Пропустить» на шаге целей?', answer: 'Ты ответил: Да — внизу, мелким текстом' }),
  `<div style="align-self:center;display:flex;align-items:center;gap:8px;padding:4px 6px 4px 10px;border-radius:10px;background:${t.waitSoft}">${ic('alert', 12, t.wait, 2)}<span class="d-caption" style="color:${t.wait}">Саб-агент «Пуш-уведомления» ждёт входа в Apple</span><div style="padding:2px 8px;border-radius:7px;background:${t.surface}"><span class="d-caption" style="color:${t.text};font-weight:600">Открыть в T3</span></div></div>`,
].join('');
const hbSubs = [
  { st: 'work', title: 'Экран онбординга', act: 'Собирает пустое состояние экрана целей', meta: 'работает · 1 мин' },
  { st: 'error', title: 'Пуш-уведомления iOS', act: 'Сборка упала: нет профиля подписи', meta: 'остановлен · 42 мин' },
];
const hbStatus = t => `<span class="d-callout-s" style="color:${t.work}">работает</span><span class="d-callout" style="color:${t.text2}">· 2 саб-агента</span>`;
const mainHB = (t, name) => desktop(t, name, sidebar(t, AGENTS({ HeartBit: { sel: true, preview: 'Профиль нужен до вечера', time: '11:12' } })) + chatCol(t, chatHeader(t, 'HeartBit', 'HeartBit', hbStatus(t)), hbMessages(t), composer(t, 'rec')) + panel(t, hbSubs, { count: '2 в работе', done: 'Завершённые · 7', mem: '8 решений · 19 закрытых задач' }));

const screens = [
  mainRVN(D, 'Desktop / RVN ждёт ответа — тёмная'),
  mainHB(L, 'Desktop / HeartBit, запись голосового — светлая'),
  mainHB(D, 'Desktop / HeartBit, запись голосового — тёмная'),
  mainRVN(L, 'Desktop / RVN ждёт ответа — светлая (HTML-эталон)'),
];
fs.writeFileSync(path.join(here, 'desktop.html'), page('Crew — Desktop', screens));
console.log('desktop.html', screens.length);
