import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreRun } from "./score.ts";
import { s1 } from "./scenarios/s1.ts";
import { s2 } from "./scenarios/s2.ts";
import { s3 } from "./scenarios/s3.ts";
import { e1 } from "./scenarios/e1.ts";
import { k1 } from "./scenarios/k1.ts";

const here = dirname(fileURLToPath(import.meta.url));
const scenarios: Record<string, typeof s1> = { s1, s2, s3, e1, k1 };
const runs = process.argv.slice(2);
mkdirSync(join(here, "results", "judge"), { recursive: true });

function files(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p));
    else out.push(p);
  }
  return out;
}

for (const run of runs) {
  const dir = join(here, "runs", run);
  if (!existsSync(join(dir, "steps.jsonl"))) continue;
  const scored = scoreRun(run);
  const scenario = scenarios[run.split("-")[1]];
  const seededAt = statSync(join(dir, "crew")).mtimeMs;
  const memoryDir = join(dir, "memory");
  const changed = files(memoryDir).filter((f) => statSync(f).mtimeMs > seededAt + 2000);
  const memory = changed.map((f) => `===== ${relative(memoryDir, f)} =====\n${readFileSync(f, "utf8")}`).join("\n\n");
  writeFileSync(
    join(here, "results", "judge", `${run}.input.json`),
    JSON.stringify({ run, quiz: scored.quiz.map((q: any) => ({ step: q.step, question: q.question, expected: q.expected, forbidden: q.forbidden, answer: q.answer })), truths: scenario.truths }, null, 1),
  );
  writeFileSync(join(here, "results", "judge", `${run}.memory.txt`), memory);
  console.log(run, "quiz", scored.quiz.length, "truths", scenario.truths.length, "changed memory files", changed.length, "memory chars", memory.length);
}
