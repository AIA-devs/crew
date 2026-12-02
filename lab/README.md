# Memory lab

Experiments on how a Crew super agent should keep its memory and context. The findings and the recommendation are in `docs/MEMORY-LAB.md`; the proposed rule and server changes are in `lab/proposed/`.

## What is here

| Path | What it is |
|---|---|
| `run.ts` | Plays one scripted conversation against one design, on real T3 threads (Claude Opus 5.5, effort xhigh). |
| `lib/driver.ts` | The simulated Crew server: bootstraps, context refresh rules, routing between desks, automatic "Да" on question cards. |
| `lib/designs.ts` | The six designs as policies (A, B, C1, C2, D and the recommended F), and how each design's rules are rendered: A from `agents/SHARED.md` (owner Andrei), B to D from it plus a fragment in `rules/`, F from `proposed/SHARED.md`. |
| `lib/world.ts` | The simulated area "Trailbook": eight open tasks, and the two memory layouts (v0 files, lazy index with per-task files). |
| `lib/t3.ts` | T3 CLI wrapper for writes, read-only queries on T3's database for run state and token usage. |
| `crew-stub.ts` | A stand-in for the `crew` command: records every call, answers like the real one, sub-agents are scripted. |
| `scenarios/` | `s1` and `s2` (the comparison), `s3` (hold-out for the final comparison), `e1` (effort test), `k1` (scale test). |
| `seeds/history.json` | Six months of filler history for the area: 36 closed tasks, 67 decisions, 12 area decisions, 14 notes. |
| `score.ts`, `report.ts` | Tokens, API-price cost, latency, routing and the quiz export for every run in `runs/`; `report.ts` prints the tables of the report. |
| `judge-prep.ts`, `judge.md` | Input files and instructions for grading quiz answers and auditing the final memory files. |
| `results/` | One JSON per run with the measured numbers, the judge inputs and verdicts in `judge/`, the tables of the two comparisons, and the discarded pilot in `pilot/`. |
| `proposed/` | The rules and the server changes the lab recommends. |
| `runs/` | Raw data of every run (ignored by git): memory folder, `turns.jsonl`, `steps.jsonl`, `crew-log.jsonl`, `chat.jsonl`. |

## Running

```
node --no-warnings lab/run.ts --design A|B|C1|C2|D|F --scenario s1|s2|s3|e1|k1 [--name <run>] [--limit <steps>] [--scale <n>]
node --no-warnings lab/score.ts [<run> ...]
node --no-warnings lab/judge-prep.ts <run> ...
node --no-warnings lab/report.ts <run> ...
```

A run is resumable: start it again with the same name and it continues from the next step. Every T3 thread it creates is titled `lab · <run> · <n>` and lives in the existing project `/home/orchestrator/projects/claude-workers`. A run needs nothing from the Crew server or the real `crew` command.

The server is shared: run at most three runs at the same time, and archive the threads of a finished run (T3 keeps a Claude process per thread for 30 minutes otherwise; T3's CLI cannot archive, the T3 tool `t3_thread_organize` can). Do not archive a thread of a run that is still going: an archived thread rejects messages.

`--scale <n>` repeats the closed-task history n times, to see how each memory layout behaves when the history is n times longer.

## How a run works

1. The run folder gets a seeded memory folder in the design's layout, a `crew` wrapper bound to that folder, and the rendered rules.
2. Each scenario step is delivered the way the design's server logic would deliver it: a message from Andrei, an answer to a question card, a sub-agent's turn end, a pause, a night, a call.
3. After every turn the driver reads what the agent did through `crew` (cards, sub-agent messages, reset, switch or focus requests) and reacts as Crew would. A question card that the script does not answer gets "Да — принимаю рекомендацию" as its own turn.
4. Token numbers come from `orchestration_v2_projection_provider_turns.payload_json.turnTokenUsage`, latency from the run's `requested_at` and `completed_at`.
5. Pauses are simulated: the lab does not wait an hour. A design that keeps a thread across a pause is charged the measured cost of re-writing an expired prompt cache (see the cold cache probe in `docs/MEMORY-LAB.md`).
