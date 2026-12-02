# Crew: decisions taken and decisions deferred

Updated 2026-12-01 after the overnight build. "Decided" means Andrei said so or accepted the recommendation. "v0 choice" means it was chosen during the build to get a working version and is open to change. "Open" needs Andrei's call. "Deferred" needs thought later.

## Decided by Andrei (2026-12-01)

| Topic | Decision |
|---|---|
| Name | Crew |
| Channel | Desktop web first, then the native iPhone app. Telegram dropped. |
| HTTPS | Through Tailscale. He enabled HTTPS certificates; Crew is served at `https://claude-box.tail44dc01.ts.net:8443` (`tailscale serve --https=8443` → `http://127.0.0.1:4830`). |
| Super agents | HeartBit, RECAPP and RVN from the start, each in the existing T3 project of its area, not in new projects. |
| Sub-agents | T3 threads (visible in T3, worktrees for free). |
| Permissions | Agents work without confirmations; they ask before a push to main or anything important (deploy, production, money, deleting data outside their checkout, messages to the outside world, server settings). |
| Git | Sub-agents commit in their own branches; push and PR only after his yes. |
| Silence | Agents wait, send no reminders, and do not decide for him. To be revisited if it gets in the way. |
| Urgent | Work is blocked and only he can unblock it, or something is breaking or costing money right now. |
| Agent calls him | Wanted as soon as possible. In v0 an agent can ring the open Crew tab (ringtone + browser notification). Calls when the tab is closed need push (phone/native app, later). |
| Call rhythm | "It thinks a few seconds before answering" is fine for now. |
| Voice provider | ElevenLabs for now, to be tuned later. |
| Model | Claude Opus 5.5 with effort xhigh everywhere by default; "стань Фейблом" switches to Claude Fable 5.2. |
| Voice messages | Allowed, but the call is what matters. |
| Memory | The hardest part; to be experimented on with separate agents (done: see below and `docs/MEMORY-LAB.md`). |
| Effort (2026-12-01, after the lab) | Super agents on Opus 5.5 effort medium (twice as fast, about 45% cheaper per message in the lab); sub-agents stay on xhigh. A super agent's brief carries the goal, his words and decisions, constraints and "done", not its own design: the sub-agent works the approach out. |
| Time zone | Tbilisi, UTC+4 (`CREW_TZ=Asia/Tbilisi`). |
| Calls | No «Секунду, смотрю» filler. Sub-agent reports that arrive during a call reach the agent with his next words; it answers him first, then mentions in one sentence what is done. |
| How agents write to him | All agents: the least that carries the meaning, outcome first, no ids, file, ticket or branch names he does not know; after his decision a one-line report. He asks or calls for more. |
| HeartBit | May push to `main` without asking (HeartBit only). |
| RVN | Telegram «Анатолий» is off; Andrei reads RVN in Crew. `rvn-tg` passes the orchestrator's questions and board waits to the RVN agent in Crew (`/api/notify`), which tells him; his answers go back to the orchestrator verbatim with `rvn-tg relay`. The mobile app will replace Telegram later. |
| RVN work in Crew (2026-12-02) | Andrei: work RVN starts through the orchestrator must be tracked, shown in Crew and reported to him. Crew now follows every lead the orchestrator launches (`linkLaunched` in `config/agents.json`): the lead is listed under RVN's sub-agents marked «linked», RVN counts as working while a lead works, each lead turn end reaches RVN as a `[Linked thread …]` event, and the watchdog reports failed, stuck or long-interrupted leads. Crew never writes to, resumes, settles or archives a lead; Andrei's answers still go through the orchestrator. Why it was needed: leads run in T3 mode `auto`, the orchestrator in `full-access`, and T3 refuses a send from a lower mode to a higher one, so every lead's message to the orchestrator has failed since 2026-11-30 and only the 30-minute board timer reached Crew. |
| Connectors | Per project (Claude Code cannot do it per thread): RVN keeps Slack and Figma, RECAPP keeps Figma, HeartBit keeps all for now. Set in `config/agents.json`. |
| Thread names | `<Name> · Crew`, no date; a new context archives the thread it replaces. |
| «Набери», archiving sub-agents | Several questions, or one that needs a conversation: one short «набери» naming the topics, the questions kept in memory; in his call the agent leads, one question at a time, and acts on each answer at once. One simple decision stays a card. Finished or stopped sub-agents: `crew sub done`/`stop`, then their T3 thread is archived. |
| How agents write to him (2026-12-01, update) | Unasked, only short notices: «X готово», «По Y нужна твоя помощь», «Есть что обсудить: A, B»; details when he asks. Even more laconic, usually one sentence, never repeating anything in chat or calls (a call answer: one sentence, two at most). Cards stay; the chat line is just the notice. Secretary mode: every open question kept in memory in order; when he calls or says «давай разберёмся» the agent leads through them one by one with its suggestion. A decided matter is folded into one short record; the reasoning goes to the sub-agent. A message he types straight into an agent's T3 thread counts as his text and shows in Crew. |
| Super agent start cost (2026-12-01) | A plain Claude Code start in a project folder is ~46k tokens, ~25k of them a coordinator never uses (the Artifact tool ~11.5k, bundled and claude.ai skills ~6k, connectors, Workflow, rarely needed tools). `config/super-agent.settings.json` turns them off, connectors included (sub-agents keep theirs); measured 45.8k → 21.0k in the RVN folder; a real T3 thread in the RVN folder with RVN's rules as its first message: 58.7k on `claudeAgent`, 32.9k on `claudeCrew`. It applies only through a T3 provider instance whose launch arguments are `--settings <repo>/config/super-agent.settings.json`, named in `CREW_PROVIDER`. Andrei said yes: the instance `claudeCrew` («Claude · Crew») was added to T3 and `deploy/crew.service` sets `CREW_PROVIDER=claudeCrew`. Sub-agents and his own threads stay on `claudeAgent`. |
| Replies (2026-12-01) | Like Telegram: a double click (a swipe left on a touch screen) on his or the agent's message quotes it in the composer; the sent message shows the quote and leads back to the original; the agent gets the quote as one line before his text. Details: `docs/ARCHITECTURE.md` 6 and 14. |
| Sub-agent effort (2026-12-01) | Sub-agents always run at `xhigh`, super agents at `medium`. T3 gave Crew's sub-agents `medium` (the model catalog's default when `--model` is passed without options); Crew now creates sub-agent threads itself through T3's command API (`thread.create` with effort `xhigh`, on a worktree Crew adds the way T3 does), so every turn, the first included, runs at `xhigh`, for Fable too; the CLI start is only a fallback. |
| Rules from Claudopus (2026-12-01) | Taken into the agent rules. Sub-agents: change everything that goes with a change together; what the task needs to work where he uses it is part of the task; a screenshot counts only once looked at; a new test fails without the change; question the approach after two or three failed fixes; check free memory before heavy jobs. Super agents: a fresh sub-agent after repeated failed fixes; no «Позже» options on cards. Declined: a fresh-agent review of every change, and a rule to keep the rules through compaction. |
| iPhone app (2026-12-01) | Native Swift/SwiftUI app with CallKit and PushKit; no PWA. He pays for the Apple Developer Program (99 USD a year). Code in the private repository `AIA-devs/crew` on GitHub; builds through Xcode Cloud to TestFlight from the branch `release` (only Archive – iOS), which agents move to `main` only at significant milestones; `main` is pushed at milestones too, and GitHub Actions compiles the app on every push that changes `ios/`. App ID `dev.aiadevs.crew` (Push Notifications), team `KMW2MBWU83`; the App Store Connect name is not «Crew» (taken). Notifications show the start of the message (the text passes through Apple). Until the paid account is active, a first version he installs from his Mac with Xcode and a free Apple ID (7-day signing, no push, no calls while closed). Plan and status: `docs/IPHONE.md`; his guide: `docs/IPHONE-GUIDE-RU.md`. |

## v0 choices made during the build

- **Architecture.** A Node server (`crew.service`, port 4830) plus a web page. It drives T3 through the `t3` CLI for writes and reads T3's database read-only for state. Details: `docs/ARCHITECTURE.md`.
- **Super agents** are T3 threads in their area's project. Rules and memory live in `~/crew/agents/<id>/`, outside every repository. Rules go into the first message of every new context, because T3 threads do not load `CLAUDE.md` imports from outside the project.
- **Speech to text:** ElevenLabs Scribe v3, one request per utterance (about 0.5 to 0.9 s). The browser cuts utterances with voice activity detection (Silero VAD in the page).
- **Text to speech:** ElevenLabs Flash v2.5 with the voice Andrei picked for RECAPP (`SAz9YHcvj6GT2YYXdXww`), sentence by sentence, at most about 4 sentences per answer and then "Подробности в чате". A cached «Да, слушаю» when he calls, a cached «Секунду, смотрю» when the agent takes longer than 2.5 s. Changed on 2026-12-01: Eleven v4 Turbo, streamed (first audio in about 0.15–0.2 s), with the non-streamed request and then Flash as fallbacks; every agent has its own voice from an 18-voice catalogue, assigned at random and changed by Andrei on the page; the filler is off.
- **Language:** the detected language of his speech goes to the speech synthesis; agents answer in the language he used last.
- **Watchdog:** at startup and every 30 minutes Crew checks every active sub-agent: interrupted runs are resumed automatically; failed, stuck (40 min without output) and idle (60 min, not closed) ones are reported to their super agent, with back-off (3 h, 12 h, 24 h).
- **Settled threads (2026-12-01, Andrei: Crew threads must not clutter his T3 list).** Crew settles every one of its T3 threads (super agents' current and past threads, sub-agents in every state) as soon as a turn ends, through the command API T3's own UI uses. A new message un-settles a thread in T3, so a thread is in his active list only while it works; T3 refuses to settle a running thread. A thread he un-settles by hand stays until its next message; failed usage-limit runs that T3 resumes by itself, threads waiting on a T3 prompt, threads with a background task still running (up to an hour after the turn: settling kills it) and interrupted runs (for 10 minutes) are left visible. Threads are still archived only as before (old contexts, finished sub-agents). Details: `docs/ARCHITECTURE.md` 4.1 and 10.
- **Sub-agent questions** reach Andrei only through the super agent: Crew forwards every sub-agent turn end to its super agent, which answers itself or turns it into a card.
- **No cap on running sub-agents** (Andrei, 2026-12-01; until then at most three per super agent ran and the rest waited in a queue).
- **Delivery:** every message from the page is acknowledged by the server and re-sent after a reconnect; nothing is lost when the Mac sleeps or the network drops. A call that drops sends what he said as a voice message.
- **RVN:** RVN already has its own orchestrator, lead threads, board, timer and Telegram bot «Анатолий». Until Andrei decides how the RVN super agent fits in, it only reads (board, lead threads) and asks him before starting any work.
- **Linked threads (2026-12-02):** any agent can follow a thread started outside Crew with `crew sub link`; for RVN Crew links the orchestrator's leads by itself. Only threads launched in the last 24 hours and not settled are taken, so finished leads from before the change stay out. A lead's final text above 3000 characters reaches RVN cut in the middle (head and closing lines). The fix for the failing lead → orchestrator messages belongs to the RVN workspace (the `/ticket` skill) and waits for Andrei.
- **Pasting (2026-12-02):** the page inserts pasted plain text into its text fields itself instead of leaving it to the browser. Andrei's Chrome 155 on macOS drops most pastes from his dictation app and some quick pastes after copying in another app (a Chromium bug fixed in Chrome 157). Updating the browser also fixes it; the page workaround stays for any browser with the bug. Details: `docs/ARCHITECTURE.md` 14 (Composer).

## Memory and context of super agents (built from the memory lab)

Measured in `docs/MEMORY-LAB.md` (126 real T3 threads on Opus 5.5 xhigh, three multi-day scenarios). The design in production since 2026-12-01 03:40 UTC:

1. **One context per super agent, kept alive.** A continuous stretch about one task stays in the context; re-reading it from the warm prompt cache costs 5% of normal input. A context per topic, or a restart on every topic change, cost 1.5 to 2.2 times more and was twice as slow.
2. **Memory = a small index + one file per task.** `index.md` (under 60 lines: standing rules, one line per open task, what was just discussed) goes into every new context. `tasks/<slug>.md` holds one task and is read only when that task comes up. `closed/`, `log.md`, `decisions.md` are searched only for old matters. Decisions go into the task file and to the sub-agent in the same turn; the raw conversation is never handed over.
3. **Every answer starts with a hidden topic line**, so Crew files the chat by topic and `crew recall <topic>` gives the agent his exact words back when needed.
4. **The cache is kept warm for 3 hours** after the last real turn (a one-second keep-alive every 50 minutes, about 0.02 USD at API prices each). A context is dropped only when it has gone cold and is above 200 000 tokens (after a checkpoint turn that writes memory), or when it reaches 300 000 tokens (raised from 100 000 and 180 000 on 2026-12-01; the model window is 1 000 000). No nightly refresh.
5. **A new context is one turn:** rules, index, sub-agents, open questions, what happened since Andrei's last message, the last 6 chat messages, and the message that caused it. It is created only when there is something to deliver.
6. The old thread archives itself after the checkpoint, so T3's lists do not fill up.

Result in the lab: 41% cheaper than the first design at the same recall (66 of 71 quiz facts, no decision lost), and more of his instructions reached the right sub-agent in the same turn (24 of 26 against 18 of 26). Estimated normal day of one agent: about 5 USD at API prices. Live check: HeartBit started a new context with these rules, migrated its old memory and answered "what did we do tonight" correctly in 26 s.

The lab itself used about 190 M input tokens (96% from cache) and 1.9 M output, about 130 USD at API prices, on Andrei's subscription.

## Open: Andrei's call

1. **RVN beyond the bridge.** The Crew RVN agent relays between Andrei and the existing orchestrator. Whether it should become the orchestrator itself is open.
2. **T3 idle compaction.** T3 compacts an idle thread when he opens it (`idleCompaction: onReturn`). Crew ignores those runs, but it changes an agent's context behind Crew's back. It is a global T3 setting; turning it off affects all his threads.
3. **Voice.** The RECAPP voice is used for now; pick a better Russian voice by listening to samples (ElevenLabs Voice Library, Gemini TTS, local Silero). The ElevenLabs Starter plan covers about 90 minutes of agent speech a month.

## Deferred

1. **Speech recognition upgrades:** Scribe realtime streaming (words while he speaks), Gemini transcription (cheaper), local GigaAM-v4, Apple on-device recognition in a native app (Andrei's idea for calls in the iPhone app, 2026-12-01: decide after the call-latency measurements show how much speech-to-text adds to a turn).
2. **Call latency:** a Claude turn takes seconds (2 to 4 s for a plain answer, much more with tool calls; a new context about a minute). Options: effort medium for super agents, a fast model that keeps the conversation going, streaming speech as the answer is written.
3. **Echo:** on laptop speakers the agent can hear itself; the browser's echo cancellation and Crew's echo guard help, headphones are safer. Needs a real check on his Mac.
4. **Phone:** decided 2026-12-01: a native iPhone app (see "iPhone app" above). Until it ships, the page works in a phone browser over Tailscale without notifications while closed.
5. **Secrets for sub-agents:** a T3 secret request appears in T3, not in Crew. Decide how he hands a token to a sub-agent from Crew.
6. **Usage visibility:** show the weekly Claude limit and Extra usage in Crew. Set a monthly cap on Extra usage in claude.ai.
7. **Dependency on T3 internals:** Crew reads T3's private database schema (T3 0.1.10) and settles threads through T3's private WebSocket command API. A T3 update may change either.
8. **Access:** the page has no login; anyone on the tailnet can open it (like T3's LAN mode). WebSocket connections from other websites are refused.
9. **Banners:** the page decides which banners belong to the call screen by keywords; a `scope` field from the server would be cleaner.
10. **Later features from the spec:** a live view of a sub-agent's browser with take-over for logins, RECAPP inside a call, voice memos from agents, connectors (Slack, Linear), other providers per sub-agent, a marketing super agent, a life super agent.
