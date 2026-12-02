# Super agents: a personal Grok Bot on Claude

Version 2, written on 2026-12-01. It replaces version 1 of 2026-11-30 (Telegram workers), which Andrei rejected after further discussion. Points marked **Open** are his to decide; points marked **Check** must be verified on claude-box before building on them. Anything this file does not settle is asked, not guessed. The feature-by-feature comparison with Grok Bot is in `GROK-BOT-FEATURES.md` next to this file.

## 1. What this is

A personal messenger on claude-box in which Andrei talks to a few **super agents**, in text, voice messages and calls, the way Grok Bot users talk to their bots. Each super agent runs the work of its area by itself, creating and steering its own sub-agents, which Andrei does not talk to. It runs on Claude, through his own Claude subscription. It is not a product: one user, no billing, no landing page.

The difference from what he has today in T3 Code: in T3 he follows many worker threads, closes them and opens new ones, and every one of them asks him questions as if he were still in its context. Here he has a handful of permanent contacts, each of which remembers its area, brings him up to speed before asking anything, and hides its workers.

## 2. Concepts

- **Super agent.** The key agent Andrei talks to, a kind of administrator of an area. Planned ones: RVN (his work), RECAPP, HeartBit, and one for his life in general. An area may have more than one: a business project could have one super agent for the product and a separate one for marketing. Each is a permanent contact: he never closes it or opens a new one.
- **Sub-agent.** A worker that a super agent creates for a piece of work and steers. Andrei sees that they exist (a list under the super agent: what each is doing, its status), can open one to look at it, but does not talk to it. All questions reach him only through the super agent.
- **Memory.** What a super agent knows about its area, kept in files, not in a chat context (section 5.1).

## 3. What Andrei wants

1. **A messenger with each super agent**, like Grok Bot: text, voice messages, and a call button. A super agent may call him itself, but only when it really needs him.
2. **No daily standup.** Questions arrive as messages with a notification; he answers when he has time.
3. **Hands-free when he wants it.** On the street, in the rain, he does not want to hold the phone and read. A call must work as a normal conversation with a friend while the work goes on in the background.
4. **Questions that bring him up to speed.** When he gets to a question, he has usually switched to other things and no longer remembers the context. Every question is asked the way a developer explains a finished feature to a CEO: what the task was, what was done, how it works now, what decision is needed, and what the agent recommends. Short, without technical depth, so that he can approve or ask for changes.
5. **Super agents that do not trip over their own context.** The current orchestrator threads are too simple: once the context grows, they forget important things. A super agent must stay alive indefinitely: when a task is closed, it keeps one line about it and drops the rest, and it never loses decisions.
6. **Routing.** From what he says, the super agent decides who carries that context: an existing sub-agent that already holds the topic, or a new one.
7. **Language per conversation.** Not always Russian; it depends on the topic and the thread.
8. **Desktop first, then the phone.** He told the version 1 thread to make it work on the desktop first. Native desktop and mobile apps come later, in the near future.
9. **Later:** a live view of a sub-agent's browser, so he can, for example, log into an account for it. RECAPP becomes part of a call later (the super agent shares its screen and plays a show when something has to be seen), not for every feature and **not now**.

He expects to discover the rest by using it, and to add it then.

## 4. Lessons from the discussion

1. **Do not trust an agent to know when it is unsure.** In one study of 361 OSWorld tasks, 64 of 71 failures ended with the agent claiming success. Use fixed checkpoints: confirm understanding and plan before long work, show the first visible result.
2. **The memory lives in files, never only in the chat.** Claude Code's automatic compaction cannot be steered reliably (community reports say it ignores custom instructions). CLAUDE.md and files survive compaction.
3. **Reports are decisions with evidence, kept short**, with what was done, what was done differently, what is not done or not verified, what the agent decided on its own, and the decisions it needs.
4. **Short voice.** Speaking is faster than typing; listening is slower than reading.
5. **Do not rebuild what exists.** Claude Code runs every agent; T3 Code already manages Claude sessions, worktrees and thread history on claude-box and has a CLI for it.
6. **This must not become "T3 with RECAPP bolted on".** Andrei rejected exactly that. What he uses is the messenger with super agents; T3 may be plumbing underneath, which he can open but does not have to.
7. **Stay small.** A version that works end to end first, then grow it with him. Extra ideas are offered in one line, not built.

## 5. How a super agent works

### 5.1 Memory and context

- Each super agent has a folder with its identity and rules (what it is responsible for, how Andrei wants things done) and its memory: decisions, one line per finished task, the list of open tasks with the sub-agent carrying each, and what changed since the last conversation with Andrei.
- Proposed design: **the identity is permanent, the context is not.** A conversation starts from a fresh context built from the memory files. When a topic closes, the super agent writes its line into memory and its context can be dropped. Nothing important is ever held only in the chat. **Check:** how to restart a T3-backed session with a fresh context (`t3_thread_send` has a `freshContext` option in the T3 tools; the `t3 thread send` CLI does not show one).
- Andrei can ask it what it knows, correct it and tell it to forget something.

### 5.2 Sub-agents and routing

- From what Andrei says, the super agent decides: continue with the sub-agent that holds this topic, or start a new one. When unsure, it asks one short question ("Is this about the mailing, or something new?").
- Sub-agents never ask Andrei directly. Their questions go to the super agent, which asks him in the format of 5.3, one task at a time.
- The super agent does not do the work itself, so that its own context stays small.
- A super agent notices sub-agents that are stuck or silent and tells him.

### 5.3 Questions and reports

- Every question stands on its own: which task, one or two sentences on where it is, the decision needed with the options, the recommendation (so that "yes" is enough), and what happens without an answer.
- One message, one task. Questions from different tasks are never mixed.
- Text in the conversation's language, plain, the most important thing first.

### 5.4 When it calls him

Only when work is blocked without him or something is urgent. Everything else is a message with a notification. **Open:** what counts as urgent.

### 5.5 What it may do on its own

Andrei's global rules apply (no PRs unless asked, nothing written on GitHub or sent to people on his behalf). For the rest, the version 1 thread proposed, and Andrei has not yet confirmed: work without confirmations, but ask before a push to main, a deploy or anything touching production, anything paid, deleting data or files outside its own checkout, any message to the outside world, and changing server settings. **Open.**

## 6. Voice

### 6.1 How the audio travels

Version 0 is a web app opened over Tailscale. The browser takes the microphone and streams the audio over a WebSocket (or WebRTC) to the server on claude-box, which runs streaming speech-to-text, gives the text to the super agent, turns the reply into speech, and streams the audio back. Alternatively the client recognises speech itself (Apple's on-device recognition in a future native app, or the browser) and sends only text: free and instant, quality depends on the device.

Measured on claude-box on 2026-11-28 with ElevenLabs: Scribe transcribed a sentence in about 0.45 s; Flash v2.5 spoke a sentence in about 0.3 s. Speech recognition and synthesis are not the slow part. **The slow part is the super agent's answer**: a Claude Code turn takes from several seconds to tens of seconds. A call therefore has the rhythm of talking to someone who thinks before answering, with a short "one moment, checking" when it needs longer. **Open:** whether that rhythm is acceptable, or whether a fast model should keep the conversation going while Claude works behind it (a fast model through an API costs per token, and Claude's subscription may not be used through a third-party voice service).

### 6.2 Cost

Prices read from vendor pages on 2026-11-28; this market changes often, re-check before choosing.

| Option | Speech to text | Text to speech | Russian | Note |
|---|---|---|---|---|
| ElevenLabs | Scribe v3 Live $0.22/hour | Flash v2.5 and v4 Turbo $0.04 per 1,000 characters (about 3 to 4 cents per minute of speech) | Yes | Key already on claude-box (`~/.recapp/elevenlabs.key`), Starter plan: about 80,000 Flash characters a month, roughly 90 minutes of speech. Andrei found its premade Russian voices bad |
| Google Gemini | gemini-3.5-transcribe about 0.3 cents per minute | flash-lite-tts about 0.9, flash-tts about 1.35 cents per minute; both double on 2027-01-01 | Yes | Free tier; TTS latency not measured |
| Deepgram | Nova-3 multilingual $0.0058/min | Aura-2 has no Russian | STT only | $200 free credit |
| Local on claude-box | GigaAM-v4 (Russian and English), Parakeet v3, Whisper large-v3-turbo | Piper (Russian, sounds synthetic), Silero (good Russian, non-commercial licence, fine for personal use), Qwen3-TTS (needs a GPU) | Yes | Free; 4 vCPU shared with other agents, no GPU |
| On the device (native app later) | Apple on-device recognition | System voices | Yes | Free and instant; voice quality is the system's |

Rough monthly cost at 30 minutes of calls a day, half of it the agent speaking (about 450 minutes of agent speech and 450 minutes of Andrei's speech a month): ElevenLabs about $18, Gemini about $5 now and about $10 after 2027-01-01, local or on-device $0. Real phone-network calls (Twilio and the like) would add per-minute charges and a number; calls inside the app over the internet do not need them. Voice is therefore not the expensive part; Claude usage is. **Note:** the version 1 thread found that Andrei's Claude account has Extra usage turned on, so work beyond the plan is billed in money; a monthly cap on it is advisable.

**Open:** provider. Recommendation: one voice adapter with ElevenLabs first (the key and the measurements exist), Gemini as the cheaper alternative, local recognition later; choose the Russian voice by listening to samples, not from the premade list.

### 6.3 Language

Speech recognition detects the language; the reply uses a voice for that language. Each conversation can have its own language.

## 7. Hard constraints

### 7.1 Claude subscription

Checked on Anthropic's own pages on 2026-12-02:

- **Allowed:** an end user signs in to the unmodified Claude Code binary with their own Claude subscription, "including where a platform hosts Claude Code" (Claude Code legal and compliance page).
- **Not allowed:** a product that offers Claude.ai login itself, routes requests through Free, Pro, Max or Ultra credentials on its users' behalf, or collects, stores or intermediates Claude.ai credentials or session tokens. A vendor may not pay for, resell or intermediate its users' Claude usage. Since 2026-11-12 the Usage Policy also bans services "that route requests through consumer subscriptions". One subscription serving several people is therefore never allowed.
- **Limits:** Agent SDK, `claude -p` and third-party app usage draw from the normal plan limits. The separate pool announced in May 2026 was paused on 2026-06-15 and is still paused. Advertised limits "assume ordinary, individual usage".
- **Open:** the Agent SDK overview still says "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products", and T3 drives Claude Code through the Agent SDK. Fine for Andrei's own use; ask Anthropic sales in writing before offering Crew to other people.
- **Regions:** Russia is not in Anthropic's supported regions.
- Every agent is the official, unmodified `claude` CLI, directly or through T3, signed in by its owner through Anthropic's own flow. No custom harness on the Agent SDK with the subscription. The voice service only transcribes and synthesises; it never calls Claude with the subscription.

### 7.2 Server (claude-box)

Andrei's global rules in `~/.claude/CLAUDE.md` apply in full. Most relevant: 4 vCPU, about 15 GB RAM, 48 GB disk shared with other agents; never touch ufw, Tailscale, sshd, `~/.ssh` or the `t3code` service; do not restart the server or T3; check ports with `ss -ltnp`; listen on `0.0.0.0` and give links as `http://claude-box:<port>`; secrets through the secret request tool, never printed or committed; code and commits in English, no code comments, no AI attribution; commit and push only when asked.

## 8. Facts about claude-box (checked 2026-11-30 and 2026-12-01)

- **T3 Code 0.1.10** runs as a user service on port 3773 and has a CLI at `/home/orchestrator/.t3/runtime/versions/0.1.10/t3`: `t3 thread list --project <id|path> --json`, `t3 thread start` (starts a thread in a project and prints its id), `t3 thread send <id> <message|-> [--wait] [--json]` (a busy thread gets the message as its next turn; with `--wait` it prints the reply, exit code 2 means the agent is waiting for an answer), `t3 thread show <id> --messages N --json`. Inside a T3 thread, `T3CODE_THREAD_ID` holds the thread id. **Check:** that a process outside T3 can use these without extra auth, and how a message sent this way appears in T3.
- **Claude Code 2.1.327.** Local sessions can message each other (`ListAgents`, `SendMessage`); `claude --bg` fails because no folder is trusted.
- **No desktop.** No display server runs and `DISPLAY` is empty; screenshots agents sent came from headless Chromium (Playwright). `Xvfb` is installed; no VNC server or noVNC. A live view of a sub-agent's browser later means a virtual screen with VNC and noVNC, or a stream of the browser through the Chrome DevTools screencast with input sent back.
- **RECAPP** is built in `~/.t3/projects/talkable`, but `/recapp` is not installed for this user (found by the version 1 thread). Not needed for version 0.
- **Claude plan:** Max with Extra usage on (found by the version 1 thread).

## 9. Version 0

A web app at `http://claude-box:<port>`, used from the MacBook first, then from the phone browser.

- Contacts list of super agents, each with its status and its sub-agents listed underneath (what each does, its status).
- A chat with each super agent: its messages, questions as cards with its recommendation and a "Yes" button, reports.
- A microphone for voice messages, recognised on the server.
- A call button for a voice conversation with the super agent (6.1).
- Sound and browser notification when a super agent needs him.
- At least two super agents (for example HeartBit and RECAPP), each able to start sub-agents, route to them, relay their questions in the 5.3 format, and keep its memory as in 5.1.

Acceptance, checked by Andrei on the MacBook:

1. He tells a super agent a task by voice. It answers with its understanding and plan, or with questions, in the 5.3 format.
2. It starts a sub-agent, which shows up under it with a status; he does not have to talk to the sub-agent.
3. A question from the sub-agent reaches him only through the super agent, with enough context that he can answer without remembering anything.
4. He answers by voice and the work continues.
5. In a call he can ask the super agent what is going on and get a short spoken answer in the conversation's language.
6. After a topic is closed and the context dropped, the super agent still knows what was decided and what was done (one line per task).
7. A restart of the app or the server loses neither a super agent nor its memory.

### Later, only with Andrei's go-ahead

The phone (PWA, then native apps with push), the super agent calling him, a live view of a sub-agent's browser with take-over for logins, voice answers in messages, RECAPP inside a call, connectors (Slack, Linear) per area, other providers per sub-agent.

## 10. Open questions

1. Version 1 thread's proposals for permissions, git and silence (5.5): accept?
2. What counts as urgent enough for a super agent to call him?
3. Call rhythm: is "it thinks a few seconds before answering" acceptable for version 0?
4. Voice provider and the Russian voice (6.2).
5. Sub-agents as T3 threads (visible in T3, worktrees for free) or plain Claude sessions managed by the app?
6. Which two super agents first, and what each one is responsible for.
7. Name.

## 11. Sources

- Claude Code channels (not used in version 2, kept for reference): https://code.claude.com/docs/en/channels
- Anthropic on subscriptions in third-party tools: https://code.claude.com/docs/en/legal-and-compliance , https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan , https://www.anthropic.com/legal/aup , https://code.claude.com/docs/en/agent-sdk/overview , https://www.anthropic.com/legal/supported-regions
- Auto-compaction ignoring custom instructions: https://claudeissues.com/issue/14160-feature-allow-custom-instructions-for-auto-compact-via-settings-or-claude-md
- Grok Bot docs: https://docs.x.ai/grok-bot/get-started , voice https://cursor.com/help/grok-bot/voice-chat , computer view https://docs.x.ai/grok-bot/computer-and-apps
- Agents claiming success on failures (CURA, OSWorld): https://arxiv.org/abs/2608.27808
- Voice prices and measurements: Andrei's memory note of 2026-11-28 on voice providers (vendor pages read that day)
- Market research behind the discussion: `/home/orchestrator/projects/recapp-market-research/reports/Autonomous AI worker market.md`
