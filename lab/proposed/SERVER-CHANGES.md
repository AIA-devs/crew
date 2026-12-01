# Proposed changes to Crew's server: memory and context of super agents

Written against `docs/ARCHITECTURE.md` (sections quoted as §N). The reasons and the numbers are in `docs/MEMORY-LAB.md`. The matching agent rules are in `lab/proposed/SHARED.md`; the two files belong together: applying one without the other breaks the protocol (topic line, new `crew` commands, new memory files).

Each change is marked **Measured** (the lab ran it on real T3 threads and the number is in the report), or **Not measured** (it follows from a measured fact but was not run).

## 1. What changes, in one table

| # | Change | Where | Status |
|---|---|---|---|
| 1 | Memory folder: `index.md`, `tasks/<slug>.md`, `closed/<slug>.md`, `log.md`, `decisions.md` instead of the five v0 files | §3, §8 | Measured |
| 2 | Bootstrap pastes `index.md` and carries the message that caused the new context; no separate bootstrap turn | §8 | Measured |
| 3 | A context is created only when there is something to deliver; no nightly refresh | §8 | Measured |
| 4 | Drop a context only when the conversation is cold and the context is at least 100 000 tokens, or when it reaches 180 000 tokens | §3, §8 | Measured |
| 5 | Keep-alive message every 50 minutes for 3 hours after the last real turn | §8, §10 | Measured |
| 6 | Time stamp in every header line | §6 | Measured |
| 7 | Topic line `[[topic: <slug>]]` stripped from the final text and stored with the messages | §5, §7 | Measured |
| 8 | `crew close`, `crew recall`, `crew sub start --task` | §9 | `close` and `recall` measured, `--task` measured in one design |
| 9 | The cap of three running sub-agents is enforced by the server, not by the prompt | §9, §10 | Wording measured, queue not measured |
| 10 | "What reached you since Andrei's last message" in the bootstrap | §8, §10 | Measured |
| 11 | Sub-agent events are held while a call is active | §10 | Not measured |
| 12 | The old thread is archived after a refresh | §8 | Measured by hand |

## 2. Configuration (§3)

Remove `resetTokens` and `nightlyHourUtc`. Add:

| Key | Env | Default | Meaning |
|---|---|---|---|
| capTokens | `CREW_CAP_TOKENS` | `180000` | A context this large is refreshed even while warm (after a prepare turn). |
| idleDropTokens | `CREW_IDLE_DROP_TOKENS` | `100000` | A context this large is dropped when the conversation goes cold. A smaller one is kept. |
| keepWarmMs | `CREW_KEEP_WARM_MS` | `10800000` (3 h) | How long after the last real turn Crew keeps the prompt cache alive. |
| keepAliveEveryMs | `CREW_KEEPALIVE_MS` | `3000000` (50 min) | Interval between keep-alive messages. Must stay below the cache lifetime. |
| tailMessages | `CREW_TAIL` | `6` | Chat messages pasted into a bootstrap. |
| timezone | `CREW_TZ` | `UTC` | Time zone of the time stamps in header lines. Andrei has to name his. |
| quietHours | `CREW_QUIET_HOURS` | empty | Optional, for example `23-07` in `timezone`: no keep-alive is sent in these hours. Not measured. |

The cache lifetime is not configured: read it from T3. Every row of `orchestration_v2_projection_provider_turns` carries `payload_json.tokenUsage.promptCacheTtlMs` (3 600 000 on claude-box) and `promptCacheExpiresAt`. Use `promptCacheExpiresAt` of the thread's latest provider turn as the moment the cache dies.

Files under `CREW_HOME/agents/<id>/memory/`: `index.md`, `decisions.md`, `log.md`, `tasks/`, `closed/`. Created on the first start with these contents:

- `index.md`: the headings `# Index`, `## Standing rules`, `## Open tasks`, `## Now`, `## Where the rest is`, and under the last one the line "tasks/<slug>.md: one open task each. closed/<slug>.md: closed tasks. log.md: one line per closed task. decisions.md: decisions about the whole area."
- `decisions.md` and `log.md`: a heading only.

No v0 memory exists yet on claude-box, so there is nothing to migrate. If v0 files are found (`handoff.md`, `tasks.md`, `notes.md`), leave them in place and add one line to the first bootstrap: "Old memory files handoff.md, tasks.md, notes.md, decisions.md, log.md are in the folder: move their content into the new layout in this turn, then delete handoff.md, tasks.md and notes.md."

## 3. T3 adapter (§4)

Add to the interface:

```ts
cacheExpiresAt(threadId: string): string | null;
```

It returns `tokenUsage.promptCacheExpiresAt` of the thread's latest provider turn. `contextTokens()` stays as it is (`tokenUsage.usedTokens`).

Facts measured on claude-box on 2026-12-01 (T3 0.1.10, Claude Opus 5.5, effort xhigh) that the code may rely on:

- T3 stops a thread's Claude process after exactly 30 minutes without a turn (`orchestration_v2_projection_provider_sessions.status` becomes `stopped`). The next message starts it again; that turn took 16 to 26 seconds longer on a loaded server. The prompt cache survives the restart: a message 33 minutes after the last turn read 116 870 of 116 985 input tokens from the cache.
- After 65 minutes without a turn, everything that belongs to the thread is written to the cache again. Only a prefix of 31 341 tokens (tool definitions and the fixed part of the system prompt) is shared between threads and was still warm, because other threads were running.
- A new thread starts at about 44 400 tokens and grows to about 56 000 within its first turns, when the claude.ai connectors announce their tools.
- An archived thread cannot receive messages (`t3 thread send` fails with "is archived and cannot receive messages"). Archiving stops the thread's Claude process at once. T3 0.1.10 has no CLI command for archiving.

## 4. Store (§5)

```sql
ALTER TABLE messages ADD COLUMN topic TEXT;
ALTER TABLE subagents ADD COLUMN task TEXT;
ALTER TABLE agents ADD COLUMN stale INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN last_real_turn_at TEXT;
ALTER TABLE agents ADD COLUMN last_andrei_at TEXT;
ALTER TABLE agents ADD COLUMN last_keepalive_at TEXT;
```

- `agents.stale = 1` means: the current thread must not be used again; the next input starts a new thread. `prepare_run_id` is reused for checkpoint runs. `last_nightly_date` is no longer used.
- `agents.last_real_turn_at`: completion time of the last run on the current thread whose source is not `keepalive`.
- `messages.topic`: the slug from the topic line (§7 below), or NULL.
- `question` body gets `closedBy?: "card" | "chat"`. `crew close` sets `status: "answered"`, `answer`, `answeredAt`, `closedBy: "chat"`.
- `sends.source` gets two new values: `checkpoint`, `keepalive`.
- A new table for sub-agent messages that wait for a free slot (change 9):

```sql
subagent_queue(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, thread_id TEXT, kind TEXT, payload_json TEXT, created_at TEXT)
```

`kind` is `start` (payload: the whole `startThread` input, `thread_id` NULL until it is started) or `send` (payload: the message).

## 5. Input protocol (§6)

1. Every header line that carries Andrei's words or an event gets a time stamp as its last field, in `timezone`, formatted `EEE yyyy-MM-dd HH:mm`:
   - `[Andrei · text · Tue 2026-12-01 09:14]`, `[Andrei · voice message · …]`, `[Andrei · call · …]`, `[Andrei · answer · question q12 · task «…» · …]`, `[Andrei · call started · …]`, `[Andrei · call ended · …]`, `[Sub-agent <id> «<title>» · turn ended · <status> · …]`, `[Watchdog · …]`.
   - Reason: the agent dates decisions and understands pauses ("yesterday", "this morning"). Without it, agents in the lab dated everything with the server clock.
2. New messages from Crew:
   - `[Crew · new context · <time>]`: the bootstrap (section 7 below).
   - `[Crew · checkpoint]` followed by `The conversation has paused and this context is about to be dropped. Bring the task files and index.md up to date with anything that is not in them yet, then reply (silent).`
   - `[Crew · keepalive]` followed by `Nothing happened. Reply (silent) and do nothing else.`
   - `[Crew · prepare for context refresh]` stays, with the text `Bring every memory file up to date and reply (silent).` It is used for the size cap only.
3. `[Andrei · call ended]` keeps its line asking to record the decisions of the call; with the new rules this is the only moment memory is written for a call.

## 6. Output protocol (§7)

Before anything else is done with the final text of a completed run:

1. If the text starts with a line matching `^\s*\[\[topic:\s*([^\]]+)\]\]\s*`, remove that line and keep the captured slug, trimmed.
2. The rest, trimmed, is the message. `(silent)` is tested after the removal.
3. Store the slug in `messages.topic` for: the message of Andrei that triggered the run (if any), the agent's final message, and every `crew say` and `crew ask` message created during that run. If the run had no topic line, use the topic of the agent's previous run on the same thread.
4. The slug is stored as written. Crew does not check it against the task files.

In a call the topic line must be removed before text-to-speech.

## 7. Context refresh (§8, replaces the section)

### 7.1 Bootstrap

A new context is created only when Crew has an input for the agent and the agent has no usable thread (`current_thread_id` is NULL or `stale = 1`). The input can be a message of Andrei, an answer to a card, a sub-agent event, a watchdog finding or a call start. There is no bootstrap turn without an input: none at night, none at server start, none after a refresh.

The first message of the new thread:

```
[Crew · new context · <time>]
<full text of CREW_HOME/agents/<id>/RULES.md>

## index.md, as it is now
<content of memory/index.md>
## Sub-agents now
<one line per sub-agent that is not done or stopped: id · title · state · running | idle, waits for a message | queued · task <slug> · link>
## Open questions to Andrei
<open question cards: id · task · question>
## What reached you since Andrei's last message
<one line per sub-agent turn end or watchdog finding forwarded since agents.last_andrei_at: time · sub-agent id «title» ended a turn: first 260 characters; at most 8 lines; "(nothing)" if none>
## The last messages of your chat with Andrei
<the last tailMessages messages as "time · Andrei|you: text", each cut at 700 characters, questions and calls summarised>

Now handle this message in this same turn:

<the input, with its own header line>
```

- Title of the thread: `Crew · <Name> · <YYYY-MM-DD HH:mm>` as before; record it in `agent_threads`, switch `current_thread_id`, set `stale = 0`, store the `notice` "Контекст обновлён из памяти".
- The `sends` row of that run gets the source of the carried input (`andrei-text`, `answer`, `subagent-event`, …), so that the supervisor treats its final text exactly like the answer to that input. In a call the final text is spoken.
- Inputs that arrive while the first run of the new thread is active are sent to it with `send` as usual (T3 queues them as next turns).
- First start of an agent: render the folder, create the memory files, and do nothing else until the first input.

Measured: with the v0 bootstrap ("read the memory files, then reply (silent)") a new context cost one extra turn of 55 seconds on average (11 to 175) before the agent could answer, and in that turn agents re-read all decisions and acted on them unasked (messages to sub-agents, a new sub-agent, new cards). With the message carried in the bootstrap there is one turn.

### 7.2 When a context is dropped

A context is dropped by setting `stale = 1`; the thread itself is not touched (but see 7.4). Checked on every poll, never while a run of that thread is active, never during an active call, never within 2 minutes of Andrei's last message:

1. **Cold and large.** Let `expires` be `cacheExpiresAt(current thread)`. When `now ≥ last_real_turn_at + keepWarmMs` (Crew has stopped keeping it warm) and `now ≥ expires − 10 minutes` and `contextTokens().used ≥ idleDropTokens`: send `[Crew · checkpoint]` (source `checkpoint`), remember the run id in `prepare_run_id`; when that run ends, set `stale = 1`. If the cache has already expired (Crew was down), set `stale = 1` without a checkpoint: a checkpoint on a cold context would cost more than it saves, and in the lab the design that always dropped contexts without a checkpoint (B) lost no decision, because the rules make the agent write in the same turn.
2. **Cold and small.** Same moment, but `used < idleDropTokens`: do nothing. The thread stays; the next input goes to it and pays for a cold cache once. Measured: resuming a cold context of 80 000 tokens costs about the same as a new context (0.38 against 0.40 USD more than an ordinary turn, at API prices) and keeps the whole conversation.
3. **Size cap.** `used ≥ capTokens` after a run: send `[Crew · prepare for context refresh]` (source `prepare`); when that run ends, set `stale = 1`.
4. **`crew reset --reason`**: set `stale = 1` when the run ends.
5. **Two failed runs in a row** on the current thread: set `stale = 1`.

The nightly trigger is removed. Its job is done by rule 1: a context that was used during the day and is large is checkpointed and dropped about 4 hours after the last turn.

### 7.3 Keep-alive

While `now < last_real_turn_at + keepWarmMs`, the time is outside `quietHours`, the thread is idle and no call is active: when `now ≥ (completion of the thread's last run) + keepAliveEveryMs`, send `[Crew · keepalive]` (source `keepalive`). The supervisor ignores the final text of a `keepalive` run (it is `(silent)`; anything else is logged as an event and not shown).

- Measured on a context of 108 000 tokens: one keep-alive took 1.3 seconds, read 108 312 tokens from the cache, wrote 56 tokens and produced 15 output tokens: 0.022 USD at API prices. Letting the same context go cold costs 0.60 USD on the next message. Three keep-alives cover the 3 hours after a conversation.
- A keep-alive is not a real turn: it does not move `last_real_turn_at`, so the window always ends 3 hours after the last message of Andrei or the last sub-agent event.
- Optional, not measured: `keepAliveEveryMs = 1500000` (25 minutes) also keeps T3 from stopping the Claude process, which removes the 16 to 26 seconds of restart from the first reply after a pause, at twice the keep-alive cost.

### 7.4 The old thread

After the first run of a new thread has completed, the old thread is finished. Crew should archive it, so that it leaves T3's thread list and its Claude process stops at once (otherwise T3 stops the process 30 minutes after its last turn).

T3 0.1.10 has no CLI command for archiving. Two ways, to be chosen by the coordinator:

- Do nothing in v0. The process dies after 30 minutes; the cost is one more `Crew · <Name> · <date>` thread in the project's list per refresh (with these rules about one per agent per active day).
- Let the old context archive itself: append to the checkpoint and prepare messages the line `Then archive this thread: T3 tool t3_thread_organize, action "archive", no threadId.` Measured by hand: the thread is archived and the process stops, but T3 reports that run as `failed` ("The provider event stream closed unexpectedly"), because the process dies before the turn ends. Crew then has to treat a `failed` checkpoint or prepare run on a thread whose `archived_at` is set as completed. Memory is written before the archive call, so nothing is lost.

Never archive a thread that may still get a message: an archived thread rejects `t3 thread send`.

### 7.5 RULES.md

Rendered as before from `agents/SHARED.md` + `agents/<id>.md`. With the proposed `SHARED.md` it is about 4 500 tokens and is written into the cache once per new context, so its length is paid on every refresh.

## 8. The `crew` CLI (§9)

| Command | What it does |
|---|---|
| `crew close <questionId> --answer <text>` | Marks an open question card as answered in conversation (`status: "answered"`, `answer`, `closedBy: "chat"`), broadcasts the updated message. Prints `<id> closed`. Fails with a one-line error for an unknown or already answered id. |
| `crew recall <slug> [--messages N]` | Prints the last N (default 12, maximum 50) chat messages of this agent with `messages.topic = <slug>`, oldest first, as `time · Andrei|you: text`, each cut at 1 500 characters. Prints `no chat messages filed under "<slug>"` when there are none. |
| `crew sub start … --task <slug>` | New optional flag. Stored in `subagents.task`, shown in `crew sub list`, `crew status` and the bootstrap table. |
| `crew sub send`, `crew sub start` | Always succeed while the sub-agent exists; see the cap in section 9. Output of `sub send`: `delivered to <id>` or `queued for <id> (3 sub-agents are running)`. |
| `crew reset --reason <text>` | Unchanged in the server: sets `stale = 1` after the run. The rules now reserve it for a context that has gone wrong. |
| `crew status` | Unchanged, plus the line `context: <used> tokens`. |

Measured reason for `crew close`: in the first comparison, agents of all five designs tried `crew close q38 --answer "…"` on their own (23 attempts in the five runs of the first scenario) when Andrei answered a card in plain text. Without the command the card stays in "Open questions" of every later bootstrap, and each new context tries again or asks him again.

## 9. The cap of three running sub-agents (§9, §10)

v0 states the cap only in the prompt ("at most three of your sub-agents run at once; queue the rest"). Measured consequence: when three sub-agents were running, agents kept Andrei's new instructions in their own notes "until a slot frees" instead of sending them, and nothing made them send later. In the first comparison only 3 to 10 of 16 instructions reached the sub-agent in the turn they were given, and a new task got its sub-agent in none of five runs. With the wording below, 24 of 26 instructions were delivered in the same turn across three scenarios.

Server side:

- A sub-agent is `running` while its latest T3 run is not terminal.
- `crew sub send <id>`: if the target is running, or fewer than three sub-agents of this agent are running, deliver it now with `send` (T3 queues it behind an active run). Otherwise insert a `send` row into `subagent_queue`.
- `crew sub start`: if fewer than three are running, start the thread now. Otherwise insert a `start` row, create the `subagents` row with state `queued` and return its id at once.
- On every poll, per agent: while fewer than three are running and the queue is not empty, take the oldest row and execute it. Several queued `send` rows for the same sub-agent are delivered together as one message, in order, separated by blank lines.
- `crew sub list` and the bootstrap table show `queued` for a sub-agent with rows in the queue and no active run.

The rules (`lab/proposed/SHARED.md`, "Sub-agents") tell the agent that Crew queues and that it must never hold an instruction back. The wording was measured; the queue itself was simulated in the lab, not built.

## 10. Supervisor (§10)

1. **Topic line**: apply section 6 to every completed super agent run before storing or speaking its text.
2. **What reached the agent since Andrei's last message**: for the bootstrap, select from `events` the forwards (`subagent-event`, `watchdog`) of this agent with `at > agents.last_andrei_at`. Update `last_andrei_at` whenever a message of his is sent to the agent (text, voice, call utterance, answer).
3. **Keep-alive and dropping**: sections 7.2 and 7.3 run in the same polling loop.
4. **Runs with the sources `checkpoint` and `keepalive`**: a completed one is never shown; a failed `keepalive` is ignored (the next real input will show whether the thread works); a failed `checkpoint` sets `stale = 1` anyway.
5. **During an active call** hold sub-agent events and watchdog findings for that agent and forward them after the run of `[Andrei · call ended]` has completed. Reason: a busy thread gets Andrei's words as its next turn, so a sub-agent report that arrives mid-call adds a whole agent turn (32 to 56 seconds on average in the lab) of silence. Not measured in a call.
6. **Batch sub-agent events** (optional, not measured): when more than one event is waiting for the same super agent (after a call, or while its thread was busy), forward them in one message. Each separate event turn cost 0.15 to 0.34 USD in the lab.

## 11. What was tried and should not be built

- **A context per topic with server-side routing** (a "desk" per task, the server sends each message to the desk in focus): 8 to 14 threads per scenario instead of 2 to 4, cost per message 1.5 to 2.2 times v0, median latency 17 to 43 seconds, a misdelivered message on most changes of topic.
- **Dropping the context on every change of topic** (compress the stretch into the task file, restart on the new topic): 8 to 16 threads per scenario, a 55-second extra turn on every switch.
- **Dropping the context on every pause longer than an hour**: costs the same as keeping it, makes the first answer after every pause take about a minute, and the new context did not know what had happened overnight.
- **The nightly refresh of v0**: a prepare turn and a bootstrap turn every night, 0.80 USD per agent per night on average at API prices, for a context nobody may use the next day.

## 12. Outside this spec, one line each

- Every super agent context carries about 11 500 tokens of claude.ai connector announcements (Figma, Notion, Slack, Linear, Google Drive, Microsoft Learn, Claude Docs). Turning the connectors off for the super agent threads would cut every new context and every cold start by that much.
- A lab agent ran the real `crew` binary once it appeared on PATH. The server already rejects threads it does not know; keep that check.
- Call latency: an answer without a tool call took 2 to 4 seconds, one with tool calls before it 7 to 51 seconds. The new call rule (answer first, memory at call end) brought the average call turn from 6 to 4 seconds and the worst from 13 to 7.
