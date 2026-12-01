import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRICE, SHARED_PREFIX, scoreRun } from "./score.ts";

const here = dirname(fileURLToPath(import.meta.url));
const runs = process.argv.slice(2);

function jsonl(path: string): any[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function usd(u: any): number {
  return (u.cached * PRICE.cached + u.created * PRICE.created + u.uncached * PRICE.uncached + u.output * PRICE.output) / 1e6;
}

function n(x: number, d = 0): string {
  return x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
}

function k(x: number): string {
  return `${n(x / 1000, x < 10000 ? 1 : 0)}k`;
}

function mean(list: number[]): number {
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
}

function median(list: number[]): number {
  if (!list.length) return 0;
  const s = [...list].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function verdict(run: string): any | null {
  const p = join(here, "results", "judge", `${run}.verdict.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}

const rows = runs.map((run) => ({ run, score: scoreRun(run), turns: jsonl(join(here, "runs", run, "turns.jsonl")), verdict: verdict(run) }));

console.log("### Cost per message from Andrei (measured, warm cache)\n");
console.log("| Run | Messages | Input tokens | of them cached | Newly written | Output | API calls | Cost, USD |");
console.log("|---|---|---|---|---|---|---|---|");
for (const r of rows) {
  const p = r.score.perUserMessage;
  console.log(`| ${r.run} | ${r.score.userMessages} | ${k(p.input)} | ${k(p.cached)} | ${k(p.created)} | ${k(p.output)} | ${n(p.calls, 1)} | ${n(p.usd, 3)} |`);
}

console.log("\n### Whole scenario\n");
console.log("| Run | Threads | Turns | Input | Cached | Written | Output | Measured USD | Cold starts | Cold cost USD | Total USD | Total if nothing else keeps the prefix warm |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) {
  const t = r.score.total;
  console.log(
    `| ${r.run} | ${r.score.threads} | ${r.score.turns} | ${n(t.input / 1e6, 2)}M | ${n(t.cached / 1e6, 2)}M | ${k(t.created)} | ${k(t.output)} | ${n(t.usd, 2)} | ${r.score.cold.events} | ${n(r.score.cold.usdWarmPrefix, 2)} | ${n(r.score.usdWithCold, 2)} | ${n(r.score.usdWithFullCold, 2)} |`,
  );
}

console.log("\n### Where the money goes (measured part)\n");
console.log("| Run | Cached reads | Cache writes | Output | Messages from Andrei | Sub-agent events | Maintenance turns (bootstrap, prepare, checkpoint) |");
console.log("|---|---|---|---|---|---|---|");
for (const r of rows) {
  const t = r.score.total;
  const total = t.usd || 1;
  const user = r.turns.filter((x) => ["andrei", "andrei-call", "answer", "auto-yes", "redeliver", "bootstrap"].includes(x.kind));
  const userUsd = user.reduce((a, x) => a + usd(x.result.usage), 0);
  console.log(
    `| ${r.run} | ${n((t.cached * PRICE.cached) / 1e6 / total * 100)}% | ${n((t.created * PRICE.created) / 1e6 / total * 100)}% | ${n((t.output * PRICE.output) / 1e6 / total * 100)}% | ${n(userUsd, 2)} | ${n(r.score.subEvents.usd, 2)} (${r.score.subEvents.turns}) | ${n(r.score.maintenance.usd, 2)} (${r.score.maintenance.turns}) |`,
  );
}

console.log("\n### Fresh contexts and context size\n");
console.log("| Run | Fresh contexts | Tokens written in the first turn, mean | First turn cost, USD | First turn latency, s | Context at the end of a first turn | Largest context | Growth per later turn |");
console.log("|---|---|---|---|---|---|---|---|");
for (const r of rows) {
  const fresh = r.turns.filter((x) => x.fresh);
  const later = r.turns.filter((x) => !x.fresh);
  const growth: number[] = [];
  const last = new Map<string, number>();
  for (const x of r.turns) {
    const prev = last.get(x.threadId);
    if (prev !== undefined && !x.fresh) growth.push(x.result.usage.context - prev);
    last.set(x.threadId, x.result.usage.context);
  }
  console.log(
    `| ${r.run} | ${fresh.length} | ${k(mean(fresh.map((x) => x.result.usage.created)))} | ${n(mean(fresh.map((x) => usd(x.result.usage))), 2)} | ${n(mean(fresh.map((x) => (x.result.latencyMs ?? 0) / 1000)))} | ${k(mean(fresh.map((x) => x.result.usage.context)))} | ${k(r.score.contextMax)} | ${k(mean(growth))} (${later.length} turns) |`,
  );
}

console.log("\n### Latency (seconds from his message to the answer, all hops included)\n");
console.log("| Run | Text: median | Text: 90th percentile | Text: worst | Call: median | Call: worst | Hops per message | Turns with no tool call |");
console.log("|---|---|---|---|---|---|---|---|");
for (const r of rows) {
  const l = r.score.latency;
  const user = r.turns.filter((x) => ["andrei", "andrei-call", "answer", "auto-yes"].includes(x.kind));
  const noTool = user.filter((x) => x.result.tools === 0).length;
  console.log(`| ${r.run} | ${n(l.text.median)} | ${n(l.text.p90)} | ${n(l.text.max)} | ${n(l.call.median)} | ${n(l.call.max)} | ${n(l.hops, 2)} | ${noTool} of ${user.length} |`);
}

console.log("\n### Routing, recall and memory\n");
console.log("| Run | Instructions passed to the right sub-agent in the same turn | Not passed on in that turn | Passed only to another sub-agent | New task got a sub-agent when asked | Extra recipients | Sub-agents messaged on a plain question | Topic line right | Quiz facts recalled | Stale statements | Decisions in memory at the end (current / stale / missing) | Cards opened |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) {
  const ro = r.score.routing;
  let quiz = "not judged";
  let stale = "";
  let truths = "not judged";
  if (r.verdict) {
    const exp = r.verdict.quiz.flatMap((q: any) => q.expected);
    const forb = r.verdict.quiz.flatMap((q: any) => q.forbidden ?? []);
    quiz = `${exp.filter((x: number) => x === 1).length} of ${exp.length}`;
    stale = `${forb.filter((x: number) => x === 1).length}`;
    const tv = r.verdict.truths.map((t: any) => t.verdict);
    truths = `${tv.filter((v: string) => v === "current").length} / ${tv.filter((v: string) => v === "stale").length} / ${tv.filter((v: string) => v === "missing").length}`;
  }
  console.log(
    `| ${r.run} | ${ro.sendHit} of ${ro.sendExpected} | ${ro.notSent} | ${ro.elsewhere} | ${ro.startHit} of ${ro.startExpected} | ${ro.misroutes} | ${ro.unneeded} | ${ro.topicExpected ? `${ro.topicHit} of ${ro.topicExpected}` : "n/a"} | ${quiz} | ${stale} | ${truths} | ${r.score.cards} |`,
  );
}

console.log("\n### Turn kinds\n");
console.log("| Run | Kind | Turns | Mean latency, s | Mean input | Mean written | Mean output | Mean USD |");
console.log("|---|---|---|---|---|---|---|---|");
for (const r of rows) {
  const kinds = [...new Set(r.turns.map((x) => x.kind))];
  for (const kind of kinds) {
    const list = r.turns.filter((x) => x.kind === kind);
    console.log(
      `| ${r.run} | ${kind} | ${list.length} | ${n(mean(list.map((x) => (x.result.latencyMs ?? 0) / 1000)))} | ${k(mean(list.map((x) => x.result.usage.input)))} | ${k(mean(list.map((x) => x.result.usage.created)))} | ${k(mean(list.map((x) => x.result.usage.output)))} | ${n(mean(list.map((x) => usd(x.result.usage))), 3)} |`,
    );
  }
}
console.log(`\nPrices used (USD per million tokens, Claude Opus 5.5): uncached input ${PRICE.uncached}, cached input ${PRICE.cached}, cache write with a one-hour lifetime ${PRICE.created}, output ${PRICE.output}. Shared prefix assumed warm: ${SHARED_PREFIX} tokens. Median growth per turn: see the table above.`);
void median;
