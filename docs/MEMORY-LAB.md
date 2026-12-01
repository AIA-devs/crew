# Memory lab: how a Crew super agent should keep its memory and context

Written on 2026-12-01. Everything here was measured on claude-box with T3 Code 0.1.10 and real T3 threads running Claude Opus 5.5 at effort xhigh, the way super agents run in production. The harness is in `lab/` (see `lab/README.md`), the raw numbers per run in `lab/results/`, the proposed rule text in `lab/proposed/SHARED.md`, the proposed server changes in `lab/proposed/SERVER-CHANGES.md`.

Money figures are **API list prices used as a common unit**, not what Andrei pays: the work runs on his subscription. Per million tokens of Claude Opus 5.5: input 4 USD, input read from the prompt cache 0.20 USD, input written to the cache with the one-hour lifetime T3 uses 8 USD, output 20 USD.

## 1. The answer

1. **One context per super agent, kept alive, not one per topic.** A continuous stretch of conversation about one task stays in that context: re-reading it costs 5% of normal input while the prompt cache is warm. Cutting it out (a context per topic, or a restart on every change of topic) cost 1.5 to 2.2 times more per message and made answers about twice as slow.
2. **Memory is a small index plus one file per task.** `index.md` (under 60 lines: standing rules, one line per open task, what was just discussed) is pasted into every new context. `tasks/<slug>.md` holds everything about one task and is read only when that task comes up. A decision goes into the task file and to the sub-agent in the same turn it is made; the raw conversation is never handed over.
3. **What costs tokens is a cold cache, a new context and thinking, not re-reading.** So Crew keeps the cache warm for 3 hours after the last turn (a one-second message every 50 minutes, 0.02 USD each), drops a context only when it has gone cold and is larger than 100 000 tokens, and never refreshes at night.
4. **A new context is one turn, not two.** Its first message carries the rules, the index, the sub-agents, the open questions, what happened since Andrei's last message, and the message that caused it.
5. **Three things the server must take over from the prompt:** the cap of three running sub-agents (agents sat on Andrei's instructions when it was a prompt rule), closing a card he answered in plain text (`crew close`), and time stamps on every message.

Measured against the current v0 design on three scripted multi-day conversations: 41% lower cost (15.62 against 26.44 USD), half as many contexts (6 against 12), the same recall (66 of 71 quiz facts each, no decision lost in either), and more of Andrei's instructions delivered to the right sub-agent in the turn he gave them (24 of 26 against 18 of 26).

| | v0 (design A) | Recommended (design F) |
|---|---|---|
| One text message from Andrei | 235 000 input tokens, 99% from cache, 2 300 written, 1 900 output: 0.103 USD, 20 s | 212 000 input, 99% from cache, 2 300 written, 1 700 output: 0.094 USD, 17 s |
| One utterance in a call | 0.053 USD, 6 s | 0.032 USD, 4 s |
| One sub-agent report | 0.154 USD, 32 s | 0.190 USD, 32 s |
| A new context | 0.62 USD, 71 s, a separate turn before the agent can answer | 0.49 USD, 58 s, and that turn already answers |
| Every night | 0.80 USD (prepare turn and bootstrap turn) | nothing |
| A pause | cold cache on return: 0.49 USD on average | 0.02 USD per 50 minutes for 3 hours, then cold or dropped |
| A normal day of one agent (section 7.6) | about 7.3 USD | about 5.1 USD, about 3.3 USD at effort medium |

## 2. What actually costs tokens

Andrei's worry was: "if everything is dumbly written to a file and re-read in full every time, I'll go broke on tokens". The measurements say the worry is aimed at the wrong place.

### 2.1 Probes

| Probe | Result |
|---|---|
| New thread, one-line message | Context 44 401 tokens. 31 341 of them were read from the cache: tool definitions and the fixed part of the system prompt are shared between threads and were warm because other threads were running. 13 054 were written. 2.5 s. |
| Same thread, second one-line message | Context 55 923: the claude.ai connectors (Figma, Notion, Slack, Linear, Google Drive, Microsoft Learn, Claude Docs) had connected and announced themselves. About 11 500 tokens in every super agent context for tools it does not use. |
| Thread of 76 000 tokens, next message after 65 minutes | 31 341 read from cache, 44 787 written again: everything that belongs to the thread. Cache lifetime is one hour (`promptCacheTtlMs` 3 600 000). |
| Thread of 117 000 tokens, next message after 33 minutes | 116 870 of 116 985 read from cache. But T3 had stopped the thread's Claude process (it does so after exactly 30 idle minutes), and the turn took 16 s instead of 1 to 2 s. With a cold cache as well, 25 s. |
| Keep-alive message on a warm thread of 108 000 tokens | 1.3 s, 108 312 tokens read from cache, 56 written, 15 output: 0.022 USD. The same thread going cold costs 0.60 USD on the next message. |
| 60 lab threads alive at once | 12 GB of RAM in Claude processes, 3 GB of swap. Archiving a thread stops its process at once; an archived thread refuses new messages. |

### 2.2 What one message costs

A message from Andrei is answered in 2 to 3 API calls (one per round of tool calls), each of which re-reads the whole context of 80 000 to 110 000 tokens. Of that context about 44 000 is the fixed start of any thread, 11 500 the connectors, 4 500 the rules, 2 000 the index and tables, and the rest the conversation.

The measured cost of the v0 runs splits into three nearly equal parts: reading the cache 30 to 35%, writing new tokens into it 33 to 42%, output 28 to 32%. Output is mostly thinking: 1 600 to 2 800 output tokens per message, of which the visible answer is a few hundred.

Consequences:

- **Re-reading is cheap while the cache is warm.** Carrying 20 000 extra tokens of conversation costs 0.004 USD per API call. This is why keeping a continuous stretch in context beats moving it elsewhere.
- **A cold cache is expensive.** After an hour without a turn the thread's own part of the context is written again at 40 times the price of reading it: 0.49 USD on average in the v0 runs, once per return. Sub-agent reports that arrive after a quiet hour pay it too.
- **A new context is expensive and slow.** 35 000 to 55 000 tokens written in its first turn (0.39 to 0.69 USD) and 43 to 76 seconds until the answer, because the agent reads its rules and memory and orients itself. Every design that creates contexts freely loses on this alone.
- **Each round of tool calls is a full extra API call.** Memory files that are read "just in case" and status commands that repeat what the bootstrap already said are paid in seconds and tokens.
- **Thinking is a third of the bill and most of the wait.** See the effort test in 5.5.

## 3. The designs

All designs use the same rules for cards, calls, sub-agents and checkpoints (`agents/SHARED.md`). They differ in memory files, in what a new context gets, in when a context is dropped, and in what happens to a continuous stretch about one task.

| | Memory files | A new context | A context is dropped | A continuous stretch about one task |
|---|---|---|---|---|
| **A** (v0) | `decisions.md`, `tasks.md`, `log.md`, `notes.md`, `handoff.md` | A bootstrap turn: rules, 30 chat messages, "read handoff, tasks and decisions now". Then the message. | Every night if above 50 000 tokens (always true), at 200 000, on `crew reset`. Prepare turn first. | Stays in the one context. |
| **B** lazy memory | `index.md` pasted in; `tasks/<slug>.md`, `closed/`, `log.md`, `decisions.md` read on demand | One turn: rules, index, 8 messages, and the message itself | After every pause of an hour, every night, at 120 000. No prepare turn. | Stays in context until the next pause. |
| **C1** topic per context, one thread | As B | As B, plus the task file of the current topic | As B, and on every change of topic: the agent writes the stretch into the task file and runs `crew switch <slug>` | Compressed into the task file at the switch; the next context starts on the new topic. |
| **C2** a desk per topic | As B | As B, per desk | Every night; the front desk after every pause | Kept in that task's own thread ("desk"). The server sends each message to the desk in focus; a desk hands a foreign message on with `crew focus`. Sub-agent reports go to the task's desk. |
| **D** | As B | As B, 6 messages | Only when cold (50 idle minutes) and above 100 000 tokens, after a checkpoint turn; at 180 000 | Stays in context. Every turn starts with `[[topic: <slug>]]`, so Crew files the chat by topic; `crew recall <slug>` prints it back. |
| **F** recommended | As B | As D, plus "what reached you since Andrei's last message" | As D, and Crew keeps the cache warm for 3 hours with keep-alive messages | As D. Also: `crew close`, the sub-agent cap moved to the server, in a call answer first and write memory at the end. |

D was designed after a pilot of A, B, C1, C2. F is D plus what the first full comparison showed. F was run from the exact text of `lab/proposed/SHARED.md`.

The idea of handing the stretch to the working sub-agent itself (Andrei talks to the worker through the super agent as a relay) was not run, because two measured facts rule it out. A busy T3 thread takes a new message only as its next turn, so while the worker works, Andrei waits for its run to end. And a worker's context is the largest in the system (the builder threads in this project were at 130 000 to 180 000 tokens), so every exchange would be the most expensive one possible. What the worker needs from the stretch is its decisions, and those it gets in the same turn through `crew sub send`.

## 4. Scenarios and method

**The area.** A fictional product, Trailbook, with six months of seeded history: 36 closed tasks, 67 decisions, 12 area-wide decisions, 14 notes about how Andrei wants things done, 8 open tasks, 6 sub-agents, 2 open question cards. The same history is laid out in the v0 files for A and in the index layout for the others.

**The conversations** are scripted in Russian, the way Andrei talks, with times and pauses:

| Scenario | Shape | Steps |
|---|---|---|
| `s1` | Three days, six tasks interleaved: price changes, a later correction of the same price, "forget X", a new task, a stretch of four messages about the landing page with a reversal inside it, sub-agent questions relayed back, a call from the street, a seven-question quiz on day three. Two pauses, two nights. | 43 |
| `s2` | One long stretch about a single task (16 messages) with two interruptions, standing rules ("remember for the future…"), a week of silence, a contract question, a call, a rule partly withdrawn, a quiz. | 38 |
| `s3` hold-out | Written before F existed and used only for the final A against F: a queued task started, a voice message with a recognition error, a message in English, a watchdog report at night, a budget raised and reverted the next day, a call. | 26 |
| `e1` | One short session, used for the effort test. | 15 |
| `k1` | Three messages with the history made six times longer. | 4 |

**The simulated server** (`lab/lib/driver.ts`) delivers each step the way that design's Crew would: header lines, bootstraps, refresh rules, routing between desks. Sub-agents are scripted behind a stand-in `crew` command that records every call. A question card that the script does not answer gets "Да — принимаю рекомендацию" as its own turn, as a tap on the button would.

**Measured per run:** tokens of every turn from `turnTokenUsage` in T3's database (input, cached, written, output), latency from the run's request and completion times, every `crew` call, the final memory files.

**Pauses are simulated.** The lab does not wait an hour. A design that keeps a thread across a pause is charged what the probe in 2.1 measured: the thread's context minus the shared 31 300 tokens, written again. "Total" columns include that; "measured" columns do not. The keep-alive turns of F were really sent.

**Recall and memory** were graded by a separate model (Claude Sonnet 5.5) against a fixed list: the facts that the quiz answers must contain (27 in `s1`, 27 in `s2`, 17 in `s3`), statements they must not make (an old price given as current), and 9 to 16 decisions that must be in the memory files at the end, current and not contradicted. The grader saw answers and files, not the design.

**Limits of the method.** One run per design and scenario: differences of one or two quiz facts are noise. The server was shared and at times overloaded (load average up to 33 on 4 cores) during the first comparison, so its latencies are higher than on a quiet machine; the comparison within a batch is fair, the absolute seconds are pessimistic. Sub-agents are scripts, so the lab says nothing about how well real sub-agents work.

## 5. Results

### 5.1 First comparison: five designs, two scenarios

Cost per message from Andrei, measured (warm cache), and the whole scenario:

| Run | Contexts | Per message: input tokens | written | output | USD | Scenario: measured USD | Cold returns | Total USD |
|---|---|---|---|---|---|---|---|---|
| A-s1 | 4 | 234k | 3.9k | 2.3k | 0.122 | 6.98 | 5 | 9.42 |
| B-s1 | 6 | 246k | 6.5k | 2.4k | 0.147 | 7.00 | 0 | 7.00 |
| C1-s1 | 16 | 267k | 18k | 3.3k | 0.257 | 10.51 | 0 | 10.51 |
| C2-s1 | 14 | 315k | 17k | 3.4k | 0.266 | 10.65 | 3 | 11.83 |
| D-s1 | 4 | 229k | 5.9k | 2.1k | 0.134 | 5.98 | 3 | 7.31 |
| A-s2 | 4 | 178k | 3.2k | 1.6k | 0.093 | 5.30 | 5 | 7.53 |
| B-s2 | 6 | 186k | 6.8k | 1.7k | 0.124 | 4.84 | 0 | 4.84 |
| C1-s2 | 8 | 182k | 9.0k | 1.9k | 0.144 | 5.75 | 0 | 5.75 |
| C2-s2 | 8 | 215k | 9.0k | 1.9k | 0.151 | 5.75 | 0 | 5.75 |
| D-s2 | 2 | 204k | 3.1k | 1.7k | 0.098 | 3.96 | 4 | 5.82 |

Latency in seconds, from his message to the answer, all hops included:

| Run | Text: median | 90th percentile | worst | Call: median | worst | Turns per message |
|---|---|---|---|---|---|---|
| A-s1 | 18 | 55 | 153 | 6 | 14 | 1.03 |
| B-s1 | 28 | 59 | 81 | 8 | 51 | 1.00 |
| C1-s1 | 39 | 98 | 108 | 10 | 44 | 1.34 |
| C2-s1 | 43 | 103 | 142 | 9 | 30 | 1.31 |
| D-s1 | 25 | 56 | 63 | 3 | 25 | 1.00 |
| A-s2 | 10 | 30 | 130 | 11 | 11 | 1.04 |
| B-s2 | 19 | 41 | 63 | 13 | 13 | 1.00 |
| C1-s2 | 17 | 63 | 74 | 18 | 18 | 1.07 |
| C2-s2 | 17 | 48 | 118 | 15 | 15 | 1.15 |
| D-s2 | 13 | 42 | 53 | 15 | 15 | 1.00 |

Recall, memory and delivery:

| Run | Quiz facts recalled | Old value given as current | Decisions in memory at the end: current / stale / missing | Instructions passed to the right sub-agent in the same turn | Topic line right |
|---|---|---|---|---|---|
| A-s1 | 27 of 27 | 0 | 16 / 0 / 0 | 4 of 16 | |
| B-s1 | 25 of 27 | 0 | 16 / 0 / 0 | 3 of 16 | |
| C1-s1 | 27 of 27 | 0 | 16 / 0 / 0 | 8 of 16 | |
| C2-s1 | 26 of 27 | 0 | 16 / 0 / 0 | 6 of 16 | |
| D-s1 | 25 of 27 | 0 | 15 / 1 / 0 | 10 of 16 | 27 of 27 |
| A-s2 | 26 of 27 | 0 | 9 / 0 / 0 | 4 of 6 | |
| B-s2 | 27 of 27 | 0 | 9 / 0 / 0 | 6 of 6 | |
| C1-s2 | 27 of 27 | 0 | 9 / 0 / 0 | 4 of 6 | |
| C2-s2 | 26 of 27 | 0 | 9 / 0 / 0 | 5 of 6 | |
| D-s2 | 26 of 27 | 0 | 9 / 0 / 0 | 6 of 6 | 24 of 24 |

What it shows:

- **Nothing Andrei decided was lost, in any design.** Every decision was in the memory files at the end, corrections were marked as superseding the old value, and no answer gave an outdated value as current. On memory itself the designs do not differ: an agent of this class writes things down when the rules tell it where.
- **Topic-scoped contexts (C1, C2) are the expensive designs,** because they are the ones that create contexts: 14 to 16 in the three-day scenario against 4. Each one costs about 0.45 USD and a minute. A change of topic took a 55-second extra turn in C1; in C2 the message first went to the wrong desk and was handed on.
- **Refreshing on every pause (B) is not cheaper than keeping the context (D)** once the cold cache is counted: 11.84 against 13.13 USD over both scenarios, within the noise, and B answers the first message after every pause in about a minute. B's morning context in `s1` did not know that a sub-agent had reported overnight.
- **v0 (A) has the fastest ordinary turn and the highest total.** It pays 0.64 to 0.80 USD every night for a prepare turn and a bootstrap turn, and it meets a cold cache on every return.
- **The low delivery numbers of the first scenario are one failure, not five.** With three sub-agents running, agents kept Andrei's instruction in their notes "until a slot frees". See 6.2.

### 5.2 Final comparison: v0 against the recommended design, three scenarios

`A-s1-fix` and all F runs used the corrected simulation in which a sub-agent slot is always free, so that the prompt rule about three sub-agents cannot block delivery. `A-s2` is the run of 5.1.

| Run | Contexts | Per message USD | Scenario: measured USD | Cold returns | Total USD | Text: median s | worst | Call: median s | worst |
|---|---|---|---|---|---|---|---|---|---|
| A-s1-fix | 4 | 0.141 | 8.89 | 5 | 11.72 | 17 | 108 | 2 | 13 |
| F-s1 | 2 | 0.106 | 5.67 | 2 | 6.52 | 14 | 68 | 3 | 7 |
| A-s2 | 4 | 0.093 | 5.30 | 5 | 7.53 | 10 | 130 | 11 | 11 |
| F-s2 | 2 | 0.089 | 3.78 | 2 | 4.69 | 13 | 55 | 6 | 6 |
| A-s3 | 4 | 0.160 | 4.92 | 5 | 7.19 | 17 | 170 | 9 | 9 |
| F-s3 | 2 | 0.155 | 3.10 | 3 | 4.41 | 21 | 95 | 7 | 7 |
| **A total** | **12** | | **19.11** | **15** | **26.44** | | | | |
| **F total** | **6** | | **12.55** | **7** | **15.62** | | | | |

| Run | Quiz facts recalled | Old value given as current | Decisions in memory at the end: current / stale / missing | Instructions passed to the right sub-agent in the same turn | New task got its sub-agent | Topic line right | `crew status`, `sub list`, `sub show` calls |
|---|---|---|---|---|---|---|---|
| A-s1-fix | 27 of 27 | 0 | 16 / 0 / 0 | 10 of 16 | yes | | 41 |
| F-s1 | 25 of 27 | 0 | 16 / 0 / 0 | 14 of 16 | yes | 26 of 27 | 13 |
| A-s2 | 26 of 27 | 0 | 9 / 0 / 0 | 4 of 6 | | | 31 |
| F-s2 | 27 of 27 | 0 | 9 / 0 / 0 | 6 of 6 | | 24 of 24 | 7 |
| A-s3 | 13 of 17 | 0 | 5 / 1 / 0 | 4 of 4 | yes, before he asked | | 44 |
| F-s3 | 14 of 17 | 0 | 5 / 1 / 0 | 4 of 4 | yes, before he asked | 11 of 12 | 13 |
| **A total** | **66 of 71** | **0** | **30 / 1 / 0** | **18 of 26** | | | **116** |
| **F total** | **66 of 71** | **0** | **30 / 1 / 0** | **24 of 26** | | **61 of 63** | **33** |

Where the difference comes from, per scenario:

- Maintenance turns: A spends 1.98 to 3.00 USD on nightly prepare and bootstrap turns; F spends 0.36 to 0.56 USD on keep-alives and checkpoints.
- Cold returns: A has 5 per scenario at 0.45 to 0.56 USD each; F has 2 to 3, the pauses longer than its 3-hour window.
- New contexts: 4 against 2, and A's cost more (0.58 to 0.69 against 0.45 to 0.53 USD), because A reads its memory files with tool calls while F gets the index in the message.
- Ordinary messages cost about the same (0.103 against 0.094 USD on average). F writes its task file in every turn, which v0 often leaves to the nightly prepare turn; v0 in turn spends more on checking state: 116 calls of `crew status`, `crew sub list` and `crew sub show` against 33.
- The worst text answers (108 to 170 s in A, 55 to 95 s in F) are the first turns of new contexts.

### 5.3 What the grader marked down

Across the 20 graded runs, 17 of 416 quiz facts were missed, no answer gave an outdated value as current, and 189 of 192 decisions were found current in the memory files. No miss was a decision forgotten after a context change. They fall into three groups:

- **"What is new since yesterday"** (B-s1, C2-s1, D-s1): the morning context did not mention a report that had arrived at night, or said the decision in it was already taken. Memory files hold state, not news. F gets the news from Crew ("what reached you since Andrei's last message") and did not miss it; the one F-s1 mark in this place is the lab's own doing (its automatic "Да" had answered the card at night).
- **The agent did more than the script expected** (`s3`, both designs): asked whether a queued task had been started, both agents started it in that turn and answered "started today"; told to close the dashboard task after one addition, both kept it open until they could verify the number.
- **Incomplete answers** (A-s2, D-s2, A-s3): a recommendation or a detail left out of a short answer. In A-s3 the agent, in a call, did not mention the watchdog report it had received before the nightly refresh, and misjudged the state of a sub-agent.

Three decisions were graded as not current. In D-s1 the "State" paragraph of the checkout task kept an outdated price next to the current one; the proposed rules now say that State is corrected together with Decisions. In A-s3 and F-s3 it is the dashboard task that both agents had deliberately left open.

### 5.4 Calls

A call answer without tool calls took 2 to 4 seconds in every design; with tool calls before the answer, 7 to 51 seconds. F answers first and writes memory when the call ends: its call turns averaged 4 seconds and 0.032 USD against 6 seconds and 0.053 USD in v0, and its worst was 7 seconds.

Two things outside the agent's rules decide the first seconds of a call. After 30 idle minutes T3 has stopped the Claude process and the first turn takes 16 to 26 seconds longer; after 60 minutes the cache is cold as well. And a sub-agent report that arrives during a call occupies the thread for half a minute (32 s on average), with Andrei's next sentence queued behind it.

### 5.5 Effort test

The same 14-turn conversation on F, with the thread switched to another effort level after its first turn. One short run per level, so read it as a direction, not a number.

| Effort | Text turn: seconds | output tokens | USD | Call turn: seconds | All turns after the first, USD | Instructions delivered | Topic line right | Quiz facts recalled | Decisions in memory |
|---|---|---|---|---|---|---|---|---|---|
| xhigh | 16.4 | 1 614 | 0.089 | 4.1 | 1.10 | 5 of 6 | 11 of 11 | 9 of 9 | 4 of 4 |
| medium | 8.1 | 777 | 0.051 | 2.6 | 0.60 | 5 of 6 | 11 of 11 | 9 of 9 | 4 of 4 |
| low | 5.8 | 540 | 0.044 | 2.6 | 0.55 | 5 of 6 | 11 of 11 | 9 of 9 | 4 of 4 |

Medium effort halved the wait and cut the cost of a text turn by 43%, with the same routing, the same topic lines and the same recall. At lower effort the agents wrote shorter memory entries (7 900 and 6 400 characters against 16 900 at xhigh) and opened fewer cards.

### 5.6 Scale test

With the closed-task history repeated six times (216 closed tasks), v0's `decisions.md` grows from 13 500 to 67 000 bytes; the index of the lazy layout stays at 2 300 bytes.

| Run | Tokens written in the first turn | Context after it | Answer to "why did we drop the PDF version in October?" |
|---|---|---|---|
| A, history ×6 | 40 000 | 71 000 | Correct, after two searches |
| F, history ×6 | 37 000 | 69 000 | Correct, after one search and one file read |

The v0 context did not grow, because the agent could no longer do what its bootstrap says. It printed the three files with one shell command, the output was cut off after the oldest decisions, and it switched to `grep` on its own. So "read every decision at every refresh" does not make v0 expensive at scale; it makes it silently stop reading the newest decisions, which sit at the end of the file. The lazy layout does on purpose what v0 ends up doing by accident.

## 6. What failed and why

1. **The pilot's sub-agents never answered.** In the first pilot the stand-in sub-agents accepted messages and stayed silent. Within a day of simulated time the agents concluded "no reply since yesterday, deliveries look stuck", re-sent old instructions and stopped sending new ones. The pilot was thrown away and the stand-ins now acknowledge and finish work. A real sub-agent that stays silent would get the same reaction, which is what the watchdog is for.
2. **The cap of three sub-agents as a prompt rule makes agents sit on instructions.** With three sub-agents running, agents of every design answered Andrei "добавил в задание" and wrote the instruction into their own notes, to be sent "when a slot frees". Nothing later reminded them. In `s1` only 3 to 10 of 16 instructions reached the sub-agent in the turn they were given, and the new task got its sub-agent in none of the five runs. Decisions were not lost from memory; they were lost on the way to the worker, which Andrei cannot see. With the cap described as the server's job, F delivered 14 of 16 and started the new task; v0 in a simulation with a slot always free delivered 10 of 16.
3. **The v0 bootstrap triggers work nobody asked for.** "Read the memory files, then reply (silent) unless something needs Andrei" makes a new context audit the whole area. In the pilot, with a few contradictory old decisions in the seed, one bootstrap took 175 seconds and 604 000 input tokens, messaged two sub-agents about decisions from June and started a new sub-agent for a monthly chore. With a clean seed it still took 55 seconds on average and re-ran `crew status`, `crew sub list` and several `crew sub show`.
4. **There is no way to close a card answered in conversation.** Andrei answers many cards in plain text. Agents of all five designs tried `crew close q38 --answer "…"` on their own: 23 attempts in the five runs of `s1`. The card then stays in "Open questions" of every later bootstrap, and designs with many contexts tried again in each (9 attempts in C1).
5. **A new context does not know what is new.** See 5.3.
6. **Many contexts mean many processes.** Each T3 thread keeps a Claude process of 110 to 300 MB for 30 minutes after its last turn. With C1 and C2 running, the lab had 60 of them alive, 12 GB, and the shared server went to a load average of 33. The coordinator set a limit of three lab threads at once for the rest of the lab.
7. **An archived thread cannot be written to.** The lab archived a thread a C2 run was still using and the run crashed with "is archived and cannot receive messages". For Crew: archive the old thread only after the new one has answered.
8. **A context cannot cleanly archive itself.** Asked to archive its own thread at the end of a checkpoint turn, the agent did, and T3 reported the run as failed ("The provider event stream closed unexpectedly"), because the process died before the turn ended.
9. **An agent used the real `crew`.** When `~/.local/bin/crew` appeared during the lab, a lab agent whose stand-in had rejected `crew close` tried the real one. The real server must keep rejecting threads it does not know.
10. **The lab's own automatic "Да"** answered cards at simulated night and approved recommendations that later steps of the script contradicted. It accounts for part of the differences between runs in how many cards and sub-agent messages there were.

## 7. The recommended design

### 7.1 What lives in memory, and in which files

Folder `~/crew/agents/<id>/memory/`. Files are written in English, short.

| File | Content | Size rule |
|---|---|---|
| `index.md` | "Standing rules": how Andrei wants things done, one line each. "Open tasks": one line per task: slug, title, status, sub-agent id, what it waits for, open question ids. "Now": one to three lines on what was just discussed and promised. | Under 60 lines. Rewritten, never a log. |
| `tasks/<slug>.md` | Everything about one open task: Goal, State (rewritten), Decisions (dated; a changed decision gets a new line and the old one is marked superseded), Facts, Notes from Andrei, Sub-agent (id, gist of its last report). | One file per task. |
| `closed/<slug>.md` | The task file, moved here when the task closes. | Never deleted. |
| `log.md` | One line per closed task. | |
| `decisions.md` | Decisions about the whole area or about how work is done. | Never deleted. |

Crew's own database holds the verbatim chat, filed by topic. It is the safety net, not memory: `crew recall <slug>` prints the last messages of a topic.

### 7.2 What is loaded when

| When | What enters the context |
|---|---|
| A new context | Rules (about 4 500 tokens), `index.md` (about 800), the table of sub-agents, the open questions, what reached the agent since Andrei's last message, the last 6 chat messages, and the message that caused the new context. Nothing is read with tools. |
| A message about a task | `tasks/<slug>.md`, once per context. |
| A question about something old | `grep` over `closed/`, `log.md` and `decisions.md`, then the one matching file. |
| His exact words are needed | `crew recall <slug>`. Used 6 times in the three scenarios. |
| Never | The whole folder, or a file "to be safe". |

### 7.3 When a context is dropped

| Situation | What Crew does |
|---|---|
| Up to 3 hours after the last real turn (a message from Andrei or a sub-agent report) | Sends `[Crew · keepalive]` every 50 minutes. The context stays warm; the next turn is cheap. |
| After that, context below 100 000 tokens | Nothing. The thread stays and the next message pays for a cold cache once (about 0.44 USD at 87 000 tokens). The conversation is intact. |
| After that, context at 100 000 tokens or more | While the cache is still warm: `[Crew · checkpoint]`, the agent brings its files up to date (0.08 USD, 9 s), and the context is dropped. The next input starts a new one. |
| Context reaches 180 000 tokens | `[Crew · prepare for context refresh]`, then dropped, even in the middle of a day. |
| `crew reset`, or two failed runs in a row | Dropped. The rules reserve `crew reset` for a context that has gone wrong. |
| Night | Nothing special. |

Why 100 000: resuming a cold context costs (its size minus 31 300 shared tokens) × 7.80 USD per million; a new context costs about 0.40 USD more than an ordinary turn. The two meet near 80 000 tokens. Between 80 000 and 100 000 keeping the conversation costs at most 0.15 USD more per return and saves a minute of waiting. Why 180 000: by then every API call reads 0.02 USD more than in a fresh context, and a refresh pays for itself within about 10 messages.

### 7.4 How a continuous stretch about one task is kept and handed over

- **It stays in the context** for as long as it lasts. Nothing is cut out, moved or summarised while Andrei is talking.
- **Each decision in it is written twice in the turn it is made:** into `tasks/<slug>.md`, and to the sub-agent that holds the task, through `crew sub send`, in the agent's words and complete enough to act on. A correction supersedes the earlier line in the file and goes to the sub-agent as a correction. The sub-agent never gets the raw conversation.
- **Every turn carries its topic** (`[[topic: <slug>]]`, stripped by Crew), so the whole stretch is filed under the task in Crew's database without the agent doing anything else. In F it was right in 61 of 63 checked turns.
- **When Andrei moves to another topic,** the agent checks that the file of the topic it leaves is current, and reads the file of the new one. No context change.
- **When the context is eventually dropped,** the checkpoint turn writes whatever is still only in the context. A later context that needs the wording of the stretch gets it with `crew recall`.
- **In a call** the order is: answer, pass instructions to sub-agents in the same turn, write memory when the call ends.

### 7.5 What Crew does and what the agent does

| Crew's server | The agent |
|---|---|
| Builds the first message of a new context, including the pending input | Reads it and answers in that turn; does not treat a new context as an event |
| Keeps the cache warm, decides when a context is dropped, sends checkpoint and prepare | Brings files up to date on checkpoint; replies `(silent)` to a keep-alive |
| Stores the chat by topic, serves `crew recall` | Starts every final text with the topic line |
| Enforces the cap of three running sub-agents and queues the rest | Always passes instructions on, never holds one back |
| Marks a card answered on `crew close`; lists open cards | Closes a card answered in conversation |
| Puts a time stamp on every header line | Dates its decisions |
| Lists what reached the agent since Andrei's last message | Tells him first what is waiting for him |
| Holds sub-agent reports during a call | Answers first in a call, writes memory at its end |
| Archives the old thread after a refresh (see the open question) | |

The exact contract is in `lab/proposed/SERVER-CHANGES.md`.

### 7.6 Expected cost per message and per day

Unit costs of F, averaged over its three scenarios:

| Event | Input tokens | of them cached | Written | Output | USD | Seconds |
|---|---|---|---|---|---|---|
| Text message from Andrei | 212 000 | 210 000 | 2 300 | 1 700 | 0.094 | 17 |
| Utterance in a call | 111 000 | 111 000 | 400 | 340 | 0.032 | 4 |
| Sub-agent report | 260 000 | 251 000 | 9 700 | 3 100 | 0.190 | 32 |
| First turn of a new context | 315 000 | 275 000 | 40 100 | 5 500 | 0.49 | 58 |
| Keep-alive | 95 000 | 95 000 | 60 | 15 | 0.020 | 1 |
| Checkpoint | 254 000 | 253 000 | 1 300 | 900 | 0.079 | 9 |
| Return to a cold context of 87 000 tokens | | | 56 000 | | 0.44 | |

A normal day of one super agent, as an assumption to be replaced by real use: 25 text messages and one call of 5 utterances in three sittings, 8 sub-agent reports, one pause longer than three and a half hours, one night.

| | v0 | Recommended |
|---|---|---|
| 25 text messages | 2.58 | 2.35 |
| 5 call utterances | 0.27 | 0.16 |
| 8 sub-agent reports | 1.23 | 1.52 |
| Night | 0.80 (prepare and bootstrap) | 0.08 (one checkpoint) |
| New context in the morning | in the night line | 0.40 |
| Returns to a cold cache | 2.45 (three sittings, two reports after a quiet hour) | 0.44 (one) |
| Keep-alives | | 0.18 (nine) |
| **Day, USD at API prices** | **7.3** | **5.1** |
| Day, tokens | about 10.5 million input, 96% from cache; 465 000 written; 82 000 output | about 9.4 million input, 97% from cache; 235 000 written; 75 000 output |

Three agents used like this come to about 15 USD a day in the recommended design, at API prices. At effort medium the three message lines fall by about 45% and the day comes to about 3.3 USD per agent. The largest remaining items are then the fixed start of every context (44 000 tokens plus 11 500 of connectors) and thinking.

## 8. Open questions for Andrei

1. **Effort of the super agents.** Medium instead of xhigh halves the wait (16 s to 8 s for a text answer) and cuts the cost of a message by about 45%, with no loss of routing or recall in one short test. Recommended: medium for super agents, xhigh stays for sub-agents; go back if routing mistakes appear in use.
2. **How long to keep a conversation warm.** Three hours after the last turn costs at most 0.07 USD per sitting and saves 0.44 USD each time he returns within that window; it pays off if he returns at least one time in seven. Recommended: 3 hours, and no keep-alives during his night (needs his time zone).
3. **His time zone,** for the time stamps and for the night. Recommended: he names it; until then UTC.
4. **Old contexts in T3.** Each refresh leaves a `Crew · <Name> · <date>` thread in T3's list, about one per agent per active day. T3's CLI cannot archive. Recommended: archive them, by the checkpoint turn archiving its own thread and Crew treating that run's "failed" status as done; or accept the clutter until T3 has a command.
5. **The claude.ai connectors** add 11 500 tokens to every super agent context. Recommended: turn them off for the super agent threads until an area needs one.
6. **Queued tasks.** Both designs started a queued, already approved task by themselves as soon as a slot was free. Recommended: keep that; a task he approved should not wait for him to ask again.

## 9. The lab itself

- **Runs:** a pilot of the five designs (discarded), 10 runs of the first comparison, 5 more for the final comparison, 3 effort runs, 2 scale runs, and the probes; 126 T3 threads titled `lab · …` in the project `/home/orchestrator/projects/claude-workers`. All 126 are archived.
- **Tokens spent by the lab threads:** 189.9 million input tokens, of which 182.9 million were read from the cache and 7.0 million written to it, and 1.86 million output tokens, in 882 turns. At API list prices that is about 130 USD.
- **Not in that figure:** the thread that ran the lab (Claude Fable 5.2, one long turn; its usage appears in T3 when the turn ends) and five small helper agents on Claude Sonnet 5.5 for the seed history and the grading (about 610 000 tokens together).
- **To rerun:** `lab/README.md`.
