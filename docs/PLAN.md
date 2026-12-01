# Crew v0 build plan (overnight 2026-12-01)

1. [x] Contract `docs/ARCHITECTURE.md`, scaffold, dependencies.
2. [x] Implementers (T3 delegates, running in parallel): server core, voice, web UI.
2b. [x] Memory lab (T3 delegate on Fable): experiments on super agent memory and context logic, recommended design in `docs/MEMORY-LAB.md`, proposed rule and server changes in `lab/proposed/`. Apply them after the server core is done.
3. [x] Super agent rules: `agents/SHARED.md`, `agents/SUBAGENT.md`, `agents/{heartbit,recapp,rvn}.md`; `DECISIONS.md`.
4. [x] Review each part with a fresh-context reviewer: tests plus a basic code review; fix findings.
5. [x] Integration in fake mode: server + web + voice seam, e2e tests.
5b. [x] QA agent (fresh context) clicks through the real page in a browser like Andrei would, with screenshots, and reports what does not work. Required in addition to the reviews.
6. [x] Deploy: `crew.service` (systemd user unit, port 4830), `~/.local/bin/crew`, Tailscale Serve on 8443.
7. [x] Live checks with real T3 and ElevenLabs: super agent bootstrap, text round trip, call with a fake microphone, sub-agent flow on a small read-only task, server restart, context refresh keeps decisions.
8. [x] Morning recap for Andrei, update `DECISIONS.md`, disable the build heartbeat scheduled task.

## Integration notes

- Voice done (47 node tests, live ElevenLabs round trip ru/en, VAD in headless Chromium with real speech). Reviewer running.
- Supervisor must call `callManager.agentReply(callId, "(silent)")` when an `andrei-call` run fails or is interrupted, and await `agentReply` with a catch.
- `[Andrei · call started]` makes the agent spend a whole turn before his first words: consider not sending it and marking the first utterance instead.
- Voice header wording after `[Andrei · call ended/declined/missed]` was chosen by the voice implementer: align with `agents/SHARED.md`.
- Web UI done (15 Playwright tests incl. hands-free with real VAD, screenshots in test-results/screens/). Reviewer running. Server already accepts `questionId` on `voice.message` (answer a card by voice) but the UI has no mic on cards: offer to Andrei.
- Server core done (158 tests). Reviewer running. Deployed as `crew.service` on 4830 at 01:25 UTC; fixed `--provider claudeAgent` required with `--model`. Three super agents bootstrapped live (threads in HeartBit, recapp, RVN projects). Live text round trip with HeartBit: 15 s, good answer. Live sub-agent: HeartBit started «Inventory and run HeartBit autotests» in worktree branch `crew/heartbit/inventory-and-run-heartbit-autotests-gi02`.
- Base context of a fresh super agent is ~64k tokens (Claude Code system prompt, tools, global and project CLAUDE.md, bootstrap), mostly cached. Tell the memory lab.
- Open from core: `crew close <qid>` for questions answered in plain chat; UI should hide agent texts with `via: "call"` next to the call transcript.
- Voice review: 1 must-fix (orphaned active call swallows the agent's urgent ring), 6 should-fix, 9 minor. Sent all to the voice implementer (fix round 2, running), plus: no `[Andrei · call started]` turn any more, a cached greeting instead. SHARED.md updated for that.
- Web review: 1 must-fix (messages lost on a silently dead socket), 7 should-fix, minors. Added ARCHITECTURE 13.1 (clientId + ack + resend, ping/pong, answered-question dedupe, call.moved). Web fix round 2 running (browser side, NOT callSession.ts). Pending: core fix round = server side of 13.1 + core review findings + `crew close <qid>` + questionId on voice.message in the contract; send it only after the voice round finishes (both touch server/ws.ts). Then a last callSession.ts round (нет связи, phase reset on snapshot, start-vs-ring race, call.moved).
- Core review: 1 must-fix (archived super agent thread kills the agent), 12 should-fix, minors. Core fix round 1 running (everything except ws.ts/main.ts) + `crew close`, activity line from reasoning items, server side of 13.1 as functions. Round 2 (ws.ts/main.ts wiring + stale calls at startup) after the voice round ends. SHARED.md: `crew close` rule added.
- T3 has `idleCompaction: onReturn`: opening an idle super agent thread in T3 compacts it. Crew ignores `/compact` runs; whether to turn idle compaction off is Andrei's call (it is global for his T3) → DECISIONS.
- Web origin check on /ws added to the round (any website could otherwise read chats and command agents).
- Core fix round 1 done (222 tests). Round 2 = wire `actions.intake`, `Liveness`, `CallSockets` into ws.ts (see core report); send after the voice round finishes. Then restart crew.service.
- Web fix round 2 done (29 e2e). Web round 3 (callSession.ts items + hide via:"call" texts) running. Core round 2 (ws.ts wiring) running.
- 02:13 server overloaded: load 26, 60 live claude processes (lab threads kept warm by T3). Told the lab: max 3 lab threads at once, archive finished ones. Watch memory.
- 02:20 core round 2 done (228 tests), crew.service restarted cleanly (no replay). Web round 3 done (35 e2e). Web rebuilt.
- Tailscale Serve: `sudo tailscale serve --bg --https=8443 http://127.0.0.1:4830` → https://claude-box.tail44dc01.ts.net:8443 (valid cert, health OK). Off: `sudo tailscale serve --https=8443 off`.
- QA running: part A fake-mode instance full clickthrough, part B short live smoke on RECAPP (one text, one call with fake mic).
- Waiting for the memory lab; then apply its rules/server proposals, refresh the three super agents so they load the new rules.
- QA done: most flows PASS (fake + live). Live: RECAPP text reply 11 s; live call greeting 1.9 s, recognised speech, filler at 10 s, spoken answer at 15 s, transcript row OK. Defects: call lost silently on server restart (buffered phrases lost), T3-blocked agent invisible, scroll on send / long replies, raw English error notice, unread counts hidden call texts, first words lost during greeting, small layout items. Web round 4 + core round 3 running in parallel. Then: rebuild, restart, run the cleanup script for the one bad notice, QA re-check of the defects.
- 03:00 core round 3 + web round 4 done (235 node tests, 42 UI e2e, 13 audio e2e). Removed 3 artefact notices from the live store. Rebuilt, restarted. QA re-check running (fake instance). Memory lab: `lab/proposed/` exists, report not yet.
- 03:15 Memory lab done: docs/MEMORY-LAB.md. Recommended: one context per agent (cache keeps continuous stretches cheap), small index.md + tasks/<slug>.md read on demand, keep cache warm 3 h, drop only cold & >100k or ≥180k, no nightly, one-turn bootstrap carrying the input, server-side sub-agent cap, crew close/recall, topic line. ~41% cheaper than v0 at equal recall. Lab cost ≈130 USD at API prices (126 threads, archived).
- Applied lab/proposed/SHARED.md as agents/SHARED.md (+ title language, call-start prefix). Core round 4 implementing SERVER-CHANGES (self-archive old thread with held inputs; keep-alive 50 min / 3 h; TZ UTC until Andrei names his; effort stays xhigh).
- Morning questions from the lab: effort medium for super agents (2x faster, -45%)? his time zone; claude.ai connectors off for super agents (-11.5k tokens per context)?; T3 idle compaction.
- QA re-check: all 8 defects PASS, regression sweep clean. New: (A) repeated identical short message lost by `alreadyReached` → queued to core after round 4; (B) voice-unavailable not visible on the call screen → web round 5.
- 03:50 Memory design live: mark-stale run, HeartBit new context migrated v0 memory and answered from memory in 26 s. Old super agent threads archived in T3 (6). Repeated-message fix live. Web round 6 (queued sub-agents) built. 248 tests, 46 UI e2e. DECISIONS.md rewritten with open questions. Final live smoke QA running (RVN text, RECAPP call, phone layout). After it: morning recap, disable heartbeat.
- 04:10 Final live smoke PASS (RVN read-only status 25 s; RECAPP call: greeting at once, speech recognised 0.8 s, answer ~12 s incl. new context, transcript row, no duplicate bubble; phone layout). Fixed «говорю» label ending before playback ends (client keeps «говорю» while audio plays). 248 node tests, 59 browser tests. Heartbeat disabled. Night usage ≈ 283 USD at API list prices (lab threads 130).
- 10:05 Andrei's first two calls (Helium, a Chromium browser) reached the server with no utterance; a voice message and a later call at 10:02 worked. Cause not established. Added: `call.diag` frames (browser, mic open, VAD ready, first frame, levels after 8 s, misfires, errors) logged as `call-diag` events; the VAD node is kept connected to the destination through a muted gain, and a VAD that processes no frame in 2.5 s is rebuilt on ScriptProcessor; static files carry an ETag and answer 304, so the 17 MB VAD assets are not downloaded on every call; the call screen says «Включаю микрофон…» until the mic listens and offers «Ещё раз» on a mic error. 250 node tests, 59 browser tests. crew.service restarted.
- 11:00–12:00 Andrei's demo feedback, all deployed:
  - Call events are delivered with his next words. Super agents run at effort medium (the bootstrap tells them to switch). TZ is Tbilisi. The call filler is off. Thread titles are `<Name> · Crew`, and a new context archives the old thread.
  - Brevity rules are in place for all agents. HeartBit may push to main.
  - Connectors are set per project (`.claude/settings.local.json` deniedMcpServers).
  - RVN: Telegram is off; `rvn-tg` sends through Crew `/api/notify`, and the RVN agent relays answers with `rvn-tg relay`.
  - The page preloads the VAD and reloads itself on a new build.
  - The reviewer's must-fix (a dropped call send lost bundled events) and the notify spoofing are fixed.
