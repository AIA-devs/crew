import fs from 'fs';
import path from 'path';
import { AG, ic, ticks, statusBar, island, home, avatar, waveBars, keyboard, fontCss, artCss } from './lib.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);

const shot = () => `<div class="shot"><div class="sh"><i></i>Выгрузка_ноябрь.xlsx — Сверка НДС</div><table>
<tr><th>Счёт</th><th>Сумма</th><th>НДС, старая</th><th>НДС, новая</th></tr>
<tr><td>ВС-1182</td><td>48 300,00</td><td>8 050,00</td><td>8 050,00</td></tr>
<tr><td>ВС-1183</td><td>12 990,00</td><td>2 165,00</td><td>2 165,00</td></tr>
<tr class="hl"><td>ВС-1184</td><td>7 333,33</td><td>1 222,22</td><td class="bad">1 222,23</td></tr>
<tr class="hl"><td>ВС-1185</td><td>3 166,67</td><td>527,78</td><td class="bad">527,77</td></tr>
<tr><td>ВС-1186</td><td>21 000,00</td><td>3 500,00</td><td>3 500,00</td></tr>
</table></div>`;

const navBar = ({ back = '3', sub, subCls, call = true }) => `
<div class="edge-top"></div>
<div class="gbtn glass${back ? ' wide' : ''}" style="left:16px;top:58px">${ic('back', 22, 2.6)}${back ? `<span class="cnt">${back}</span>` : ''}</div>
<div class="navtitle glass">${avatar('rvn', 36, subCls === 'work' ? 'work' : subCls === 'wait' ? 'wait' : 'quiet', 'var(--canvas)')}<div><div class="tn">RVN</div><div class="ts ${subCls}">${sub}</div></div></div>
${call ? `<div class="gbtn glass" style="right:16px;top:58px;color:var(--accent)">${ic('phone', 20)}</div>` : ''}`;

const composer = () => `<div class="edge-bot"></div>
<div class="composer"><div class="gplus glass">${ic('plus', 22, 2.1)}</div><div class="field glass"><span class="grow">Message</span><span class="mic">${ic('mic', 21, 1.9)}</span></div></div>`;

const chatBody = () => `<div class="chat">
  <div class="row"><div class="bub ag">Новая версия считает правильно по математике, но мне нужно понять, как это видит бухгалтерия.<span class="sp"></span><span class="meta">9:02</span></div></div>
  <div class="row"><div class="bub ag tail">Тесты зелёные, ноябрь сошёлся до копейки, кроме двух строк с НДС. Пришли, что видит бухгалтерия?<span class="sp"></span><span class="meta">9:02</span></div></div>
  <div class="row me gap"><div class="bub me photo">${shot()}<div class="cap">Вот эти две строки, у них сумма другая<span class="sp w2"></span><span class="meta">9:05 ${ticks('read')}</span></div></div></div>
  <div class="notice"><b>Sub-agent started</b> · Сверка выгрузки с бухгалтерией</div>
  <div class="row me gap"><div class="bub me voice tail"><div class="vrow"><div class="vplay">${ic('play', 16)}</div><div class="wave">${waveBars(30, 7)}</div><div class="vdur">0:14</div></div><div class="vtx">«И проверь, чтобы НДС считался как раньше»<span class="sp w2"></span></div><span class="meta">9:07 ${ticks('read')}</span></div></div>
  <div class="divider">Unread messages</div>
  <div class="row"><div class="bub ag">Сверил. Разница в округлении: новая версия считает НДС с каждой строки, старая — с итога счёта.<span class="sp"></span><span class="meta">9:21</span></div></div>
  <div class="row"><div class="bub ag tail">Бухгалтерия права, так что оставляю старую формулу и перезапускаю выгрузку.<span class="sp"></span><span class="meta">9:21</span></div></div>
  <div class="row me gap"><div class="bub me tail"><span class="quote"><b>RVN</b><span>Бухгалтерия права, так что оставляю старую формулу…</span></span>Да. И напиши в канал релизов до выкатки<span class="sp w2"></span><span class="meta">9:24 ${ticks('delivered')}</span></div></div>
  <div class="typingrow"><div class="bub ag typing tail"><i></i><i></i><i></i></div><span class="lbl">Running a command</span></div>
</div>`;

const S = {};

S.chats = t => `${statusBar()}${island()}
<div class="gbtn glass" style="left:16px;top:58px">${ic('filter', 22, 2)}</div>
<div class="ggroup glass" style="right:16px;top:58px"><span>${ic('moon', 21, 1.9)}</span><span>${ic('gear', 22, 1.8)}</span></div>
<div class="logo ${t === 'dark' ? 'logo-d' : 'logo-l'}"></div>
<div class="lsub">2 questions wait for you · 2 agents at work</div>
<div class="pins" style="top:210px">
  <div class="pin">${avatar('rvn', 80, 'wait')}<span class="badge wait">2</span><div class="pname">RVN</div><div class="pstat" style="color:var(--wait)">2 questions</div></div>
  <div class="pin"><div class="pbub typing"><i></i><i></i><i></i></div>${avatar('heartbit', 80, 'work')}<div class="pname">HeartBit</div><div class="pstat" style="color:var(--work)">Thinking</div></div>
  <div class="pin">${avatar('claude-workers', 80, 'quiet')}<span class="badge">1</span><div class="pname">Claude Workers</div><div class="pstat">9:30</div></div>
</div>
<div class="lrow" style="top:340px"><div class="slide">${avatar('recapp', 56, 'work')}<div class="lbody"><div class="l1"><span class="lname">RECAPP</span><span class="ltime">9:38</span></div><div class="l2"><span class="lprev act"><span class="typing"><i></i><i></i><i></i></span>Searching the web</span></div><div class="l2"><span class="lprev" style="-webkit-line-clamp:1">Собираю примеры озвучки для лендинга</span></div></div></div></div>
<div class="lrow" style="top:424px"><div class="slide">${avatar('chats', 56, 'quiet')}<div class="lbody"><div class="l1"><span class="lname">Chats</span><span class="ltime">9:12</span></div><div class="l2"><span class="lprev">Подумал над оффером. Давай разложим по трём осям: деньги, рост и что ты реально хочешь делать.</span><span class="badge">3</span></div></div></div></div>
<div class="lrow last" style="top:508px"><div class="acts"><div class="act" style="background:var(--accent)">${ic('bellSlash', 22, 1.9)}Mute</div><div class="act" style="background:var(--wait)">${ic('pin', 22, 1.9)}Pin</div></div><div class="slide" style="transform:translateX(-152px)">${avatar('yourproblemsuka', 56, 'quiet')}<div class="lbody"><div class="l1"><span class="lname">Yourproblemsuka</span><span class="ltime">Yesterday</span></div><div class="l2"><span class="lprev">Бот снова отвечает в группе канала, проверил на трёх чатах.</span></div></div></div></div>
<div class="edge-bot"></div>
<div class="search glass">${ic('search', 20, 2)}<span class="grow">Search</span>${ic('mic', 20, 1.9)}</div>
${home()}`;

S.chat = t => `${chatBody()}${statusBar()}${island()}
${navBar({ sub: 'Running a command…', subCls: 'work' })}
${composer()}
${home()}`;

const cardBody = () => `<div class="chat">
  <div class="row"><div class="bub ag tail">Начал аудит прав доступа по трём базам: прод, стейдж и аналитика.<span class="sp"></span><span class="meta">9:10</span></div></div>
  <div class="qcard answered"><div class="qh"><span class="tag">Question</span><span class="qtask">Миграция отчётов на новый API</span><span class="qtime">9:11</span></div><div class="qq">Выкатывать новую выгрузку сегодня вечером?</div><div class="qdone">${ic('checkFill', 18, 2)}<span>You answered <b>Yes</b>: выкатить в 19:00</span><span class="meta">9:12 ${ticks('read')}</span></div></div>
  <div class="row gap"><div class="bub ag tail">Нашёл одну срочную вещь, нужен твой ответ.<span class="sp"></span><span class="meta">9:31</span></div></div>
  <div class="qcard urgent">
    <div class="qh"><span class="tag urgent">Urgent</span><span class="qtask">Аудит прав доступа</span><span class="qtime">9:31</span></div>
    <div class="qq">Отозвать доступ прямо сейчас?</div>
    <div class="qc">У бывшего подрядчика остался доступ на чтение к продовой базе. Последний вход — 40 дней назад.</div>
    <div class="rec"><div class="rl">Recommended</div><div class="rt">Отозвать сейчас</div><div class="yes">Yes</div></div>
    <div class="qalt"><div class="grow">Other answer…</div><div>${ic('mic', 17, 2)}Voice</div></div>
    <div class="noans">${ic('clock', 15, 1.8)}<span><b>If no answer by 10:31:</b> отзову сам и напишу, что сделал</span></div>
  </div>
</div>`;

S.card = t => `${cardBody()}${statusBar()}${island()}
${navBar({ back: '', sub: 'Needs you · 2 questions', subCls: 'wait' })}
${composer()}
${home()}`;

S.sheet = t => `${cardBody()}${statusBar()}${island()}
${navBar({ back: '', sub: 'Needs you · 2 questions', subCls: 'wait' })}
${composer()}
<div class="dim"></div>
<div class="sheet">
  <div class="grabber"></div>
  <div class="shead">${avatar('rvn', 38)}<div class="who"><b>RVN</b><span>Аудит прав доступа · 9:31</span></div><div class="sclose">${ic('xmark', 15, 2.6)}</div></div>
  <div class="sq">Отозвать доступ прямо сейчас?</div>
  <div class="sc">У бывшего подрядчика остался доступ на чтение к продовой базе. Последний вход — 40 дней назад.</div>
  <div class="srec">Recommended</div>
  <div class="sbtn">Yes · отозвать сейчас</div>
  <div class="sgroup"><div class="srow">Отозвать завтра утром${ic('arrowUp', 18, 2.2)}</div><div class="srow">Сначала спросить подрядчика${ic('arrowUp', 18, 2.2)}</div></div>
  <div class="swords"><div class="sfield">Answer in your words</div><div class="smic">${ic('micFill', 22, 2)}</div></div>
  <div class="snote">${ic('clock', 15, 1.8)}<span><b>If no answer by 10:31:</b> отзову сам и напишу, что сделал</span></div>
</div>
${home()}`;

S.menu = t => `${chatBody()}${statusBar()}${island()}
${navBar({ sub: 'Running a command…', subCls: 'work' })}
${composer()}
<div class="blurall"></div>
<div class="lift" style="left:16px;top:300px;width:300px"><div class="bub ag">Бухгалтерия права, так что оставляю старую формулу и перезапускаю выгрузку.<span class="sp"></span><span class="meta">9:21</span></div></div>
<div class="menu" style="left:16px;top:388px">
  <div class="mi">${ic('reply', 21, 1.9)}Reply</div>
  <div class="mi">${ic('copy', 21, 1.8)}Copy</div>
  <div class="mi">${ic('select', 21, 1.8)}Select Text</div>
  <div class="mline"></div>
  <div class="mi">${ic('share', 21, 1.8)}Share…</div>
</div>
${home()}`;

const sub = (state, title, act, trail, trailCls = '') => `<div class="gr" style="--inset:58px;align-items:flex-start"><div class="state ${state}" style="margin-top:2px"><i></i></div><div class="gt"><b>${title}</b><span>${act}</span><span class="st ${trailCls}">${trail}</span></div><span class="chev" style="align-self:center">${ic('chevR', 16, 2.2)}</span></div>`;

S.profile = t => `${statusBar()}${island()}
<div class="gbtn glass" style="left:16px;top:58px">${ic('back', 22, 2.6)}</div>
<div class="gbtn glass txt" style="right:16px;top:58px">Edit</div>
<div class="big" style="top:62px"><div style="width:96px;margin:0 auto">${avatar('rvn', 96, 'wait')}</div></div>
<div class="big" style="top:168px;font-size:28px;line-height:34px;font-weight:700;letter-spacing:-.02em">RVN</div>
<div class="big" style="top:204px;font-size:15px;line-height:20px;color:var(--text2)"><span style="color:var(--wait)">●</span> Needs you · 2 questions · 3 sub-agents</div>
<div class="tiles" style="top:240px">
  <div class="tile">${ic('phone', 21)}Call</div>
  <div class="tile on">${ic('pin', 21, 1.9)}Pinned</div>
  <div class="tile">${ic('bellSlash', 21, 1.9)}Mute</div>
  <div class="tile">${ic('external', 21, 1.9)}Open T3</div>
</div>
<div class="flow" style="top:330px"><div class="grp"><div class="gh"><b>To discuss</b> · 1</div><div class="gbox">
  <div class="gr"><div class="gt"><b>Новая выгрузка готова к выкатке</b><span>Ждёт твоего ок на 19:00 · 2 h</span></div></div>
</div></div>
<div class="grp"><div class="gh"><b>Sub-agents</b> · 3 active</div><div class="gbox">
  ${sub('wait', 'Миграция отчётов на новый API', 'Прогоняю тесты после переноса эндпоинтов', 'needs you · 4 min', 'wait')}
  ${sub('work', 'Сверка выгрузки с бухгалтерией', 'Сравниваю 1 240 строк за ноябрь', 'working · 1 min', 'work')}
  ${sub('quiet', 'Письмо клиенту по счёту', 'Черновик готов, жду решения', 'idle · 27 min')}
  <div class="gr" style="--inset:58px"><div class="state quiet" style="background:transparent;color:var(--text3)">${ic('checkFill', 22, 2)}</div><div class="gt"><b style="font-weight:400;color:var(--text2)">Completed · 4</b></div><span class="chev">${ic('chevR', 16, 2.2)}</span></div>
</div></div>
<div class="grp"><div class="gh"><b>Voice and model</b></div><div class="gbox">
  <div class="gr"><span class="lab">Voice</span><span class="gv" style="margin-left:auto">River</span><span class="chev">${ic('chevR', 16, 2.2)}</span></div>
  <div class="gr"><span class="lab">Model</span><span class="gv" style="margin-left:auto">Opus 5.5</span></div>
</div></div></div>
<div class="edge-bot" style="height:70px"></div>
${home()}`;

const callPhase = {
  listening: {
    pill: `<span style="color:var(--work);display:flex">${ic('micFill', 18, 2)}</span>Listening<span class="lvl" style="color:var(--work)">${[6, 12, 17, 10, 14, 7].map(h => `<i style="height:${h}px"></i>`).join('')}</span>`,
    who: 'You', say: 'Отзывай сейчас, только запиши это в аудит<span style="opacity:.45">…</span>',
  },
  thinking: {
    pill: `<span class="typing" style="display:flex;gap:4px"><i style="background:var(--accent)"></i><i style="background:var(--accent)"></i><i style="background:var(--accent)"></i></span>Thinking · Checking notes`,
    who: 'You', say: 'Отзывай сейчас, только запиши это в аудит.',
  },
  speaking: {
    pill: `<span class="lvl" style="color:var(--accent)">${[8, 14, 18, 11, 16, 9, 13, 6].map(h => `<i style="height:${h}px"></i>`).join('')}</span>Speaking`,
    who: 'RVN', say: 'Отозвал. Подрядчик больше не видит продовую базу, записал это в аудит.',
  },
};

const call = phase => t => {
  const dark = t === 'dark';
  const bg = dark
    ? 'radial-gradient(85% 50% at 50% 40%,rgba(59,130,246,.38) 0%,rgba(59,130,246,0) 70%),linear-gradient(180deg,#151b36 0%,#0c0c16 100%)'
    : 'radial-gradient(85% 50% at 50% 40%,rgba(59,130,246,.28) 0%,rgba(59,130,246,0) 70%),linear-gradient(180deg,#dfe7fb 0%,#f2f2ef 75%)';
  const fg = dark ? '#fff' : 'var(--text)';
  const p = callPhase[phase];
  const rings = phase === 'speaking'
    ? `<div class="halo" style="top:194px;width:320px;height:320px;box-shadow:0 0 0 1.5px rgba(59,130,246,${dark ? '.3' : '.22'})"></div><div class="halo" style="top:176px;width:356px;height:356px;box-shadow:0 0 0 1.5px rgba(59,130,246,${dark ? '.15' : '.12'})"></div>`
    : phase === 'listening'
      ? `<div class="halo" style="top:198px;width:312px;height:312px;box-shadow:0 0 0 3px color-mix(in srgb,var(--work) 55%,transparent)"></div>`
      : `<svg style="position:absolute;left:45px;top:198px" width="312" height="312" viewBox="0 0 312 312"><circle cx="156" cy="156" r="154" fill="none" stroke="var(--accent)" stroke-opacity=".18" stroke-width="3"/><path d="M156 2 A154 154 0 0 1 300 104" fill="none" stroke="var(--accent)" stroke-width="3" stroke-linecap="round"/></svg>`;
  return `<div class="callbg" style="background:${bg}"></div>
<div style="color:${fg}">
${statusBar()}${island()}
<div class="gbtn glass" style="left:16px;top:58px;color:${fg}">${ic('chevD', 22, 2.4)}</div>
<div class="callname">RVN</div>
<div class="calltime" style="opacity:.6">1:42</div>
${rings}
<div class="halo" style="top:214px;width:280px;height:280px;background:rgba(59,130,246,${dark ? '.16' : '.14'})"></div>
<div class="figure fig-rvn-${phase}" style="top:222px;width:264px;height:264px"></div>
<div class="phase glass" style="top:536px;color:${fg}">${p.pill}</div>
<div class="cap2" style="top:598px"><div class="who">${p.who}</div><div class="say">${p.say}</div></div>
<div class="cbtns" style="top:718px;gap:22px">
  <div class="cbtn"><div class="o glass" style="${dark ? 'background:#fff;color:#111' : 'background:#18181b;color:#fff'}">${ic('speaker', 28, 2)}</div>Speaker</div>
  <div class="cbtn"><div class="o glass" style="color:${fg}">${ic('micSlash', 28, 2)}</div>Mute</div>
  <div class="cbtn"><div class="o glass" style="color:${fg}">${ic('textBubble', 28, 1.9)}</div>Message</div>
  <div class="cbtn"><div class="o end"><span style="transform:rotate(135deg);display:flex">${ic('phone', 30)}</span></div>End</div>
</div>
</div>
${home()}`;
};

S.listening = call('listening');
S.thinking = call('thinking');
S.speaking = call('speaking');

const blurWall = (amt = 34, dimA = 0.3) => `<div class="wall"></div><div style="position:absolute;inset:0;-webkit-backdrop-filter:blur(${amt}px);backdrop-filter:blur(${amt}px);background:rgba(0,0,0,${dimA})"></div>`;

S.incoming = t => `${blurWall(40, 0.42)}
<div class="on-dark" style="position:absolute;inset:0;color:#fff">
${statusBar()}${island()}
<div class="big" style="top:112px;font-size:38px;line-height:44px;font-weight:500;letter-spacing:-.02em">RVN</div>
<div class="big" style="top:160px;font-size:17px;line-height:22px;opacity:.7">Crew Audio</div>
<div style="position:absolute;left:62px;top:610px;display:flex;flex-direction:column;align-items:center;gap:7px;font-size:13px;width:70px"><div class="lbtn" style="position:static;width:56px;height:56px;border-radius:28px">${ic('alarm', 24, 1.9)}</div>Remind Me</div>
<div style="position:absolute;right:62px;top:610px;display:flex;flex-direction:column;align-items:center;gap:7px;font-size:13px;width:70px"><div class="lbtn" style="position:static;width:56px;height:56px;border-radius:28px">${ic('bubbleFill', 24, 1.9)}</div>Message</div>
<div style="position:absolute;left:29px;right:29px;top:730px;height:78px;border-radius:39px;background:rgba(255,255,255,.16);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);box-shadow:inset 0 1px 0 rgba(255,255,255,.25)">
  <div style="position:absolute;left:6px;top:6px;width:66px;height:66px;border-radius:33px;background:#34c759;display:flex;align-items:center;justify-content:center;color:#fff">${ic('phone', 30)}</div>
  <div style="position:absolute;left:72px;right:0;top:0;bottom:0;display:flex;align-items:center;justify-content:center;font-size:21px;font-weight:400;color:rgba(255,255,255,.78);letter-spacing:-.01em">slide to answer</div>
</div>
</div>
${home()}`;

const nAv = id => `<div class="nav">${avatar(id, 40)}<div class="mini appicon"></div></div>`;

S.lock = t => `<div class="wall"></div>
<div class="on-dark" style="position:absolute;inset:0">
${statusBar()}${island()}
<div style="position:absolute;left:0;right:0;top:56px;display:flex;justify-content:center;color:rgba(255,255,255,.9)">${ic('lock', 15, 2)}</div>
<div class="ldate">Wednesday 2 December</div>
<div class="lclock">9:41</div>
<div class="nstack" style="bottom:116px">
  <div class="nt">${nAv('rvn')}<div class="nb"><div class="nh"><b>RVN</b><span>now</span></div><div class="ns">Question · Аудит прав доступа</div><div class="nx">Отозвать доступ прямо сейчас?</div></div></div>
  <div class="nt" style="margin-top:8px">${nAv('heartbit')}<div class="nb"><div class="nh"><b>HeartBit</b><span>4 min ago</span></div><div class="nx">Новый билд игры готов: починил прыжок на втором уровне и добавил вашу кошку в финальную сцену.</div></div></div>
  <div class="plate" style="width:92%"></div>
  <div class="nt" style="margin-top:8px">${nAv('claude-workers')}<div class="nb"><div class="nh"><b>Claude Workers</b><span>9:30</span></div><div class="nx">Missed call. Reason: показать направление дизайна для iPhone</div></div></div>
</div>
<div class="lbtn" style="left:46px">${ic('flash', 22)}</div>
<div class="lbtn" style="right:46px">${ic('cameraFill', 22)}</div>
</div>
${home()}`;

S.notifCard = t => `${blurWall(30, 0.28)}
<div class="on-dark" style="position:absolute;inset:0">
${statusBar()}${island()}
<div class="nstack" style="top:150px">
  <div class="nt" style="flex-direction:column;gap:0;padding:15px 16px 16px">
    <div style="display:flex;gap:11px;align-items:center">${nAv('rvn')}<div class="nb"><div class="nh"><b>RVN</b><span>now</span></div><div class="ns">Question · Аудит прав доступа</div></div></div>
    <div style="margin-top:12px;font-size:19px;line-height:24px;font-weight:650;letter-spacing:-.02em">Отозвать доступ прямо сейчас?</div>
    <div style="margin-top:5px;font-size:15px;line-height:20px;color:var(--ntext2)">У бывшего подрядчика остался доступ на чтение к продовой базе. Последний вход — 40 дней назад.</div>
    <div style="margin-top:12px;padding:10px 12px;border-radius:16px;background:color-mix(in srgb,var(--accent) 16%,transparent)"><div style="font-size:11px;line-height:14px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--accent-text)">Recommended</div><div style="margin-top:2px;font-size:15.5px;line-height:20px">Отозвать сейчас</div></div>
  </div>
</div>
<div class="nmenu" style="top:402px">
  <div class="mi pri">Yes · отозвать сейчас${ic('check', 20, 2.2)}</div>
  <div class="mi">Answer…${ic('textBubble', 20, 1.9)}</div>
  <div class="mi">Open in Crew${ic('chevR', 18, 2.2)}</div>
</div>
</div>
${home()}`;

S.notifReply = t => `${blurWall(30, 0.28)}
<div class="on-dark" style="position:absolute;inset:0">
${statusBar()}${island()}
<div class="nstack" style="top:120px">
  <div class="nt" style="flex-direction:column;gap:0;padding:15px 16px 16px">
    <div style="display:flex;gap:11px;align-items:center">${nAv('heartbit')}<div class="nb"><div class="nh"><b>HeartBit</b><span>4 min ago</span></div></div></div>
    <div style="margin-top:11px;font-size:16px;line-height:21px">Новый билд игры готов: починил прыжок на втором уровне и добавил вашу кошку в финальную сцену. Ссылка на сборку в чате, посмотришь вечером?</div>
  </div>
</div>
<div class="reply" style="bottom:306px"><div class="rf">Супер, вечером посмотрю<span class="cur"></span></div><div class="rs">${ic('arrowUp', 20, 2.6)}</div></div>
</div>
${keyboard(['й ц у к е н г ш щ з х', 'ф ы в а п р о л д ж э', 'я ч с м и т ь б ю'], { ret: 'Отпр.' })}
${home()}`;

const srow = (tile, color, label, right) => `<div class="gr" style="--inset:58px"><div class="stile" style="background:${color}">${tile}</div><span class="lab">${label}</span><span style="margin-left:auto;display:flex;align-items:center;gap:6px">${right}</span></div>`;
const chev = () => `<span class="chev">${ic('chevR', 16, 2.2)}</span>`;
const gv = v => `<span class="gv">${v}</span>`;

S.settings = t => `${statusBar()}${island(`${avatar('rvn', 24)}<span style="flex:1;margin-left:7px;color:#34c759;font-size:14px;font-weight:600;font-variant-numeric:tabular-nums">1:42</span><span class="lvl" style="color:#34c759">${[5, 11, 15, 8, 12].map(h => `<i style="height:${h}px"></i>`).join('')}</span>`, true)}
<div class="gbtn glass" style="left:16px;top:58px">${ic('back', 22, 2.6)}</div>
<div class="ltitle">Settings</div>
<div class="flow" style="top:164px"><div class="grp"><div class="gbox">
  ${srow(ic('moonFill', 17), 'var(--accent)', 'Sleep mode', '<span class="sw"></span>')}
</div><div class="gf">Alerts arrive silently and agents don’t call until you write again. An agent turns it on when you say good night.</div></div>
<div class="grp"><div class="gh"><b>Calls and voice</b></div><div class="gbox">
  <div class="gr" style="flex-direction:column;align-items:stretch;gap:8px;padding:12px 16px 14px"><div style="display:flex;align-items:center;gap:12px"><div class="stile" style="background:#30a46c">${ic('waveform', 17, 2.1)}</div><span class="lab">Speech rate</span><span class="gv" style="margin-left:auto">1.3×</span></div><div class="slider" style="padding-left:42px"><span style="font-size:13px">1×</span><div class="track"><b style="width:30%"></b><i style="left:calc(30% - 14px)"></i></div><span style="font-size:13px">2×</span></div></div>
  ${srow(ic('phone', 17), '#30a46c', 'Calls from agents', gv('Like phone calls') + chev())}
</div></div>
<div class="grp"><div class="gh"><b>Notifications</b></div><div class="gbox">
  ${srow(ic('bellFill', 17), '#e5484d', 'Notifications', gv('On') + chev())}
  ${srow(ic('textBubble', 17, 2), '#8b8bf0', 'Previews', gv('Always') + chev())}
  ${srow(ic('sparkle', 17, 2), '#d98200', 'Haptics', '<span class="sw on"></span>')}
</div></div>
<div class="grp"><div class="gh"><b>Appearance</b></div><div class="gbox">
  ${srow(ic('halfCircle', 17, 2), '#6c6c74', 'Theme', gv('System') + chev())}
  ${srow(ic('textSize', 17, 2), '#3b82f6', 'Text size', gv('Follows iPhone') + chev())}
</div></div></div>
<div class="edge-bot" style="height:70px"></div>
${home()}`;

export const SCREENS = [
  ['01-chats', 'chats', 'Chats: Flock logo as the large title, pinned agents, statuses and counters, a row swiped for Mute / Pin'],
  ['02-chat', 'chat', 'Chat: native bar, ticks, reply quote, voice message, notice, unread divider*, photo*'],
  ['03-question-card', 'card', 'Question card in the chat: Yes right there, everything else in a sheet'],
  ['04-answer-sheet', 'sheet', 'Answer sheet: the recommendation first, then options, words or voice'],
  ['05-context-menu', 'menu', 'Long press on a message: Reply, Copy, Select Text, Share'],
  ['06-agent-profile', 'profile', 'Agent page: inset grouped, to discuss, sub-agents with states, voice and model'],
  ['07-call-listening', 'listening', 'Call · listening'],
  ['08-call-thinking', 'thinking', 'Call · thinking, with what the agent is doing'],
  ['09-call-speaking', 'speaking', 'Call · speaking'],
  ['10-incoming-call-locked', 'incoming', 'Incoming call on a locked phone: the system CallKit screen (M2)'],
  ['11-lock-screen', 'lock', 'Lock screen: agent avatars on notifications, grouped per agent'],
  ['12-notification-card', 'notifCard', 'Card from the lock screen: Yes or Answer without opening Crew'],
  ['13-notification-reply', 'notifReply', 'Message from the lock screen: Reply with the keyboard'],
  ['14-settings', 'settings', 'Settings: inset grouped; a minimised call lives in the Dynamic Island'],
];

const head = extra => `<!doctype html><html><head><meta charset="utf-8"><title>Crew iOS v3</title><link rel="stylesheet" href="styles.css"><style>${fontCss}${artCss()}${extra || ''}</style></head>`;

export function build() {
  let html = head() + '<body>';
  for (const theme of ['light', 'dark']) {
    for (const [name, key] of SCREENS) html += `<section class="screen" data-theme="${theme}" data-name="${theme}-${name}">${S[key](theme)}</section>\n`;
  }
  html += '</body></html>';
  fs.writeFileSync(path.join(here, 'screens.html'), html);

  for (const theme of ['light', 'dark']) {
    const dark = theme === 'dark';
    const cards = SCREENS.map(([name, , cap], i) => `<figure><img src="out/${theme}-${name}.png"><figcaption><b>${String(i + 1).padStart(2, '0')}</b> ${cap}</figcaption></figure>`).join('');
    const page = `<!doctype html><html><head><meta charset="utf-8"><title>Crew iOS v3 overview</title><style>${fontCss}
*{box-sizing:border-box;margin:0;padding:0}
body{width:1880px;padding:44px 48px 40px;background:${dark ? '#0e0e10' : '#f2f2ef'};color:${dark ? '#ededef' : '#18181b'};font-family:Inter,sans-serif;-webkit-font-smoothing:antialiased}
header{display:flex;align-items:baseline;gap:16px;margin-bottom:28px}
h1{font-size:30px;line-height:36px;font-weight:700;letter-spacing:-.02em}
header p{font-size:16px;color:${dark ? '#a1a1aa' : '#6c6c74'}}
.grid{display:grid;grid-template-columns:repeat(7,232px);gap:30px 22px}
figure{display:flex;flex-direction:column;gap:10px}
img{width:232px;height:504px;border-radius:30px;box-shadow:0 0 0 1px ${dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.08)'},0 8px 24px rgba(0,0,0,${dark ? '.5' : '.1'})}
figcaption{font-size:13.5px;line-height:18px;color:${dark ? '#a1a1aa' : '#6c6c74'}}
figcaption b{color:${dark ? '#ededef' : '#18181b'};font-weight:600;margin-right:2px}
footer{margin-top:28px;font-size:13.5px;color:${dark ? '#6e6e77' : '#9e9ea6'}}
</style></head><body><header><h1>Crew for iPhone · native direction</h1><p>v3 · ${theme} · iPhone 17 Pro, 402×874 pt · Inter stands in for SF Pro</p></header><div class="grid">${cards}</div><footer>* Photo attachments and the unread divider are coming soon; they are placed here to agree on where they go.</footer></body></html>`;
    fs.writeFileSync(path.join(here, `overview-${theme}.html`), page);
  }
}

build();
