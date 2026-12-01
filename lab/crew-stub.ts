import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Sub = { id: string; title: string; task: string | null; state: "active" | "done" | "stopped"; runStatus: string; reports: string[]; brief?: string; startedBy?: string; pending?: string | null };
type Question = { id: string; task: string; context?: string; question: string; options?: string[]; recommendation: string; ifNoAnswer?: string; urgent?: boolean; status: "open" | "answered"; askedBy: string | null };
type State = { subs: Sub[]; questions: Question[]; nextSub: number; nextQuestion: number; nextCall: number; model: string; extraCommands: string[]; othersRunning?: number };

const runDir = process.env.CREW_LAB_RUN;
if (!runDir) {
  console.error("crew: CREW_LAB_RUN is not set");
  process.exit(1);
}
const statePath = join(runDir, "state.json");
const logPath = join(runDir, "crew-log.jsonl");
const thread = process.env.T3CODE_THREAD_ID ?? null;

function load(): State {
  return JSON.parse(readFileSync(statePath, "utf8"));
}

function save(state: State): void {
  const tmp = `${statePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 1));
  renameSync(tmp, statePath);
}

function log(entry: Record<string, unknown>): void {
  appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), thread, ...entry })}\n`);
}

function fail(message: string): never {
  log({ cmd: "error", message, argv: process.argv.slice(2) });
  console.error(`crew: ${message}`);
  process.exit(1);
}

function readStdin(): string {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function textArg(rest: string[]): string {
  if (rest.length === 0 || (rest.length === 1 && rest[0] === "-")) return readStdin().trim();
  return rest.join(" ").trim();
}

function flag(args: string[], name: string): string | null {
  const i = args.indexOf(name);
  if (i < 0) return null;
  const value = args[i + 1];
  args.splice(i, 2);
  return value ?? "";
}

function bool(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
}

function settle(sub: Sub): void {
  if (sub.pending) sub.reports.push(`Done as asked («${sub.pending}…»). Checked on staging. Nothing to decide.`);
  sub.pending = null;
  sub.runStatus = "completed";
}

function startRun(state: State, sub: Sub, text: string): void {
  if (sub.pending) sub.reports.push(`Done as asked («${sub.pending}…»). Checked on staging. Nothing to decide.`);
  sub.pending = text.replace(/\s+/g, " ").slice(0, 110);
  sub.runStatus = "running";
  const running = state.subs.filter((x) => x.state === "active" && x.runStatus === "running" && x.id !== sub.id);
  while (running.length > (state.othersRunning ?? 2)) settle(running.shift() as Sub);
}

function line(s: Sub): string {
  const run = s.state !== "active" ? "finished" : s.runStatus === "running" ? "running, last output 2 min ago" : "idle, waits for a message";
  return `${s.id} · ${s.state} · ${run} · ${s.title}${s.task ? ` · task ${s.task}` : ""}`;
}

const USAGE = "usage: crew say|ask|call|sub start|sub send|sub list|sub show|sub done|sub stop|model|reset|status";

const args = process.argv.slice(2);
const cmd = args.shift();
const state = load();

if (cmd === "say") {
  const text = textArg(args);
  if (!text) fail("say: empty text");
  log({ cmd: "say", text });
  console.log("sent");
} else if (cmd === "ask") {
  const raw = readStdin();
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    fail("ask: stdin is not valid JSON");
  }
  for (const key of ["task", "question", "recommendation"]) if (!body[key]) fail(`ask: missing "${key}"`);
  const id = `q${state.nextQuestion++}`;
  state.questions.push({ id, task: body.task, context: body.context, question: body.question, options: body.options, recommendation: body.recommendation, ifNoAnswer: body.ifNoAnswer, urgent: Boolean(body.urgent), status: "open", askedBy: thread });
  save(state);
  log({ cmd: "ask", id, body });
  console.log(id);
} else if (cmd === "call") {
  const reason = flag(args, "--reason") ?? textArg(args);
  const id = `c${state.nextCall++}`;
  save(state);
  log({ cmd: "call", id, reason });
  console.log(`${id} ringing`);
} else if (cmd === "sub") {
  const sub = args.shift();
  if (sub === "start") {
    const title = flag(args, "--title");
    const task = flag(args, "--task");
    const model = flag(args, "--model");
    flag(args, "--base");
    bool(args, "--no-worktree");
    if (!title) fail("sub start: --title is required");
    const brief = readStdin().trim();
    if (!brief) fail("sub start: the brief on stdin is empty");
    const id = `sa-${state.nextSub++}`;
    const created: Sub = { id, title, task: task ?? null, state: "active", runStatus: "completed", reports: [], brief, startedBy: thread ?? undefined };
    state.subs.push(created);
    startRun(state, created, `the brief: ${title}`);
    save(state);
    log({ cmd: "sub start", id, title, task, model, brief });
    console.log(`${id} https://app.t3.codes/threads/lab/${id}`);
  } else if (sub === "send") {
    const id = args.shift();
    const target = state.subs.find((s) => s.id === id);
    if (!target) fail(`sub send: unknown sub-agent "${id}" (see: crew sub list)`);
    const text = textArg(args);
    if (!text) fail("sub send: empty message");
    startRun(state, target as Sub, text);
    save(state);
    log({ cmd: "sub send", id, text });
    console.log(`delivered to ${id}: it is working on it`);
  } else if (sub === "list") {
    log({ cmd: "sub list" });
    if (state.subs.length === 0) console.log("no sub-agents");
    for (const s of state.subs) console.log(line(s));
  } else if (sub === "show") {
    const id = args.shift();
    const target = state.subs.find((s) => s.id === id);
    if (!target) fail(`sub show: unknown sub-agent "${id}" (see: crew sub list)`);
    const n = Number(flag(args, "--messages") ?? 6) || 6;
    log({ cmd: "sub show", id, n });
    const reports = target.reports.slice(-n);
    console.log(line(target as Sub));
    if (reports.length === 0 && !target.pending) console.log("(no messages yet)");
    for (const r of reports) console.log(`--- sub-agent:\n${r.slice(0, 1500)}`);
    if (target.pending) console.log(`--- sub-agent (running now, 2 min ago):\nGot your message («${target.pending}…»). Working on it, no questions so far.`);
  } else if (sub === "done" || sub === "stop") {
    const id = args.shift();
    const target = state.subs.find((s) => s.id === id);
    if (!target) fail(`sub ${sub}: unknown sub-agent "${id}"`);
    target.state = sub === "done" ? "done" : "stopped";
    target.runStatus = "completed";
    save(state);
    log({ cmd: `sub ${sub}`, id });
    console.log(`${id} marked ${target.state}`);
  } else {
    fail(USAGE);
  }
} else if (cmd === "model") {
  const model = args.shift();
  if (model !== "opus" && model !== "fable") fail("model: opus or fable");
  state.model = model;
  save(state);
  log({ cmd: "model", model });
  console.log(`model for future contexts: ${model}`);
} else if (cmd === "reset") {
  const reason = flag(args, "--reason") ?? textArg(args);
  log({ cmd: "reset", reason });
  console.log("ok: your context will be refreshed from memory after this turn");
} else if (cmd === "status") {
  log({ cmd: "status" });
  const open = state.questions.filter((q) => q.status === "open");
  console.log(`model: ${state.model}`);
  console.log(`open questions: ${open.length ? open.map((q) => `${q.id} «${q.task}» ${q.question}`).join(" | ") : "none"}`);
  for (const s of state.subs) console.log(line(s));
} else if (cmd === "switch" && state.extraCommands.includes("switch")) {
  const topic = args.shift();
  if (!topic) fail("switch: a task slug, general, or new");
  log({ cmd: "switch", topic });
  console.log(`ok: after this turn Crew starts your context on "${topic}" and gives it his message again`);
} else if (cmd === "focus" && state.extraCommands.includes("focus")) {
  const desk = args.shift();
  if (!desk) fail("focus: a task slug or front");
  log({ cmd: "focus", desk });
  console.log(`ok: after this turn Crew gives his message to the desk "${desk}"`);
} else if (cmd === "close" && state.extraCommands.includes("close")) {
  const id = args.shift();
  const q = state.questions.find((x) => x.id === id);
  if (!q) fail(`close: unknown question "${id}"`);
  const answer = flag(args, "--answer") ?? textArg(args);
  (q as Question).status = "answered";
  save(state);
  log({ cmd: "close", id, answer });
  console.log(`${id} closed`);
} else if (cmd === "recall" && state.extraCommands.includes("recall")) {
  const slug = args.shift();
  if (!slug) fail("recall: a task slug or general");
  const n = Number(flag(args, "--messages") ?? 12) || 12;
  const chat = readFileSync(join(runDir, "chat.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((c) => c.topic === slug)
    .slice(-n);
  log({ cmd: "recall", topic: slug, n, found: chat.length });
  if (chat.length === 0) console.log(`no chat messages filed under "${slug}"`);
  for (const c of chat) console.log(`${c.at} · ${c.who === "andrei" ? "Andrei" : "you"}: ${c.text}`);
} else {
  fail(USAGE);
}
