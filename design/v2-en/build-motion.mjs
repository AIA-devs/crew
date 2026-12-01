import fs from 'fs';
import path from 'path';
import { L, CSS, ic, avatar, sidebar, rail, panel, RVN_SUBS, AGENTS, hdrStatus, notice, bubble, voice, callRow, qcard, Q_RVN, badge } from './lib.mjs';
import { phasePill } from './build-call.mjs';
const here = path.dirname(new URL(import.meta.url).pathname);
const read = f => fs.readFileSync(path.join(here, f), 'utf8');

const V = Object.fromEntries(Object.keys(L).map(k => [k, `var(--${k})`]));
const fix = h => h.replace(/ (stroke|fill)="(var\(--[A-Za-z]+\))"/g, ' style="$1:$2"');
const W = a => `rgba(255,255,255,${a})`;

const rows = AGENTS({ RVN: { sel: true } });
const left = `<aside class="left"><div class="left-full">${sidebar(V, rows)}</div><div class="left-rail">${rail(V, rows)}</div></aside>`;

const header = `<div class="hdr row">
  <div class="iconbtn btn-left-show">${ic('panel-left', 18, V.text2)}</div>
  ${avatar('RVN', 32)}
  <div class="col fill"><div class="d-title">RVN</div><div class="row hdr-status">${hdrStatus(V, 'wait', '2 questions · 3 sub-agents')}</div></div>
  <div class="iconbtn">${ic('external', 18, V.text2)}</div>
  <div class="iconbtn btn-right">${ic('panel-right', 18, V.text)}</div></div>`;

const callbar = `<div class="callbar"><div class="row inner">
  <div style="width:8px;height:8px;border-radius:4px;background:var(--work)"></div><span class="d-callout-s" style="color:var(--work)">Call with RVN</span><span class="d-callout bar-time" style="color:var(--text2)">0:00</span>
  <span class="d-callout bar-phase" style="color:var(--text2);margin-left:6px">listening</span>
  <div class="fill"></div>
  <div class="iconbtn bar-end" style="width:32px;height:32px;background:#E5484D">${ic('hangup', 18, '#FFFFFF')}</div>
  <div class="iconbtn bar-max" style="width:32px;height:32px">${ic('maximize', 16, V.text2)}</div></div></div>`;

const answered = { kind: 'answered', task: Q_RVN.task, time: Q_RVN.time, q: Q_RVN.q, answer: 'Yes', note: Q_RVN.rec };
const checkSvg = `<svg class="yes-check" viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const card = qcard(V, Q_RVN).replace('<span class="d-body-s yes-label" style="color:#FFFFFF">Yes</span>', `<span class="d-body-s yes-label" style="color:#FFFFFF">Yes</span>${checkSvg}`);
const messages = [
  notice(V, 'Today', false),
  bubble(V, 'me', 'Что с выгрузкой отчётов? Хочу выкатить до пятницы.'),
  bubble(V, 'agent', 'Перенёс все три эндпоинта на новый API, тесты зелёные. Сверяю ноябрь со старой выгрузкой — напишу, как закончу.'),
  voice(V, 'me', '0:14', '«И проверь, чтобы НДС считался как раньше»'),
  notice(V, 'Sub-agent “Сверка выгрузки” queued'),
  callRow(V, 'out', 'Outgoing call', '3:42 · transcript'),
  `<div class="qwrap"><div class="qfull">${card}</div><div class="qans">${qcard(V, answered)}</div></div>`,
].join('');

const composer = `<div class="comp-wrap"><div class="comp" data-state="empty">
  <div class="field">
    <div class="lay lay-empty"><div class="d-body fill" style="color:var(--text3)">Message RVN</div><div class="mic-btn">${ic('mic', 20, V.text2)}</div></div>
    <div class="lay lay-rec"><div class="cancel-btn" style="background:var(--muted)">${ic('x', 16, V.text2)}</div><div class="rec-dot"></div><span class="d-body-s timer" style="flex:none">0:00</span><div class="levels">${'<i></i>'.repeat(90)}</div><div class="send-btn" style="background:var(--accent)">${ic('arrow-up', 18, '#FFFFFF', 2.2)}</div></div>
  </div>
  <div class="call-btn">${ic('phone', 20, V.accent)}</div></div></div>`;

const cb = (id, cls, a, b, label) => `<div class="ctl st-in" ${id ? `id="${id}"` : ''}><div class="cb ${cls}"><span class="ic-a">${a}</span>${b ? `<span class="ic-b">${b}</span>` : ''}</div><span class="d-callout lbl">${label}</span></div>`;
const arc = `<svg class="arc" width="140" height="140" viewBox="0 0 140 140"><circle cx="70" cy="70" r="67" stroke="rgba(245,196,81,0.18)" stroke-width="3" fill="none"/><path d="M70 3 A67 67 0 0 1 137 70" stroke="#F5C451" stroke-width="3" stroke-linecap="round" fill="none"/></svg>`;
const stage = `<div class="stage" data-ph="connect">
  <div class="row st-top st-in" style="--i:0"><div style="width:8px;height:8px;border-radius:4px;background:#3DD68C;margin-right:10px"></div><span class="d-callout-s st-agent" style="color:${W(0.85)}">RVN</span><span class="d-callout st-time" style="color:${W(0.5)};margin-left:8px">0:00</span><div class="fill"></div><div class="iconbtn st-min" style="background:${W(0.1)}">${ic('minimize', 18, W(0.85))}</div></div>
  <div class="col st-center">
    <div class="rings ph-connect st-in st-av" style="--i:1"><div class="ring r1"></div><div class="ring r2"></div>${arc}<div class="st-av-wrap">${avatar('RVN', 112)}</div></div>
    <div class="c-name st-name st-in" style="--i:2;margin-top:4px">RVN</div>
    <div class="pill-slot st-in" style="--i:3"></div>
    <div class="d-callout st-sub st-in" style="--i:3"></div>
  </div>
  <div class="st-body"><div id="tr" class="col"></div>
    <div class="alert col" style="width:440px;align-items:center;text-align:center;gap:6px;padding:24px 24px 20px;border-radius:22px;background:${W(0.07)};border:1px solid ${W(0.1)}">
      <div style="width:44px;height:44px;border-radius:22px;background:rgba(255,99,105,0.16);display:flex;align-items:center;justify-content:center;margin-bottom:6px">${ic('mic-off', 22, '#FF8A8E', 2)}</div>
      <div class="d-title" style="color:#FFFFFF">No access to the microphone</div>
      <div class="d-body" style="color:${W(0.6)}">Allow the microphone for Crew in your browser settings. Until then RVN can’t hear you.</div>
      <div class="row" style="gap:10px;margin-top:12px"><div class="row" style="gap:6px;height:36px;padding:0 16px;border-radius:18px;background:#FFFFFF">${ic('refresh', 16, '#18181B', 2)}<span class="d-callout-s" style="color:#18181B">Try again</span></div><div class="row" style="height:36px;padding:0 16px;border-radius:18px;background:${W(0.12)}"><span class="d-callout-s" style="color:#FFFFFF">Type in chat</span></div></div></div>
  </div>
  <div class="row st-ctl">${cb('mute', '', ic('mic', 28, '#FFFFFF', 2), ic('mic-off', 28, '#18181B', 2), 'Mute').replace('st-in"', 'st-in" style="--i:4"')}${cb('', 'red t-end', ic('hangup', 28, '#FFFFFF'), '', 'End').replace('st-in"', 'st-in" style="--i:5"')}</div>
</div>`;

const toast = `<div class="toast col">
  <div class="row" style="gap:12px"><div style="position:relative;width:56px;height:56px;flex:none"><div class="halo"></div><div style="position:absolute;left:6px;top:6px">${avatar('HeartBit', 44)}</div></div>
  <div class="col fill" style="gap:2px"><div style="font-size:17px;line-height:22px;font-weight:600">HeartBit</div><div class="row" style="gap:6px">${ic('phone', 13, '#3DD68C', 2.2)}<span class="d-callout" style="color:#3DD68C">is calling you</span></div></div></div>
  <div class="d-body" style="color:${W(0.82)}">«Сборка iOS упала: нужен профиль подписи из твоего аккаунта Apple. Это пара минут.»</div>
  <div class="row" style="gap:10px"><div class="row fill pillbtn t-decline" style="background:#E5484D">${ic('hangup', 20, '#FFFFFF')}<span class="d-body-s">Decline</span></div><div class="row fill pillbtn t-accept" style="background:#30A46C">${ic('phone-fill', 18, '#FFFFFF')}<span class="d-body-s">Accept</span></div></div>
  <div class="row" style="justify-content:center"><span class="d-callout" style="color:${W(0.5)}">Reply with a message</span></div></div>`;

const chat = `<main class="chat">${header}${callbar}<div class="msgs"><div id="list" class="col">${messages}</div></div>${composer}${stage}${toast}</main>`;
const right = `<aside class="right"><div class="right-inner">${panel(V, RVN_SUBS)}</div></aside>`;

const TPL = {
  badge: badge('%N%', 'var(--wait)'),
  railBadgeWrap: `<div style="position:absolute;right:-5px;top:-1px;padding:2px;border-radius:12px;background:var(--sidebar)"></div>`,
  typing: `<div class="typing"><i></i><i></i><i></i></div>`,
  agentBubble: bubble(V, 'agent', '%TEXT%'),
  voiceMe: voice(V, 'me', '%DUR%', '«Выкатывай, но предупреди бухгалтерию»'),
  callRow: callRow(V, 'out', 'Outgoing call', '%META%'),
  line: `<div class="tl"><div class="d-label who">%WHO%</div><div class="c-tr txt"></div></div>`,
  pills: Object.fromEntries(['connect', 'listen', 'think', 'speak', 'mute', 'nomic'].map(p => [p, phasePill(p)])),
  phaseWords: { connect: 'connecting…', listen: 'listening', think: 'thinking', speak: 'speaking', mute: 'muted', nomic: 'no microphone' },
};
for (const k of Object.keys(TPL)) if (typeof TPL[k] === 'string') TPL[k] = fix(TPL[k]);

const demo = `<div class="demo">
  <div class="grp"><span class="cap">Panels</span><button data-act="rail">Left ↔ rail<kbd>[</kbd></button><button data-act="hideLeft">Hide left<kbd>\\</kbd></button><button data-act="right">Right panel<kbd>]</kbd></button></div>
  <div class="grp"><span class="cap">Chat</span><button data-act="msg">New message<kbd>1</kbd></button><button data-act="hbq">Question from HeartBit<kbd>2</kbd></button><button data-act="rec">Voice: record / send<kbd>3</kbd></button><button data-act="yes">Answer “Yes”<kbd>4</kbd></button></div>
  <div class="grp"><span class="cap">Call</span><button data-act="call">Start<kbd>5</kbd></button><button data-act="phase">Next phase<kbd>6</kbd></button><button data-act="mute">Mute<kbd>7</kbd></button><button data-act="nomic">Mic problem<kbd>8</kbd></button><button data-act="mini">Minimize<kbd>9</kbd></button><button data-act="end">End<kbd>0</kbd></button><button data-act="ring">Incoming<kbd>I</kbd></button></div>
  <div class="grp"><button data-act="theme">Theme<kbd>T</kbd></button><button data-act="reset">Reset<kbd>R</kbd></button></div></div>`;

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Crew — motion</title>
<style>${CSS}${read('motion.css')}</style></head><body>${demo}
<div id="app" class="app t-light" data-left="open" data-right="open" data-mini="0">${fix(left + chat + right)}</div>
<script>window.TPL=${JSON.stringify(TPL)};</script><script>${read('motion.client.js')}</script></body></html>`;
fs.writeFileSync(path.join(here, 'motion.html'), page);
console.log('motion.html', Math.round(page.length / 1024) + ' KB');
