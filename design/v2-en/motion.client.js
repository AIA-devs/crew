(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const app = $('#app');
  const T = window.TPL;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const html = s => { const d = document.createElement('div'); d.innerHTML = s.trim(); return d.firstElementChild; };
  const swapText = async (el, text) => { if (!el) return; el.classList.add('fade-out'); await wait(140); el.textContent = text; el.classList.remove('fade-out'); };

  const setLeft = s => { app.dataset.left = s; };
  const toggleRail = () => setLeft(app.dataset.left === 'open' ? 'rail' : 'open');
  const toggleHideLeft = () => setLeft(app.dataset.left === 'hidden' ? 'open' : 'hidden');
  const toggleRight = () => { app.dataset.right = app.dataset.right === 'open' ? 'hidden' : 'open'; };

  const list = $('#list');
  const addMsg = (markup) => {
    const node = typeof markup === 'string' ? html(markup) : markup;
    node.classList.add('msg-in');
    list.appendChild(node);
    const h = node.getBoundingClientRect().height + 8;
    list.style.transition = 'none';
    list.style.transform = `translateY(${h}px)`;
    list.getBoundingClientRect();
    list.style.transition = 'transform 240ms var(--ease-enter)';
    list.style.transform = '';
    requestAnimationFrame(() => requestAnimationFrame(() => node.classList.add('in')));
    return node;
  };
  const removeMsg = async node => { node.classList.add('msg-out'); await wait(130); node.remove(); };

  const rowsOf = ag => [...$$(`.agent-row[data-agent="${ag}"]`), ...$$(`.rail-item[data-agent="${ag}"]`)];
  const dotsOf = ag => rowsOf(ag).map(r => { const av = r.querySelector('.avatar-slot').parentElement; return av.lastElementChild.firstElementChild; });
  const setBadge = async (ag, n) => {
    for (const row of rowsOf(ag)) {
      let b = row.querySelector('.badge');
      const isRail = row.classList.contains('rail-item');
      if (!n) { if (b) { b.classList.add('pop-out'); setTimeout(() => (isRail ? b.parentElement : b).remove(), 180); } continue; }
      if (!b) {
        b = html(T.badge.replace('%N%', n));
        if (isRail) { const w = html(T.railBadgeWrap); w.appendChild(b); row.appendChild(w); }
        else row.querySelector('.preview').parentElement.appendChild(b);
        b.classList.add('pop-in');
      } else {
        b.classList.remove('pop'); b.getBoundingClientRect(); b.classList.add('pop');
        setTimeout(() => { b.querySelector('span').textContent = n; }, 90);
      }
    }
  };

  let typingNode = null;
  const agentSays = async (text, delay = 900) => {
    typingNode = addMsg(T.typing);
    await wait(delay);
    await removeMsg(typingNode);
    addMsg(T.agentBubble.replace('%TEXT%', text));
    for (const r of rowsOf('RVN')) { swapText(r.querySelector('.preview'), text); }
  };

  const heartbitQuestion = async () => {
    for (const d of dotsOf('HeartBit')) d.style.background = 'var(--wait)';
    for (const r of $$('.agent-row[data-agent="HeartBit"]')) swapText(r.querySelector('.preview'), 'Нужен профиль подписи iOS — дашь доступ?');
    await wait(120);
    setBadge('HeartBit', 1);
  };

  const comp = $('.comp');
  let recTimer = null, levelTimer = null, recSec = 0;
  const bars = $$('.levels i');
  let heights = bars.map(() => 3);
  const startRec = () => {
    if (comp.dataset.state === 'rec') return sendRec();
    comp.dataset.state = 'rec'; recSec = 0; $('.timer').textContent = '0:00';
    recTimer = setInterval(() => { recSec++; $('.timer').textContent = `0:${String(recSec).padStart(2, '0')}`; }, 1000);
    levelTimer = setInterval(() => {
      const v = Math.random() < 0.18 ? 3 : 4 + Math.round(Math.random() * 20);
      heights = [...heights.slice(1), v];
      bars.forEach((b, i) => { b.style.height = heights[i] + 'px'; });
    }, 90);
  };
  const stopRec = () => { clearInterval(recTimer); clearInterval(levelTimer); comp.dataset.state = 'empty'; heights = bars.map(() => 3); setTimeout(() => bars.forEach(b => { b.style.height = '3px'; }), 200); };
  const sendRec = async () => {
    const dur = `0:${String(Math.max(recSec, 3)).padStart(2, '0')}`;
    stopRec();
    await wait(120);
    addMsg(T.voiceMe.replace('%DUR%', dur));
    await wait(500);
    agentSays('Хорошо, предупрежу бухгалтерию перед выкаткой.');
  };

  const answerYes = async () => {
    const btn = $('.qfull .yes-btn');
    if (!btn || btn.classList.contains('done')) return;
    btn.classList.add('pressed');
    await wait(110);
    btn.classList.remove('pressed'); btn.classList.add('done');
    await wait(420);
    const w = $('.qwrap'); const full = $('.qfull', w); const ans = $('.qans', w);
    w.style.height = full.offsetHeight + 'px'; w.getBoundingClientRect();
    w.classList.add('answered'); w.style.height = ans.offsetHeight + 'px';
    setBadge('RVN', 1);
    swapText($('.hdr-status span'), '1 question · 3 sub-agents');
    const sub = $('.sub[data-st="wait"]');
    if (sub) {
      sub.dataset.st = 'work';
      $('.sub-ind', sub).style.background = 'var(--workSoft)';
      $('.sub-dot', sub).style.background = 'var(--work)';
      swapText($('.sub-act', sub), 'Готовит выкатку на 19:00');
      const meta = $('.sub-meta', sub); swapText(meta, 'working · now'); meta.style.color = 'var(--text3)';
    }
    await wait(340);
    w.classList.add('settled'); w.style.height = '';
    await wait(500);
    agentSays('Принял. Выкатываю в 19:00, старую выгрузку оставляю запасной.');
  };

  const stage = $('.stage');
  let run = 0, mini = false, muted = false;
  const PH_SUB = { think: 'смотрю, что у саб-агентов' };
  const setPhase = (ph) => {
    stage.dataset.ph = ph;
    const rings = $('.rings', stage);
    rings.classList.remove(...[...rings.classList].filter(c => c.startsWith('ph-')));
    rings.classList.add('ph-' + ph);
    const slot = $('.pill-slot', stage);
    const old = slot.lastElementChild;
    const neu = html(T.pills[ph]); neu.classList.add('p-new');
    slot.appendChild(neu);
    if (old) { old.classList.add('p-out'); setTimeout(() => old.remove(), 160); }
    requestAnimationFrame(() => requestAnimationFrame(() => neu.classList.add('in')));
    swapText($('.st-sub', stage), PH_SUB[ph] || '');
    $('.bar-phase') && swapText($('.bar-phase'), T.phaseWords[ph] || '');
  };
  const tr = $('#tr');
  const addLine = (who) => { $$('.tl', tr).forEach(l => l.classList.add('old')); const l = html(T.line.replace('%WHO%', who)); tr.appendChild(l); while (tr.children.length > 3) tr.firstElementChild.remove(); return $('.txt', l); };
  const typeWords = async (el, text, ms, id) => { for (const w of text.split(' ')) { if (id !== run) return; const s = document.createElement('span'); s.className = 'w'; s.textContent = (el.childElementCount ? ' ' : '') + w; el.appendChild(s); await wait(ms); } };
  let clock = null, secs = 0;
  const openCall = async (from, agent = 'RVN') => {
    if (stage.classList.contains('open')) return;
    const id = ++run;
    $('.st-name', stage).textContent = agent;
    $('.st-agent', stage).textContent = agent;
    $('.st-av-wrap .avatar-slot span', stage).textContent = agent === 'RVN' ? 'RVN' : 'HB';
    const c = $('.chat').getBoundingClientRect(); const r = from.getBoundingClientRect();
    stage.style.setProperty('--cx', `${r.left + r.width / 2 - c.left}px`);
    stage.style.setProperty('--cy', `${r.top + r.height / 2 - c.top}px`);
    tr.innerHTML = ''; muted = false; $('#mute').classList.remove('on'); $('#mute .lbl').textContent = 'Mute';
    stage.classList.remove('mini'); app.dataset.mini = '0'; mini = false;
    setPhase('connect');
    stage.getBoundingClientRect();
    stage.classList.add('open');
    secs = 0; $('.st-time').textContent = '0:00';
    clock = setInterval(() => { secs++; const t = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`; $('.st-time').textContent = t; $('.bar-time') && ($('.bar-time').textContent = t); }, 1000);
    await wait(1400); if (id !== run) return;
    setPhase('listen');
    const first = addLine(agent); await typeWords(first, 'Да, слушаю.', 90, id);
    await wait(500); if (id !== run) return;
    const you = addLine('You'); await typeWords(you, 'Как там выгрузка, можно сегодня выкатывать?', 150, id);
    await wait(300); if (id !== run) return;
    setPhase('think');
    await wait(1800); if (id !== run) return;
    setPhase('speak');
    const ans = addLine(agent); await typeWords(ans, 'Ноябрь сошёлся до копейки, кроме двух строк с НДС. Я бы выкатил сегодня в 19:00 — выкатываю?', 170, id);
    await wait(400); if (id !== run) return;
    setPhase(muted ? 'mute' : 'listen');
  };
  const PHASES = ['connect', 'listen', 'think', 'speak'];
  const nextPhase = () => { if (!stage.classList.contains('open')) return openCall($('.call-btn')); run++; const i = PHASES.indexOf(stage.dataset.ph); setPhase(PHASES[(i + 1) % PHASES.length]); };
  const toggleMute = () => { muted = !muted; $('#mute').classList.toggle('on', muted); swapText($('#mute .lbl'), muted ? 'Unmute' : 'Mute'); if (stage.dataset.ph !== 'nomic') setPhase(muted ? 'mute' : 'listen'); };
  const micProblem = () => { if (!stage.classList.contains('open')) return; run++; setPhase(stage.dataset.ph === 'nomic' ? 'listen' : 'nomic'); };
  const endCall = async () => {
    if (!stage.classList.contains('open')) return;
    run++; clearInterval(clock);
    const t = $('.st-time').textContent;
    const c = $('.chat').getBoundingClientRect(); const r = $('.call-btn').getBoundingClientRect();
    stage.style.setProperty('--cx', `${r.left + r.width / 2 - c.left}px`);
    stage.style.setProperty('--cy', `${r.top + r.height / 2 - c.top}px`);
    app.dataset.mini = '0'; mini = false;
    stage.classList.remove('mini', 'open');
    await wait(320);
    addMsg(T.callRow.replace('%META%', `${t} · transcript`));
  };
  const toggleMini = () => { if (!stage.classList.contains('open')) return; mini = !mini; stage.classList.toggle('mini', mini); app.dataset.mini = mini ? '1' : '0'; };

  const toast = $('.toast');
  const incoming = () => {
    toast.classList.remove('leave'); toast.classList.add('show');
    rowsOf('HeartBit').forEach(r => r.classList.add('ringing'));
    for (const d of dotsOf('HeartBit')) d.style.background = 'var(--work)';
  };
  const declineCall = async () => { toast.classList.add('leave'); rowsOf('HeartBit').forEach(r => r.classList.remove('ringing')); await wait(240); toast.classList.remove('show', 'leave'); };
  const acceptCall = async () => { const btn = $('.t-accept'); rowsOf('HeartBit').forEach(r => r.classList.remove('ringing')); openCall(btn, 'HeartBit'); await wait(60); toast.classList.remove('show'); };

  const toggleTheme = () => {
    app.classList.add('theme-anim');
    const dark = app.classList.contains('t-dark');
    app.classList.toggle('t-dark', !dark); app.classList.toggle('t-light', dark);
    setTimeout(() => app.classList.remove('theme-anim'), 300);
  };

  const ACT = {
    rail: toggleRail, hideLeft: toggleHideLeft, right: toggleRight,
    msg: () => agentSays('Сверка с бухгалтерией закончена: расхождений нет.'),
    hbq: heartbitQuestion, rec: startRec, yes: answerYes,
    call: () => openCall($('.call-btn')), phase: nextPhase, mute: toggleMute, nomic: micProblem, mini: toggleMini, end: endCall,
    ring: incoming, theme: toggleTheme, reset: () => location.reload(),
  };
  $$('[data-act]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); ACT[b.dataset.act](); }));
  document.addEventListener('click', e => {
    const t = e.target.closest('.btn-rail, .btn-open, .btn-right, .btn-left-show, .mic-btn, .send-btn, .cancel-btn, .call-btn, .yes-btn, #mute, .t-end, .st-min, .bar-max, .bar-end, .t-accept, .t-decline');
    if (!t) return;
    if (t.matches('.btn-rail, .btn-open')) toggleRail();
    else if (t.matches('.btn-right')) toggleRight();
    else if (t.matches('.btn-left-show')) setLeft('open');
    else if (t.matches('.mic-btn')) startRec();
    else if (t.matches('.send-btn')) sendRec();
    else if (t.matches('.cancel-btn')) stopRec();
    else if (t.matches('.call-btn')) openCall(t);
    else if (t.matches('.yes-btn')) answerYes();
    else if (t.matches('#mute')) toggleMute();
    else if (t.matches('.t-end, .bar-end')) endCall();
    else if (t.matches('.st-min, .bar-max')) toggleMini();
    else if (t.matches('.t-accept')) acceptCall();
    else if (t.matches('.t-decline')) declineCall();
  });
  const KEYS = { '[': 'rail', '\\': 'hideLeft', ']': 'right', '1': 'msg', '2': 'hbq', '3': 'rec', '4': 'yes', '5': 'call', '6': 'phase', '7': 'mute', '8': 'nomic', '9': 'mini', '0': 'end', 'i': 'ring', 't': 'theme', 'r': 'reset' };
  document.addEventListener('keydown', e => { const a = KEYS[e.key]; if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); ACT[a](); } });
  $$('.lay-rec > *').forEach((el, i) => el.style.setProperty('--i', i));
  $$('.stage .st-in').forEach((el, i) => { if (!el.style.getPropertyValue('--i')) el.style.setProperty('--i', i); });
})();
