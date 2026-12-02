# Crew v0: architecture and contracts

Read `SPEC.md` first (product intent). This file is the technical contract every implementer follows. If something here conflicts with SPEC.md, this file wins for implementation details; if something is missing, ask the coordinator instead of guessing.

## 0. Ground rules for all code

- Node 22 (installed through mise). Server code is TypeScript run directly by Node's built-in type stripping: **erasable syntax only** (no `enum`, no `namespace`, no constructor parameter properties, no decorators), relative imports with the `.ts` extension, ESM (`"type": "module"`).
- No code comments at all (Andrei's rule). No AI attribution anywhere.
- One `package.json` at the repository root for server, CLI, web and tests. Do not add dependencies without a real need; if you add one, say so in your report.
- `node:sqlite` (`DatabaseSync`) for all SQLite access. Run Node with `--no-warnings` to hide its experimental warning.
- Secrets are never printed, logged or written into the repo. The ElevenLabs key is read at runtime from `ELEVENLABS_API_KEY` or the file `CREW_ELEVENLABS_KEY_FILE` (section 3).
- Nothing about one person's install goes into the code, the shared rules or a default: their name, server, agents, paths and keys come from their settings (section 3). Andrei's own install is `profiles/andrei/` plus his `~/.config/crew/crew.env` (section 15). `README.md` is the install guide for anyone else and changes with the setup.
- Tests: `node --test` files under `test/` (server, CLI). Browser end-to-end tests with Playwright under `test/e2e/` (Playwright's Chromium is already in `~/.cache/ms-playwright`).
- Never touch the T3 service, its database (read-only access only), ufw, Tailscale, sshd. Never kill processes you did not start. Check a port with `ss -ltnp` before listening on it.

## 1. Shape

```
Browser (Mac, later phone)  ──WebSocket /ws──►  Crew server (Node, port 4830)
                                                   │  reads T3 state: ~/.t3/userdata/statev2.sqlite (read-only, polling)
                                                   │  writes through T3 CLI: t3 thread start / t3 thread send
                                                   │  ElevenLabs: speech-to-text, text-to-speech
                                                   ▼
                                          T3 Code (service, port 3773)
                                                   │ runs Claude Code sessions ("threads")
                         ┌─────────────────────────┴──────────────────────────┐
                 super agent thread (one current per agent)          sub-agent threads (worktrees)
                 cwd = the area's existing T3 project root           started by Crew on the super agent's request
                 talks to Crew through the `crew` CLI (Bash)          never talk to Andrei; their turn-end text is
                                                                      forwarded by Crew to their super agent
```

- **Super agents** are permanent. Each has a folder `~/crew/agents/<id>/` (outside every repository) with `RULES.md` (identity + shared rules, rendered by Crew) and `memory/`. Its Claude session is a T3 thread in the area's existing T3 project (HeartBit, recapp, RVN, yourproblemsuka-ai, Claude Workers, chats). The thread is disposable: when the context is refreshed, Crew starts a new thread whose first message rebuilds the context from the rules, the memory files and the recent chat.
- **Sub-agents** are T3 threads started by Crew in the area's project, in a new git worktree where the project is a git repository.
- **Linked threads** are T3 threads started outside Crew (by another thread with `t3_thread_launch`, such as the RVN orchestrator's leads, or linked by hand with `crew sub link`) that Crew follows for a super agent like a sub-agent: listed, turn ends forwarded, watched. Crew never writes to them, resumes, settles or archives them (sections 9 to 11).
- **Crew server** is the glue: it owns the chat history Andrei sees, routes his messages to the right thread, detects when threads finish turns, forwards sub-agent results to the super agent, runs calls, refreshes contexts and runs the watchdog.

## 2. Repository layout

```
package.json              scripts: start, dev, build, test, test:e2e, typecheck
tsconfig.json
README.md                 install guide for a new owner on their own server
config/crew.env.example   the settings file a new install starts from (section 3)
config/agents.example.json  the agents file a new install starts from
config/agent.example.md   an area file (identity) a new install starts from
config/voices.json        the voice catalogue (section 12.2)
config/super-agent.settings.json  Claude Code settings of the lighter provider instance (section 15)
agents/SHARED.md          rules every super agent follows (rendered into RULES.md), shared by every install
agents/SUBAGENT.md        preamble prepended to every sub-agent brief, shared by every install
profiles/andrei/          Andrei's install: agents.json and one area file (identity) per agent
server/main.ts            entry point
server/config.ts          env and paths
server/store.ts           Crew database
server/t3/read.ts         read-only queries on T3's database
server/t3/cli.ts          T3 CLI wrapper
server/t3/organize.ts     settles a thread through T3's own command API (section 4.1)
server/t3/fake.ts         in-memory fake T3 (same interface) for tests and UI development
server/agents.ts          super agent registry, folders, outbox delivery, bootstrap, drops and keep-alive
server/context.ts         the pure decision: keep-alive, checkpoint, prepare or drop
server/protocol.ts        header time stamps, the topic line, Crew's own messages
server/subagents.ts       sub-agent start, send, list; linking threads started outside Crew
server/supervisor.ts      polling loop: run completion, forwarding, statuses
server/settler.ts         keeps Crew's T3 threads settled (section 10, step 8)
server/watchdog.ts        30-minute health pass
server/api.ts             HTTP API used by the `crew` CLI
server/files.ts           files Andrei attaches: storage under CREW_HOME/files, image type and size from the bytes, claims, pruning (section 13.3)
server/ws.ts              browser WebSocket protocol
server/http.ts            HTTP server: static web build, /healthz, /api, /ws upgrade
server/push/policy.ts     the pure push policy: which frame makes which push, suppression, badge, frame validation (section 16)
server/push/apns.ts       APNs client: HTTP/2 sessions, ES256 JWT
server/push/push.ts       push service: watches broadcasts, devices, badge debounce, token cleanup, test push
server/push/keys.ts       .p8 handling: normalize a pasted key, check EC P-256, public key fingerprint
server/voice/provider.ts  VoiceProvider interface, ElevenLabs implementation, fake implementation
server/voice/call.ts      CallManager
server/voice/voices.ts    voice catalogue, random pick, preview
server/voice/cache.ts     audio cache of fixed phrases
server/voice/stream.ts    prefetching of streamed speech
server/voice/wav.ts       PCM to WAV
cli/crew.ts               the `crew` command (symlinked to ~/.local/bin/crew)
web/                      Vite + React + TypeScript single-page app (vite root = web/)
web/src/audio/            browser audio: VAD capture, WAV encoding, playback queue, ringtone, voice-message recorder
deploy/crew.service       systemd user unit
deploy/crew-apns.conf.example  systemd drop-in with the APNs settings (section 16, Turning push on)
scripts/install-apple-key.ts   installs an Apple .p8 key (APNs or App Store Connect) under ~/.config/crew/keys
scripts/asc.ts            App Store Connect API: apps, latest builds (section 15)
test/                     node --test tests
test/e2e/                 Playwright tests
```

## 3. Configuration

`server/config.ts` exports one object built from env with these defaults.

Settings file: at start the server (`server/main.ts`) and the `crew` CLI read `<CREW_CONFIG_DIR>/crew.env` (default `~/.config/crew/crew.env`, `KEY=value` lines, `node:util` `parseEnv`) into the process environment; a variable already set in the environment wins, and `CREW_CONFIG_DIR` itself is never taken from the file. No file is fine. `createApp` and `loadConfig(env)` never read it, so tests see only the env they pass. The folder is the install: `crew.env`, `agents.json` with the area files next to it, `keys/`. The log line on start names the owner and the settings file.

| Key | Env | Default |
|---|---|---|
| configDir | `CREW_CONFIG_DIR` | `~/.config/crew` |
| ownerName | `CREW_OWNER_NAME` | `Owner`. The owner's name in every header line, the bootstrap's section titles, the rules (`{{owner}}`), Crew's own messages to agents, the reserved sender names of `crew notify` and the CLI help. One line: `[`, `]`, `·` and line breaks become spaces, at most 40 characters |
| home | `CREW_HOME` | `~/crew` |
| host | `CREW_HOST` | `0.0.0.0` |
| port | `CREW_PORT` | `4830` |
| t3Home | `T3_HOME`, else `T3CODE_HOME` | `~/.t3` |
| t3Bin | `T3_BIN` | the newest `<t3Home>/runtime/versions/<version>/t3` (numeric version order), else `t3` on `PATH`; read at start, so a T3 update is picked up by the next restart |
| t3Db | `T3_DB` | `<t3Home>/userdata/statev2.sqlite` |
| t3Mode | `CREW_T3` | `real` (`fake` = in-memory fake T3) |
| voiceMode | `CREW_VOICE` | `elevenlabs` (`fake` = fake provider) |
| voiceId | `CREW_VOICE_ID` | `SAz9YHcvj6GT2YYXdXww` (River); used only when an agent has no voice (empty catalogue) |
| ttsModel | `CREW_TTS_MODEL` | `eleven_v4_turbo` (streamed) |
| ttsFallbackModel | `CREW_TTS_FALLBACK_MODEL` | `eleven_flash_v2_5` (used when `ttsModel` fails) |
| voicesFile | `CREW_VOICES` | `config/voices.json` in the repo |
| sttModel | `CREW_STT_MODEL` | `scribe_v3` (the full request, used when live transcription is off or fails) |
| sttLiveModel | `CREW_STT_LIVE_MODEL` | `scribe_v3_live` (live transcription while he speaks; `off` turns it off) |
| speechRate | `CREW_SPEECH_RATE` | `1.5`: the page plays call speech and voice previews this many times faster, pitch kept (section 14); clamped to 1.0–2.0, not a number → `1.5`. Only the default: once Andrei sets the speed in the page's settings, the stored value (`settings` table, section 5) wins |
| pollMs | `CREW_POLL_MS` | `1500` |
| callPollMs | `CREW_CALL_POLL_MS` | `250`: during an active call the caller's thread is polled this often for finished runs (`0` or not below `pollMs` turns it off) |
| callFreshTokens | `CREW_CALL_FRESH_TOKENS` | `80000`: when Andrei calls an agent whose context is larger, Crew starts a fresh context before the greeting (section 12) |
| effortTurn | `CREW_EFFORT_TURN` | on; `0` turns off the `[Crew · effort]` turn after a bootstrap (section 8.1) |
| capTokens | `CREW_CAP_TOKENS` | `300000`: a context this large is refreshed even while warm (after a prepare turn) |
| provider | `CREW_PROVIDER` | empty = `claudeAgent`. The T3 provider instance super agent threads start on (`t3 thread start --provider`), and the `instanceId` their rules and the `[Crew · effort]` turn use with `t3_thread_configure`. Sub-agents always start on `claudeAgent`. Meant for a Claude instance whose launch arguments are `--settings <repo>/config/super-agent.settings.json`: no Artifact or Workflow tools, no bundled or claude.ai skills, no claude.ai connectors, no plan mode, cron or AskUserQuestion (measured in the RVN folder: a plain start 45.8k → 21.0k tokens) |
| bgModel | `CREW_BG_MODEL` | `claude-sonnet-5-5`: the model `crew bg` jobs start on (a slug, or `sonnet`/`haiku`/`opus`/`fable`), on `claudeAgent` (section 9) |
| bgEffort | `CREW_BG_EFFORT` | `low`: their effort (also for `crew bg --model sonnet\|haiku`; `opus` and `fable` run at `medium`) |
| startWarnTokens | `CREW_START_WARN_TOKENS` | `70000`: a new context whose first turn is larger leaves a notice in the agent's chat (8.1, start cost) |
| idleDropTokens | `CREW_IDLE_DROP_TOKENS` | `200000`: a context this large is dropped when the conversation goes cold; a smaller one is kept |
| keepWarmMs | `CREW_KEEP_WARM_MS` | `10800000` (3 h after the last real turn Crew keeps the prompt cache alive) |
| keepAliveEveryMs | `CREW_KEEPALIVE_MS` | `3000000` (50 min between keep-alive messages; must stay below the cache lifetime) |
| tailMessages | `CREW_TAIL` | `6` chat messages pasted into a bootstrap |
| timezone | `CREW_TZ` | `UTC` (time zone of the stamps in header lines; an unknown zone falls back to UTC) |
| quietHours | `CREW_QUIET_HOURS` | empty; e.g. `23-07` in `timezone`: no keep-alive in these hours |
| watchdogMs | `CREW_WATCHDOG_MS` | `1800000` |
| agentsFile | `CREW_AGENTS` | `<configDir>/agents.json`; a relative path is taken from the repo. A missing file stops the start: `no agents file at <path>: copy config/agents.example.json there …` |
| rulesDir | `CREW_RULES_DIR` | `agents` in the repo (`SHARED.md`, `SUBAGENT.md`) |
| elevenLabsKeyFile | `CREW_ELEVENLABS_KEY_FILE` | `<configDir>/keys/elevenlabs.key`; `ELEVENLABS_API_KEY` wins over the file |
| allowedOrigins | `CREW_ALLOWED_ORIGINS` | none: comma-separated origins (trailing `/` dropped, case ignored) a browser may open `/ws` from, besides no `Origin`, the request's own host and `localhost`/`127.0.0.1`/`[::1]`; any other origin gets `403` (event `ws-origin-rejected`) |
| apnsKeyFile | `CREW_APNS_KEY_FILE` | none: path to the APNs auth key (`AuthKey_<id>.p8`); read when the first push is sent, never logged |
| apnsKeyId | `CREW_APNS_KEY_ID` | none: the key id (JWT header `kid`) |
| apnsTeamId | `CREW_APNS_TEAM_ID` | none: the Apple team id (JWT claim `iss`) |
| iosBundleId | `CREW_IOS_BUNDLE_ID` | `dev.aiadevs.crew`: `apns-topic`; VoIP pushes use `<bundleId>.voip` |
| apnsHost | `CREW_APNS_HOST` | none: overrides both APNs hosts (tests; `http://` means HTTP/2 without TLS) |

Push to the iPhone app is on only when `apnsKeyFile`, `apnsKeyId` and `apnsTeamId` are all set (section 16).

The agents file (Andrei's is `profiles/andrei/agents.json`):

```json
[
  { "id": "heartbit", "name": "HeartBit", "projectRoot": "/home/orchestrator/projects/heartbit", "identity": "heartbit.md", "worktrees": true },
  { "id": "recapp", "name": "RECAPP", "projectRoot": "/home/orchestrator/.t3/projects/talkable", "identity": "recapp.md", "worktrees": true, "connectors": ["Figma"] },
  { "id": "rvn", "name": "RVN", "projectRoot": "/home/orchestrator/projects/rvn", "identity": "rvn.md", "worktrees": false, "connectors": ["Slack", "Figma"], "linkLaunched": true },
  { "id": "yourproblemsuka", "name": "Yourproblemsuka", "projectRoot": "/home/orchestrator/.t3/projects/yourproblemsuka-ai", "identity": "yourproblemsuka.md", "worktrees": false },
  { "id": "claude-workers", "name": "Claude Workers", "projectRoot": "/home/orchestrator/projects/claude-workers", "identity": "claude-workers.md", "worktrees": true },
  { "id": "chats", "name": "Chats", "projectRoot": "/home/orchestrator/chats", "identity": "chats.md", "worktrees": false }
]
```

`identity` is the agent's area file: relative to the agents file when that file exists there, else relative to the repo, or absolute; default `agents/<id>.md`. `projectRoot` may start with `~/`.

Crew reads this file only at start. A new agent appears after a restart of `crew.service`: Crew adds its row to the store, creates `~/crew/agents/<id>/` with its `RULES.md` and the starting memory files, and gives it a voice no other agent has (Andrei can change it in the page). Its first T3 thread starts with the first message to it. Its avatar and call figure are `web/src/brand/art/<id>-avatar.svg` and `<id>.svg` (section 14), built from `design/brand/birds-v2/` (its README, "The mix set"); without them the page shows initials.

`linkLaunched` (optional, `true` for RVN only): Crew follows every thread another thread launches in the agent's project (T3's `t3_thread_launch`, which is how the RVN orchestrator starts one lead thread per ticket) as a linked thread of that agent (section 10, step 2a).

`connectors` (optional) lists the claude.ai connectors the agent's project keeps. Claude Code switches connectors per project folder only, so on every start Crew writes `deniedMcpServers` entries `claude.ai <name>` for the other known connectors (`server/connectors.ts`) into `<projectRoot>/.claude/settings.local.json`, keeping every other key and entry, and adds that file to the repository's `.git/info/exclude`. Without `connectors` Crew removes the entries it wrote. Every thread in that project folder gets the same set, Andrei's own included.

Files under `CREW_HOME`: `crew.sqlite`, `cli-token` (random, mode 600, created on first start), `files/<fileId>/<name>` (attachments, section 13.3), `agents/<id>/RULES.md`, `agents/<id>/memory/` with `index.md`, `decisions.md`, `log.md`, `tasks/`, `closed/`, and `audio-cache/`.

Memory files are created on the first start when missing and never overwritten: `index.md` with the headings `# Index`, `## Standing rules`, `## Open tasks`, `## Now`, `## Where the rest is` and under the last one the line "tasks/<slug>.md: one open task each. closed/<slug>.md: closed tasks. log.md: one line per closed task. decisions.md: decisions about the whole area."; `decisions.md` and `log.md` with a heading only. v0 files (`handoff.md`, `tasks.md`, `notes.md`) are left in place; while any of them exists, every bootstrap carries the line "Old memory files handoff.md, tasks.md, notes.md, decisions.md, log.md are in the folder: move their content into the new layout in this turn, then delete handoff.md, tasks.md and notes.md." The cache lifetime is not configured: it is read from T3 (section 4).

## 4. T3 adapter

One interface, two implementations (`server/t3/read.ts` + `server/t3/cli.ts` combined behind it, and `server/t3/fake.ts`).

```ts
type RunStatus = "queued" | "starting" | "running" | "completed" | "failed" | "interrupted" | "cancelled" | "rolled_back" | string;
type T3Run = { runId: string; threadId: string; ordinal: number; status: RunStatus; requestedAt: string; completedAt: string | null };
type T3Message = { id: string; threadId: string; runId: string | null; role: "user" | "assistant" | string; text: string; createdAt: string; streaming: boolean };
type T3Thread = { threadId: string; projectId: string; title: string; model: string; worktreePath: string | null; branch: string | null; link: string; settled: "settled" | "active" | null; limitAutoResume: boolean };
interface T3 {
  thread(threadId: string): T3Thread | null;
  runs(threadId: string, afterOrdinal?: number): T3Run[];
  latestRun(threadId: string): T3Run | null;
  messages(threadId: string, opts?: { runId?: string; afterCreatedAt?: string; limit?: number }): T3Message[];
  finalAssistantText(runId: string): string | null;
  contextTokens(threadId: string): { used: number; max: number } | null;
  cacheExpiresAt(threadId: string): string | null;
  lastActivity(threadId: string): { at: string; text: string } | null;
  pendingRequests(threadId: string): { id: string; kind: string; createdAt: string; payload: unknown }[];
  backgroundTasks(threadId: string): number;
  projectIdForRoot(root: string): string | null;
  startThread(input: { projectRoot: string; message: string; title: string; model?: string; provider?: string; effort?: string; worktreeBase?: string; branch?: string }): Promise<{ threadId: string; runId: string; link: string; selectionError?: string }>;
  send(threadId: string, message: string): Promise<{ runId: string; delivery: string }>;
  steer?(threadId: string, message: string): Promise<{ runId: string }>;
  restart?(threadId: string, targetRunId: string, message: string): Promise<{ runId: string }>;
  stop?(threadId: string, reason: string): Promise<void>;
  archive?(threadId: string): Promise<void>;
  settle(threadId: string, expectedLatestRunId: string): Promise<void>;
}
```

Facts verified on claude-box on 2026-12-01 (T3 0.1.10):

- Read-only open works while T3 runs: `new DatabaseSync(path, { readOnly: true })`. Open once, keep open, query on every poll. Never write.
- Tables: `orchestration_v2_projection_threads` (thread_id, project_id, title, payload_json with `modelSelection`, `worktreePath`, `branch`, `lineage.parentThreadId`), `orchestration_v2_projection_runs` (run_id, thread_id, ordinal, status, requested_at, completed_at), `orchestration_v2_projection_messages` (message_id, thread_id, run_id, role, streaming, created_at, payload_json with `text`), `orchestration_v2_projection_provider_turns` (thread_id, ordinal, status, payload_json with `tokenUsage: { usedTokens, maxTokens }` = current context size), `orchestration_v2_projection_runtime_requests` (thread_id, kind `command`/`user_input`, status, payload_json), `projection_projects` (project_id, title, workspace_root, deleted_at).
- Run statuses seen: completed, failed, interrupted, cancelled, rolled_back, running. Treat anything not terminal as active.
- The final answer of a turn is the last `assistant` message with that `run_id` (earlier assistant messages in the same run are narration and must be ignored).
- Thread link: `https://app.t3.codes/threads/<environment-id>/<encodeURIComponent(threadId)>`, environment id in `~/.t3/userdata/environment-id`. `t3 thread send --json` also returns `link`.
- CLI: `t3 thread start <projectRoot> - --title <t> --json [--model <slug>] [--worktree <base> --branch <name>]` with the message on stdin, returns `{threadId, runId, status, ...}` (without `--wait` it returns at once). `t3 thread send <threadId> - --json` (message on stdin) returns `{threadId, link, messageId, runId, status, delivery}`; a busy thread gets the message as its next turn. Each CLI call costs about 1.8 s of CPU, so the CLI is used only to write, never to poll. About 1.45 s of each call is loading the `t3` binary before it reads stdin, so while the command API (4.1) is not working and a call is active, Crew keeps one `t3 thread send --json <threadId> -` process per calling agent already started and waiting on stdin (`prewarmSend`); the next send to that thread writes its message there and returns in about 0.3 s instead of 1.75 s. A used process is replaced at once; the warm process is killed when the call ends, the agent's thread changes, after 10 minutes unused, or on shutdown. A killed process or one whose stdin closes empty sends nothing.
- Threads started this way run in runtime mode `full-access`. Effort (verified 2026-12-01 on the Claude processes' `--effort` argument): `t3 thread start --provider --model` records the selection without options (the CLI has no effort flag), and T3 then uses the model catalog's default effort, which is `medium` for Opus 5.5 and Fable 5.2. Without `--provider/--model` T3 uses the project's default selection (`projection_projects.default_model_selection_json`), else `defaultModelSelection` in `settings.json` (Andrei's: Opus 5.5, `xhigh`), options included. A selection changed later with `thread.model-selection.set` is applied by T3 inside the running process from the next turn on; the run already started keeps the effort it was launched with. Model slugs: `claude-opus-5-5`, `claude-fable-5-2`.
- `startThread` with `effort` (sub-agents always pass `xhigh`) creates the thread through the command API (section 4.1) instead of the CLI, so the first turn already runs at that effort: for a worktree start Crew first adds the worktree itself as T3 does (`git branch <branch> <base>`, `git worktree add <~/.t3/worktrees>/<project folder name>/<branch with / as -, at most 23 bytes>-<16 hex>`; no project has worktree setup scripts), then dispatches `thread.create` (thread id `crew:<uuid>`, `modelSelection` `{instanceId, model, options: [{id: "effort", value}]}`, `runtimeMode` `full-access`, `interactionMode` `default`, `branch`, `worktreePath`, `createdBy` `user`, `creationSource` `server`) and `message.dispatch` (`messageId` `crew:<uuid>`, `dispatchMode` `start_immediately`), and finds the run by its `userMessageId` (up to 10 s). If `thread.create` is refused, the worktree and branch Crew added are removed and the CLI start below is used, with the refusal in `selectionError` (event `subagent-effort-failed`). If the thread exists but `message.dispatch` fails without a run, the brief goes with `t3 thread send`. Verified live on 2026-12-01: a worktree thread created this way ran its Claude process with `--effort=xhigh` from the first turn.
- CLI fallback: when T3's default for that project equals the wanted selection, Crew starts without `--provider/--model` (first turn at that effort, recorded with its options); otherwise it passes them and then sends `thread.model-selection.set`, which T3 applies from the next turn on. Super agents pass no `effort`: they are meant to run at `medium` (the `[Crew · effort]` turn).
- CLAUDE.md `@imports` of files outside the project are not loaded in T3 threads, which is why rules are delivered in the bootstrap message.
- Inside a T3 thread the env var `T3CODE_THREAD_ID` holds the thread id, and `~/.local/bin` is on `PATH`.
- `cacheExpiresAt()` returns `tokenUsage.promptCacheExpiresAt` of the thread's latest provider turn (the cache lifetime is one hour, `promptCacheTtlMs` 3 600 000). T3 stops a thread's Claude process after 30 idle minutes; the next message restarts it and the cache survives. An archived thread rejects `t3 thread send`; T3 0.1.10 has no CLI command for archiving or settling (section 4.1).
- Implementation extras used by Crew: `thread()` also returns `createdAt`, `archivedAt`, `deletedAt`; `runUserText(runId)`, `runActivity(runId)` (newest reasoning or assistant turn item of a run), `latestTurnItem(runId)` (the newest turn item of a run of any type, `ordinal DESC LIMIT 1` on the run/ordinal index: `{ type, status, at, toolName, command, path }`, where `at` is the item's `startedAt` or else its `updated_at`, `command` is `input` when it is a string (`command_execution`), and `path` is `fileName` (`file_change`) or `input.file_path` / `input.notebook_path` / `input.path` (file tools); section 17.3), `interruptReason(runId)`, `findThread({ projectRoot, title, since })`, `launchedThreads({ projectRoot, since })`.
- Turn item shapes seen in `payload_json` (2026-12-02): `command_execution` `{ input: "<the shell command>", status }`; `dynamic_tool` `{ toolName, input: {…} }` for `Read` (`input.file_path`), `ToolSearch`, `SendMessage`, `Skill`, every MCP tool (`mcp__t3-code__t3_thread_send`, `mcp__t3-code__t3_thread_organize`, `mcp__t3-code__delegate_task`, …); `file_change` `{ fileName, diffStr }` (Claude's Edit and Write); `web_search` `{ patterns, results }`; `subagent` `{ title, origin: "provider_native" | "app_owned", childThreadId, prompt, result }`; `reasoning` and `assistant_message` `{ text }`; also `user_message`, `checkpoint`, `notification`, `error`, `compaction`, `run_interrupt_request`/`_result`. T3's Claude sessions have no Grep, Glob or WebFetch items (searching runs through `command_execution`).
- Launched threads (verified on claude-box on 2026-12-01 against all 657 threads): a thread another thread started with the MCP tool `t3_thread_launch` (ids `mcp:launch:<hex>`) is top level (`payload_json.lineage.parentThreadId` null) and the `user_message` turn item of its first message carries `senderThreadId`, the launching thread. Threads the CLI starts (`mcp:<uuid>`, Crew's super agents), Crew's command-API threads (`crew:<uuid>`), Andrei's own (`<uuid>`, `creationSource` `web`/`mobile`) have no `senderThreadId`; `delegate_task` children and native sub-agent threads have a `parentThreadId`. `launchedThreads()` returns the open (not archived or deleted) top-level threads of that project created since `since` whose first user message has a `senderThreadId`, oldest first, with `launcherThreadId`; it uses the project and user-message indexes (about 1 to 5 ms on the live database).

### 4.1 Settling threads

Settled threads leave the active part of T3's thread list, so Crew settles its own threads after every turn; it never archives a thread that is still in use. Linked threads (section 5) are not Crew's and are never settled: settling would stop their PR watches and background tasks. Facts verified on claude-box on 2026-12-01 (T3 0.1.10):

- A thread's `payload_json` has `settledOverride` (`"settled"`, `"active"` after an un-settle in T3, or `null`), `settledAt` and `limitRecovery { autoResume }`. `T3Thread.settled` and `T3Thread.limitAutoResume` read them.
- Every new message (including `t3 thread send`) sets `settledOverride` back to `null` and wakes a snoozed thread, so a thread shows up again while it works. T3 refuses `thread.settle` while a run is preparing, starting, running, waiting or queued, or a non-message request is pending. With `expectedLatestRunId` it also refuses when another run arrived since: Crew passes the run it saw, so a settle never hides a newer message.
- Settling detaches the thread's live provider session: T3 stops the Claude Code process, which kills its background shell commands and Monitors, so their completion notifications never arrive and the thread sleeps until its next message (seen on 2026-12-01: two sub-agents waiting on a background e2e run were settled 5 s after their turn and never woke). T3 lists a thread's running background tasks in `orchestration_v2_projection_provider_threads.payload_json.pendingBackgroundTasks` (one entry per task, with `taskId`, `command`, `kind`; removed when the task ends). `T3.backgroundTasks(threadId)` counts them across the thread's provider threads, and the settler leaves a thread alone while that count is above zero, at most `BACKGROUND_CAP_MS` (60 minutes) after its turn ended, so a stuck task cannot keep it in the list for ever.
- Settling stops PR watches, turns off usage-limit auto-resume and blocks T3's restart continuation; it runs project scripts with `runOnSettle` and closes terminals with `stopOnSettle` (no project has either), and lets storage cleanup remove worktrees of settled threads when `storageCleanup.worktreeSettledAfterDays` is set (it is not). Sub-agent threads of a sub-agent (`delegate_task`, native sub-agents) are not in T3's list anyway.
- The CLI has no settle command, and the HTTP MCP endpoint (`/mcp`) refuses `t3_thread_organize` on full-access threads for a session issued with `t3 auth session issue` (its runtime-mode ceiling is `approval-required`). What works is the command API T3's own UI uses: `T3Organizer` issues a bearer session once (`t3 auth session issue --ttl=1d --label=Crew --scope=orchestration:read --scope=orchestration:operate --json`, renewed an hour before it expires and the old one revoked; it lives only in Crew's memory, so a restart leaves the old one to expire within a day), takes a ticket with `POST /api/auth/websocket-ticket/rpc` (bearer), opens `ws://<origin>/ws?orchestrationProtocol=2&wsTicket=<ticket>` (origin from `server-runtime.json` next to the database), sends `{"_tag":"Request","id":"1","tag":"orchestration.dispatchCommand","payload":{"type":"thread.settle","commandId":"crew:settle:<uuid>","threadId":…,"expectedLatestRunId":…},"headers":[]}` and waits up to 15 s for `{"_tag":"Exit","requestId":"1","exit":{"_tag":"Success"|"Failure",…}}`. A 401 on the ticket replaces the session once. Requests are serialized.
- The fake T3 has `settle()` with the same refusals and `unsettle()`; `send()` resets `settled` to `null`; `archive()` sets `archivedAt` and refuses a missing thread.
- Sending, steering and stopping use the same command API (checked against the live T3 on 2026-12-01 with throwaway threads, archived after):
  - `send` dispatches `message.dispatch` `{ threadId, messageId: "crew:<uuid>", text, attachments: [], createdBy: "user", creationSource: "server", modelSelection?, dispatchMode: { type: "queue_after_active" } }` instead of `t3 thread send` (78 to 510 ms instead of 1.7 to 3 s). The run is found by its `userMessageId` (polled every 50 ms for up to 3 s). Sends and steers do not wait in the queue the other commands share (settles, creates, stops): a burst of settles while T3 is slow once held a `crew sub send` for about 200 s (2026-12-01). A send has 3 s in all; if the request never left Crew (no session, ticket or connection in time: `T3NotSentError`) or T3 refused it, the CLI sends it; if it left but no answer came, Crew looks for that message's run for 1 s and otherwise reports the failure instead of sending a second copy (the outbox retries it later and recognises a copy that did arrive). After a transport failure the next sends go straight to the CLI for 30 s. Session issuing is shared by commands running at the same time. A transport failure (no connection, no answer) marks the channel unhealthy until the next command succeeds (`T3Organizer.healthy`); only then does a call keep a warm CLI process (section 4).
  - Images (added 2026-12-02, checked against the live T3 0.1.10 code and its WebSocket): T3's own app first stores pictures with the RPC `assets.persistChatAttachments` `{ threadId, messageId, attachments: [{ type: "image", name, mimeType, sizeBytes, dataUrl }] }` (scope `orchestration:operate`, which Crew's session has; it writes `~/.t3/userdata/attachments/<thread id with : as ->-<uuid>.<ext>` and answers `{ attachments: [{ type: "image", id, name, mimeType, sizeBytes }] }`), then sends `message.dispatch` with those stored attachments; Claude gets them as images in the user message. Crew does the same on the same connection for every image of Andrei's message that the model can take in any conversation (PNG, JPEG, GIF, WebP, at most 3.75 MB, so its base64 stays under the API's 5 MB, and at most 2000 px a side, the API's limit once a conversation holds more than 20 images): request `persist` first, then the dispatch with T3's answer as `attachments`; the send limit is 20 s instead of 3 s when images go with it. If T3 refuses the store, the message goes without them. The CLI cannot carry attachments, so a send by the CLI (and a new context's first message, which starts by the CLI) carries only the `(attached: …)` lines; the rules tell the agent to open such a path with Read. Every send with images logs `images-attached` or `images-path-only` (with T3's reason).
  - Effort on every message: every message Crew sends to a super agent on the default Opus model carries `modelSelection` `{ instanceId: <provider>, model, options: [{ id: "effort", value: "medium" }] }`, calls included, so the thread runs at medium whatever was set on it before; a Fable agent's messages carry none. A steered message keeps the running turn's. Effort low in calls was tried and cancelled by Andrei on 2026-12-01: it saved about 0.5 s to the first words while call quality dropped (eval 4.25 → 3.33: it claimed to have asked a worker and had not, and skipped a card). Measured on the way: switching effort between turns does not break the prompt cache (with ~118k tokens cached, a turn after a switch wrote 21–26 new cache tokens, the same as without a switch).
  - Steer, as T3's own app sends a message typed while the agent works (its client: `deliveryIntent` `"steer"` with `dispatchMode` `start_immediately`; the server turns it into `steer_active` on the running run): the message is attached to the running run and reaches the agent at once. Checked: during plain writing the reply was cut off and the new words answered 5.5 s after the steer, in the same run; during a tool call the words arrived when the tool returned. Usually T3 creates no run of its own for a steered message: the message is attached to the running run (seen in a live call on 2026-12-02). Crew then counts it as delivered (`steer` event with `runId: null`, no `sends` row) and tells the CallManager the words were merged into the running turn, which therefore waits for no separate answer. Until 2026-12-02 Crew took a missing run as a failure and sent the words again as a normal message, so the agent got them twice (once in the turn, once as a queued turn it answered with `(silent)`), and the call stayed on "thinking". A steer is sent again by the CLI only when the request never reached T3 or T3 refused it; when the answer is lost, Crew looks for the message in T3 and counts it as delivered if it is there. Sometimes T3 does record a placeholder run for the steered message that ends `cancelled` at once; Crew records it in `sends` with `payload.steeredInto` (the run it went into) and the supervisor closes it quietly (no notice, no re-send; in a call it counts as answered with `(silent)`).
  - `message.dispatch` with `dispatchMode: { type: "restart_active", targetRunId }` and `deliveryIntent: "restart"` (not used by Crew yet) interrupts the running turn (it ends `interrupted` in about 0.8 s) and starts a turn with the new message (its provider turn starts about 2 s later). `thread.stop` `{ threadId, reason }` (what T3's stop button sends) ends the running turn in about 0.5 s (not used by Crew yet).
  - `thread.archive` `{ threadId }` (command id `crew:archive:<uuid>`) archives a thread: `archive?(threadId)` on the adapter. Crew uses it only for a `crew bg` job whose turn has ended (section 10).

The fake T3 keeps threads, runs and messages in memory, accepts `startThread`/`send`, and lets tests script replies: `fake.reply(threadId, text, status?)` completes the oldest active run with that final text; `fake.autoReply = (threadId, userText) => string | null` answers automatically after a short delay. In `CREW_T3=fake` mode the server uses it with an autoReply that echoes a plausible answer, so the UI can be developed without Claude.

## 5. Crew store (`CREW_HOME/crew.sqlite`)

```sql
agents(id TEXT PRIMARY KEY, name TEXT, current_thread_id TEXT, model TEXT, reset_requested_at TEXT, reset_reason TEXT, prepare_run_id TEXT, last_nightly_date TEXT, created_at TEXT, updated_at TEXT,
       read_message_id INTEGER, stale INTEGER, last_real_turn_at TEXT, last_andrei_at TEXT, last_keepalive_at TEXT, voice_id TEXT, alias TEXT, persona TEXT, pinned_at TEXT, delivered_up_to INTEGER, read_up_to INTEGER)
agent_threads(thread_id TEXT PRIMARY KEY, agent_id TEXT, started_at TEXT, ended_at TEXT, reason TEXT)
messages(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, role TEXT, kind TEXT, body_json TEXT, created_at TEXT, updated_at TEXT, topic TEXT)
sends(run_id TEXT PRIMARY KEY, agent_id TEXT, thread_id TEXT, source TEXT, call_id TEXT, payload_json TEXT, created_at TEXT)
subagents(thread_id TEXT PRIMARY KEY, agent_id TEXT, title TEXT, project_root TEXT, branch TEXT, link TEXT, model TEXT, state TEXT, created_at TEXT, updated_at TEXT, last_run_id TEXT, last_run_status TEXT, last_handled_run_id TEXT, activity_text TEXT, activity_at TEXT, watchdog_json TEXT, task TEXT, alias TEXT, bg INTEGER, linked INTEGER)
subagent_queue(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, thread_id TEXT, kind TEXT, payload_json TEXT, created_at TEXT)
outbox(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, text TEXT, source TEXT, call_id TEXT, payload_json TEXT, created_at TEXT, thread_id TEXT, first_attempt_at TEXT, attempts INTEGER)
processed_runs(run_id TEXT PRIMARY KEY, thread_id TEXT, handled_at TEXT)
events(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, kind TEXT, agent_id TEXT, detail_json TEXT)
client_frames(client_id TEXT PRIMARY KEY, kind TEXT, agent_id TEXT, ack_json TEXT, created_at TEXT)
devices(device_id TEXT PRIMARY KEY, platform TEXT, env TEXT, bundle_id TEXT, apns_token TEXT, voip_token TEXT, app_version TEXT, last_badge INTEGER, created_at TEXT, updated_at TEXT)
settings(key TEXT PRIMARY KEY, value_json TEXT, updated_at TEXT)
files(id TEXT PRIMARY KEY, agent_id TEXT, name TEXT, mime TEXT, size INTEGER, width INTEGER, height INTEGER, message_id INTEGER, created_at TEXT)
agenda(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, text TEXT, task TEXT, created_at TEXT, updated_at TEXT, done_at TEXT, done_by TEXT)
```

- `agents.stale = 1`: the current thread must not be used again; the next input starts a new thread. `prepare_run_id` holds the run of a checkpoint or prepare turn in flight; `reset_reason` the reason of the last drop or reset request. `last_real_turn_at`: completion time of the last run on the current thread whose source is not `keepalive`. `last_andrei_at`: when a message of Andrei (text, voice, call utterance, answer) was last queued for the agent. `last_nightly_date` is no longer used. `voice_id`: the agent's voice, an id from the catalogue (section 12.2). `alias`, `persona`: the name and character Andrei gave the agent (NULL = none; section 17); `pinned_at`: when he pinned its chat (NULL = not pinned). `delivered_up_to`, `read_up_to`: the delivery and read watermarks of Andrei's messages to the agent (section 13, `deliveredUpTo` and `readUpTo`); NULL until the first one; they only grow.
- `messages.topic`: the slug from the topic line (section 7), or NULL.
- `files`: one row per upload (section 13.3). `id` is `f` + 20 hex characters; the file is `CREW_HOME/files/<id>/<name>`; `width`/`height` only for PNG, JPEG, GIF and WebP read from the bytes (JPEG EXIF rotation applied); `message_id` is the first message that carried it, NULL until sent. Uploads never sent are removed 7 days after the upload (at start and hourly, event `files-pruned`).
- `settings`: Crew-wide settings, one JSON value per key. `speechRate` (a number, 1.0–2.0, set by `settings.speechRate`, section 13; a missing or invalid value means the config default) and `sleep` (`{ since, by }` while sleep mode is on, `null` when off; `by` is the id of the agent that turned it on, `null` for Andrei; section 17.3).
- `agenda`: each agent's list to discuss with Andrei (section 17.3). Open items have `done_at` NULL; ids are shown as `a<id>`; `done_by` is `agent` or `andrei`. Index `(agent_id, done_at, id)`.
- `subagents.state`: `active`, `queued` (every `crew sub start` and `crew bg` creates the row in this state with a placeholder id `pending-…` and returns it at once; while T3 starts the thread it stays `queued`, then the row takes the real thread id and keeps the placeholder in `alias`), `done`, `stopped` (also a start that failed). `subagents.task`: the `--task` slug. `subagents.bg = 1`: a `crew bg` job (section 9). `subagents.linked = 1`: a linked thread, started outside Crew and only followed (sections 9 to 11); its `task` is the `--task` of `crew sub link`, else the part of its title before ` · ` when that is a slug (`bw-3096 · Clicking gallery dots…` → `bw-3096`).
- `subagent_queue.kind`: `start` (payload: the whole prepared start input; `thread_id` = the placeholder) or `send` (payload `{ text }`).
- `outbox`: every message to a super agent goes through it (section 8.5); `thread_id`, `first_attempt_at`, `attempts` track a failed delivery so a retry can tell whether the first attempt reached T3.
- `devices`: one row per iPhone app install (`device.register`, section 13). `env` is `sandbox` or `production`; tokens are lower-case hex; a token is held by one device only (registering it elsewhere clears it from the other row); `last_badge` is the badge last pushed to that device (NULL = unknown).
- `sends.source`: `andrei-text`, `andrei-voice`, `andrei-call`, `answer`, `subagent-event`, `watchdog`, `external`, `profile`, `call-control`, `checkpoint`, `prepare`, `keepalive`, `effort`, `other`. A bootstrap run gets the source of the input it carries (payload `bootstrap: true`).

Message `role`: `andrei`, `agent`, `system`. Message `kind` and `body`:

- `text`: `{ text, via: "text" | "voice" | "call" | "event", language?, clientId?, urgent?, direct?, replyTo?: { id, role: "andrei" | "agent", text, via?: "voice" }, attachments?: Attachment[] }` (`direct: true`: Andrei typed it straight into the agent's T3 thread; `replyTo`: the message Andrei replied to, a snapshot of its text as plain text, at most 280 characters, or for a message with attachments and no text "Image", "<n> images" or the first file name; `attachments`: the files Andrei sent with it, section 13.3; `text` is then allowed to be empty)
- `question`: `{ questionId, task, context, question, options: string[], recommendation, ifNoAnswer, urgent, status: "open" | "answered", answer?: string, answeredAt?, closedBy?: "card" | "chat", clientId? }`
- `call`: `{ callId, direction: "in" | "out", status: "ringing" | "active" | "ended" | "missed" | "declined", reason?, startedAt, endedAt?, transcript: { who: "andrei" | "agent", text, at }[] }`
- `notice`: `{ text, clientId?, t3Request?: { kind, link, requestId? } }` (system lines such as "context refreshed from memory", "sub-agent started"; `clientId` when it answers a failed voice message, `t3Request` when the agent or one of its sub-agents is blocked in T3, section 13.2)
- `secret`: role `agent`, a T3 secret request shown as a secure card (section 13.2); the body never holds the value

`events` is an append-only log of what Crew did (drops, checkpoints, keep-alives, watchdog findings, forwards, errors), used for the morning report and debugging. Kind `forwarded` (one row per sub-agent event or watchdog finding queued for an agent, with a one-line summary) feeds "What reached you since Andrei's last message" in the bootstrap.

## 6. Super agent input protocol (Crew → super agent thread)

Every message Crew sends to a super agent starts with one header line in square brackets. `Andrei` in the headers below and in the bootstrap (8.1) is the owner's name, `ownerName` (section 3): another install gets `[Vanya · text · …]`, and only the owner's headers get a time stamp. Every header that carries Andrei's words or an event gets a time stamp as its last field, in `timezone`, formatted `EEE yyyy-MM-dd HH:mm` (the time the input was queued):

- `[Andrei · text · Tue 2026-12-01 09:14]`, `[Andrei · voice message · …]` then the text. Attachments (added 2026-12-02) add one line each before the text, `(attached: <absolute path under CREW_HOME/files>)`; a message of attachments only ends with those lines. In "The last messages of your chat" and in `crew recall` the line ends with ` (attached: <path>, <path>)`. A reply (added 2026-12-01) has one line between the header and the text: `(he replies to your message of Tue 2026-12-01 09:10: «<quote>»)`, or `his own message` / `his own voice message`; the quote is the original as plain text on one line, at most 280 characters. In "The last messages of your chat" a reply reads `time · Andrei (in reply to «<quote, 120 characters>»): text`.
- `[Andrei · call · …]` then what he said (the first utterance of a call is prefixed with the line `(he just called you)`, an utterance that interrupted the agent with `(he interrupted your previous answer)`; words that came while his previous words were still unanswered with `(he kept talking before you answered: answer his earlier words and these together)`, or, when an answer had come but was held because he was talking, with `(he kept talking before your answer was said aloud, so it was not spoken: «…». Answer all of it together.)`; text he typed on the call screen with `(he typed this in the call instead of saying it)`, or `(he said the first part and typed the rest in the call)` when it completed a spoken phrase held as unfinished); the first utterance of a call also ends with the line `(Live call. Answer in one short spoken sentence, two at most, in the language he used. Do not repeat yourself or his words. No markdown, lists, code or links. Before any tool, first one short sentence of what you do.)`, later utterances carry only the header, and the same format rules stand in `agents/SHARED.md` "Calls". Crew greets him itself when he calls; there is no `[Andrei · call started]` message.
- `[Andrei · answer · question <questionId> · task «<task>» · …]` then his answer. A tap on "Да" is sent as `Да — принимаю рекомендацию: <recommendation>`.
- `[Andrei · call ended · …]` (asks it to record the decisions of the call in memory and reply `(silent)`; the only moment memory is written for a call), `[Andrei · declined the call · …]`, `[Andrei · missed the call · …]`.
- `[Sub-agent <threadId> «<title>» · turn ended · <status> · …]` then the sub-agent's final text (or `(no text)`); `· blocked on a T3 prompt · …`, `· thread archived · …` and similar events of a sub-agent use the same form.
- `[Linked thread <threadId> «<title>» · turn ended · <status> · …]` and the other sub-agent events in the same form for a linked thread. Its final text is cut above 3000 characters to the first 1000 and the last 1800 with the line `[… <n> characters cut here; the whole text: crew sub show <threadId> …]` between them (a lead's closing lines say what it waits for). When Crew starts following a launched thread whose latest run has already completed or failed, that run is announced once as `[Linked thread … · linked · last turn ended · <status> · …]`, its final text, and the line `(Another thread started this one outside Crew. Crew follows it from now on: its next turn ends reach you like this.)`; earlier turns are never replayed.
- `[Watchdog · …]` then the findings, one line each.
- `[<from> · re <id> · …]` then a text another local tool handed over with `POST /api/notify` (source `external`; for example `[RVN orchestrator · re vw-311 · …]` from the RVN bridge `rvn-tg`). `from` may not start with `Andrei`, `Crew`, `Sub-agent`, `Watchdog` or `Linked thread`, and body lines that would look like such headers are quoted with `> `.
- `[Crew · new context · <time>]`: the bootstrap (section 8.1).
- `[Crew · profile · <time>]` then `Andrei named you <alias> (your area: <projectName>). That is your name from now on.` (or `Andrei took back the name he gave you: you are <projectName> again.`), then `Your character, set by Andrei:` and the text (or `Andrei set no character for you: speak and write as your rules say.`), then `Crew has put this into your rules for every new context. Take them on from now on. Reply (silent).` Sent when Andrei changes the name or character (source `profile`, section 17.3).
- `[Crew · checkpoint]` then `The conversation has paused and this context is about to be dropped. Bring the task files and index.md up to date with anything that is not in them yet, then reply (silent).` and `Then archive this thread: T3 tool t3_thread_organize, action "archive", no threadId.`
- `[Crew · prepare for context refresh]` then `Bring every memory file up to date and reply (silent).` and the same archive line. Used for the size cap only.
- `[Crew · keepalive]` then `Nothing happened. Reply (silent) and do nothing else.`

Several events (sources `subagent-event`, `watchdog`, `external`, `profile`) that wait for the same agent are delivered as one message: their texts, each with its own header, separated by a blank line (section 8.5). During a call they go out as soon as the call is quiet (the agent is free and he has said nothing for a moment), headed by `[Crew · during the call, he is on the line and silent] If any of this is worth telling him now, say it in one or two short spoken sentences; otherwise reply (silent).`, and the answer is spoken in the call; when he speaks first they go with his next words: his utterance, then the line `[Crew · arrived during the call] Start your spoken answer with one short sentence about what finished or needs him in these, if anything does; then answer his words.`, then the events (8.5).

## 7. Super agent output protocol

- The **final assistant text of every completed run** is the message to Andrei, stored as role `agent`, kind `text`. Narration earlier in the run is ignored.
- Before anything else: if the text starts with a line matching `^\s*\[\[topic:\s*([^\]]+)\]\]\s*`, that line is removed and the slug kept. `(silent)` is tested after the removal; then nothing is shown.
- The slug is stored in `messages.topic` for the message of Andrei that triggered the run (if any), the answered card (for an answer), the agent's final message, and every `crew say` and `crew ask` message created during that run. A run without a topic line uses the topic of the agent's previous run on the same thread. The slug is stored as written.
- If the run was triggered by a call utterance (the `sends` row has `source = "andrei-call"`), the text without the topic line is also spoken in that call (the CallManager strips a topic line again before text-to-speech). In a call, earlier text blocks of the run are spoken too, as soon as T3 stores them (section 10), and the answer to events delivered during a quiet call is spoken.
- A line `[[hangup]]` in a call answer ends the call after the answer has been played (section 12); it is removed from the chat text.
- Runs with the sources `keepalive`, `checkpoint` and `prepare` are never shown (a text other than `(silent)` is logged as an event).
- The `crew` CLI adds structured output during a turn (section 9): question cards, rings, sub-agents, drop requests.
- A run on the agent's current thread with no `sends` row and a user text that is not `/compact` and does not start with a Crew header is a message Andrei typed straight into the thread in T3. As soon as the supervisor sees it (and no Crew send to that thread is in flight), it posts that text once as his `text` message with `direct: true`, records `last_andrei_at`, and logs an `andrei-direct` event; the run's final text is then shown like any answer (source `other`) and both are filed under its topic. The rules tell the agent that a message without a header is his.
- A failed or interrupted run of a super agent produces a `notice` and is handled by the supervisor/watchdog; it is never shown as an agent message.

## 8. Contexts: creation, drops, keep-alive

### 8.1 Bootstrap

A new context is created only when Crew has an input for the agent and the agent has no usable thread (`current_thread_id` is NULL, `stale = 1`, or the thread is archived, deleted or missing). The input can be a message of Andrei, an answer to a card, a call utterance, a call-control message, a sub-agent event or a watchdog finding. There is no bootstrap without an input: none at night, none at server start, none right after a drop. First start of an agent: render the folder, create the memory files, and do nothing else until the first input.

The first message of the new thread:

```
[Crew · new context · <time>]
<archive line: when the replaced thread is not archived yet, it is named to be archived with t3_thread_organize>
<full text of CREW_HOME/agents/<id>/RULES.md>

## index.md, as it is now
<content of memory/index.md, at most 60 lines and 5000 characters; a longer file is cut there and followed by the line "(index.md is <n> lines and <c> characters, over the budget of 60 lines and 5000 characters, so the rest is cut here. Read the whole file and shorten it to the budget in this turn.)">
<the migration line, while v0 files exist (section 3)>
## Sub-agents now
<one line per sub-agent that is active or queued: id · title · state · running | idle, waits for a message | queued · task <slug> · link; a linked thread has `· linked` after its state and `idle` instead of "idle, waits for a message">; the newest 10, after the line "(<n> older sub-agents are not shown here; crew status lists them all)" when there are more>
## Open questions to Andrei
<id · task · question>; the newest 10, after the line "(<n> older open questions are not shown here; crew status lists them all)" when there are more>
## To discuss with Andrei (your list in Crew)
<one line per open agenda item, oldest first: "a12 · <task or -> · <text>"; "(empty)" if none>
## What reached you since Andrei's last message
<one line per sub-agent event or watchdog finding queued since agents.last_andrei_at (events of kind "forwarded"), "time · summary", the summary cut at 400 characters, the newest 8, oldest first; "(nothing)" if none; inputs still waiting in the outbox, including the carried one, are not listed>
## The last messages of your chat with Andrei
<the last tailMessages messages as "time · Andrei|you: text", each cut at 700 characters, questions and calls summarised; notices, texts spoken in a call and messages still waiting in the outbox are left out>
<while sleep mode is on, a blank line and: "Andrei is asleep since <time> (sleep mode): only a call reaches him audibly, so call only for what cannot wait until morning.">

Now handle this message in this same turn:

<the input, with its own header line>
```

- The carried input is the oldest deliverable outbox item (a run of waiting events is merged as in 8.5). The `sends` row of the first run gets the carried input's source, call id and payload, so the supervisor treats its final text exactly like the answer to that input; in a call it is spoken.
- Title of the thread: `<Name> · Crew` with the configured name from `config/agents.json`, not the alias Andrei gave (the same for every context; old threads are archived); model from `agents.model` (default `claude-opus-5-5`) on the provider instance `provider` (section 3); recorded in `agent_threads`, `current_thread_id` switched, `stale = 0`, `notice` "Контекст обновлён из памяти". Inputs that arrive while the first run is active are sent to it with `send` as usual (T3 queues them as next turns).
- Start cost. When the first run of the agent's current thread has ended and T3 has the usage of its first provider turn (`usedTokens` of the earliest provider turn with usage), the supervisor writes one `events` row of kind `context-start` with `{ threadId, tokens, budget }` (`budget` is `startWarnTokens`). Above the budget it also posts the notice "<Name> started a new context at <tokens/1000>k tokens, above the <budget/1000>k budget." in the agent's chat. `crew status` shows it (section 9).
- **Effort.** Right after the thread is started (agents on the default Opus model, `effortTurn` on), Crew sends `[Crew · effort]` (source `effort`) before any other input; T3 queues it behind the first run. It tells the agent to switch its own thread to effort medium with `t3_thread_configure` and reply `(silent)`. So the first turn runs at xhigh (unavoidable with the T3 CLI) without spending time on the switch, and every later turn, also in a call, runs at medium. Its final text is never shown or spoken and it is not a real turn (`last_real_turn_at` is unchanged). A failed send is retried by the poll after 30 s, at most three attempts (events `effort`, `effort-failed`).
- A `[Crew · profile]` event never starts a context: when the agent has no usable thread it is not queued, a waiting one that is the only input is dropped (`profile-skipped`), and a new context drops the ones still waiting, because `RULES.md` already carries the name and character.
- If `t3 thread start` fails, the input stays queued and the start is retried after a minute with the same title; a thread with that title created by the failed call in the last 10 minutes is adopted instead of starting another.

### 8.2 When a context is dropped

A context is dropped by setting `stale = 1`; the thread itself is not touched (but see 8.4). Checked on every poll. Except for a gone thread, never while a run of that thread is active or a finished run is not processed yet, never while inputs wait in the outbox, never during an active call, never within 2 minutes of Andrei's last message:

1. **Thread gone.** The thread is archived, deleted, or missing for more than 2 minutes after it became current: `stale = 1` at once.
2. **Cold and large.** When `now ≥ last_real_turn_at + keepWarmMs` and `contextTokens().used ≥ idleDropTokens`: if `now ≥ cacheExpiresAt − 10 minutes` send `[Crew · checkpoint]` (source `checkpoint`) and remember its run in `prepare_run_id`; when that run ends, `stale = 1`. If the cache has already expired (or is unknown), `stale = 1` without a checkpoint.
3. **Cold and small.** Same moment, `used < idleDropTokens`: nothing. The next input goes to the thread and pays for a cold cache once.
4. **Size cap.** `used ≥ capTokens`: send `[Crew · prepare for context refresh]` (source `prepare`); when that run ends, `stale = 1`.
5. **`crew reset --reason`**: `stale = 1` once the run has ended (guards above).
6. **Two failed runs in a row** on the current thread (keep-alive runs not counted): `stale = 1`.

There is no nightly refresh. If `last_real_turn_at` is unknown, the completion of the thread's last run is used.

### 8.3 Keep-alive

While `now < last_real_turn_at + keepWarmMs`, outside `quietHours`, with the cache still alive, the thread idle, no input waiting and no call active: when `now ≥ (completion of the thread's last run) + keepAliveEveryMs`, send `[Crew · keepalive]` (source `keepalive`) and record `last_keepalive_at`. A keep-alive is not a real turn: it does not move `last_real_turn_at`, so the window ends `keepWarmMs` after the last message of Andrei or the last sub-agent event. Its final text is never shown; a failed keep-alive is ignored.

### 8.4 The old thread

The checkpoint and prepare messages end with the line asking the agent to archive its own thread with the T3 tool `t3_thread_organize`. The process dies before the turn ends, so T3 reports that run as `failed`; any end of a checkpoint or prepare run sets `stale = 1`, and a failed one on a thread whose `archived_at` is set is logged as archived, not reported as an error. While a checkpoint or prepare run is in flight, every input for that agent is held in the outbox and delivered to the new thread once `stale = 1`: nothing is sent to a thread that is about to archive itself.

### 8.5 Delivery to a super agent

Every message to a super agent goes through the `outbox`, one at a time per agent and in order (a chain per agent; one `t3 thread send` in flight per thread). Header time stamps are added when an input is queued. Events (sources `subagent-event`, `watchdog`, `external`, `profile`) are held while a `[Andrei · call ended]` message waits or its run has not completed yet, and while the agent's thread has an active run; then all consecutive waiting events are delivered as one message (sources merged; payload `batch` lists the outbox ids). While a call with that agent is active, waiting events go out on their own with the call's id as soon as the CallManager reports the call quiet (`quiet(agentId)`: he is not speaking and has said nothing for 1.2 s, nothing is being played or waits to be said, no utterance waits for an answer) and the thread is idle; otherwise the events queued before Andrei's next utterance go out in one unit with it (source `andrei-call`, its call id, `payload.text` the whole text, so a resend repeats all of it); if that send is dropped, only his words are dropped and the events stay queued. Andrei's words are never held, except during a checkpoint or prepare run (8.4). A failed `send` keeps the item in the outbox (it counts as queued) and is retried every 30 s; before a retry Crew checks whether a user message with the same text already reached the thread since the first attempt. Checkpoint, prepare and keep-alive messages never go into the outbox: they are sent only when it is empty.

### 8.6 RULES.md

`RULES.md` is rendered from `agents/SHARED.md` + the agent's area file (`identity`, section 3) with placeholders `{{name}}` (the display name: the alias the owner gave, else the configured name), `{{id}}`, `{{projectRoot}}`, `{{memoryDir}}`, `{{provider}}`, `{{owner}}` (the owner's name, section 3) replaced. With an alias the line `Andrei named you <alias>; your area is <projectName>.` follows the title line; with a character the rules end with `## Your character (set by Andrei)`, the line `It colours how you speak and write to Andrei; it never changes the rules above.` and the text. It is re-rendered on every server start and on every change of the name or character, and pasted into every bootstrap. The sub-agent preamble (`agents/SUBAGENT.md`) gets the display name for `{{name}}` too.

## 9. The `crew` CLI (used by super agents through Bash)

`cli/crew.ts` (shebang `#!/usr/bin/env -S node --no-warnings`), talks to `http://127.0.0.1:<port>/api/cli/<command>` with `Authorization: Bearer <CREW_HOME/cli-token>` and `X-Crew-Thread: $T3CODE_THREAD_ID`. The server maps the thread id to its super agent (current or past thread of that agent) and rejects unknown callers. Exit code 0 on success, 1 with a one-line error on failure. Output is short plain text meant for an agent.

| Command | What it does |
|---|---|
| `crew say <text>` or `crew say -` | Posts a chat message to Andrei right now (mid-turn). Filed under the topic of the run. |
| `crew ask` (JSON on stdin) | Question card. JSON: `{ task, context, question, options?: string[], recommendation, ifNoAnswer, urgent?: boolean }`. Prints the question id (`q12`). Notification to Andrei. |
| `crew close <questionId> --answer <text>` | Marks an open card as answered in conversation (`status: "answered"`, `answer`, `answeredAt`, `closedBy: "chat"`) and broadcasts it. Prints `<id> closed`. A one-line error for an unknown or already answered id, or without `--answer`. |
| `crew call --reason <text>` | Rings Andrei (incoming call in the browser). Prints the call id. Only for blocked work or urgent matters. |
| `crew sub start --title <t> --task <slug> [--model opus\|fable] [--no-worktree] [--base <ref>]` (brief on stdin) | Starts a sub-agent thread in this agent's project root with `agents/SUBAGENT.md` + brief; worktree by default when the agent's config has `worktrees: true` (base = the branch currently checked out in the project root unless `--base`; branch `crew/<agentId>/<slug>-<4 random chars>`). Answers at once, before T3 is asked: it checks the title, brief and model, reads the current branch, stores the sub-agent under a placeholder id and prints `pending-<8 chars> starting`. The T3 start (about 2 to 3 s, worktree included) runs in the background, one start at a time per agent in the order asked (section 10); there is no cap on how many run at once (since 2026-12-01). The placeholder works in `sub send`, `show`, `list`, `done` and `stop` before and after the thread exists; once it does, those commands print the real thread id. A start T3 refuses reaches the super agent as an event `[Sub-agent pending-… «<title>» · start failed]` with the error; Crew marks it `stopped` and drops the messages queued for it. `--task` is stored and shown in `sub list`, `status` and the bootstrap. |
| `crew bg [--model sonnet\|haiku\|opus\|fable] <text>` or `crew bg -` / text on stdin | A quick background job from a call. Starts a sub-agent the same instant way, with no worktree (in the agent's project root), on the background model (`bgModel` at `bgEffort`, section 3: Sonnet 5.5 at `low` by default; `--model sonnet\|haiku` at `bgEffort`, `--model opus\|fable` at `medium`; any other `--model` is refused by the CLI), the title taken from the text (its first line, cut at a word at about 48 characters, in the text's language) and the brief = the text plus one fixed line: it is a background job Andrei asked for during a live call; do it, then end the turn with a short result for the super agent; no questions unless blocked. Prints `pending-<8 chars> starting «<title>»`. When its turn ends and no newer turn is waiting, Crew forwards the result as the usual `[Sub-agent …]` event with the line `(Background job: Crew marked it done and archived its thread.)`, marks it `done` and archives its T3 thread (`thread.archive`, section 4.1). |
| `crew sub send <id> <text>` / `-` | Delivers it now (T3 queues it behind an active run): prints `delivered to <id>`. A target whose thread T3 is still starting gets it queued: `queued for <id> (it starts shortly)`; it is delivered right after the start. Never fails because sub-agents are busy. A linked thread is refused (409, `<id> is a linked thread: Crew only follows it and never writes to it. Reach it through whoever started it.`). |
| `crew sub link <thread id or T3 link> [--task <slug>] [--title <t>]` | Follows a thread started outside Crew as a linked thread of this agent (`subagents.linked = 1`, state `active`). Takes a thread id, an `https://app.t3.codes/threads/<env>/<id>` link or a `t3-thread://v2/<env>/<id>` link. Its terminal runs are marked processed, so only later turn ends are forwarded. Prints `<id> linked «<title>» · task <slug> · <status>`. Refused: a super agent thread, another agent's or an own (not linked) sub-agent, a missing, archived or deleted thread. An already followed thread is returned as it is; a linked one marked done or stopped becomes active again. |
| `crew sub list` | One line per sub-agent: id, state (with `· linked` for a linked thread), running / idle, waits for a message / queued, task, last activity, title. |
| `crew sub show <id> [--messages N]` | The sub-agent's latest messages (default 6), each cut at 1500 chars. |
| `crew sub done <id>` / `crew sub stop <id>` | Marks it done or stopped (Crew stops forwarding, drops its queued rows, the watchdog ignores it). For a linked thread it prints `… (Crew no longer follows it)`, the notice reads «No longer following “<title>”», and the thread is not archived. Interrupting a running sub-agent is done with the T3 tool `t3_thread_interrupt`. Crew does not archive the thread (except a `crew bg` job, which it closes itself): the rules tell the agent to archive it right after with the T3 tool `t3_thread_organize` (action `archive`, threadId = the sub-agent id). An archived thread of a done or stopped sub-agent sends no event; one of an active sub-agent is reported as gone (section 10). |
| `crew recall <slug> [--messages N]` | The last N (default 12, at most 50) chat messages of this agent with `messages.topic = <slug>`, oldest first, as `time · Andrei|you: text`, each cut at 1500 characters; `no chat messages filed under "<slug>"` when there are none. |
| `crew agenda add [--task <slug>] <text>` / `-` | Puts an item on this agent's list to discuss with Andrei (section 17.3). The text is folded to one line (whitespace collapsed); empty or longer than 160 characters is refused. An open item with the same `--task` gets the new text instead. Prints `a12 added` or `a12 updated`. |
| `crew agenda done <id> [<id>…]` | Takes items off the list (`done_by = "agent"`), one line per id: `a12 done`, `a12 was already removed`, or `no item a12 on your list (crew agenda list)` (another agent's item counts as unknown). Fails (exit 1) only when every id is unknown. |
| `crew agenda list` | `a12 · <task or -> · <text> · since <time>` per open item, oldest first, or `(empty)`. |
| `crew sleep on` / `crew sleep off` | Turns Crew's sleep mode on (`by` = this agent) or off; prints `sleep on since <time>` (the time it began, also when it was already on) or `sleep off`. |
| `crew model opus\|fable` | Records the model for this agent's future threads (and the agent switches its current thread itself with the T3 tool `t3_thread_configure`). |
| `crew reset --reason <text>` | Drops this context after the run (`stale = 1`); the next input starts a new one. Reserved by the rules for a context that has gone wrong. |
| `crew status` | The display name (with the configured name after the id when an alias is set), status and model, the lines `context: <used> tokens (cap <capTokens>)` and `start: <tokens> tokens (within|over the <budget> budget)` (or `start: not measured yet` until the current thread's first turn is measured), open questions, sub-agents, `To discuss with Andrei: <n>` with one `a12 · task · text` line per item, `sleep: on since <time>` or `sleep: off`, and whether a drop is pending. |

The API is the same set of endpoints, JSON in and out, under `/api/cli/`.

`crew notify <agent> [--from <name>] [--re <id>] <text>|-` is for local tools outside agent threads: it needs only the token, no `X-Crew-Thread`, and calls `POST /api/notify` with `{ agent, from, re, text }` (text at most 8000 characters). The server queues an `external` event for that agent (section 6).

`crew devices` and `crew push-test [text]` are token-only the same way, for checking push to the iPhone from any shell on the server (section 16). `crew devices` calls `POST /api/devices`: the first line is `push on (bundle <id>)`, `push on (bundle <id>), but the key file <path> cannot be read` (or `… is not usable: <why>`), or `push is off: missing key file (CREW_APNS_KEY_FILE), key id (CREW_APNS_KEY_ID), team id (CREW_APNS_TEAM_ID)` naming only what is missing; then one line per registered device: the first 8 characters of its id, env, bundle id, `app <version>`, `apns …<last 6>` and `voip …<last 6>` (or `none`), `updated <stamp> (<ago>)`, and `no pushes: <why>` for a device push skips (another bundle id); then one line per connected WebSocket client: `client ios|web` (`ios` = the socket sent `device.register`), its presence (`visible`, `visible but stale, ignored` when nothing came from it for over 30 s, `not visible`, or `no presence yet`), `chat <agentId>` or `list`, and `last frame <n.n> s ago`; or `no clients connected`. `crew push-test [text]` calls `POST /api/push-test` with `{ text }` (empty = "Test notification from Crew") and prints one line per device: `<short id> · <env> · apns …<last 6> · 200 OK`, `· <status> <reason>` (`· token cleared` when the answer cleared it), `· no response (<reason>)`, or `· skipped: no APNs token` / `skipped: bundle id …`. It fails with a one-line error when push is off (the same text as above), when the key file cannot be used, when no device is registered, or when no device can get a push.

`crew push-log [N]` is token-only too: it calls `POST /api/push-log` with `{ limit: N }` (default 20, at most 500) and prints the last N events of kinds `push`, `push-suppressed`, `push-config` and `client-diag`, oldest first, one line each, starting with the time in `CREW_TZ` with seconds (`Tue 2026-12-01 23:52:10`) and the kind: `· <agent or -> · <purpose> · 200 OK|<status> <reason>|no response (<reason>) · <short device id> <env>` (`· token cleared` when the answer cleared it) for a push; `· <agent> · <purpose> · Andrei looks: <ios|web> chat <agentId>|list, last frame <n.n> s ago` (each socket that held the alert back, `; `-separated) for a suppressed one; `· push on` or `· push off: missing <settings>` for a start; `· <agent or -> · <event>: <detail cut at 200>` for a client diagnostic. `no push events yet` when there are none.

`crew diag [N] [--call <callId>|--agent <id>]` is token-only too, for reading what the page and the iPhone app reported without opening the database: it calls `POST /api/diag` with `{ limit: N, callId, agentId }` (default 40, at most 500; `--call` keeps the events whose `detail.callId` matches, `--agent` those of that agent, both together narrow to both) and prints the last N events of kinds `call-diag`, `client-diag` and `call-turn` (section 13, section 12), oldest first, one line each: the time in `CREW_TZ` with seconds, the kind, the agent (`-` for none), `call <callId>` when the event has one, then `<event>: <detail>` (for `call-turn`: `<outcome>: key=value …` of its other fields, empty ones left out), whitespace and newlines flattened to single spaces and the detail cut at 300 characters with "…". `no diagnostic events yet` (or `… for call <id>` / `… for agent <id>`) when there are none. A bad N or an unknown option fails with `usage: crew diag [N] [--call <callId>|--agent <id>]`.

## 10. Supervisor (`server/supervisor.ts`)

Every `pollMs`:

1. For each super agent's current thread and each sub-agent with state `active`: read runs newer than the last handled one. For every run that reached a terminal status and is not in `processed_runs`, handle it once and record it. T3's own `/compact` runs (user message exactly `/compact`, or interrupted with "Skipped compaction") are marked processed without anything else. A read error inside a handler leaves the run unprocessed for the next poll.
2. Super agent run completed: look up `sends` by run id for the source. Apply section 7 (topic line, `(silent)`, topic filing). For `andrei-call` hand the text to the CallManager (`agentReply`); for an event run sent with a call id while that call is active, `agentSays`. A `[[hangup]]` marker is removed from the chat text and passed on to the call. While a call is active, every assistant message of the caller's running turn that T3 has stored (a finished text block, written before the agent's tools) is spoken at once (`agentInterim`, or `agentSays` for an event run), on every poll and call poll; when the run ends and its final message was already spoken this way, the CallManager gets `(silent)` instead. The placeholder run of a steered message (4.1, `payload.steeredInto`) ends `cancelled`: it gets `(silent)` in the call, no notice and no re-send. `keepalive`, `effort`, `checkpoint`, `prepare`: never shown; a checkpoint or prepare run that ended (in any status) sets `stale = 1`. Every terminal run except `keepalive` and `effort` sets `last_real_turn_at`. Failed: `notice`. Interrupted without an interrupt request, or cancelled, when the source was Andrei's message: re-send that message once.
2a. **Launched threads.** For every agent with `linkLaunched`, `launchedThreads({ projectRoot, since: now − 24 h })`; each one that is not a Crew thread or sub-agent row yet (any state, so a linked thread marked done is never taken again) and not settled in T3 becomes a linked thread of that agent: the row is added (`linked = 1`, `state = active`, title and link from T3, task from the title), all its terminal runs are marked processed, an event `subagent-linked` `{ threadId, title, task, launcher, how }` is logged, the notice «Following “<title>”, started outside Crew» is posted, and when its latest run has completed or failed it is announced once (section 6). A thread whose first message has not reached T3's turn items yet is found on the next poll.
3. Sub-agent run completed or failed: forward `[Sub-agent …]` with the final text to the super agent (source `subagent-event`, with a one-line summary for 8.1), update the sub-agent row. A `crew bg` job (`bg = 1`) whose ended run is its latest run is then marked `done` and its thread archived (`t3.archive`; a failure is logged as `archive-failed`); the forwarded text ends with `(Background job: Crew marked it done and archived its thread.)`. Interrupted: re-send `[Crew] Your previous run was interrupted (probably a restart). Continue where you left off.` to the sub-agent once per run (recorded before sending), log an event. A linked thread is handled the same way, with the `[Linked thread …]` header and its cut text, except that an interrupted run is only recorded (`subagent-run-ended`): Crew never writes to a linked thread; the watchdog reports it if nothing resumes it. A sub-agent whose thread is archived, deleted or missing is set to `stopped` and its super agent gets one message.
4. Pending runtime requests on a sub-agent: forward once per request id. On a super agent's own thread: a notice with `t3Request` and the status `waiting-for-you`. Then every waiting T3 prompt of every thread is read in one query and given to its agent: secret requests become secret cards, other prompts in sub-agent, linked and child threads a notice (section 13.2).
5. Section 8.2 and 8.3 (drops, checkpoints, keep-alive) for every agent, after its runs are handled.
6. **Sub-agent starts.** There is no cap on running sub-agents (removed 2026-12-01). Every start (`crew sub start`, `crew bg`) is a `start` row in `subagent_queue` behind a placeholder sub-agent row, and the queue is pumped right away by the start itself as well as on every poll (which also drains rows an older Crew queued). Per agent: queued `send` rows whose target is running are delivered at once; then every executable row is executed, oldest first: a `start` starts the thread (the placeholder row takes the real thread id, its alias keeps the placeholder; a sub-agent marked done or stopped while T3 was starting it keeps that state), a `send` delivers every queued `send` row for that sub-agent as one message, in order, separated by blank lines (sends to a placeholder wait until its thread exists). A `start` T3 refuses is not retried: the row is marked `stopped`, its queued sends are dropped, and the super agent gets `[Sub-agent pending-… «<title>» · start failed]` (source `subagent-event`, held and batched like other sub-agent events); a start with the same title within 10 minutes adopts a thread T3 created despite the error. One pump runs per agent at a time; a pump requested while one runs makes the running one go round once more instead of waiting, and the poll does not wait for it, so a poll (and a call's fast poll) never waits for a T3 start.
7. Update view state (agent status, the agent's own `activity` from the newest turn item of its running turn (17.3), sub-agent run status, activity line = first line of the newest reasoning or assistant turn item of the active run, context tokens) and broadcast changes over the WebSocket. Every poll pushes each agent's view when it differs from the last one sent; a stored message of Andrei or the agent pushes it at once (`Chat.onAgentChange`), so `lastMessageAt` and the order of the list follow without waiting for a poll.
8. **Settling.** After a poll without read errors, the settler runs in the background (one pass at a time). Its threads are every super agent's current thread, every thread in `agent_threads` and every sub-agent in any state, linked threads excepted. A thread is settled with `t3.settle(threadId, latestRunId)` when it is not archived, deleted or missing, its `settled` is `null` (`"active"` means Andrei un-settled it in T3: left alone until the next message, which resets it to `null`), it has no pending T3 request, no background task still running (at most 60 minutes after the turn ended, section 4.1), and its latest run is `completed`, `cancelled`, `rolled_back`, `failed` (unless T3 will resume a usage-limit failure by itself, `limitAutoResume`), or `interrupted` for at least 10 minutes (so T3's and Crew's own resume come first). One attempt per run; a refused one is logged as `settle-error` and retried after 5 minutes. Archived and deleted threads are skipped until Crew restarts.

A poll yields to the event loop between agents and between sub-agents (`setImmediate`), so HTTP requests from the `crew` CLI are served during a long pass (the T3 reads are synchronous).

Between full polls, every `callPollMs` while an agent has an active call, only that agent's thread runs are read and handled (step 1 and 2), so a call answer is handed to the CallManager within a quarter of a second of the run's end instead of up to `pollMs` later; the same tick keeps the warm send process of section 4 in step with the call.

A message Andrei typed into the agent's T3 thread (section 7) also turns sleep mode off when its run was requested after sleep mode began (17.3).

On startup the supervisor marks every already-terminal run as processed **except** runs that ended after the last time Crew was running (store `events` row `kind = "heartbeat"` every minute and use the last one) or after this process started, so a restart neither replays history nor loses what happened while Crew was down.

Agent status for the UI: `waiting-for-you` if it has open questions, a pending T3 request on its own thread, or a ringing/missed call not yet seen; else `working` if its thread or any active sub-agent (linked threads included) has an active run; else `refreshing` while a new context is being started; else `error` if starting one keeps failing; else `idle`.

## 11. Watchdog (`server/watchdog.ts`)

Runs at startup and every `watchdogMs` (30 minutes). For each active sub-agent:

- Last run interrupted and not resumed: resume as in 10.3.
- Last run failed: tell the super agent (`[Watchdog] …`).
- Run active but no new assistant message for 40 minutes or more: tell the super agent it may be stuck.
- No active run for 60 minutes or more and not marked done: tell the super agent it is idle and ask it to nudge it, close it, or leave it if it waits for Andrei.

A linked thread is checked the same way except: an interrupted run is never resumed, and is reported once it has been the latest run for 10 minutes (`its last run was interrupted <n> min ago and nothing has resumed it. Crew does not resume threads it did not start.`); a failed one ends with `Crew does not restart threads it did not start; look at it with crew sub show.`; idle is never reported (a lead waiting for Andrei is idle by design).

A repeated finding backs off: 3 hours, then 12 hours, then every 24 hours, and starts over once the condition clears (`watchdog_json`). For super agents the watchdog also runs section 8.2. Findings go to the super agent as one `[Watchdog · …]` message and are held like sub-agent events (section 8.5). If the T3 database cannot be read or the CLI fails, broadcast a banner. Every pass writes an `events` row with what it found.

## 12. Voice (`server/voice/`)

```ts
type SpeechChunk = { mime: string; bytes: Buffer };
interface VoiceProvider {
  transcribe(audio: Buffer, mime: string): Promise<{ text: string; language: string | null }>;
  speak(text: string, language: string | null, voiceId?: string | null, signal?: AbortSignal): Promise<Buffer>;
  speakStream?(text: string, language: string | null, voiceId?: string | null, signal?: AbortSignal): AsyncIterable<SpeechChunk>;
}
```

- ElevenLabs implementation: read `~/.t3/projects/talkable/src/voice/elevenlabs.ts` and `config.ts` for the exact API usage RECAPP already uses. Speech-to-text: model `scribe_v3`. `language_code` is passed when known (dropped and retried once on a 4xx other than 401/403/429; a 429 is retried once after 800 ms).
- Text-to-speech (since 2026-12-01): model `ttsModel` (`eleven_v4_turbo`), the agent's voice (`voiceId` argument; `CREW_VOICE_ID` only when none is given).
  - `speakStream` (replies and reasons in calls): `POST /v1/text-to-speech/<voice>/stream?output_format=pcm_24000`. The 16-bit mono PCM is cut into chunks, each wrapped into its own WAV file (`audio/wav`, 44-byte header, even length): the first as soon as 0.1 s of audio is there, then every 0.25 s, the rest at the end. The first chunk comes about 0.15–0.2 s after the request.
  - If the stream fails before its first chunk (refused, network error, no audio): the full request on the same model (`/v1/text-to-speech/<voice>?output_format=mp3_44100_128`, one `audio/mpeg` chunk), and if that fails too, the full request on `ttsFallbackModel` (Flash). No fallback for a 401 (key or quota) or an aborted request; a stream that breaks after a chunk was handed over is not repeated (the reply stops as on any TTS failure).
  - `speak` (cached phrases and previews): the full mp3 request on `ttsModel`, then on `ttsFallbackModel`. Audio made by the fallback model is never written to the cache.
- Fake implementation: `transcribe` returns `{ text: "тестовая фраза", language: "ru" }` (or, if the audio buffer starts with the ASCII bytes `FAKE:`, the text after it); `speak` returns a short valid silent mp3; `speakStream` yields two silent 120 ms WAV chunks.
- Fixed phrases (greeting, apology, "details are in the chat", the filler) are synthesised once and cached in `CREW_HOME/audio-cache/`, keyed by a hash of provider and model, voice id, language and text, so every voice has its own copies. They are prepared at call start (`ring` and `start`) in the agent's voice; the filler only while it is switched on. Filler phrases ("Секунду, смотрю." / "One moment, let me check.") are off by default since 2026-12-01 (Andrei found them annoying; `fillerDelayMs` 0).

`CallManager` (`server/voice/call.ts`), constructed with `{ voice, store, sendToAgent(agentId, text, source, callId), broadcast(json), sendAudio(callId, json, bytes) }`:

- `start(agentId)` (Andrei calls): creates a `call` message (direction `in`, status `active`), asks the core to get the agent ready (`prepareCall`), and only then plays the short local greeting (also when getting ready failed). Getting ready (`Agents.prepareCall`, Andrei, 2026-12-01): an agent in the middle of a turn, or whose context is at most `callFreshTokens`, is kept as it is; a larger context is dropped at once (no checkpoint turn: the rules have it write memory in the turn of each event) and a fresh one is started with `[Crew · call starting]` (source `call-control`, the call's id; the agent replies `(silent)`), and the greeting waits until that first run has ended, at most 120 s; an agent with no usable thread gets its context the same way. Meanwhile the page rings (section 14), and what he says is queued and reaches the new context after it is up. Events `context-dropped` (reason `call start`) and `call-fresh-context`. Apart from that start message, nothing is sent to the agent until his first utterance, which carries the line `(he just called you)`.
- `ring(agentId, reason)` (from `crew call`): `call` message direction `out`, status `ringing`, browser notification and ringtone; after 60 s without an answer → `missed`, the reason becomes an urgent question-less text message, and the agent gets `[Andrei · missed the call]`. `accept` → `active`, the reason is spoken at once, then the call continues normally. `decline` → `declined`, the agent gets `[Andrei · declined the call]`.
- Live transcription (added 2026-12-01): while he speaks the page streams the utterance's audio (16 kHz PCM, about 100 ms per `call.stream` frame, from the confirmed speech start including the pre-speech pad) under a stream id; `streamAudio(callId, streamId, pcm)` opens one ElevenLabs realtime session per stream (`server/voice/live.ts`: `wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=<sttLiveModel>&audio_format=pcm_16000&commit_strategy=manual&include_language_detection=true`, `xi-api-key` header; audio goes as `input_audio_chunk` with base64 PCM; audio that arrives before the socket is open is queued). The utterance frame names the stream: then the CallManager commits it (a 10 ms silent chunk with `commit: true`) and takes the text of `committed_transcript_with_timestamps` (spaces before punctuation removed, `language_code` normalised). Measured on 2026-12-01 with the Russian test phrase: 160–235 ms after the commit, against 600–830 ms for the full request, same text. If the stream is unknown, the commit fails or gives no text within 2 s, or the text is empty, the full request is used as before. At most 4 open streams per call; a stream is closed 70 s after it opened if no utterance used it, and all are closed when the call ends.
- Cut-off phrases (Andrei, 2026-12-02: on pauses in his speech, «э-э-э», «вооот», «мыыы», a phrase was cut into pieces and the agent answered each): a transcribed utterance that looks unfinished is held as a draft instead of being sent. Unfinished means Scribe Live's `turn_probability` of the last partial is below 0.35, or (without it, or between 0.35 and 0.6) the text ends in a dash, `…`/`...` or a comma, or its last word is a filler (э-э-э, ммм, ну, вот…), a conjunction or preposition (и, а, но, по, в, на, that, and…), or a drawn-out vowel (пооо, вооот). While he speaks again (`hearing`, barge-in) the draft waits; his next utterance is joined to it (a trailing dash or ellipsis dropped) and the whole is judged again. With no new speech for 1.8 s (`DRAFT_HOLD_MS`), or when the speech turns out to be nothing, or after 30 s of drafting, the draft goes to the agent as one utterance, one transcript line. If the call ends with a draft, its words reach the agent in `[Andrei · call ended]` (`His last words before the call ended, unanswered: «…»`). The client's end-of-speech wait stays 0.6 s, so finished phrases are not slowed down.
- `typed(callId, text)` (added 2026-12-02): text Andrei typed on the call screen. It takes the same path as a transcribed utterance (same queue, transcript line, header, steer into a running turn, the agent's spoken answer), without transcription, echo check or holding: typed text is never held as unfinished, and a spoken phrase held as unfinished is joined in front of it. Blank text and a call that is not active do nothing.
- `utterance(callId, audio, mime, streamId?)`: transcribe (live, see above, or the full request); ignore empty or one-character results; append to the transcript; send `[Andrei · call]` with source `andrei-call`; phase `thinking`; if `fillerDelayMs` > 0 and no reply within it, play the filler in the detected language; when the supervisor hands over the final text, phase `speaking`, split into sentences (at most 4 sentences or about 500 characters, then «Подробности в чате.»), stream each sentence in the agent's voice and send every chunk as an audio frame the moment it arrives, append to the transcript, phase `listening` after the last frame. The next sentence is already streaming into a buffer while the current one is sent (two requests at most); its chunks go out only after the current sentence's last chunk, so the order holds.
- Every utterance that got an answer logs one `call-turn` event when the first audio chunk of the answer goes out (or at once for `(silent)`, or when speaking ends without audio): `{ callId, runId, outcome: "spoken" | "silent" | "cut" | "failed" | "done", stt: "live" | "batch", sttMs (audio received → text, includes waiting for the previous utterance), sendMs (text → T3 accepted the message), runMs (T3 run requested → completed), agentMs (sent → answer handed over), noticeMs (run completed → answer handed over), ttsMs (answer handed over → first audio chunk sent), totalMs (audio received → first audio chunk sent) }`. The client's own end-of-speech wait (`redemptionMs` 600) and playback start are not in it.
- `bargeIn(callId)`: drop audio not yet sent for that call, abort the open TTS streams and tell the client to stop playback. He is speaking from then on (as with `hearing`), so the phase is `listening` until his words are sent.
- `hearing(callId)` (frame `call.hearing`, sent by the page when his speech starts while nothing is playing): he is speaking: a `thinking` phase turns `listening` (it turns `thinking` again when his words are sent, or when the speech turns out to be nothing while a turn is open). Until his utterance arrives (or 65 s pass, or the utterance turns out empty, an echo or unrecognised), nothing is said over him: answers, early texts and event answers are held. When his utterance arrives, held answers are dropped from speech (they stay in the chat) and named to the agent in his utterance (section 6). An utterance that comes while one of his turns is still open is sent with `steer`: if that call's run is still running, Crew steers his words into it (4.1), the way T3's own app does with a second message, so the agent gets them at once and answers his earlier and new words together (a reply being written is cut off and rewritten; during a tool call the words reach the agent when the tool returns). The line `(he kept talking …)` is added only when nothing of the open turns was spoken yet. If the run already ended, the words are an ordinary turn.
- `agentInterim(callId, text)` speaks a text block of the running turn at once (it counts as that turn's first words in `call-turn`); `agentSays(callId, text)` speaks an answer to events; both are held while he speaks.
- A reply, early text or event answer containing `[[hangup]]` (the marker is not spoken) ends the call once that speech has been played (estimated playback end plus 0.6 s), unless he started speaking, has a draft waiting, or said something new after the goodbye; answers still owed for his earlier words do not hold it (until 2026-12-02 they did: a goodbye spoken early, before its own turn had ended, never hung up); the agent then gets `[Andrei · call ended]` with `You ended the call after your goodbye.`.
- Speech rate (added 2026-12-01; ElevenLabs cannot do it: `eleven_v4_turbo` ignores `voice_settings.speed`, Flash takes at most 1.2 and that shortens audio only ~8%): ElevenLabs audio is unchanged, the page plays it `speechRate` times faster (section 14). The server estimates how long a sentence plays as `max(600 ms, 75 ms per character) / speechRate`; that estimate decides what counts as echo of the agent's own words, which line a barge-in marks as cut and when the agent's hang-up takes effect. `speechRate` is one setting for the whole Crew, changed by Andrei in the page's settings (section 14) and stored in the `settings` table; `CREW_SPEECH_RATE` is only the default. The CallManager reads the current value for every sentence (`CallDeps.speechRate()`), so a change during a call applies from the next sentence, and the page plays every next clip at the new rate.
- `end(callId)`: status `ended`, transcript saved, agent gets `[Andrei · call ended]`.
- Voice messages (not calls): `transcribe` and then they are handled like a text message with `via: "voice"` and header `[Andrei · voice message]`.

### 12.1 Exact exports (the seam between the core server and the voice code)

`server/voice/provider.ts`:

```ts
export type VoiceConfig = { mode: "elevenlabs" | "fake"; voiceId: string; ttsModel: string; fallbackModel?: string; sttModel: string; home: string };
export type SpeechChunk = { mime: string; bytes: Buffer };
export interface VoiceProvider {
  transcribe(audio: Buffer, mime: string): Promise<{ text: string; language: string | null }>;
  speak(text: string, language: string | null, voiceId?: string | null, signal?: AbortSignal): Promise<Buffer>;
  speakStream?(text: string, language: string | null, voiceId?: string | null, signal?: AbortSignal): AsyncIterable<SpeechChunk>;
}
export function createVoiceProvider(cfg: VoiceConfig): VoiceProvider;
export function isDegraded(audio: Buffer): boolean;
export function fillerPhrase(language: string | null): string;
export function splitSentences(text: string): string[];
```

`server/voice/call.ts`:

```ts
export type CallView = { id: string; agentId: string; direction: "in" | "out"; status: "ringing" | "active" | "ended" | "missed" | "declined"; reason: string | null; startedAt: string; endedAt: string | null; transcript: { who: "andrei" | "agent"; text: string; at: string }[] };
export type CallDeps = {
  voice: VoiceProvider;
  home: string;
  sendToAgent(agentId: string, text: string, source: "call-control" | "andrei-call", callId: string): Promise<void>;
  saveCall(call: CallView): void;
  postMissedReason(agentId: string, reason: string): void;
  broadcast(msg: object): void;
  sendAudio(callId: string, header: { t: "call.audio"; callId: string; seq: number; mime: string }, bytes: Buffer): void;
  now?(): Date;
  ringTimeoutMs?: number;
  fillerDelayMs?: number;
  voiceFor?(agentId: string): string | null;
  log?(kind: string, agentId: string, detail: object): void;
};
export type RunTimes = { runId: string; requestedAt: string; completedAt: string | null };
export class CallManager {
  constructor(deps: CallDeps);
  start(agentId: string): CallView;
  ring(agentId: string, reason: string): CallView;
  accept(callId: string): Promise<void>;
  decline(callId: string): void;
  end(callId: string): void;
  utterance(callId: string, audio: Buffer, mime: string): Promise<void>;
  typed(callId: string, text: string): Promise<void>;
  bargeIn(callId: string): void;
  agentReply(callId: string, text: string, run?: RunTimes | null): Promise<void>;
  activeCall(agentId: string): CallView | null;
  get(callId: string): CallView | null;
}
```

`saveCall` is implemented by the core: it creates or updates the `call` message (the call id is the string form used in `body.callId`) and broadcasts `{ t: "message" }` and `{ t: "call" }`. The CallManager broadcasts `call.phase` and `call.stopAudio` itself and sends audio through `sendAudio`. The core's supervisor calls `agentReply(callId, text, run)` (run id and T3 times, for the `call-turn` event) when a run with source `andrei-call` completes (also for `(silent)`, which then speaks nothing and returns to `listening`).

### 12.2 Voices

- `config/voices.json` is the catalogue: `[{ id, name, gender: "female" | "male" | "neutral", description, samples: { ru?, en? } }]`. `id` is the ElevenLabs voice id (library voices are used by id, none is added to the account), `name` the display name, `description` a short English line, `samples` paths (relative to the repo) of existing mp3 samples. It holds 18 voices: River, Artem Lebedev, Kari and the 15 Russian library voices of `research/voice-samples/library/index.md`. The samples live in `research/voice-samples/`, which is not in git; a missing file is replaced by a synthesised line.
- Each agent has its voice in `agents.voice_id`. On start every agent without a voice, or with an id that is no longer in the catalogue, gets a random catalogue voice that no other agent has while one is free (event `voice-assigned`). Andrei changes it from the page (section 13); event `voice`. Agents (the `crew` CLI) do not choose voices.
- The `CallManager` asks `voiceFor(agentId)` for every phrase, so a change applies from the next phrase on, also in a running call.
- Preview: `GET /voices/<voiceId>/preview?lang=ru|en` (default `ru`) answers `audio/mpeg`: the sample file when it exists, otherwise «Привет! Так звучит мой голос.» / "Hi! This is how my voice sounds." synthesised once in that voice and cached. Unknown voice → 404; synthesis failed → 503.

## 13. Browser WebSocket protocol (`/ws`)

JSON text frames; audio travels as one binary frame immediately after the JSON frame that announces it.

Server → browser:

- `{ t: "snapshot", agents: AgentView[], messages: Record<agentId, Message[]>, speechRate: number, sleep: { since, by } | null }` on connect (last 200 messages per agent, agents in list order (17.1); `speechRate` is the stored setting, or `CREW_SPEECH_RATE` when none is stored; `sleep`, section 17.2).
- `{ t: "sleep", sleep: { since, by } | null }`: sleep mode changed; sent to every client (17.2).
- `{ t: "settings", speechRate: number }`: the speech rate was set; sent to every client, the sender included.
- `{ t: "voices", voices: VoiceView[] }` on connect, right after the snapshot: the voice catalogue in display order.
- `{ t: "agent", agent: AgentView }`
- `{ t: "message", message: Message }` (new, or updated with the same id)
- `{ t: "call", call: CallView }`
- `{ t: "call.phase", callId, phase: "listening" | "thinking" | "speaking" }`
- `{ t: "call.audio", callId, seq, mime: "audio/wav" | "audio/mpeg" }` + binary frame (see "Call audio" below)
- `{ t: "call.stopAudio", callId }`
- `{ t: "banner", level: "info" | "error", text }` (`text: ""` clears it)

Browser → server:

- `{ t: "send", agentId, text, replyTo?, attachments? }` (`replyTo`: the id of a text message of the same agent, Andrei's or the agent's; any other id is ignored and the message goes out as a plain one; `attachments`: ids of files uploaded for this agent, section 13.3, at most 10; `text` may be empty when there are attachments)
- `{ t: "answer", agentId, questionId, value }` (`value` = `"yes"` for the recommendation, an option text, or free text)
- `{ t: "voice.message", agentId, mime, replyTo?, attachments? }` + binary frame (`replyTo` and `attachments` as for `send`; both ignored with `questionId`. When the recording has no recognizable speech, the attachments still go as a message without text, carrying the frame's `clientId`, and the notice has none)
- `{ t: "call.start", agentId }`, `{ t: "call.accept", callId }`, `{ t: "call.decline", callId }`, `{ t: "call.end", callId }`
- `{ t: "call.utterance", callId, mime: "audio/wav", stream? }` + binary frame (`stream`: the id of the `call.stream` frames that carried this utterance live)
- `{ t: "call.stream", callId, stream }` + binary frame: about 100 ms of the current utterance as 16 kHz mono PCM (int16 LE), sent while he speaks; not acknowledged, not resent (a lost stream only means the full request is used)
- `{ t: "call.bargein", callId }`: his speech was confirmed while the agent's answer played (the page has already stopped playback)
- `{ t: "call.hearing", callId }`: his speech was confirmed while nothing played (section 12, `hearing`)
- `{ t: "call.text", agentId, callId, text, clientId }` (added 2026-12-02, web only): text he typed on the call screen; acked with `{ t: "ack", clientId, callId }` and handed to `CallManager.typed`; an ack with `error` "The message is empty." or "The call has ended." when the text is blank or the call is not active or not this agent's. It binds the call to that socket like an utterance
- `{ t: "read", agentId }`
- `{ t: "agent.voice", agentId, voiceId }`: set the agent's voice (see "Voices" below)
- `{ t: "device.register", deviceId, platform: "ios", env: "sandbox" | "production", bundleId, apnsToken?, voipToken?, appVersion? }`: the iPhone app (section 16)
- `{ t: "presence", visible: boolean, agentId: string | null }`: whether Andrei is looking at this client (section 16)
- `{ t: "agent.profile", agentId, alias, persona }`, `{ t: "agenda.done", agentId, itemId }`, `{ t: "agent.pin", agentId, pinned }`, `{ t: "sleep.set", on }`: section 17.2

iPhone app frames (added 2026-12-01). Neither has a `clientId` or an ack; a malformed frame is ignored (logged as `ws-rejected`).
- `device.register`: the app sends it after every connect and whenever a token changes. `deviceId` is the app's own stable id (1–200 characters), `bundleId` its bundle id, tokens are hex strings (16–400 characters, any case; stored lower case), `appVersion` at most 64 characters. The server upserts the `devices` row by `deviceId`: a token present in the frame replaces the stored one and is cleared from any other device that held it; a token missing from the frame keeps the stored one; a frame with neither token just records the device.
- `presence`: per socket, replaced by each new frame, forgotten when the socket closes. `visible` = Andrei is at this client (the web page: `document.visibilityState === "visible" && document.hasFocus()` and he interacted with the page within the last 60 s, Andrei's rule of 2026-12-02 04:10; the app: in the foreground and active); `agentId` = the chat on screen, `null` for the list. The web page sends it on every connect and whenever visibility, focus, idleness or the selected agent changes, never more: interaction = `pointerdown`, `pointermove` (only when the pointer really moved), `keydown`, `wheel` or `touchstart` anywhere on the page, the window getting focus, or the page becoming visible; a page loads as interacted. After 60 s without interaction it sends `visible: false`, and `visible: true` again on the next interaction. Scrolling is not counted: the chat scrolls itself when a message arrives, and a real scroll comes with a wheel, key, touch or pointer event. The server keeps, per socket, the time of the last frame of any kind it received (`pong` included) and whether it sent `device.register` (an `ios` client; any other is `web`), for push (section 16).
- The WebSocket accepts connections without an `Origin` header (native clients); browsers must come from an allowed origin as before.
- `{ t: "settings.speechRate", rate }`: set the speech rate for the whole Crew. A finite number is clamped to 1.0–2.0, stored and broadcast as `{ t: "settings", speechRate }` (also when it did not change; that frame is the confirmation); anything else is ignored. No `clientId`, no ack.

Types:

```ts
type SubView = { id: string; title: string; state: "active" | "done" | "stopped"; runStatus: string | null; activity: string | null; activityAt: string | null; link: string; branch: string | null; task?: string | null; linked?: true; waiting?: "secret" | "approval" | "question" | "link" };
type AgentView = { id: string; name: string; status: "idle" | "working" | "waiting-for-you" | "refreshing" | "error"; unread: number; readMessageId: number; openQuestions: number; attention: number; contextTokens: number | null; model: string; voiceId: string | null; link: string | null; subagents: SubView[];
  projectName: string; alias: string | null; persona: string | null; activity: { kind: "thinking" | "agents" | "web" | "memory" | "tools"; at: string } | null;
  agenda: { id: string; text: string; task: string | null; createdAt: string; updatedAt: string }[]; pinnedAt: string | null; lastMessageAt: string | null;
  deliveredUpTo: number | null; readUpTo: number | null };
type VoiceView = { id: string; name: string; gender: "female" | "male" | "neutral"; description: string; preview: string };
type Attachment = { id: string; name: string; mime: string; size: number; width?: number; height?: number };
type Message = { id: number; agentId: string; role: "andrei" | "agent" | "system"; kind: "text" | "question" | "call" | "notice" | "secret"; body: any; createdAt: string };

type CallView = { id: string; agentId: string; direction: "in" | "out"; status: "ringing" | "active" | "ended" | "missed" | "declined"; reason: string | null; startedAt: string; endedAt: string | null; transcript: { who: "andrei" | "agent"; text: string; at: string }[] };
```

Call ids are strings (`c` + message id is fine). Question ids are `q<number>`.

Voices (added 2026-12-01):
- `AgentView.voiceId` is the agent's current voice, one of the `VoiceView.id`s (`null` only when the catalogue is empty).
- `{ t: "agent.voice", agentId, voiceId }` sets it. The server stores it and broadcasts `{ t: "agent", agent }` with the new `voiceId` to every client, the sender included; that frame is the confirmation. Setting the voice the agent already has changes nothing and broadcasts nothing. An unknown agent or voice changes nothing; an unknown voice posts the notice "No such voice." in that agent's chat. No `clientId`, no ack. The new voice is used from the agent's next phrase, also in a call that is running.
- `VoiceView.preview` is the URL of a short mp3 sample of the voice: `GET /voices/<voiceId>/preview` (Russian) or `…/preview?lang=en` (English), `content-type: audio/mpeg`, `cache-control: public, max-age=86400`; 404 for an unknown voice, 503 when it had to be synthesised and synthesis failed. Most voices have a sample file; for one without, the first request synthesises a line and costs ElevenLabs credits, so fetch a preview only when Andrei asks to hear it, never all of them up front.

Call audio (changed 2026-12-01, streaming):
- Every `call.audio` frame is followed by one binary frame that is a complete audio file the browser can decode on its own (`decodeAudioData`). Replies and call reasons are streamed: each sentence arrives as several `audio/wav` frames (16-bit mono PCM, 24 kHz; the first about 0.1 s of audio, then about 0.25 s each). Fixed phrases (greeting, apology, «Подробности в чате.», the filler) and the TTS fallbacks arrive as one `audio/mpeg` frame each.
- `seq` grows by one per frame within a call. Play the frames of a call in `seq` order, each starting exactly where the previous one ends (schedule on the `AudioContext` clock, as `createPlayer` does); then the WAV chunks join without gaps.
- `call.stopAudio` still means: stop and drop everything queued for that call. No frame of the interrupted answer follows it.

- `attention` = open question cards + pending T3 runtime requests on the agent's own thread (it is blocked in T3) + pending secret cards + waiting T3 prompts in its sub-agent, linked and child threads (section 13.2) + a ringing call + missed calls Andrei has not seen. The page title sums it over all agents. Any of these makes `status` `waiting-for-you`.
- `unread` counts agent messages after the last `read`, except texts with `body.via === "call"` (shown inside the call, not in the chat); Andrei's messages and notices never count.
- `readMessageId` (added 2026-12-02) is that read mark: the id of the last message of the agent when `read` was last sent (Andrei's own message and answer move it too). The unread messages are exactly those with a larger id, role `agent`, not a `via: "call"` text. A client places its "Unread messages" divider before the first of them (section 14).
- `deliveredUpTo` and `readUpTo` (added 2026-12-02) are the ticks of Andrei's messages to that agent: the id of his newest message that reached the agent's T3 thread, and of his newest one the agent has started on; `null` until there is one. Every one of his messages with an id at or below a watermark has that state, so a client only compares ids. His messages here are his texts and voice messages (role `andrei`, kind `text`, not `via: "call"`, one he typed straight into the T3 thread included) and his card answers, which count under the card's message id. Delivered: Crew's outbox handed it to T3 and T3 accepted it (the send or the start of a new context returned a run, an earlier attempt was found in the thread, or it was steered into the running turn); one T3 queued behind a running turn is delivered. Read: the run that carries it is `running` or `waiting` or has ended (seen by the poll, section 10), or it was steered into a running turn. A message still in Crew's outbox (T3 refused it, or a context is being replaced, section 8.4) is neither. Messages that go out in one send move together. Words said in a call get no ticks. A message typed into the T3 thread moves them only while none of his messages waits in Crew's outbox. Both only grow, are stored on `agents` (section 5) and survive a restart; every change pushes the `agent` frame. An answer counts under its card's id, so a card answered after a newer message of his was delivered shows delivered at once.
- A notice about the agent being blocked in T3 carries `body.t3Request: { kind: "user_input" | "command" | "link" | string, link, requestId? }` (text "<Name> is waiting in T3: a question" / "… a command to approve", or for a sub-agent the text of section 13.2), so the UI can show a button that opens the thread.

- Calls that Crew closed as stale at startup (ringing → `missed`, active → `ended`) are sent to every client that connects in the next 15 minutes as `{ t: "message" }` + `{ t: "call" }` right after the snapshot, so a tab that was in the call learns it dropped.
- Notice, banner and intake error texts are short plain English (`server/texts.ts`); technical error details go only to the `events` table (and the service log). What the agents write and say stays in their language.

Added 2026-12-01 (lost pastes): the page keeps its last 40 keyboard, focus, paste and input events (keys with Cmd/Ctrl/Alt only, lengths but never the pasted text) and sends `{ t: "diag", agentId, event, detail }` when a Cmd/Ctrl+V gets no `paste` event within 0.5 s and the composer did not change (`paste-missing`), a `paste` the page handled or that carried text left the composer unchanged (`paste-no-text`), or a `paste` that listed `text/plain` came with no text, which is how the Chrome bug in section 14 (Composer) would look if it struck before the page read the event (`paste-empty`); each `paste` line says whether the page handled it (`handled=1`); at most one every 10 s and 20 per page. The server logs it as the event `client-diag` (event cut at 60, detail at 4000 characters). The iPhone app sends the same frame once per launch with `event: "apns-register-failed"` when iOS refuses to register it for push (always so on the free Personal Team build).

Added 2026-12-01: the page sends `{ t: "call.diag", agentId, callId, event, detail }` during a call; the server logs it as the event `call-diag` (event cut at 60, detail at 600 characters). Events, each with `ms=` since the call started:
- `browser`, `mic-open` (device, rates, AudioContext state), `capture` (`AudioWorklet` or `ScriptProcessor`), `first-frame` (the mic is heard; the detector in use), `levels` after 8 s (frames, peak level, peak speech score, energy floor, detector, Silero ms per frame).
- Silero loading: `vad-loading` (state when the call starts: what the page prewarm already fetched), then `vad-code`, `vad-model` and `vad-wasm` (bytes, ms, bytes transferred, content encoding), `vad-ready` (session creation ms) or `vad-failed` (HTTP error, `… download stalled: no data for 15 s …`, code timeout); `vad-slow` with bytes so far at 5, 15, 30 and 60 s while it is not ready; `vad-retry` when a failed load is retried during the call.
- `detector`: `energy reason=vad-loading|vad-failed|silero-error …` or `silero reason=prewarmed|loaded` / `silero … replayed=<frames>` when it takes over.
- Fallbacks and stalls: `worklet-failed`, `worklet-stuck`, `no-frames` (rebuilt on ScriptProcessor), `stall permission|opening|suspended|silent|no-audio`, `ctx-state`, `mic-failed`.
- `speech-start` and `utterance` also carry `guarded=true|false` (the raised echo thresholds were on).
- The first three `speech-start`, `utterance` (seconds, detector) and `misfire`.

On connect the server sends `{ t: "version", web: "<index-….js>" }`, the entry bundle named in `web/dist/index.html`; a page running another bundle reloads itself once outside a call.

Static files carry an `ETag` and answer `304` to a matching `If-None-Match`. `/assets/` and `/vad/` hold only content-hashed names; a file that resolves inside them is sent with `cache-control: public, max-age=31536000, immutable`, and everything else, `index.html` and the SPA fallback included (also for paths like `/assets/..%2Findex.html`), with `no-cache`. `npm run build` writes `.br` and `.gz` next to every compressible file of 1 KB or more (html, js, css, json, svg, wasm, onnx, map); the server picks `br`, then `gzip`, by `Accept-Encoding` (q=0 refuses), sends `Content-Encoding` and `Vary: Accept-Encoding`, and gives each encoding its own ETag. The `.br`/`.gz` files are written under a temporary name and renamed, so the live server never sees a half-written one. The VAD files go from 17.6 MB to 4.7 MB with brotli; large compressed files are cached in `node_modules/.cache/crew-precompress/` by content hash, so rebuilds stay fast.

### 13.1 Delivery guarantees (added after the UI review)

- Every browser frame that carries Andrei's input has a `clientId` (random string made by the browser): `send`, `answer`, `voice.message`, `call.start`, `call.text`. `voice.message` may also carry `questionId` (a voice answer to a card).
- The server answers each of them with `{ t: "ack", clientId, callId? }` as soon as it has accepted the frame (for `voice.message` after the bytes arrived, before transcription; for `call.start` with the call id it created or joined). A frame whose `clientId` the server has already accepted is acknowledged again and otherwise ignored, so re-sending after a reconnect is always safe.
- Andrei's resulting message keeps the id in `body.clientId`. A failed transcription produces a `notice` with `body.clientId` too, so the browser can clear its pending bubble.
- The browser keeps every un-acknowledged frame (and voice bytes) and re-sends it after each reconnect; after 45 s without an ack it shows "not delivered · Retry" and keeps the text.
- Liveness: the server sends `{ t: "ping" }` every 25 s; the browser answers `{ t: "pong" }` and reconnects if it has received nothing for 60 s. The server drops sockets that have not answered for 60 s.
- The server ignores an `answer` to a question that is already answered (and acks it).
- `{ t: "call.moved", callId }` is sent to the previously bound socket when another socket takes over a call; that tab releases its microphone.

### 13.2 T3 prompts: secret cards and "waiting in T3" (added 2026-12-02)

Until then an agent that asked for a secret with T3's `request_secret` tool showed only "typing" in Crew: T3 opened its secure card in its own app, and Crew never saw the request. What T3 0.1.10 does (read from its code and database on 2026-12-02):

- `request_secret` (a T3 MCP tool every Claude thread has) records a turn item `type = 'secret_request'` in `orchestration_v2_projection_turn_items` of the asking thread, id `turn-item:secret-request:<thread>:<client request id>`. Its status is `waiting` while it waits, then `completed` (saved) or `cancelled` (declined or ended); the payload has `label`, `reason`, `url?`, `placeholder?`, `delivery?: "file"` and `secretStatus: "pending" | "saved" | "declined" | "cancelled"`. It is not a runtime request, which is why Crew never saw it. The tool keeps the run `running` until an answer; it gives up after `timeoutMs` (default 10 minutes, at most 1 hour) or when the run ends, and then records `cancelled`.
- The answer is the WebSocket RPC `secrets.answerRequest` with `{ threadId, turnItemId, answer: { type: "save", secret } | { type: "decline" } }`: the same socket, session and framing as `orchestration.dispatchCommand` (section 4.1), scope `orchestration:operate`, which Crew's session already has. It is what T3's own card sends. T3 stores the value in its own secret store; with `delivery: "file"` the agent gets a private file its commands can read for 24 hours, otherwise a `secretRef` it can hand to T3 tools, never the value. A refusal is `SecretRequestError { reason }`: `not_found`, `already_answered`, `agent_stopped` (the run has ended), `store_failed`, `record_failed`, `load_failed`.
- T3's other prompts that stop an agent are turn items too: `approval_request` (`requestKind`, `prompt`: the command), `user_input_request` (`questions[]` with `header`, `question`, `options`) and `link_request` (a pairing code for another machine: `label`, `reason`, `hint`). The first two carry `requestId`, the id of the row in `orchestration_v2_projection_runtime_requests` that step 10.4 reads.
- A waiting item has status `pending`, `running` or `waiting`. With exactly `status IN ('pending', 'running', 'waiting')` in the query, SQLite reads T3's partial index `orchestration_v2_projection_turn_items_active_run_idx`, so one query over every thread costs about 0.02 ms (`T3.waitingPrompts()`). Filtering on `type` alone scans the table: about 6 s on the live database (97 000 items).

**Whose prompt.** A waiting prompt belongs to a super agent when its thread is the agent's current or earlier thread (`agent_threads`), one of its sub-agents or linked threads (any state), or a T3 child of one of these (`lineage.parentThreadId`, followed up to 5 levels: `delegate_task` children). Prompts in other threads, Andrei's own included, are left to T3.

**Secret card.** Each `secret_request` of an agent becomes one message, role `agent`, kind `secret` (once per request id: processed key `secret:<turnItemId>`):

```ts
type SecretBody = {
  requestId: string;
  threadId: string;
  label: string;
  reason: string;
  url?: string;
  placeholder?: string;
  delivery: "file" | "ref";
  status: "pending" | "saved" | "declined" | "cancelled";
  answeredAt?: string;
  from: { kind: "agent" } | { kind: "sub-agent" | "linked"; title: string };
  link: string;
  text: string;
};
```

- `url` only when it is `http(s)`. `delivery: "file"`: "Kept out of chat, in a private file this agent's commands can read for 24 hours"; `"ref"`: "Stored securely, never shown to the agent" (T3's own wording). `from.kind` is `agent` when the super agent itself asked; otherwise the sub-agent's or linked thread's title (a child thread counts as the sub-agent it descends from). `link` opens the asking thread in T3.
- `text` is a plain-language fallback for clients that do not draw the card (the iPhone app draws an unknown kind as a text bubble from `body.text`): `Needs a secret: <label>. Enter it on Crew’s web page, or in T3.` while pending, then `Secret “<label>”: saved securely.`, `… declined.`, `… request ended.`
- The status follows T3 on every poll: `pending` while the item is waiting; after that T3's `secretStatus` (`cancelled` also when the item is gone). The body never holds the value, and nothing in Crew stores, logs or broadcasts it.

**Answering.**

- Browser → server: `{ t: "secret.answer", agentId, messageId, answer: "save" | "decline", secret?: string, nonce: string }`. It has no `clientId` and is never acknowledged, queued, stored or re-sent: the page sends it once, only while connected.
- Server → that socket only: `{ t: "secret.result", nonce, messageId, ok: true }` or `{ t: "secret.result", nonce, messageId, ok: false, error }`, `error` a short English sentence (T3's wording for its refusals, e.g. "This secret request was already answered.").
- The server accepts it only for a `secret` message of that agent with status `pending`, and for `save` a `secret` that is not empty after trimming and at most 65 536 characters. It calls `secrets.answerRequest` straight away (not behind the queue of settles and starts), with a 15 s limit (issuing a new T3 session alone took 5.6 s on a loaded server), and on success sets the card to `saved` or `declined` with `answeredAt` and broadcasts it. If T3 may have got the answer but did not reply, the error says so; the next poll shows T3's state either way.
- The value exists only in the frame and in memory for that call. The event `secret-answered` logs `{ messageId, requestId, threadId, answer, ok, error? }`; a rejected frame is logged by its type only.

**Other prompts.** A waiting approval, question or link request in a sub-agent's, linked or child thread posts one notice in the agent's chat (key `prompt:<turn item id>`; its own key, so the forward of step 10.4, which marks `request:<runtime request id>`, does not suppress it; on the agent's current thread a prompt with a runtime request is left to step 10.4, so it never gets two notices): `body.t3Request: { kind: "command" | "user_input" | "link", link, requestId }`, text `Sub-agent “<title>” is waiting in T3: a command to approve: <command>` (`… a question: <first question>`, `… to link another machine`), cut at 200 characters. Prompts on the super agent's own thread keep the notice of step 10.4. Sub-agent runtime requests are still forwarded to the super agent as well: it can answer a question with T3's `t3_pending_request` tool, but not an approval or a secret.

**Status.** `attention` also counts pending secret cards and waiting prompts in sub-agent, linked and child threads, so the agent shows `waiting-for-you` and the typing indicator gives way. `SubView.waiting?: "secret" | "approval" | "question" | "link"` names the first thing a sub-agent (or its child threads) waits for in T3.

**Without Claude.** With `CREW_T3=fake`, `POST /api/dev/secret` `{ agentId | threadId, label?, reason?, url?, placeholder?, delivery? }` makes a secret request on that thread (the agent's current one by default; it needs a running turn for an answer to be taken), `POST /api/dev/prompt` `{ threadId, type: "approval_request" | "user_input_request" | "link_request", payload, requestId? }` another prompt, and `POST /api/dev/end-prompt` `{ itemId, status? }` ends one as T3 would.

**For the iPhone app.** To draw the same card: render kind `secret` with `status: "pending"` as a card with the label, the reason, an "Open <host>" link for `url`, a secure text field (no autocorrect or suggestions, not saved by the keyboard), "Save securely" and "Decline", and the `delivery` sentence; send `secret.answer` with a fresh `nonce` and wait for `secret.result` with the same `nonce`; show `error` when `ok` is false, and clear the field when it is true. Other statuses are one line: `<label> · Saved securely and kept private` / `Declined` / `Request ended`. Until then `body.text` tells him where to enter it.

### 13.3 Attachments (added 2026-12-02)

Files go up over HTTP before the message, then the message names them by id. The web page and the iPhone app use the same API.

- **Upload:** `POST /api/files?agent=<agentId>&name=<file name, URL-encoded>`, the raw bytes as the body, `Content-Type` the file's type. No token (like `/ws`, the server is reachable only over the tailnet); a request with an `Origin` must come from an allowed origin (403 otherwise), a native client sends none. At most 25 MB (`413 { ok: false, error: "The file is larger than 25 MB." }`); empty → 400; unknown agent → 400 `No such agent.`; GET → 405. Success: `200 { ok: true, file: Attachment }`. The server takes the type and size of PNG, JPEG, GIF and WebP from the bytes (a body that claims one of them and is not becomes `application/octet-stream`); other types keep the `Content-Type`, or one guessed from the name. The name is reduced to its last path part without control characters and `<>:"|?*`, at most 120 characters and 200 bytes with its extension. Uploads never sent are removed after 7 days, so a frame naming one later is refused as unknown. Each upload is event `file-uploaded`.
- **Send:** `send` or `voice.message` with `attachments: [id, …]` (section 13). An id that is unknown or was uploaded for another agent rejects the whole frame with the ack error `An attachment wasn’t found. Attach it again.`; more than 10 → `At most 10 attachments per message.`. The resulting message's `body.attachments` lists the `Attachment`s in order. Re-sending a frame with the same `clientId` is safe as for any frame.
- **Download:** `GET /files/<id>` (or `/files/<id>/<anything>`, for a nicer URL), `HEAD` too. PNG, JPEG, GIF, WebP, PDF and plain text are `inline`, anything else `attachment`, with `filename*=UTF-8''<name>`; `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox …` (not for PDF, which the browser viewer needs), `Cache-Control: private, max-age=31536000, immutable`. Unknown id → 404.
- **Images for the agent:** before upload a client shrinks a PNG, JPEG or WebP whose long side is over 2000 px to 2000 px (as T3's own app does), and one still over 3.5 MB to JPEG; HEIC becomes JPEG where the platform can decode it. The server does not resize: an image over 3.75 MB or 2000 px (a GIF, or one the browser could not decode) reaches the agent only by its path. The iPhone app should send photos as JPEG (not HEIC) at most 2000 px on the long side.
- **What the agent gets:** section 6 (`(attached: <path>)` lines) and 4.1 (images through T3's attachment store).

## 14. Web app (`web/`)

English UI (since 2026-12-01), built to the approved design in `design/v2-en/` (screens in `out/`, motion in `MOTION.md`). Desktop first; at phone width (≤ 760 px) it follows `design/v2-en/iphone.html`.

- Three columns on desktop: agents (left), the chat, the agent's panel (right).
- Left panel: one row per super agent: avatar with a coloured status dot (amber waiting for you, green working or in a call, grey idle, violet refreshing memory, red error; no status words), name, time and a one-line preview (the open question, the last message, the call timer during a call, the reason while it rings), and a counter on the right: amber with `attention` when the agent waits for Andrei, grey with `unread` otherwise. The panel is open (240–480 px, 320 by default) or the avatar rail (76 px, the counter moves to the avatar); see 17.5 for how its edge is dragged. The footer holds the connection state (shown only when not connected) and the settings: theme Auto/Light/Dark and "Speech speed", a slider from 1.0× to 2.0× in steps of 0.1 with the value shown (e.g. "1.5×") and a play button that plays the voice sample of the selected agent (on the phone list, of the first agent) at that speed, in the sample language last chosen in the voice list; disabled during a call. Moving the slider stops a sample that plays and, 150 ms after the last step, sends `settings.speechRate`; the value then comes back to every open page with the `settings` frame. The left panel has no buttons of its own (since 2026-12-02): its inner edge is dragged (17.5). The right panel is shown and hidden by the sub-agents button in the chat header.
- Right panel (280–560 px, 320 by default, its inner edge dragged as in 17.5; shown or hidden from the chat header; overlays the chat below 1100 px at the same width, at most the window minus 48 px), one scrolling column below its header (since 2026-12-02): "To discuss · N" (17.5), the agent's sub-agents (dot, title, activity, "needs you" when an open question's task or topic matches it, "working", "queued", "failed", and "· linked" at the end of the meta line of a linked thread; a row opens the T3 thread), "Completed · N", the name and character card (17.5), the agent's voice (name, gender, description, a preview button and "Change", which slides up the voice list: every catalogue voice with name, gender, description and a play button; the sample language is Russian or English; a click on a row sends `agent.voice` and the check stays pending until the `agent` frame confirms it; previews are fetched only on click, play at `speechRate` like call speech, and stop when a call starts) and the model card (model, context size).
- The speech speed is not a browser preference: it lives on the server (section 13). The panel and theme choices are kept per browser in `localStorage` under `crew.ui` (`{ left: "open" | "rail", right: "open" | "hidden", theme: "system" | "light" | "dark", leftWidth: number, rightWidth: number }`; a stored `left: "hidden"` from before 2026-12-02 opens the panel); `index.html` applies the theme before the first paint.
- Unread divider (added 2026-12-02): when a chat opens with `unread > 0`, the page keeps the agent's `readMessageId` of that moment and shows a line "Unread messages" before the first unread message (section 13), and opens the chat scrolled so that line is at the top (at the bottom when everything after it fits). The line stays while the chat is open, also after the page has marked the chat read; leaving the chat and coming back shows it only if new messages came meanwhile. When the page regains focus with unread messages in the open chat, the line moves to the first of them; the scroll is left alone then.
- Chat: day pills, bubbles (Andrei right, agent left with light Markdown: paragraphs, bold, lists, inline code, links), voice messages (mic badge, waveform, transcript), call rows (direction, duration or time, reason, expands to the transcript; a live call shows its phase), notices (small pills; a T3 request notice is amber with "Open in T3"), secret cards (section 13.2: "Secret" chip, who asks when it is a sub-agent or linked thread, label, reason, "Open <host>" for its page, a masked field (a text field drawn as dots with `-webkit-text-security`, outside any form, so no browser offers to save it as a password), Save securely (or Enter), Decline, the delivery sentence; the value is read from the field once on submit, sent with `secret.answer` only while connected, never kept in state, storage or diagnostics, and the field is cleared on success; a saved, declined or ended card folds to one line like an answered question card; pasting into the field goes through the paste fix below, and while a secret card waits, a paste made outside any field goes into its field, or nowhere when several wait, never into the message box), a typing indicator while the agent works on Andrei's last message. Replies (added 2026-12-01, like Telegram): a double click on a text or voice message, Andrei's or the agent's, anywhere across the full width of its row, the empty space beside the bubble included (since 2026-12-02; a swipe to the left on a touch screen, also across the whole row), makes it the reply target; the composer shows "Reply to <agent>" or "Reply to yourself" with the quote and a cancel button (Esc cancels too); the next text or voice message carries it; the sent bubble shows the quote above the text, and a click on it scrolls the original into the middle of the chat and highlights its row for a moment (a toast if it is not loaded). The target is kept per agent until it is sent or cancelled. Question cards, call rows and notices are not reply targets. Question cards: tag (Question / Urgent), task, context, question, the recommendation with the main "Yes" button, option buttons, a field to answer in words with a mic for a voice answer, the "If no answer" line; after an answer the card collapses to "You answered …".
- Composer: field (Enter sends, Shift+Enter newline; it grows up to 220 px and then scrolls, and after a change with the caret at the end, a long paste included, it scrolls to the end so the caret stays visible, added 2026-12-02), a paperclip on its left, mic for a voice message (live level bars, cancel, send) and a call button (on the phone the call button is in the header). Attachments (added 2026-12-02, `web/src/attachments.ts`): the paperclip opens the file picker (several files), files dropped anywhere on the chat column attach too ("Drop files to attach"; a file dropped elsewhere on the page is ignored instead of opening it), and a paste that has no plain text but has files (a screenshot copied with Cmd+Ctrl+Shift+4) attaches them; a paste with plain text is the text paste below, unchanged, even when it also carries an image (Excel, Word). Each file becomes a tile above the field (image thumbnail or file name and size, an upload bar, × to remove, a red frame with retry when the upload failed); it is shrunk as in section 13.3 and uploaded at once, kept per agent until sent or removed, at most 10. Send (Enter, button) works with text, attachments or both; while an upload runs the button pulses and the message goes as soon as all are uploaded (further presses and the mic wait meanwhile); with a failed one it does not go ("Some attachments didn’t upload. Retry or remove them."). A voice message recorded meanwhile takes the attachments with it (the failed ones stay); a voice message still waiting for an upload when Andrei leaves the chat goes at once with the files already uploaded, the others stay as tiles. In the chat, pictures with a known size show in the bubble at their aspect ratio (one at most 300×340 px, several as a two-column grid of squares), so the list never jumps when they load; a click opens them full screen (Esc, a click outside or × closes; a button opens the original in a new tab); other files are a row with an icon, name and size that opens or downloads the file. A message of pictures only has a thin bubble. The page inserts pasted plain text itself (`web/src/paste.ts`, added 2026-12-02): a `paste` listener on `window` in the capture phase takes the text from the event, cancels the browser's paste and inserts it at the caret with `execCommand("insertText")` (one undo step, React sees an `input` event; `setRangeText` and an `input` event if the command is refused). This is for the composer and the other plain text fields (a card's answer field). Why: Chrome before 157 on macOS (crbug.com/568453825, fixed in Chromium commit fc5529f, position 1712562) sometimes drops a paste of text copied outside Chrome. Chrome's asynchronous pasteboard-change notification gives the clipboard a new token in the middle of the paste; `paste` and `beforeinput insertFromPaste` fire, then Blink sees the token changed and inserts nothing. Dictation apps such as OpenSuperWhisper write the pasteboard and post a synthetic Cmd+V at once, so they hit it nearly every time. A quick Cmd+V after copying in another app hits it sometimes (a second press works). Andrei's browser reported Chrome 155 on 2026-12-01, and the `client-diag` events showed exactly this. A paste while no text field has the focus goes into the composer (added 2026-12-01 for dictation apps, which post Cmd+V to whatever has the focus): Cmd/Ctrl+V with the focus on a button, the list or the page moves the focus to the end of the composer before the browser pastes, and a `paste` event that still reaches a non-editable element is inserted there. A paste into a text field goes into that field, not the composer. Pastes without plain text and without files, into other kinds of fields and into read-only fields are left to the browser; nothing is redirected while the composer is inert (recording, call screen).

- Call screen: covers the chat column on desktop and the whole screen on the phone: agent name, timer, the agent's figure in rings, phase pill (connecting…, listening, thinking, speaking, muted, no microphone, offline), the live transcript, a text field «Type to <agent>» (Enter sends `call.text`; the line shows in the transcript as his and the agent answers aloud; a paste with no text field focused goes into it while the call screen is open; an error from the server shows under it; added 2026-12-02, web only), Mute and End. It can be minimized to a green call bar under the chat header and opened again. Microphone problems show a card with "Try again" and "Type in chat". Incoming call: a card at the top right on desktop (Accept, Decline, Reply with a message), full screen on the phone; ringtone as before.
- Motion follows `design/v2-en/MOTION.md` (panel widths, message entry, badge pops, the Yes check and card collapse, the call screen growing from the call button, phase pill swaps, mic-level rings, voice level on the figure, call bar, incoming card). `prefers-reduced-motion` turns movement into short fades and stops loops. Small avatars and logos do not animate; the figure animates on the call screen.
- Notifications: ask permission on the first click; notify (and play a short sound) for new question cards, agent messages and calls when the tab is hidden or another agent is selected. The page title shows the number of unanswered items.
- Reconnects the WebSocket automatically and re-renders from the snapshot.

Brand art (`web/src/brand/art/`, read by `web/src/brand/art.ts` and shown by `components/Avatar.tsx`): replacing the artwork is a file swap. File names are lower case, the agent id is the id from `config/agents.json`, and each name can be `.svg` (inlined, so its CSS can follow `data-state` and `--amp`) or `.png` / `.webp` / `.jpg` / `.avif` (shown as an image; an SVG wins when both exist):
- `<agentId>-avatar.<ext>`: the small avatar (list, rail, chat header, panel), a square that fills its circle.
- `<agentId>.<ext>`: the large figure on the call screen and the incoming call.
- `<agentId>-<state>.<ext>` and `<agentId>-avatar-<state>.<ext>` (state = `idle`, `listening`, `thinking`, `speaking`): optional per-state files; used for that state instead of the file without a state.
- Lookup order: avatar → `<id>-avatar-<state>`, `<id>-avatar`, `<id>-<state>`, `<id>`; call figure → `<id>-<state>`, `<id>`, `<id>-avatar-<state>`, `<id>-avatar`; nothing found → initials on a grey circle.
- `logo.<ext>` (wordmark for light), `logo-dark.<ext>` (optional), `mark.<ext>` (the rail), `app-icon.svg` (favicon) and `app-icon.png` (iOS home screen icon, 180 px), the last two referenced from `web/index.html`.
- An inlined SVG gets `data-state` (`idle | listening | thinking | speaking`) on its root; while the agent speaks and the page has its audio level, it also gets `data-live` and the CSS variable `--amp` (0…1, from the playback level, fast attack, slower release), as in `design/brand/README.md`. Without a level the SVG keeps its own speaking loop. A PNG figure is scaled slightly with `--amp`. `<style>` blocks of the SVGs are injected once per page, element ids are made unique per copy, and `data-agent` attributes inside the art are renamed to `data-figure`.
- Now: direction A "Flock" (`design/brand/a-flock/svg/` copied as is, plus `app-icon.png` made from its 1024 px PNG).

`web/src/audio/` API (used by the UI):

```ts
export function startCallAudio(opts: { onUtterance(wav: ArrayBuffer): void; onSpeechStart(): void; onLevel?(level: number): void; onDiag?(event: string, detail: string): void; onStall?(reason: "permission" | "opening" | "suspended" | "silent" | "no-audio", leftMs: number | null): void; signal?: AbortSignal }): Promise<{ stop(): void; setMuted(muted: boolean): void }>;
export function prewarmCallAudio(): Promise<void>;
export function createPlayer(opts?: { rate?: () => number }): { enqueue(mp3: ArrayBuffer, opts?: { greeting?: boolean }): void; stopAll(): void; isPlaying(): boolean; onIdle(cb: () => void): void };
export function playClip(data: ArrayBuffer, rate: number, onEnded: () => void): Promise<{ stop(): void }>;
export function playbackLevel(): number;
export function startVoiceMessage(opts?: { onLevel?(level: number): void }): Promise<{ stop(): Promise<{ data: ArrayBuffer; mime: string }>; cancel(): void }>;
export function startRingtone(): { stop(): void };
export function unlockAudio(): void;
```

`getUserMedia` with echo cancellation, noise suppression and auto gain. Utterances are encoded as 16 kHz mono 16-bit WAV.

Call audio must not wait for a download (added 2026-12-01, after a call stayed at «Включаю микрофон…» for 60 s while 17 MB of VAD files were loading):
- One capture graph per call: the mic goes through an inline AudioWorklet (a Blob URL, no network; ScriptProcessor if the worklet fails or gives no audio in 2.5 s) and is cut into 16 kHz frames of 512 samples (32 ms).
- `startCallAudio` resolves on the first frame, usually within 0.1–0.5 s; that is when the call screen drops "Turning on the microphone…". Before that, after 2.5 s the screen says why it waits: permission prompt, slow device, suspended audio (a tap resumes it), no audio on the worklet ("…trying another way…", rebuilt on ScriptProcessor), or no audio with nothing else to try ("No sound from the microphone. Check it isn’t muted in the system. Waiting N s more."). With no audio 8 s after capture started, whichever path, it fails with "The microphone gives no sound." and "Try again". Hanging up aborts a start that is still pending and releases the mic.
- One segmenter with Silero's rules (start ≥ 0.5, stop < 0.35, 250 ms of speech, 0.6 s redemption (1.1 s until 2026-12-01: a pause after that cuts the utterance, and words he adds after it reach the running turn by steer), 400 ms pre-speech pad; 0.8 and 250 ms while guarded against echo; an utterance is cut at 60 s) is fed by one of two detectors (`web/src/audio/pipeline.ts`, no DOM, unit-tested):
  - energy, from the first frame: frame level above an adaptive noise floor (the minimum over 1.5 s, falling at once and rising at most 7.8 dB/s, never below −60 dBFS; at least −50 dBFS while guarded), mapped so 12 dB above the floor scores 0.5 and 18 dB scores 0.8, averaged over 5 frames. Frames below −90 dBFS (digital silence at mic start or after unmute) do not touch the floor; the floor starts at the first real frame;
  - Silero v5 (onnxruntime-web, one thread, in a dedicated module worker `web/src/audio/silero.worker.ts`), as soon as it is ready. Each frame is posted to the worker as it arrives, in order (the model keeps state per call), and the segmenter takes the answers in the same order, so a busy page delays the answers but never reorders or drops them. On the switch the frames the segmenter holds (pad and any open segment) are replayed through Silero, so a phrase that started on the energy detector is finished by Silero, nothing said is lost and the speech start is not repeated; if Silero throws during the replay the rest of the held frames keep their energy scores. If Silero throws later, the worker dies, or the median of its own compute time over the last 32 frames is above 24 ms (measured in the worker, so main-thread jank does not count), the call falls back to energy; more than 600 frames waiting also falls back.
- Speech rate: every clip the call player plays (replies, reasons, greeting, apology, «Подробности в чате.») and the voice preview (`playClip`) is time-stretched to `speechRate` from the snapshot or the latest `settings` frame (`web/src/audio/stretch.ts`, WSOLA, no dependencies; `playbackRate` is not used because it raises the pitch). Each decoded clip is stretched on its own right after decoding: 20 ms Hann frames at 50% overlap, each next frame taken within ±6 ms of its nominal place where it best matches the natural continuation of the previous one (cross-correlation, coarse at ~12 kHz, then refined), so the pitch stays. The first and last samples of a clip are kept exactly, so streamed WAV chunks still join without clicks; a short chunk is squeezed a bit harder inside so the reply as a whole keeps the rate, and a clip under ~50 ms is played as is. Cost: about 2–4 ms of main thread for a 0.1–0.25 s streamed chunk, about 12 ms per second for a whole mp3; nothing is held back, so the first chunk still starts at once. At rate 1 clips are played untouched.
- The screen stays on while a call is open (Andrei, 2026-12-02: his laptop screen went dark mid-call): the call session takes a Screen Wake Lock (`navigator.wakeLock.request("screen")`, `web/src/wakeLock.ts`) when a call starts, is accepted or rejoined, takes it again when the tab becomes visible (the browser drops it while the tab is hidden), and releases it when the call ends. Browsers without the API, or that refuse it, just let the screen sleep as before. The iPhone app does the same with `UIApplication.shared.isIdleTimerDisabled` in `CallController`.
- Calling an agent sounds like a phone call (Andrei, 2026-12-01): the page plays ringback (425 Hz, 1 s on, 2 s off, `startRingback`, Web Audio, no files) until the agent picks up, and the player holds everything it is given meanwhile (`holdFor`). The pick-up is the first audio frame of the call or the server's `speaking` phase (also when the greeting cannot be spoken), at the latest after 150 s: the first tone always plays its full second, a later tone is cut short, a click follows 0.15 s later, and the player resumes right after the click (`resumeIn`), so the greeting starts there. While it rings the call screen shows "connecting". The ringback counts as sound for the echo guard, so the microphone does not take the tone for speech. An incoming call (the agent rings) has no ringback.
- Streaming: from the confirmed speech start (`real-start`) the pipeline hands every frame of the current segment, once and in order, to the call session (`onSpeechFrames`, first call marked), which sends them as `call.stream` frames of about 100 ms under a new stream id; the utterance frame names that id. Nothing streams while muted or offline, and a stream whose frame could not be sent is abandoned (the utterance then goes without an id).
- Barge-in: the first speech frame (before it is confirmed) lowers the agent's playback to 15% at once (`duck`, a 15 ms ramp); confirmed speech (250 ms over the agent's voice) stops playback and sends `call.bargein`, and a blip that never becomes speech brings the volume back. Confirmed speech while nothing plays sends `call.hearing`.
- Echo guard: the player reports loud playback (the agent's answers) and any sound (the greeting too). The energy detector is guarded while anything sounds, Silero only during loud playback (so a short word still interrupts the greeting), and both stay guarded 300 ms after the last clip ends.
- Silero is loaded once per page (`prewarmCallAudio`, on the first idle moment after 1.5 s, `requestIdleCallback`) and the call reuses the same load. Everything heavy runs in the worker, never on the main thread: the downloads with their progress, compiling the wasm, creating the ORT session, one warm-up run and every frame afterwards (added 2026-12-01: on the main thread this froze the page for up to ~1.3 s after load). A download that gets no data for 15 s (or a worker that does not start in 60 s) aborts the whole load; a failed load is retried once in the call after 5 s, and again by the next call. The load: the worker chunk with the `onnxruntime-web/wasm` ESM bundle (78 KB), the model and the wasm, fetched by the worker and handed to onnxruntime as `wasmBinary`. Vite imports them with `?url`, so they are served from our own build as `/vad/silero_vad_v5-<hash>.onnx` and `/vad/ort-wasm-simd-threaded-<hash>.wasm` (`@ricky0123/vad-web` is kept only for the model file).

## 15. Deployment

- A new install follows `README.md`: settings in `~/.config/crew/` (section 3), `deploy/crew.service` as a template (`/path/to/crew` and `/path/to/node` replaced by the checkout and an absolute node 22.18+), `tailscale serve` for HTTPS, the iPhone app pointed at `wss://<server>.<tailnet>.ts.net:<port>/ws`.
- `deploy/crew.service` (systemd user unit template): `WorkingDirectory` = repo, `ExecStart` = absolute node `--no-warnings server/main.ts`, `Restart=always`, `RestartSec=3`, `Environment=NODE_ENV=production`; every other setting is in `crew.env`. Installed into `~/.config/systemd/user/` (`systemctl --user daemon-reload` after a change), enabled, lingering on.
- Andrei's install on claude-box: the unit in `~/.config/systemd/user/crew.service` runs `/home/orchestrator/projects/claude-workers` with node from mise (`~/.local/share/mise/installs/node/22/bin/node`) and still sets `CREW_TZ=Asia/Tbilisi` and `CREW_PROVIDER=claudeCrew` itself; the APNs settings are the drop-in `crew.service.d/apns.conf` (section 16). `~/.config/crew/crew.env` holds the rest: `CREW_OWNER_NAME=Andrei`, `CREW_AGENTS=profiles/andrei/agents.json`, `CREW_ALLOWED_ORIGINS=http://claude-box:4830,https://claude-box.tail44dc01.ts.net:8443`, `CREW_ELEVENLABS_KEY_FILE=~/.recapp/elevenlabs.key` (RECAPP's paid key), and the same `CREW_TZ` and `CREW_PROVIDER`. T3 is found as the newest `~/.t3/runtime/versions/*/t3`. The T3 provider instance `claudeCrew` («Claude · Crew», driver `claudeAgent`, launch arguments `--settings /home/orchestrator/projects/claude-workers/config/super-agent.settings.json`) exists in T3's settings since 2026-12-01; it was added through T3's own settings RPC `server.updateSettings` with `providerInstanceMutation` (session scope `providers:manage`).
- HTTPS for the browser (microphone and notifications need a secure context): `tailscale serve --bg --https=8443 http://127.0.0.1:4830` → `https://claude-box.tail44dc01.ts.net:8443` on Andrei's server. Done by the coordinator only.
- `~/.local/bin/crew` → symlink to `cli/crew.ts`.
- Push to the iPhone app: the three `CREW_APNS_*` settings in `crew.env`, or (Andrei's install) a systemd drop-in `~/.config/systemd/user/crew.service.d/apns.conf` made from `deploy/crew-apns.conf.example` (steps in section 16, Turning push on).
- App Store Connect API for agents: `scripts/asc.ts` (`builds [--limit N]`: the latest builds of the app with bundle id `CREW_IOS_BUNDLE_ID`, default `dev.aiadevs.crew`, newest first: `<version> (<build number>) · <processing state> · uploaded <UTC time> · TestFlight internal <state>`; `apps`: `<id> · <bundle id> · <name>`). Env: `CREW_ASC_KEY_ID`, `CREW_ASC_ISSUER_ID`, `CREW_ASC_KEY_FILE` (default `~/.config/crew/keys/asc-AuthKey_<KeyID>.p8`, where `scripts/install-apple-key.ts asc <KeyID> <secret file>` puts the key), `CREW_ASC_HOST` (tests). Each run signs an ES256 JWT (`kid` = key id; `iss` = issuer id, `aud: "appstoreconnect-v1"`, `exp` 15 minutes after `iat`). Errors are one line: Apple's status, code, title and detail. Not yet run against Apple (no key until the developer account is active).

## 16. Push to the iPhone app (`server/push/`)

Crew sends pushes outbound to Apple (APNs over HTTP/2, `node:http2`, no dependency). The phone does not need to reach the server for a push; it connects over Tailscale after it.

Push is on when `CREW_APNS_KEY_FILE`, `CREW_APNS_KEY_ID` and `CREW_APNS_TEAM_ID` are all set in the service environment (and `CREW_IOS_BUNDLE_ID` if the bundle id is not `dev.aiadevs.crew`). On start Crew logs `crew: push to iPhone on (…)` or `… off (missing …)` once and writes a `push-config` event. Without all three nothing is sent; devices are still recorded. An owner who runs the TestFlight build on their own server needs an APNs key of the Apple team that signs that build (Andrei's), given to them by Andrei; without it their Crew sends no pushes (`README.md`, step 8).

### Turning push on

Andrei hands over the APNs key file `AuthKey_<KeyID>.p8` through a secret window delivered as a file, plus the Key ID and the Team ID in a message (`docs/IPHONE-GUIDE-RU.md`, section 3А). Then, from the repository:

1. `node --no-warnings scripts/install-apple-key.ts apns <KeyID> <secret file>`. It drops the BEGIN/END lines and all whitespace from the paste (lost newlines, spaces, CR), wraps the base64 at 64 characters, checks with `node:crypto` that it is an EC P-256 private key and writes `~/.config/crew/keys/apns-AuthKey_<KeyID>.p8` (folder 700, file 600). It prints only `installed: <path>` and `public key sha256:<16 hex>`. The same key again prints `already installed: <path>`; a different key at that path is refused unless `--force`.
2. `CREW_APNS_KEY_FILE=~/.config/crew/keys/apns-AuthKey_<KeyID>.p8`, `CREW_APNS_KEY_ID=<KeyID>`, `CREW_APNS_TEAM_ID=<TeamID>` in `~/.config/crew/crew.env` (`README.md`, step 8), or the drop-in: `mkdir -p ~/.config/systemd/user/crew.service.d && sed -e 's/REPLACE_KEY_ID/<KeyID>/g' -e 's/REPLACE_TEAM_ID/<TeamID>/' deploy/crew-apns.conf.example > ~/.config/systemd/user/crew.service.d/apns.conf`
3. `systemctl --user daemon-reload`. The coordinator restarts the service (`systemctl --user restart crew`); `journalctl --user -u crew -n 20` then shows `crew: push to iPhone on (bundle dev.aiadevs.crew)`.
4. `crew devices`: `push on (bundle dev.aiadevs.crew)` and the iPhone with `apns …<last 6>` (open the app once to register the token).
5. `crew push-test`: `<short id> · production · apns …<last 6> · 200 OK`, and the notification arrives.

Reading a failure: `403 InvalidProviderToken` = the Key ID or the Team ID does not match the key; `400 BadDeviceToken` = the token is from the other APNs environment (Debug builds from Xcode register `sandbox`, TestFlight and App Store builds `production`); `400 DeviceTokenNotForTopic` or `TopicDisallowed` = the bundle id. A dead-token answer clears the token as for any push; the app registers it again on its next connection.

Devices and hosts: every `devices` row with `platform = "ios"` and `bundle_id = CREW_IOS_BUNDLE_ID` gets pushes; any other bundle id (a free-signing build) is skipped. `env = sandbox` goes to `https://api.sandbox.push.apple.com`, `production` to `https://api.push.apple.com` (`CREW_APNS_HOST` overrides both). One persistent HTTP/2 session per host, opened again after an error, `GOAWAY` or close. Each request: `POST /3/device/<token>`, `authorization: bearer <JWT>` (ES256, header `{ alg: "ES256", kid: keyId }`, claims `{ iss: teamId, iat }`, reused and signed again after 40 minutes or after `ExpiredProviderToken` / `InvalidProviderToken`), `apns-topic`, `apns-push-type`, `apns-priority`, `apns-expiration` (unix seconds), `apns-collapse-id` where noted.

What is pushed (the policy is `server/push/policy.ts`, pure; `server/push/push.ts` applies it to every frame Crew broadcasts):

| Event | Push | Suppressed while Andrei looks |
|---|---|---|
| New agent message: role `agent`, kind `text` (not `via: "call"`, not `via: "event"`, not empty) | alert with `category: "MESSAGE"` (the app offers Reply) to `apnsToken`s, priority 10, expires in 24 h; while sleep mode is on without `sound` and with `"interruption-level": "passive"` | yes |
| New question card (role `agent`, kind `question`) | alert with `category: "QUESTION"` (the app adds Yes / Answer), priority 10, expires in 24 h; quiet in sleep mode as above | yes |
| New secret card (role `agent`, kind `secret`, status `pending`, section 13.2) | alert without a category, body `Needs a secret: <label>` (from a sub-agent `“<title>” needs a secret: <label>`), priority 10, expires in 24 h; quiet in sleep mode as above | yes |
| A call Crew rang (`direction: "out"`) becomes `missed` | alert "Missed call. Reason: …", priority 10, expires in 24 h, `apns-collapse-id: call-<callId>`; unchanged in sleep mode | no |
| A call Crew rings (`crew call`, status becomes `ringing`, `direction: "out"`) | VoIP push to `voipToken`s, topic `<bundleId>.voip`, priority 10, expires in 60 s; unchanged in sleep mode | no |
| The badge total changes without an alert | badge-only push, push type `alert`, priority 5, expires in 1 h, `apns-collapse-id: badge` | no |

- Only messages created after the server started alert (an update of a message, e.g. an answered card, never does). The text with `via: "event"` is the missed-call reason Crew posts next to the missed call; the missed-call alert covers it. Nothing is pushed when a ring ends: the app learns that over the WebSocket.
- "Andrei looks" (Andrei, 2026-12-02 04:10): a connected socket's last `presence` has `visible: true` and that socket sent a frame (any frame, a `pong` too) within the last 30 s, and it is either the web page (Crew is the active tab on the Mac: visible, focused and used within the last minute; any chat or the list) or the app on that alert's agent chat. Then that message or card alert is skipped; the badge-only push still follows. The app on another chat or the list, a hidden, minimised, unfocused or idle page (no interaction for 60 s), or a closed socket never hold an alert back; the app then shows the alert as a banner. A visible presence from a socket silent for over 30 s is ignored: an app iOS suspended keeps its TCP socket until the server drops it after 60 s, and its `presence visible: false` may never have left the phone. A live client answers the 25 s ping, so it always counts. The iPhone app (since 2026-12-02) also writes `presence visible: false` and closes its socket when it goes to the background (locked or another app) without a call or ring; a background launch for a notification action connects with `visible: false` and closes again after the ack.
- Each skipped alert writes an event `push-suppressed` with the agent id and `detail: { purpose, messageId, by: [{ kind: "ios" | "web", agentId, ageMs }] }`, one entry per fresh visible socket that held it back (`ageMs` = time since its last frame). `crew push-log` (section 9) prints these with the `push`, `push-config` and `client-diag` events, and `crew devices` prints the connected clients with their presence and last frame age, so a missing alert can be traced to the client that held it back.
- Alert payload: `{ aps: { alert: { title: <agent display name>, subtitle?, body }, badge, sound: "default", "thread-id": <agentId>, category? }, agentId, messageId, questionId? (cards), callId? (missed calls) }` (in sleep mode a message, card or secret card alert has `"interruption-level": "passive"` instead of `sound`: it arrives without sound or vibration and does not light the screen, with the badge; `server/push/policy.ts` `hushed`); `category` is `"MESSAGE"` for a text message, `"QUESTION"` for a card, none for a missed call or a secret card. `subtitle` (added 2026-12-02) only on a card: `Question · <task>` (`Urgent · <task>` for an urgent card; the task cut at 60 characters; just `Question` or `Urgent` without a task). `body` is the message text without Markdown markers (code fences, backticks, link syntax, list bullets, `* _ ~ # > |`), whitespace collapsed, cut at 180 characters with "…"; for a card the question; for a missed call `Missed call. Reason: <reason>` (or `Missed call.`). `messageId` of a missed call is the call's message.
- VoIP payload: `{ callId, agentId, agentName, reason }` (no `aps`; `agentName` is the display name).
- Badge-only payload: `{ aps: { badge } }`.

Badge: the number of things Andrei still has to look at, the same items the web page counts:

```
badge = Σ over agents  attention + unread − overlap
overlap = the agent's unread messages (role agent, id > read mark) that attention already counts:
          open question cards, pending secret cards, ringing or missed calls, and the missed-call reason text (via "event")
```

`attention` and `unread` are the `AgentView` fields (section 13). So an unread open card counts once, a card Andrei has read but not answered still counts, and a missed call with its reason text counts once. Every alert carries the badge computed at that moment and stores it as the device's `last_badge`. After any `agent` frame Crew waits 3 s (one timer for a burst of changes), computes the badge and sends a badge-only push to each device whose `last_badge` differs. Registering a device also schedules this check. A failed send resets `last_badge` to unknown.

Token cleanup: a response `410`, or reason `BadDeviceToken`, `Unregistered` or `DeviceTokenNotForTopic`, clears that token (the APNs one for an alert, the VoIP one for a VoIP push) from the device row; other errors keep it.

- Test push (`crew push-test`, section 9): an alert to every device that gets pushes and has an APNs token, sent at once and never suppressed by presence, priority 10, expires in 24 h, payload `{ aps: { alert: { title: "Crew", body }, sound: "default", badge }, test: true }` (no agent, no category), the same badge bookkeeping and token cleanup as any alert.

Log: every send is an `events` row of kind `push` with the agent id (none for badge-only and test pushes) and `detail: { purpose: "message" | "question" | "secret" | "missed-call" | "ring" | "badge" | "test", pushType, device, env, token: "…<last 6 hex>", status, reason, badge?, messageId?, callId?, tokenCleared?, quiet? }` (`quiet: true` for an alert sent quietly in sleep mode). The full token and the key are never logged.

## 17. Added 2026-12-02 (Andrei's call at 04:11–04:30): names and characters, activity, the list to discuss, sleep mode, pinned chats, the background model

Every feature here exists on the web page and in the iPhone app (Andrei's rule, 2026-12-02). This section is the contract for both clients; the details of the server side are in the sections it names.

### 17.1 AgentView: new fields

```ts
type AgentActivity = { kind: "thinking" | "agents" | "web" | "memory" | "tools"; at: string };
type AgendaItem = { id: string; text: string; task: string | null; createdAt: string; updatedAt: string };
type AgentView = {
  …the fields of section 13…,
  name: string;              // the display name: the alias when Andrei set one, else the configured name
  projectName: string;       // the configured name from config/agents.json («Claude Workers»), never changes
  alias: string | null;      // the name Andrei gave the agent («Кеша»), null when none
  persona: string | null;    // the character Andrei gave the agent, free text, null when none
  activity: AgentActivity | null; // what the agent's own turn is doing right now; null when its own thread is not running
  agenda: AgendaItem[];      // what is ready and waits to be discussed with Andrei, oldest first
  pinnedAt: string | null;   // when Andrei pinned this chat; null = not pinned
  lastMessageAt: string | null; // createdAt of the agent's newest message from Andrei or the agent (any kind), null when none
};
```

- Clients show `name` everywhere a name is shown (list, chat header, call screen, notifications); Crew's pushes and notices use it too. `projectName` is shown as a secondary line where the name and character are edited.
- `activity.kind`, with the labels the web uses: `thinking` «Thinking» (reasoning or writing its answer, or nothing recorded yet), `agents` «Messaging sub-agents» (`crew sub …`, `crew bg`, T3 thread tools, native sub-agents), `web` «Searching the web» (web search or fetch), `memory` «Checking notes» (reading or writing its memory folder, `crew recall`, `crew status`, `crew agenda`), `tools` «Running a command» (any other command or tool). Other items that are not work (his message that started the turn, a checkpoint, a notification) also count as `thinking`. `at` is when that step started: the item's `startedAt`, else when T3 last updated it; with no item yet, when the turn was requested. While the agent is `working` because of its own turn, the chat shows the label next to the typing dots and in the header status, and the call screen shows it in the phase pill while the phase is `thinking`. A `working` agent whose own thread is idle (only sub-agents work) has `activity: null`.
- `agenda`: the agent keeps it itself (17.3); Andrei can remove an item (17.2). Item ids are `a<number>`.
- Order of the agent list (both clients): pinned agents first, newest `pinnedAt` first; then the others by `lastMessageAt`, newest first, agents with none last; ties keep the order of `config/agents.json`. The snapshot's `agents` already come in this order; after an `agent` frame the client sorts again.

### 17.2 WebSocket frames

Server → client:

- The snapshot carries `sleep: { since: string; by: string | null } | null` (`by`: the id of the agent that turned it on, `null` when Andrei did).
- `{ t: "sleep", sleep: { since, by } | null }`: sleep mode changed; sent to every client, the sender included.

Client → server (no `clientId`, no ack; a malformed frame is ignored and logged as `ws-rejected`; the confirmation is the broadcast named):

- `{ t: "agent.profile", agentId, alias: string | null, persona: string | null }`: sets both at once. Both fields must be present (a string or `null`). Trimmed (whitespace inside the name is folded to one space); empty means `null`; `alias` at most 32 characters, `persona` at most 1500 characters (longer text is refused: nothing changes and the notice "Name up to 32 characters, character up to 1500." is posted in that agent's chat). Confirmation: `{ t: "agent" }` with the new `name`, `alias`, `persona`. Nothing changes and nothing is broadcast when both are the same as before.
- `{ t: "agenda.done", agentId, itemId }` (`itemId` = `a<number>`): Andrei removes an item from the list himself. Confirmation: the `agent` frame without it. An unknown or already removed item changes nothing.
- `{ t: "sleep.set", on: boolean }`: Andrei turns sleep mode on or off by hand. Confirmation: the `sleep` frame (also when nothing changed).
- `{ t: "agent.pin", agentId, pinned: boolean }`: pin or unpin the chat. Confirmation: the `agent` frame with `pinnedAt`.

### 17.3 Server behaviour

- **Name and character.** Stored in `agents.alias` and `agents.persona`. The agent's rules (`RULES.md`, section 8.6) use the display name for `{{name}}`, add the line "Andrei named you <alias>; your area is <projectName>." after the title when an alias is set, and end with "## Your character (set by Andrei)" and the text when a persona is set: it colours how the agent speaks and writes, never the rules. On every change Crew re-renders `RULES.md` and queues the event `[Crew · profile · <time>]` for the agent (source `profile`, held and batched like other events, section 8.5; its exact text in section 6) with the new name and character and "Take them on from now on. Reply (silent)."; event `agent-profile` with the values before and after. A change replaces a `profile` event that still waits in the outbox; it is not queued when the agent has no usable thread, and a new context drops one still waiting (section 8.1): the next context reads both from its rules. A `profile` event writes a `forwarded` line, so "What reached you since Andrei's last message" mentions it. Crew's own texts about an agent (the notices "<Name> is waiting in T3", "<Name> started a new context…", the refresh banner, push titles and the VoIP `agentName`) use the display name; the T3 thread title stays `<configured name> · Crew` (8.1).
- **Activity.** On every poll (and every view pushed between polls), for an agent whose current thread has an active run, the newest turn item of that run (T3 `orchestration_v2_projection_turn_items`, by `run_id` and `ordinal`, `T3.latestTurnItem`, section 4) gives the kind, by the pure `classifyActivity` in `server/activity.ts`: `web_search`, or a tool named `WebSearch`/`WebFetch` → `web`; a command whose text runs `crew sub` or `crew bg`, a T3 thread tool (`mcp__t3-code__t3_thread_*`, `delegate_task`), `Agent`, `SendMessage`, or an item of type `subagent` → `agents`; a command, file change or file tool that touches the agent's memory folder (`~/crew/agents/<id>/memory`, written as an absolute path, with `~/`, `$HOME/` or `${HOME}/`), or runs `crew recall`, `crew status` or `crew agenda` → `memory`; any other command, file change or tool → `tools`; reasoning, assistant text or no item → `thinking`. While that newest item is a T3 prompt still waiting (`secret_request`, `approval_request`, `user_input_request` or `link_request` with status `pending`, `running` or `waiting`, section 13.2), `activity` is `null`: the agent is waiting for Andrei, not thinking.
- **The list to discuss (agenda).** Table `agenda(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, text TEXT, task TEXT, created_at TEXT, updated_at TEXT, done_at TEXT, done_by TEXT)`; open items have `done_at` NULL. The agent adds an item when something is ready and waits to be discussed with Andrei, and removes it once discussed or no longer needed (`crew agenda`, section 9 below). Text: one line, at most 160 characters. An `add` with the `--task` of an open item replaces that item's text (one item per task). The agent's removal sets `done_by = "agent"`, Andrei's `done_by = "andrei"`; the agent is not told (its next context shows the list as it is). Every new context carries the section "## To discuss with Andrei (your list in Crew)" with one line per open item: `a12 · task · text`.
- **Sleep mode.** Crew-wide (Andrei sleeps, not an agent), stored in `settings` under `sleep` as `{ since, by }`. On: an agent runs `crew sleep on` when Andrei says he is going to sleep or leaving for the night («всё, я спать», «спокойной ночи»), or Andrei turns it on in a client. Off: Andrei turns it off in a client, an agent runs `crew sleep off`, or the first input from Andrei after `since` reaches Crew: a text, a voice message, a card answer, an answer to a secret card (section 13.2), a call he starts, or a message he types into an agent's T3 thread. His words in a call an agent rang him with do not turn it off. "After `since`" is the time the input reached Crew, for a message typed into T3 the time its run was requested, so the «спокойной ночи» that made the agent turn it on never turns it off. Accepting a call an agent rang does not turn it off either. Events `sleep-on`, `sleep-off` with `{ how, by, since }` (`how`: `agent`, `client`, `text`, `voice`, `answer`, `call` or `direct`; the event's agent id is the agent that turned it on or off, none for Andrei). `crew sleep on` while it is on keeps the first `since`. While on: message and card alerts to the iPhone have no `sound` and carry `"interruption-level": "passive"` (they arrive quietly, with the badge); missed-call alerts and VoIP rings are unchanged (the `push` event of a quiet alert has `quiet: true`); the web page plays no chime and shows browser notifications with `silent: true`. `crew status` shows `sleep: on since <time>` and a new context carries the line "Andrei is asleep since <time> (sleep mode): only a call reaches him audibly, so call only for what cannot wait until morning."
- **Pinned chats.** `agents.pinned_at`. `lastMessageAt` is the newest `created_at` among the agent's messages with role `andrei` or `agent`.
- **Background model.** `crew bg` jobs start on `CREW_BG_MODEL` (default `claude-sonnet-5-5`; a slug, or `sonnet`, `haiku`, `opus`, `fable`) at effort `CREW_BG_EFFORT` (default `low`) instead of Opus at `xhigh`: they are look-ups and simple commands. `crew bg --model sonnet|haiku|opus|fable` picks another one for a job (Sonnet and Haiku at `CREW_BG_EFFORT`, Opus and Fable at effort `medium`). The start goes through `thread.create` with `modelSelection` `{ instanceId: "claudeAgent", model, options: [{ id: "effort", value }] }` like any sub-agent (section 4), so the first turn already runs on that model and effort; `subagent-start` logs both. `crew sub start` is unchanged (Opus or Fable at `xhigh`).

### 17.4 The `crew` CLI (section 9)

| Command | What it does |
|---|---|
| `crew agenda add [--task <slug>] <text>` / `-` | Adds an item to this agent's list to discuss; prints `a12 added` (`a12 updated` when an open item with that task existed). Refused: empty text, more than 160 characters. |
| `crew agenda done <id> [<id>…]` | Removes items once discussed or no longer needed; prints `a12 done` per id (`a12 was already removed`, or `no item a12 on your list (crew agenda list)` for an unknown id; exit 1 only when every id is unknown). |
| `crew agenda list` | `a12 · <task or -> · <text> · since <time>` per open item, or `(empty)`. |
| `crew sleep on` / `crew sleep off` | Turns Crew's sleep mode on or off; prints `sleep on since <time>` / `sleep off`. `crew status` shows `sleep: on since <time>` or `sleep: off` and the list as `To discuss with Andrei: <n>` with one line per item. |
| `crew bg [--model sonnet\|haiku\|opus\|fable] <text>` | As before, on the background model (17.3). |

### 17.5 Where the web page shows it (section 14)

- Panels: the left and right panels have no collapse buttons any more; their inner edge is dragged to change the width (left 240–480 px, dragged below 180 px it becomes the avatar rail and dragged out of the rail it opens again; right 280–560 px). A double click on the edge restores the default width; the edge is a focusable separator that the arrow keys move (16 px, 64 px with Shift; Home and End go to the smallest and largest width, Home on the left edge to the rail; Enter on the left edge switches between the rail and the panel). Widths are kept per browser in `crew.ui` (`leftWidth`, `rightWidth`). The right panel is still shown or hidden from the chat header. The chat keeps at least 400 px: a drag stops there and a narrower window shrinks the panels down to their minimum. While dragging the widths follow the pointer without transitions; reaching or leaving the rail animates. No edges at phone width.
- The right panel scrolls as one column below its header: "To discuss" (when the list is not empty: each item with its age, «42 min ago», «3 h ago», «just now», and a check button that removes it; the item stays faded until the `agent` frame drops it and comes back with a toast after 6 s without one; the task slug is never shown), the sub-agents, "Completed", then the name and character card, the voice card and the model card. The chat header's status line ends with "N to discuss", which opens the right panel at the list; on the phone the count is a badge on the header avatar, which opens the agent page. The phone's agent page has the same sections in the same order, plus a Pin tile next to Call.
- Activity: a small tag with its own icon and tint per kind (thinking: accent, a bulb; agents: green, people; web: blue, a globe; memory: pink, a book; tools: grey, a terminal) next to the typing dots and in place of "working" in the chat header status (hidden there during a call with that agent); on the call screen the phase pill reads "searching the web" and the like while the phase is `thinking` (the `thinking` kind keeps the plain dots), the minimized call bar too. A change of kind swaps the tag like a phase change.
- The name and character card shows the display name, the project name under it when an alias is set, and the character (or "No character set"); "Edit" opens a form with Name (placeholder: the project name) and Character, Save and Cancel; Save sends `agent.profile`.
- Pins: a right click on an agent row (a long press on the phone) opens "Pin to top" / "Unpin"; a pinned row shows a small pin.
- Sleep mode: a switch in the settings menu; while on, a moon pill «Sleep mode» in the left panel's footer (a moon in the rail; at the top of the phone list) that turns it off when clicked.

### 17.6 What the iPhone app adds

Read 17.1–17.3. The app: shows `name` (and `projectName` on the agent page); sorts the list as in 17.1; shows `activity` as a label in the chat (typing row and header) and on the call screen while thinking; shows `agenda` on the agent page with a remove action (`agenda.done`), and the item count on the chat header or the agent page entry; edits the name and character (`agent.profile`); pins and unpins chats (`agent.pin`, a swipe or long-press action) and marks pinned rows; shows sleep mode (snapshot `sleep`, frame `sleep`) with a switch (`sleep.set`) and a visible indicator while on; shows no delivery ticks (2026-12-02: not wanted; only a clock while Crew has not accepted a message and the not-delivered state, as the web; `deliveredUpTo` and `readUpTo` are sent but neither client shows them). Push needs no change in the app: quiet alerts arrive with `interruption-level: passive`.
