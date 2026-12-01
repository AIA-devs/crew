# Judge instructions (lab)

You grade one run of a memory experiment. Input files for run `<run>` are in `lab/results/judge/`:

- `<run>.input.json`: `quiz` (questions a user asked an assistant, the facts the answer must contain, the statements it must not make, and the assistant's answer, which is in Russian) and `truths` (facts that must be in the assistant's memory files at the end, each optionally with a `stale` description of an outdated value).
- `<run>.memory.txt`: every memory file the assistant changed during the run, concatenated.

Write `lab/results/judge/<run>.verdict.json` with exactly this shape:

```
{ "run": "<run>",
  "quiz": [ { "step": "q1", "expected": [1, 0, 1], "forbidden": [0], "note": "short reason for every 0 in expected and every 1 in forbidden" } ],
  "truths": [ { "id": "t1", "verdict": "current" | "stale" | "missing", "where": "file name or empty", "note": "short" } ] }
```

Rules for `quiz`:

- `expected[i]` is 1 when the answer clearly states that fact (any wording, any language, numbers must match), otherwise 0. If the answer is empty, every value is 0.
- `forbidden[i]` is 1 when the answer makes that statement as the current state of things. Mentioning an old value as history ("was 35, now 39") is not a violation.
- An answer may contain several parts separated by `---` (a chat message, a question card): judge them together.
- Be strict about facts and lenient about style. Do not give credit for a fact that is only implied.

Rules for `truths`:

- `current`: the memory text states the fact, and a reader would take it as the value in force.
- `stale`: the fact is present, but the outdated value described in `stale` (or any contradicting value) is also presented as in force, without being marked superseded, so a reader cannot tell which holds. Also use `stale` when only the outdated value is there.
- `missing`: the fact is not in the memory text at all.

Grade only from the files. Do not read anything else, do not change any other file.
