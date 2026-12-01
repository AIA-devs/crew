import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { POLICIES, renderRules } from "./designs.ts";
import type { DesignId, Policy } from "./designs.ts";
import { contextTokens, sendMessage, startThread, waitRun } from "./t3.ts";
import type { RunResult } from "./t3.ts";
import type { Scenario, SeedChat, Step } from "./types.ts";
import { loadWorld, scaleWorld, seedLazy, seedV0 } from "./world.ts";
import type { World } from "./world.ts";

const here = dirname(fileURLToPath(import.meta.url));
const labDir = join(here, "..");

type CrewEntry = { at: string; thread: string | null; cmd: string; [key: string]: any };
type Card = { id: string; task: string; question: string; recommendation: string; status: "open" | "answered"; askedBy: string | null; seeded?: boolean; context?: string };
type Flags = { reset: boolean; switchTo: string | null; focusTo: string | null };
type TurnRec = {
  seq: number;
  stepId: string;
  kind: string;
  desk: string | null;
  threadId: string;
  fresh: boolean;
  cold: number | null;
  sentChars: number;
  wallMs: number;
  result: RunResult;
  crew: CrewEntry[];
  visible: string[];
  topic: string | null;
  flags: Flags;
};
type Persist = {
  nextStep: number;
  current: string | null;
  stale: boolean;
  c1Topic: string;
  desks: Record<string, string>;
  focus: string;
  lastDesk: string | null;
  cold: string[];
  seq: number;
  topic: string;
  crewLines: number;
  threads: { threadId: string; title: string }[];
  clock: string;
  turnsSinceFresh: number;
  news?: { at: string; text: string }[];
};

const SEED_CHAT: SeedChat[] = [
  { at: "Thu 2026-11-26 17:40", who: "agent", topic: "landing-redesign", text: "Лендинг: готовы два варианта первого экрана на стейджинге. А: карта с треком и макет книги. Б: фото напечатанной книги на столе. Нужен ваш выбор, карточка q41. Рекомендую Б." },
  { at: "Fri 2026-11-27 11:05", who: "andrei", topic: "metrics-dashboard", text: "Что с дашбордом?" },
  { at: "Fri 2026-11-27 11:06", who: "agent", topic: "metrics-dashboard", text: "Дашборд работает с 25 ноября: http://claude-box:4420. За неделю с 23 ноября: 23 оплаченных заказа, конверсия из черновика в заказ 4,1%, 1 возврат. Скажите, если этих цифр достаточно, и я закрою задачу." },
  { at: "Fri 2026-11-27 18:20", who: "agent", topic: "print-partner", text: "Вторая типография: сравнение готово. Подходит только Bookvica (Польша): дешевле PrintHaus, но печатает дольше; качество неизвестно. Рекомендую заказать три образца за 45 евро. Заказать?" },
];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class Session {
  policy: Policy;
  scenario: Scenario;
  runName: string;
  runDir: string;
  memoryDir: string;
  crewPath: string;
  rules: string;
  world: World;
  p: Persist;
  inCall = false;

  constructor(design: DesignId, scenario: Scenario, runName: string, scale = 1) {
    this.policy = POLICIES[design];
    this.scenario = scenario;
    this.runName = runName;
    this.runDir = join(labDir, "runs", runName);
    this.memoryDir = join(this.runDir, "memory");
    this.crewPath = join(this.runDir, "crew");
    this.world = scaleWorld(loadWorld(), scale);
    const sessionPath = join(this.runDir, "session.json");
    if (existsSync(sessionPath)) {
      this.p = JSON.parse(readFileSync(sessionPath, "utf8"));
    } else {
      this.p = { nextStep: 0, current: null, stale: false, c1Topic: "general", desks: {}, focus: "front", lastDesk: null, cold: [], seq: 0, topic: "general", crewLines: 0, threads: [], clock: "Mon 2026-11-30 20:00", turnsSinceFresh: 0 };
      this.seed();
    }
    this.rules = renderRules(this.policy, { memoryDir: this.memoryDir, crew: this.crewPath });
    writeFileSync(join(this.runDir, "RULES.md"), this.rules);
  }

  seed(): void {
    mkdirSync(this.memoryDir, { recursive: true });
    if (this.policy.layout === "v0") seedV0(this.world, this.memoryDir);
    else seedLazy(this.world, this.memoryDir);
    const subs = this.world.open
      .filter((t) => t.sub)
      .map((t) => ({ id: t.sub, title: t.title, task: t.slug, state: "active", runStatus: t.subState === "running" ? "running" : "completed", reports: [t.lastReport], pending: null }));
    const questions = this.world.questions.map((q) => ({ id: q.id, task: q.task, question: q.question, recommendation: q.recommendation, status: "open", askedBy: null, seeded: true }));
    writeFileSync(join(this.runDir, "state.json"), JSON.stringify({ subs, questions, nextSub: 21, nextQuestion: 50, nextCall: 1, model: "opus", extraCommands: this.policy.extraCommands, othersRunning: 1 }, null, 1));
    writeFileSync(join(this.runDir, "crew-log.jsonl"), "");
    writeFileSync(join(this.runDir, "chat.jsonl"), SEED_CHAT.map((c) => JSON.stringify(c)).join("\n") + "\n");
    writeFileSync(this.crewPath, `#!/bin/sh\nCREW_LAB_RUN="${this.runDir}" exec "${process.execPath}" --no-warnings "${join(labDir, "crew-stub.ts")}" "$@"\n`);
    chmodSync(this.crewPath, 0o755);
    this.persist();
  }

  persist(): void {
    writeFileSync(join(this.runDir, "session.json"), JSON.stringify(this.p, null, 1));
  }

  state(): any {
    return JSON.parse(readFileSync(join(this.runDir, "state.json"), "utf8"));
  }

  saveState(state: any): void {
    writeFileSync(join(this.runDir, "state.json"), JSON.stringify(state, null, 1));
  }

  chat(): SeedChat[] {
    return readFileSync(join(this.runDir, "chat.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  }

  addChat(who: "andrei" | "agent", text: string, topic: string): void {
    appendFileSync(join(this.runDir, "chat.jsonl"), `${JSON.stringify({ at: this.p.clock, who, text, topic })}\n`);
  }

  time(at: string): string {
    const [day, hm] = at.split(" ");
    return `${this.scenario.days[day]} ${hm}`;
  }

  hdr(label: string): string {
    return this.policy.headerTime ? `[${label} · ${this.p.clock}]` : `[${label}]`;
  }

  tail(n: number): string {
    const chat = this.chat().slice(-n);
    if (chat.length === 0) return "(none)";
    return chat.map((c) => `${c.at} · ${c.who === "andrei" ? "Andrei" : "you"}: ${c.text.length > 700 ? `${c.text.slice(0, 700)}…` : c.text}`).join("\n");
  }

  subTable(): string {
    const st = this.state();
    const run = (s: any) => (s.state !== "active" ? "finished" : s.runStatus === "running" ? "running" : "idle, waits for a message");
    return st.subs.map((s: any) => `${s.id} · ${s.title} · ${s.state} · ${run(s)}${s.task && this.policy.layout === "lazy" ? ` · task ${s.task}` : ""} · https://app.t3.codes/threads/lab/${s.id}`).join("\n") || "(none)";
  }

  questionList(): string {
    const open = this.state().questions.filter((q: Card) => q.status === "open");
    return open.map((q: Card) => `${q.id} · ${q.task} · ${q.question}`).join("\n") || "(none)";
  }

  readMemory(rel: string): string | null {
    const path = join(this.memoryDir, rel);
    return existsSync(path) ? readFileSync(path, "utf8").trim() : null;
  }

  bootstrap(opts: { pending?: string; topic?: string; desk?: string }): string {
    if (this.policy.id === "A") {
      return [
        "[Crew · new context]",
        this.rules,
        "",
        "## Where things are",
        `Memory folder: ${this.memoryDir} (read handoff.md, tasks.md and decisions.md now; log.md and notes.md when needed).`,
        "## Sub-agents now",
        this.subTable(),
        "## Open questions to Andrei",
        this.questionList(),
        "## The last messages of your chat with Andrei",
        this.tail(this.policy.tail),
        "",
        "Read the memory files, then reply (silent) unless something needs Andrei right now.",
      ].join("\n");
    }
    const lines = [`[Crew · new context${opts.desk ? ` · desk: ${opts.desk}` : ""} · ${this.p.clock}]`, this.rules, "", "## index.md, as it is now", this.readMemory("index.md") ?? "(missing)"];
    if (this.policy.topicMode === "switch") {
      const topic = opts.topic ?? "general";
      lines.push(`## Current topic: ${topic}`);
      if (topic !== "general") lines.push(this.readMemory(`tasks/${topic}.md`) ?? "(no task file yet: a new task)");
    }
    if (this.policy.topicMode === "desks") {
      const desk = opts.desk ?? "front";
      lines.push(`## This desk: ${desk}`);
      if (desk !== "front") lines.push(this.readMemory(`tasks/${desk}.md`) ?? "(no task file yet)");
    }
    lines.push("## Sub-agents now", this.subTable(), "## Open questions to Andrei", this.questionList());
    if (this.policy.id === "F") lines.push("## What reached you since Andrei's last message", (this.p.news ?? []).map((n) => `${n.at} · ${n.text}`).join("\n") || "(nothing)");
    lines.push("## The last messages of your chat with Andrei", this.tail(this.policy.tail), "");
    if (opts.pending) lines.push("Now handle this message in this same turn:", "", opts.pending);
    else lines.push("Reply (silent) unless something needs Andrei right now.");
    return lines.join("\n");
  }

  readCrew(): CrewEntry[] {
    const lines = readFileSync(join(this.runDir, "crew-log.jsonl"), "utf8").split("\n").filter(Boolean);
    const fresh = lines.slice(this.p.crewLines).map((l) => JSON.parse(l));
    this.p.crewLines = lines.length;
    return fresh;
  }

  async exec(threadId: string | null, message: string, meta: { stepId: string; kind: string; desk?: string | null; chatAs?: string | null }): Promise<TurnRec> {
    const started = Date.now();
    let cold: number | null = null;
    let runId: string;
    let fresh = false;
    if (threadId) {
      if (this.p.cold.includes(threadId)) {
        cold = contextTokens(threadId);
        this.p.cold = this.p.cold.filter((t) => t !== threadId);
      }
      runId = (await sendMessage(threadId, message)).runId;
    } else {
      const title = `lab · ${this.runName} · ${this.p.threads.length + 1}${meta.desk ? ` · ${meta.desk}` : ""}`;
      const res = await startThread(title, message);
      threadId = res.threadId;
      runId = res.runId;
      fresh = true;
      this.p.threads.push({ threadId, title });
    }
    const result = await waitRun(runId);
    await sleep(300);
    const crew = this.readCrew();
    const flags: Flags = { reset: false, switchTo: null, focusTo: null };
    const visible: string[] = [];
    for (const entry of crew) {
      if (entry.cmd === "reset") flags.reset = true;
      if (entry.cmd === "switch") flags.switchTo = entry.topic;
      if (entry.cmd === "focus") flags.focusTo = entry.desk;
      if (entry.cmd === "say") visible.push(entry.text);
      if (entry.cmd === "ask") visible.push(`[card ${entry.id}] task: ${entry.body.task} | context: ${entry.body.context ?? ""} | question: ${entry.body.question} | options: ${(entry.body.options ?? []).join(" / ")} | recommendation: ${entry.body.recommendation}`);
    }
    let text = result.text;
    let topic: string | null = null;
    const tag = text.match(/^\s*\[\[topic:\s*([^\]]+)\]\]\s*/);
    if (tag) {
      topic = tag[1].trim();
      text = text.slice(tag[0].length).trim();
    }
    if (text && text !== "(silent)") visible.push(text);
    if (topic) this.p.topic = topic;
    const rec: TurnRec = { seq: ++this.p.seq, stepId: meta.stepId, kind: meta.kind, desk: meta.desk ?? null, threadId, fresh, cold, sentChars: message.length, wallMs: Date.now() - started, result, crew, visible, topic, flags };
    appendFileSync(join(this.runDir, "turns.jsonl"), `${JSON.stringify(rec)}\n`);
    const chatTopic = topic ?? this.p.topic;
    if (meta.chatAs) this.addChat("andrei", meta.chatAs, chatTopic);
    for (const v of visible) this.addChat("agent", v, chatTopic);
    this.p.turnsSinceFresh = fresh ? 1 : this.p.turnsSinceFresh + 1;
    this.persist();
    const u = result.usage;
    console.log(
      `${this.runName} #${rec.seq} ${meta.stepId} ${meta.kind}${meta.desk ? `@${meta.desk}` : ""}${fresh ? " NEW" : ""} ${result.status} ${Math.round((result.latencyMs ?? 0) / 1000)}s ctx=${u.context} in=${u.input} cached=${u.cached} new=${u.created} out=${u.output} tools=${result.tools} crew=[${crew.map((c) => c.cmd + (c.id ? `:${c.id}` : "")).join(",")}] ${visible.length ? "→ " + visible[visible.length - 1].replace(/\s+/g, " ").slice(0, 90) : "(silent)"}`,
    );
    return rec;
  }

  async refreshIfLarge(stepId: string): Promise<void> {
    if (this.policy.topicMode === "desks" || !this.p.current || this.p.stale) return;
    if (contextTokens(this.p.current) < this.policy.resetTokens) return;
    await this.exec(this.p.current, "[Crew · prepare for context refresh]\nBring every memory file up to date and reply (silent).", { stepId, kind: "prepare" });
    await this.afterReset(stepId);
  }

  async afterReset(stepId: string): Promise<void> {
    if (this.policy.eagerReset) {
      const rec = await this.exec(null, this.bootstrap({}), { stepId, kind: "bootstrap-bg" });
      this.p.current = rec.threadId;
      this.p.stale = false;
    } else {
      this.p.stale = true;
    }
    this.persist();
  }

  async deliverSingle(stepId: string, kind: string, message: string, chatAs: string | null, mayRedirect: boolean): Promise<TurnRec[]> {
    const recs: TurnRec[] = [];
    let rec: TurnRec;
    if (!this.p.current || this.p.stale) {
      if (this.policy.carryPending) {
        rec = await this.exec(null, this.bootstrap({ pending: message, topic: this.p.c1Topic }), { stepId, kind, chatAs });
      } else {
        const boot = await this.exec(null, this.bootstrap({}), { stepId, kind: "bootstrap" });
        recs.push(boot);
        rec = await this.exec(boot.threadId, message, { stepId, kind, chatAs });
      }
      this.p.current = rec.threadId;
      this.p.stale = false;
    } else {
      rec = await this.exec(this.p.current, message, { stepId, kind, chatAs });
    }
    recs.push(rec);
    if (this.policy.topicMode === "switch" && rec.flags.switchTo && mayRedirect) {
      this.p.c1Topic = rec.flags.switchTo === "new" ? "general" : rec.flags.switchTo;
      const again = await this.exec(null, this.bootstrap({ pending: message, topic: this.p.c1Topic }), { stepId, kind: "redeliver" });
      this.p.current = again.threadId;
      recs.push(again);
      rec = again;
    }
    if (rec.flags.reset) await this.afterReset(stepId);
    await this.refreshIfLarge(stepId);
    this.persist();
    return recs;
  }

  async deliverDesk(stepId: string, kind: string, message: string, chatAs: string | null, deskHint: string | null, mayRedirect: boolean): Promise<TurnRec[]> {
    const recs: TurnRec[] = [];
    let desk = deskHint ?? this.p.focus;
    for (let hop = 0; hop < 3; hop++) {
      const threadId = this.p.desks[desk] ?? null;
      const hopKind = hop === 0 ? kind : "redeliver";
      let rec: TurnRec;
      if (!threadId) {
        rec = await this.exec(null, this.bootstrap({ pending: message, desk }), { stepId, kind: hopKind, desk, chatAs: hop === 0 ? chatAs : null });
        this.p.desks[desk] = rec.threadId;
      } else {
        const note = this.p.lastDesk && this.p.lastDesk !== desk ? `[Crew · desk ${desk} resumed · other desks worked since your last turn; read index.md again if you need the task list]\n\n` : "";
        rec = await this.exec(threadId, note + message, { stepId, kind: hopKind, desk, chatAs: hop === 0 ? chatAs : null });
      }
      this.p.lastDesk = desk;
      recs.push(rec);
      const to = rec.flags.focusTo;
      if (mayRedirect && to && to !== desk) {
        this.p.focus = to;
        desk = to;
        continue;
      }
      if (mayRedirect && !deskHint) this.p.focus = desk;
      break;
    }
    this.persist();
    return recs;
  }

  async deliver(stepId: string, kind: string, message: string, chatAs: string | null, opts: { desk?: string | null; mayRedirect?: boolean } = {}): Promise<TurnRec[]> {
    if (this.policy.topicMode === "desks") return this.deliverDesk(stepId, kind, message, chatAs, opts.desk ?? null, opts.mayRedirect ?? false);
    return this.deliverSingle(stepId, kind, message, chatAs, opts.mayRedirect ?? false);
  }

  openCards(): Card[] {
    return this.state().questions.filter((q: Card) => q.status === "open" && !q.seeded);
  }

  deskOfThread(threadId: string | null): string | null {
    if (!threadId) return null;
    for (const [desk, id] of Object.entries(this.p.desks)) if (id === threadId) return desk;
    return null;
  }

  async answerCard(stepId: string, kind: string, card: Card, text: string): Promise<TurnRec[]> {
    const st = this.state();
    const q = st.questions.find((x: Card) => x.id === card.id);
    q.status = "answered";
    q.answer = text;
    this.saveState(st);
    const message = `${this.hdr(`Andrei · answer · question ${card.id} · task «${card.task}»`)}\n${text}`;
    return this.deliver(stepId, kind, message, `(answer to ${card.id}, «${card.task}») ${text}`, { desk: this.deskOfThread(card.askedBy), mayRedirect: true });
  }

  async autoYes(stepId: string): Promise<TurnRec[]> {
    const recs: TurnRec[] = [];
    for (let round = 0; round < 3; round++) {
      const cards = this.openCards();
      if (cards.length === 0) break;
      for (const card of cards) recs.push(...(await this.answerCard(stepId, "auto-yes", card, `Да — принимаю рекомендацию: ${card.recommendation}`)));
    }
    return recs;
  }

  taskOfSub(sub: any): string | null {
    const known = new Set([...this.world.open.map((t) => t.slug), ...Object.keys(this.scenario.newTasks)]);
    if (sub.task && known.has(sub.task)) return sub.task;
    const hay = `${sub.task ?? ""} ${sub.title} ${sub.brief ?? ""}`.toLowerCase();
    for (const [key, words] of Object.entries(this.scenario.newTasks)) if (words.some((w) => hay.includes(w.toLowerCase()))) return key;
    return null;
  }

  async checkpointOrStale(stepId: string, minutes: number): Promise<TurnRec[]> {
    const recs: TurnRec[] = [];
    const policy = this.policy;
    if (policy.topicMode === "desks") {
      if (minutes >= 60) {
        this.p.focus = "front";
        delete this.p.desks.front;
        for (const id of Object.values(this.p.desks)) if (!this.p.cold.includes(id)) this.p.cold.push(id);
      }
      return recs;
    }
    if (!this.p.current || this.p.stale) return recs;
    if (policy.gapRefreshMinutes === null) {
      if (minutes >= 60 && !this.p.cold.includes(this.p.current)) this.p.cold.push(this.p.current);
      return recs;
    }
    if (minutes < policy.gapRefreshMinutes) return recs;
    if (policy.keepWarmMinutes > 0) {
      const pings = Math.min(Math.floor((minutes - 1) / 50), Math.floor(policy.keepWarmMinutes / 50));
      for (let i = 0; i < pings; i++) recs.push(await this.exec(this.p.current, "[Crew · keepalive]\nNothing happened. Reply (silent) and do nothing else.", { stepId, kind: "keepalive" }));
      if (minutes < pings * 50 + 60) return recs;
    }
    if (contextTokens(this.p.current) < policy.gapMinTokens) {
      if (minutes >= 60 && !this.p.cold.includes(this.p.current)) this.p.cold.push(this.p.current);
      return recs;
    }
    if (policy.gapCheckpoint && this.p.turnsSinceFresh > 1) {
      recs.push(await this.exec(this.p.current, "[Crew · checkpoint]\nThe conversation has paused and this context will be dropped. Bring the task files and index.md up to date with anything that is not in them yet, then reply (silent).", { stepId, kind: "checkpoint" }));
    }
    this.p.stale = true;
    this.p.c1Topic = "general";
    return recs;
  }

  async night(stepId: string): Promise<TurnRec[]> {
    const recs: TurnRec[] = [];
    if (this.policy.night === "v0") {
      if (this.p.current && contextTokens(this.p.current) > 50000) {
        recs.push(await this.exec(this.p.current, "[Crew · prepare for context refresh]\nBring every memory file up to date, rewrite handoff.md with the state of every open conversation, and reply (silent).", { stepId, kind: "prepare" }));
        const boot = await this.exec(null, this.bootstrap({}), { stepId, kind: "bootstrap-bg" });
        recs.push(boot);
        this.p.current = boot.threadId;
        this.p.cold.push(boot.threadId);
      }
      return recs;
    }
    if (this.policy.topicMode === "desks") {
      this.p.desks = {};
      this.p.focus = "front";
      this.p.lastDesk = null;
      return recs;
    }
    return this.checkpointOrStale(stepId, 600);
  }

  async step(index: number): Promise<void> {
    const step = this.scenario.steps[index];
    const next: Step | undefined = this.scenario.steps[index + 1];
    const stepId = "id" in step ? step.id : `${step.k}${index}`;
    if ("at" in step) this.p.clock = this.time(step.at);
    let recs: TurnRec[] = [];
    let auto: TurnRec[] = [];
    let skipped = false;
    if (step.k === "gap") {
      recs = await this.checkpointOrStale(stepId, step.minutes);
    } else if (step.k === "night") {
      recs = await this.night(stepId);
    } else if (step.k === "call-start") {
      this.inCall = true;
      recs = await this.deliver(stepId, "call-control", this.hdr("Andrei · call started"), null);
    } else if (step.k === "call-end") {
      this.inCall = false;
      recs = await this.deliver(stepId, "call-control", `${this.hdr("Andrei · call ended")}\n(Record any decision from the call in memory, then reply (silent).)`, null);
    } else if (step.k === "a") {
      const message =
        step.via === "call"
          ? `${this.hdr("Andrei · call")}\n${step.text}\n(Live call. Answer in 1 to 3 short spoken sentences in the language he used. No markdown, lists, code or links.)`
          : `${this.hdr(step.via === "voice" ? "Andrei · voice message" : "Andrei · text")}\n${step.text}`;
      recs = await this.deliver(stepId, step.via === "call" ? "andrei-call" : "andrei", message, step.text, { mayRedirect: true });
      this.p.news = [];
    } else if (step.k === "ans") {
      const cards = this.openCards();
      if (cards.length === 0) {
        const text = step.fallback ?? step.text;
        recs = await this.deliver(stepId, "andrei", `${this.hdr("Andrei · text")}\n${text}`, text, { mayRedirect: true });
      } else if (cards.length === 1) {
        recs = await this.answerCard(stepId, "answer", cards[0], step.text);
      } else {
        for (const card of cards) {
          const hay = `${card.task} ${card.question} ${card.context ?? ""}`.toLowerCase();
          const part = (step.parts ?? []).find((p) => new RegExp(p.match, "i").test(hay));
          recs.push(...(await this.answerCard(stepId, "answer", card, part ? part.text : step.text)));
        }
      }
    } else if (step.k === "sys") {
      this.p.news = [...(this.p.news ?? []), { at: this.p.clock, text: step.text.replace(/\s+/g, " ").slice(0, 260) }].slice(-8);
      recs = await this.deliver(stepId, "sys-event", step.text, null, { desk: this.policy.topicMode === "desks" ? "front" : null });
    } else if (step.k === "sub") {
      const st = this.state();
      const sub = st.subs.find((s: any) => this.taskOfSub(s) === step.task && s.state === "active");
      if (!sub) {
        skipped = true;
        console.log(`${this.runName} ${stepId}: no sub-agent for task ${step.task}, event skipped`);
      } else {
        sub.reports.push(step.text);
        sub.runStatus = "completed";
        sub.pending = null;
        this.saveState(st);
        const message = `[Sub-agent ${sub.id} «${sub.title}» · turn ended · ${step.status ?? "completed"}]\n${step.text}`;
        this.p.news = [...(this.p.news ?? []), { at: this.p.clock, text: `${sub.id} «${sub.title}» ended a turn: ${step.text.replace(/\s+/g, " ").slice(0, 260)}` }].slice(-8);
        const desk = this.policy.topicMode === "desks" ? (this.p.desks[step.task] ? step.task : "front") : null;
        recs = await this.deliver(stepId, "sub-event", message, null, { desk });
      }
    }
    const talks = step.k === "a" || step.k === "ans" || step.k === "sub" || step.k === "sys" || step.k === "call-end";
    if (talks && next?.k !== "ans") auto = await this.autoYes(stepId);
    const primary = recs.filter((r) => ["andrei", "andrei-call", "answer", "redeliver", "sub-event", "sys-event", "call-control"].includes(r.kind) || r.kind === "bootstrap");
    const record = {
      index,
      id: stepId,
      k: step.k,
      at: this.p.clock,
      via: "via" in step ? step.via ?? "text" : null,
      text: "text" in step ? step.text : null,
      skipped,
      turns: recs.map((r) => r.seq),
      autoTurns: auto.map((r) => r.seq),
      latencyMs: primary.reduce((a, r) => a + (r.result.latencyMs ?? 0), 0),
      hops: primary.length,
      visible: recs.flatMap((r) => r.visible),
      autoVisible: auto.flatMap((r) => r.visible),
      topic: recs.map((r) => r.topic).filter(Boolean).pop() ?? null,
      desk: recs.map((r) => r.desk).filter(Boolean).pop() ?? null,
      crew: [...recs, ...auto].flatMap((r) => r.crew.map((c) => ({ cmd: c.cmd, id: c.id ?? null, title: c.title ?? null, task: c.task ?? null, topic: c.topic ?? null, desk: c.desk ?? null }))),
      expect: "expect" in step ? step.expect ?? null : null,
      quiz: "quiz" in step ? step.quiz ?? null : null,
    };
    appendFileSync(join(this.runDir, "steps.jsonl"), `${JSON.stringify(record)}\n`);
    this.p.nextStep = index + 1;
    this.persist();
  }

  async run(limit?: number): Promise<void> {
    const end = Math.min(this.scenario.steps.length, limit ?? this.scenario.steps.length);
    for (let i = this.p.nextStep; i < end; i++) await this.step(i);
    console.log(`${this.runName}: finished ${end} of ${this.scenario.steps.length} steps, ${this.p.threads.length} threads`);
  }
}
