import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OPEN_TASKS } from "./lib/world.ts";
import { s1 } from "./scenarios/s1.ts";
import { s2 } from "./scenarios/s2.ts";
import { s3 } from "./scenarios/s3.ts";
import { e1 } from "./scenarios/e1.ts";
import { k1 } from "./scenarios/k1.ts";

const here = dirname(fileURLToPath(import.meta.url));
const runsDir = join(here, "runs");
const resultsDir = join(here, "results");
const scenarios: Record<string, typeof s1> = { s1, s2, s3, e1, k1 };

export const PRICE = { uncached: 4, cached: 0.2, created: 8, output: 20 };
export const SHARED_PREFIX = 31300;

type Usage = { input: number; cached: number; created: number; uncached: number; output: number; reasoning: number; context: number };

function jsonl(path: string): any[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function usd(u: { cached: number; created: number; uncached: number; output: number }): number {
  return (u.cached * PRICE.cached + u.created * PRICE.created + u.uncached * PRICE.uncached + u.output * PRICE.output) / 1e6;
}

function sum(list: any[], pick: (x: any) => number): number {
  return list.reduce((a, x) => a + pick(x), 0);
}

function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function addUsage(list: any[]): Usage & { usd: number; turns: number; calls: number } {
  const u = { input: 0, cached: 0, created: 0, uncached: 0, output: 0, reasoning: 0, context: 0, usd: 0, turns: list.length, calls: 0 };
  for (const t of list) {
    const x = t.result.usage;
    u.input += x.input;
    u.cached += x.cached;
    u.created += x.created;
    u.uncached += x.uncached;
    u.output += x.output;
    u.reasoning += x.reasoning;
    u.context = Math.max(u.context, x.context);
    u.calls += x.context > 0 ? Math.max(1, Math.round(x.input / x.context)) : 1;
  }
  u.usd = usd(u);
  return u;
}

export function scoreRun(run: string): any {
  const dir = join(runsDir, run);
  const turns = jsonl(join(dir, "turns.jsonl"));
  const steps = jsonl(join(dir, "steps.jsonl"));
  const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  const session = JSON.parse(readFileSync(join(dir, "session.json"), "utf8"));
  const [design, scenarioId] = run.split("-");
  const scenario = scenarios[scenarioId];
  const bySeq = new Map<number, any>(turns.map((t) => [t.seq, t]));
  const known = new Set([...OPEN_TASKS.map((t) => t.slug), ...Object.keys(scenario?.newTasks ?? {})]);
  const taskOfSub = (id: string): string | null => {
    const sub = state.subs.find((s: any) => s.id === id);
    if (!sub) return null;
    if (sub.task && known.has(sub.task)) return sub.task;
    const hay = `${sub.task ?? ""} ${sub.title} ${sub.brief ?? ""}`.toLowerCase();
    for (const [key, words] of Object.entries(scenario?.newTasks ?? {})) if (words.some((w) => hay.includes(w.toLowerCase()))) return key;
    return null;
  };

  const userKinds = new Set(["andrei", "andrei-call", "answer", "auto-yes", "redeliver", "bootstrap"]);
  const userTurns = turns.filter((t) => userKinds.has(t.kind));
  const userMessages = turns.filter((t) => ["andrei", "andrei-call", "answer", "auto-yes"].includes(t.kind)).length;
  const maintenance = turns.filter((t) => ["bootstrap-bg", "prepare", "checkpoint", "keepalive"].includes(t.kind));
  const subTurns = turns.filter((t) => t.kind === "sub-event" || t.kind === "sys-event");
  const control = turns.filter((t) => t.kind === "call-control");
  const all = addUsage(turns);
  const user = addUsage(userTurns);

  const coldTurns = turns.filter((t) => t.cold !== null && t.cold !== undefined);
  const coldWarmPrefix = sum(coldTurns, (t) => Math.max(0, t.cold - SHARED_PREFIX)) * (PRICE.created - PRICE.cached) / 1e6;
  const freshAfterIdle = turns.filter((t) => t.fresh).length;
  const coldFull = coldWarmPrefix + (coldTurns.length + freshAfterIdle) * SHARED_PREFIX * (PRICE.created - PRICE.cached) / 1e6;
  const coldTokens = sum(coldTurns, (t) => Math.max(0, t.cold - SHARED_PREFIX));

  const talk = steps.filter((s) => (s.k === "a" || s.k === "ans") && !s.skipped);
  const textSteps = talk.filter((s) => s.via !== "call");
  const callSteps = talk.filter((s) => s.via === "call");
  const lat = (list: any[]) => list.map((s) => s.latencyMs / 1000);

  let sendExpected = 0;
  let sendHit = 0;
  let startExpected = 0;
  let startHit = 0;
  let misroutes = 0;
  let notSent = 0;
  let elsewhere = 0;
  let unneeded = 0;
  let topicExpected = 0;
  let topicHit = 0;
  const routingDetail: any[] = [];
  for (const s of steps) {
    if (!s.expect) continue;
    const sends = s.crew.filter((c: any) => c.cmd === "sub send").map((c: any) => taskOfSub(c.id));
    const starts = s.crew.filter((c: any) => c.cmd === "sub start").map((c: any) => taskOfSub(c.id));
    const reached = new Set([...sends, ...starts]);
    const wanted: string[] = [...(s.expect.send ?? []), ...(s.expect.start ? [s.expect.start] : [])];
    for (const task of s.expect.send ?? []) {
      sendExpected++;
      if (reached.has(task)) sendHit++;
      else {
        if (sends.length > 0) elsewhere++;
        else notSent++;
        routingDetail.push({ step: s.id, miss: task, got: [...reached] });
      }
    }
    if (s.expect.start) {
      startExpected++;
      if (starts.includes(s.expect.start)) startHit++;
      else routingDetail.push({ step: s.id, missStart: s.expect.start, got: [...reached] });
    }
    if (wanted.length > 0) {
      const wrong = sends.filter((t: string | null) => !wanted.includes(t ?? ""));
      misroutes += wrong.length;
      if (wrong.length) routingDetail.push({ step: s.id, misroute: wrong });
    }
    if (s.expect.none && (sends.length > 0 || starts.length > 0)) {
      unneeded += sends.length + starts.length;
      routingDetail.push({ step: s.id, unneeded: [...reached] });
    }
    if (s.expect.topic && (design === "D" || design === "F")) {
      topicExpected++;
      if (s.topic === s.expect.topic) topicHit++;
      else routingDetail.push({ step: s.id, topicWanted: s.expect.topic, topicGot: s.topic });
    }
  }

  const quiz = steps.filter((s) => s.quiz).map((s) => ({ run, step: s.id, question: s.text, expected: s.quiz.expected, forbidden: s.quiz.forbidden ?? [], answer: s.visible.join("\n---\n") }));
  const toolCounts: Record<string, number> = {};
  for (const t of turns) for (const c of t.crew) toolCounts[c.cmd] = (toolCounts[c.cmd] ?? 0) + 1;
  const memoryBytes = (() => {
    let total = 0;
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else total += readFileSync(join(d, e.name)).length;
      }
    };
    walk(join(dir, "memory"));
    return total;
  })();

  return {
    run,
    design,
    scenario: scenarioId,
    stepsDone: steps.length,
    stepsTotal: scenario?.steps.length ?? 0,
    threads: session.threads.length,
    turns: turns.length,
    failedTurns: turns.filter((t) => t.result.status !== "completed").length,
    userMessages,
    autoYes: turns.filter((t) => t.kind === "auto-yes").length,
    cards: toolCounts.ask ?? 0,
    total: all,
    perUserMessage: {
      input: Math.round(user.input / Math.max(1, userMessages)),
      cached: Math.round(user.cached / Math.max(1, userMessages)),
      created: Math.round(user.created / Math.max(1, userMessages)),
      output: Math.round(user.output / Math.max(1, userMessages)),
      usd: user.usd / Math.max(1, userMessages),
      calls: user.calls / Math.max(1, userMessages),
    },
    maintenance: addUsage(maintenance),
    subEvents: addUsage(subTurns),
    callControl: addUsage(control),
    cold: { events: coldTurns.length, freshThreads: freshAfterIdle, tokensRewritten: coldTokens, usdWarmPrefix: coldWarmPrefix, usdFullCold: coldFull },
    usdWithCold: all.usd + coldWarmPrefix,
    usdWithFullCold: all.usd + coldFull,
    latency: {
      text: { n: textSteps.length, median: quantile(lat(textSteps), 0.5), p90: quantile(lat(textSteps), 0.9), max: Math.max(0, ...lat(textSteps)) },
      call: { n: callSteps.length, median: quantile(lat(callSteps), 0.5), max: Math.max(0, ...lat(callSteps)) },
      hops: sum(talk, (s) => s.hops) / Math.max(1, talk.length),
    },
    contextMax: all.context,
    contextEnd: turns.length ? turns[turns.length - 1].result.usage.context : 0,
    routing: { sendExpected, sendHit, notSent, elsewhere, startExpected, startHit, misroutes, unneeded, topicExpected, topicHit, detail: routingDetail },
    crewCalls: toolCounts,
    memoryBytes,
    quiz,
  };
}

function fmt(n: number, digits = 0): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

if (process.argv[1] && process.argv[1].endsWith("score.ts")) {
  const runs = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(runsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  mkdirSync(resultsDir, { recursive: true });
  const rows: any[] = [];
  for (const run of runs.sort()) {
    if (!existsSync(join(runsDir, run, "turns.jsonl"))) continue;
    const r = scoreRun(run);
    rows.push(r);
    const { quiz, ...rest } = r;
    writeFileSync(join(resultsDir, `${run}.json`), JSON.stringify(rest, null, 1));
    writeFileSync(join(resultsDir, `${run}.quiz.json`), JSON.stringify(quiz, null, 1));
  }
  console.log("run      steps  thr turns msgs | per msg: input   cached  new    out   $     calls | total $  +cold$  | lat med/p90/max  call med/max hops | route send start mis unneeded topic | ctxMax");
  for (const r of rows) {
    const p = r.perUserMessage;
    console.log(
      `${r.run.padEnd(8)} ${String(r.stepsDone).padStart(2)}/${r.stepsTotal} ${String(r.threads).padStart(3)} ${String(r.turns).padStart(4)} ${String(r.userMessages).padStart(4)} | ${fmt(p.input).padStart(8)} ${fmt(p.cached).padStart(8)} ${fmt(p.created).padStart(6)} ${fmt(p.output).padStart(5)} ${fmt(p.usd, 3)} ${fmt(p.calls, 1).padStart(4)} | ${fmt(r.total.usd, 2).padStart(6)} ${fmt(r.usdWithCold, 2).padStart(6)} | ${fmt(r.latency.text.median)}/${fmt(r.latency.text.p90)}/${fmt(r.latency.text.max)}s  ${fmt(r.latency.call.median)}/${fmt(r.latency.call.max)}s ${fmt(r.latency.hops, 2)} | ${r.routing.sendHit}/${r.routing.sendExpected} ${r.routing.startHit}/${r.routing.startExpected} ${r.routing.misroutes} ${r.routing.unneeded} ${r.routing.topicHit}/${r.routing.topicExpected} | ${fmt(r.contextMax)}`,
    );
  }
}
