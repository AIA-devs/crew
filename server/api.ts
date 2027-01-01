import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { providerModels, safeModelId } from "./accounts.ts";
import type { Actions, QuestionInput } from "./actions.ts";
import type { Agents } from "./agents.ts";
import { errorText, UserError } from "./errors.ts";
import { type Bystander, type ClientState, fresh, type Looker } from "./push/policy.ts";
import { type Push, pushOffText, tail, TEST_CARD_TEXT, TEST_TEXT, type TestCardResult, type TestPushResult } from "./push/push.ts";
import { itemId, orderSchedules, type Scheduler } from "./schedules.ts";
import type { MemoryCommands } from "./memoryCommands.ts";
import type { Peers } from "./peers.ts";
import type { HookPart } from "./reminder.ts";
import type { Sleep } from "./sleep.ts";
import type { DeviceRow, EventRow, Store, SubRow } from "./store.ts";
import { type NotifyOutcome, type StartResult, steeredSubText, type Subagents } from "./subagents.ts";
import { type Tool, toolSummary, toolText } from "./toolMessages.ts";
import { agendaLine, attachedSuffix, DEFAULT_MODEL, MODEL_SLUGS, renderChatLine } from "./agents.ts";
import { ownerName, reservedSender } from "./protocol.ts";
import type { Supervisor } from "./supervisor.ts";
import type { TempFolders } from "./tempFolders.ts";
import { todoLabel, type Todos } from "./todos.ts";
import type { CrewTree } from "./tree.ts";
import type { ProjectInput } from "./projects.ts";
import type { TransferInput, Transferred } from "./transfers.ts";
import { TRANSFER_TEXT } from "./texts.ts";
import type { FakeT3 } from "./t3/fake.ts";
import { steerPlan, type T3, type T3ContextTokens, threadGone } from "./t3/types.ts";
import type { Watchdog } from "./watchdog.ts";
import { parseWhen } from "./when.ts";

export type ApiDeps = {
  meeting?: import("./voice/meeting.ts").Meetings;
  presentation?(agentId: string, threadId: string, command: "draw" | "demo", body: Body): Promise<Result>;
  token: () => string;
  store: Store;
  t3: T3;
  agents: Agents;
  subs: Subagents;
  actions: Actions;
  supervisor: Supervisor;
  watchdog: Watchdog;
  clock: () => Date;
  timezone: string;
  fake: FakeT3 | null;
  push: Push;
  clients(): ClientState[];
  sleep?: Sleep;
  todos?: Todos;
  schedules?: Scheduler;
  peers?: Peers;
  memory?: MemoryCommands;
  tree?: () => CrewTree;
  tempFolders?: Pick<TempFolders, "fate">;
  roster?: { createByAgent(creatorId: string, raw: Record<string, unknown> & { name: unknown; project: unknown }): Promise<{ agentId: string; name: string; projectRoot: string; threadId: string | null; link: string | null; handedOver: boolean }> };
  transfers?: { transfer(agentId: string, input: TransferInput): Promise<Transferred> };
  directory?: { report(server: string | null): Promise<{ text: string; servers: object[] }> };
  projects?: { run(agentId: string, input: ProjectInput): Promise<{ text: string }> };
};

type Body = Record<string, unknown>;
type Result = Record<string, unknown> & { text: string };
type Handler = (agentId: string, body: Body, threadId: string) => Promise<Result> | Result;

const MAX_BODY = 4 * 1024 * 1024;
const NOTIFY_MAX = 8000;
const HOOK_GONE_MS = 10;
const PUSH_LOG_KINDS = ["push", "push-suppressed", "push-skipped", "push-config", "client-diag"];
const PUSH_LOG_DEFAULT = 20;
const PUSH_LOG_MAX = 500;
const DIAG_KINDS = ["call-diag", "client-diag", "call-turn", "call-say"];
const DEV_HELPER_STATUSES = new Set(["running", "completed", "failed", "waiting"]);
const DIAG_DEFAULT = 40;
const DIAG_MAX = 500;
const DIAG_DETAIL = 300;
const APP_LOG_DEFAULT = 200;
const APP_LOG_MAX = 5000;
const APP_LOG_SCAN = 20000;
const APP_LOG_EARLY_MS = 10 * 60 * 1000;
const APP_LOG_LATE_MS = 60 * 1000;

type AppLogEvent = { at: string; clientAt: string; app: string; build: string; launch: string; seq: number; event: string; detail: string };

function ttsPart(value: unknown): string {
  const part = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const ms = (key: string) => (typeof part[key] === "number" ? String(part[key]) : "-");
  return `${ms("chars")}:${ms("firstMs")}/${ms("doneMs")}/${ms("audioMs")}${part.mime === "audio/mpeg" ? "mp3" : ""}`;
}

function label(value: string): string {
  return value.replace(/[\[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}

function sentText(sent: { threadId: string; delivery: "delivered" | "steered" | "waiting" | "queued" | "held"; heldFor?: string }): string {
  if (sent.delivery === "queued") return `queued for ${sent.threadId} (it starts shortly)`;
  if (sent.delivery === "steered") return `delivered to ${sent.threadId} into its running turn`;
  if (sent.delivery === "waiting") return `delivered to ${sent.threadId}; T3 holds it until the current turn ends`;
  if (sent.delivery === "held") return `held for ${sent.threadId}: its turn waits on ${sent.heldFor ?? "a T3 prompt"} and takes no message now; Crew puts it into that turn as soon as the turn can take it, or starts a turn with it if the turn ends`;
  return `delivered to ${sent.threadId}`;
}

function notifiedText(agentId: string, sent: NotifyOutcome): string {
  if (sent.to === "agent") return `given to ${agentId} instead of ${sent.threadId ?? "the sub-agent"}: ${sent.why}`;
  const hold = sent.delivery === "held" ? sent.hold : undefined;
  if (hold === "collecting") return `held for ${sent.threadId}: its turn runs; Crew puts it into that turn within seconds, or within a minute of the last message put there, together with what else has come by then`;
  if (hold === "refused") return `held for ${sent.threadId}: T3 did not accept it; Crew keeps trying, and after 10 minutes gives it to ${agentId}`;
  if (hold === "stopped") return `held for ${sent.threadId}: its last turn was just stopped by a usage limit or a lost login; Crew delivers it if the sub-agent goes on at once, else gives it to ${agentId}`;
  return sentText(sent);
}

function plainName(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function readBody(req: IncomingMessage): Promise<Body> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new UserError("request body too large", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Body) : {});
      } catch {
        reject(new UserError("invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(data);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
}

function ago(iso: string | null, now: Date): string {
  if (!iso) return "-";
  const ms = now.getTime() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "-";
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 90) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

function short(text: string | null, max: number): string {
  if (!text) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function startLine(event: EventRow | null, threadId: string | null): string {
  const detail = (event?.detail ?? null) as { threadId?: string; tokens?: number; budget?: number } | null;
  if (!detail || !threadId || detail.threadId !== threadId || typeof detail.tokens !== "number") return "not measured yet";
  const budget = Number(detail.budget ?? 0);
  return `${detail.tokens} tokens (${detail.tokens > budget ? "over" : "within"} the ${budget} budget)`;
}

function cutText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function unknownTodo(id: string): string {
  return `no task ${todoLabel(id)} on the list (crew todo list)`;
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

function seconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

function outcome(status: number | null, reason: string | null): string {
  if (status === null) return `no response${reason ? ` (${reason})` : ""}`;
  return `${status}${reason ? ` ${reason}` : status >= 200 && status < 300 ? " OK" : ""}`;
}

function screen(agentId: string | null): string {
  return agentId ? `chat ${agentId}` : "list";
}

function lookerText(looker: Looker): string {
  return `${looker.kind} ${screen(looker.agentId)}, last frame ${seconds(looker.ageMs)} ago`;
}

function bystanderText(client: Bystander): string {
  const state = client.why === "other chat" ? `on chat ${client.agentId}` : client.why === "list" ? "on the list" : client.why === "stale" ? "visible but stale" : client.why;
  return `${client.kind} ${state}, last frame ${seconds(client.ageMs)} ago`;
}

function nobodyText(detail: Record<string, unknown>): string {
  if (!Array.isArray(detail.clients)) return "";
  const clients = detail.clients as Bystander[];
  return `nobody looks: ${clients.length > 0 ? clients.map((client) => bystanderText(client)).join("; ") : "no client connected"}`;
}

function leftText(detail: Record<string, unknown>): string {
  return typeof detail.leftAgoMs === "number" ? `Andrei left ${seconds(detail.leftAgoMs)} ago` : "";
}

function quietText(detail: Record<string, unknown>): string {
  if (!detail.quiet) return "";
  return leftText(detail) ? `quiet: ${leftText(detail)}` : "quiet";
}

function tokenEqual(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

export class Api {
  private readonly deps: ApiDeps;
  private readonly cliHandlers: Record<string, Handler>;

  constructor(deps: ApiDeps) {
    this.deps = deps;
    this.cliHandlers = {
      draw: (agentId, body, threadId) => this.present(agentId, threadId, "draw", body),
      demo: (agentId, body, threadId) => this.present(agentId, threadId, "demo", body),
      say: (agentId, body) => {
        const message = deps.actions.say(agentId, str(body.text));
        return { text: "sent", messageId: message.id };
      },
      original: async (agentId, body, threadId) => {
        const sourceThreadId = deps.agents.config(agentId).sourceThreadId;
        const agent = deps.agents.row(agentId);
        if (!sourceThreadId || agent.current_thread_id !== threadId || agent.stale || sourceThreadId === threadId) {
          throw new UserError("This command is available from the active copy of a linked voice chat.", 403);
        }
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text || text.length > 120_000) throw new UserError("Supply a prompt of up to 120,000 characters.");
        const sourceAgentId = deps.store.agentForThread(sourceThreadId);
        if (sourceAgentId) {
          if (sourceAgentId === agentId || !deps.agents.has(sourceAgentId)) throw new UserError("The original Crew agent is unavailable or archived.", 409);
          const sent = await deps.agents.sendToAgent(sourceAgentId, text, "other", { payload: { fromVoiceChat: agentId } });
          if (!sent.ok) throw new UserError(sent.error, 409);
          deps.store.addEvent(sent.queued ? "voice-chat-prompt-queued" : "voice-chat-prompt-sent", agentId, { sourceThreadId, sourceAgentId, runId: sent.runId });
          return { text: sent.queued ? "queued for the original Crew agent" : "sent to the original Crew agent", runId: sent.runId };
        }
        if (threadGone(deps.t3.thread(sourceThreadId))) throw new UserError("The original T3 Code thread is unavailable or archived.", 409);
        const sent = await deps.agents.withThread(sourceThreadId, () => {
          const plan = steerPlan(deps.t3, sourceThreadId);
          return deps.t3.send(sourceThreadId, plan.steer && plan.running ? steeredSubText(text, deps.t3.finishesAnswers()) : text, plan.steer ? { steer: true } : {});
        });
        deps.store.addEvent("voice-chat-prompt-sent", agentId, { sourceThreadId, runId: sent.runId, delivery: sent.delivery });
        return { text: sent.delivery === "queued" ? "queued in the original thread" : sent.delivery === "steered" ? "sent into the original thread's running turn" : "sent to the original thread", runId: sent.runId };
      },
      ask: (agentId, body) => {
        const message = deps.actions.ask(agentId, body as Partial<QuestionInput>);
        return { text: String(message.body.questionId), questionId: message.body.questionId, messageId: message.id };
      },
      close: (agentId, body) => {
        const closed = deps.actions.closeQuestion(agentId, str(body.questionId), str(body.answer));
        const id = String(closed.body.questionId);
        return { text: `${id} closed`, questionId: id };
      },
      recall: (agentId, body) => {
        const slug = str(body.topic).trim();
        if (!slug) throw new UserError("usage: crew recall <slug> [--messages N]");
        const limit = Math.max(1, Math.min(50, Math.trunc(Number(body.messages ?? 12)) || 12));
        const messages = deps.store.recall(agentId, slug, limit);
        const stamp = (iso: string) => deps.agents.stamp(new Date(iso));
        const full = messages
          .map((m) => {
            if (m.kind !== "text") return renderChatLine(m, stamp);
            const who = m.role === "andrei" ? "Andrei" : m.role === "agent" ? "you" : null;
            const text = cutText(String(m.body.text ?? ""), 1500);
            return who ? `${stamp(m.createdAt)} · ${who}${m.body.via === "voice" ? " (voice)" : m.body.via === "call" ? " (in a call)" : ""}:${text ? ` ${text}` : ""}${attachedSuffix(m.body, deps.agents.filesDir())}` : null;
          })
          .filter((line): line is string => line !== null);
        return { text: full.length > 0 ? full.join("\n") : `no chat messages filed under "${slug}"`, count: full.length };
      },
      call: (agentId, body) => {
        const call = deps.actions.ring(agentId, str(body.reason));
        return { text: call.id, callId: call.id };
      },
      "sub/start": async (agentId, body) => {
        const started = await deps.subs.start(agentId, {
          title: str(body.title),
          model: body.model ? str(body.model) : null,
          noWorktree: body.noWorktree === true,
          base: body.base ? str(body.base) : null,
          brief: str(body.brief),
          task: body.task ? str(body.task) : null,
          instance: body.instance ? str(body.instance) : null,
        });
        return this.startReply(started);
      },
      bg: async (agentId, body) => this.startReply(await deps.subs.background(agentId, str(body.text), body.model ? str(body.model) : null, body.instance ? str(body.instance) : null)),
      "memory/remember": (agentId, body) => ({ text: this.memory().remember(agentId, { rule: body.rule === true, text: str(body.text), words: body.words ? str(body.words) : null, replace: body.replace ? str(body.replace) : null }) }),
      "memory/note": (agentId, body) => {
        const kind = str(body.kind);
        if (kind !== "state" && kind !== "decision" && kind !== "fact") throw new UserError("say what it is: --state, --decision or --fact");
        return { text: this.memory().note(agentId, { slug: str(body.slug), kind, text: str(body.text), words: body.words ? str(body.words) : null, replace: body.replace ? str(body.replace) : null }) };
      },
      "memory/forget": (agentId, body) => ({ text: this.memory().forget(agentId, str(body.line), body.words ? str(body.words) : null) }),
      "task/close": (agentId, body) => ({ text: this.memory().close(agentId, str(body.slug), str(body.text)) }),
      "task/trim": (agentId, body) => ({ text: this.memory().trim(agentId, str(body.slug)) }),
      "agenda/add": (agentId, body) => {
        const { item, updated } = deps.agents.addAgenda(agentId, str(body.text), body.task ? str(body.task) : null);
        return { text: `a${item.id} ${updated ? "updated" : "added"}`, id: `a${item.id}`, updated };
      },
      "agenda/done": (agentId, body) => {
        const ids = (Array.isArray(body.ids) ? body.ids : [body.id]).map((id) => str(id).trim()).filter(Boolean);
        if (ids.length === 0) throw new UserError("usage: crew agenda done <id> [<id>…]");
        const lines: string[] = [];
        let known = 0;
        for (const id of ids) {
          const outcome = deps.agents.doneAgenda(agentId, id, "agent");
          const label = /^\d+$/.test(id) ? `a${id}` : id;
          if (outcome === "unknown") lines.push(`no item ${label} on your list (crew agenda list)`);
          else {
            known += 1;
            lines.push(outcome === "done" ? `${label} done` : `${label} was already removed`);
          }
        }
        if (known === 0) throw new UserError(lines.join("\n"), 404);
        return { text: lines.join("\n") };
      },
      "agenda/list": (agentId) => {
        const items = deps.store.agenda(agentId);
        const lines = items.map((item) => `a${item.id} · ${item.task ?? "-"} · ${item.text} · since ${deps.agents.stamp(new Date(item.createdAt))}`);
        return { text: lines.length > 0 ? lines.join("\n") : "(empty)", items: items.map((item) => ({ id: `a${item.id}`, text: item.text, task: item.task, createdAt: item.createdAt })) };
      },
      "todo/add": (agentId, body) => {
        const item = this.todos().add(str(body.title), agentId);
        return { text: `${item.id} added`, id: item.id };
      },
      "todo/done": (agentId, body) =>
        this.todoEach(body, "done", (id) => {
          const outcome = this.todos().setDone(id, true, agentId);
          return outcome === "unknown" ? null : outcome === "changed" ? "done" : "was already done";
        }),
      "todo/undone": (agentId, body) =>
        this.todoEach(body, "undone", (id) => {
          const outcome = this.todos().setDone(id, false, agentId);
          return outcome === "unknown" ? null : outcome === "changed" ? "is open again" : "was not done";
        }),
      "todo/remove": (agentId, body) => this.todoEach(body, "remove", (id) => (this.todos().remove(id, agentId) === "unknown" ? null : "removed")),
      "todo/rename": (agentId, body) => {
        const id = str(body.id).trim();
        if (!id) throw new UserError("usage: crew todo rename <id> <title>|-");
        if (this.todos().rename(id, str(body.title), agentId) === "unknown") throw new UserError(unknownTodo(id), 404);
        return { text: `${todoLabel(id)} renamed`, id: todoLabel(id) };
      },
      "todo/list": () => {
        const items = this.todos().items();
        const lines = items.map((item) => `${item.id} · ${item.doneAt ? `done ${deps.agents.stamp(new Date(item.doneAt))}` : "to do"} · ${item.title}`);
        return { text: lines.length > 0 ? lines.join("\n") : "(empty)", items };
      },
      "later/add": (agentId, body) => {
        const result = this.scheduler().addReminder(agentId, { at: body.at ? str(body.at) : null, every: body.every ? str(body.every) : null, until: body.until ? str(body.until) : null, task: body.task ? str(body.task) : null, text: str(body.text) });
        return { text: result.text, id: `r${result.row.id}`, existed: result.existed, nextAt: result.row.nextAt };
      },
      "watch/add": (agentId, body) => {
        const result = this.scheduler().addWatch(agentId, { check: str(body.check), every: body.every ? str(body.every) : null, for: body.for ? str(body.for) : null, task: body.task ? str(body.task) : null, text: str(body.text) });
        return { text: result.text, id: `w${result.row.id}`, existed: result.existed, until: result.row.untilAt };
      },
      "later/list": (agentId) => this.scheduleList(agentId, "reminder"),
      "watch/list": (agentId) => this.scheduleList(agentId, "watch"),
      "schedule/cancel": (agentId, body) => {
        const ids = (Array.isArray(body.ids) ? body.ids : [body.id]).map((id) => str(id).trim()).filter(Boolean);
        if (ids.length === 0) throw new UserError("usage: crew later cancel <id> [<id>…] (r12 for a reminder, w3 for a watcher)");
        const lines: string[] = [];
        let known = 0;
        for (const id of ids) {
          const outcome = this.scheduler().cancel(agentId, id, "agent");
          if (outcome === "unknown") lines.push(`no reminder or watcher ${id} on your list (crew later list, crew watch list)`);
          else {
            known += 1;
            lines.push(outcome === "done" ? `${id} cancelled` : `${id} was already closed`);
          }
        }
        if (known === 0) throw new UserError(lines.join("\n"), 404);
        return { text: lines.join("\n") };
      },
      sleep: (agentId, body) => {
        if (!deps.sleep) throw new UserError("sleep mode is not available", 503);
        if (typeof body.on !== "boolean") throw new UserError("usage: crew sleep on|off");
        const { sleep } = deps.sleep.set(body.on, agentId, "agent");
        return { text: sleep ? `sleep on since ${deps.agents.stamp(new Date(sleep.since))}` : "sleep off", sleep };
      },
      "agent/create": async (agentId, body) => {
        if (!deps.roster) throw new UserError("creating agents is not available", 503);
        const made = await deps.roster.createByAgent(agentId, { name: body.name, title: body.title, project: body.project, thread: body.thread, description: body.description, model: body.model, brief: body.brief });
        const where = made.threadId ? `bound to the thread ${made.threadId}${made.handedOver ? " (no longer your sub-agent: Crew stopped following it for you)" : ""}` : "its first thread starts now";
        return { text: [`created ${made.agentId} «${made.name}» in ${made.projectRoot} · ${where}`, `${ownerName()} sees it in his list; write to it with crew tell ${made.agentId}`, ...(made.link ? [made.link] : [])].join("\n"), ...made };
      },
      "sub/send": async (agentId, body) => {
        const sent = await deps.subs.send(agentId, str(body.id), str(body.text), body.force === true);
        const text = sent.login ? `held for ${sent.threadId}: the Claude login it runs on is lost; Crew delivers it when ${ownerName()} has logged in again` : sentText(sent);
        const moved = sent.movedTo ? `; Crew first moved it to ${deps.subs.instanceLabel(deps.subs.instance(sent.movedTo))} as the usage limit of its subscription is reached; its rules, brief, your messages and its last reports went along, the rest of its context did not` : "";
        return { text: `${text}${moved}`, ...sent };
      },
      "sub/list": (agentId) => {
        const rows = deps.subs.listed(agentId);
        return { text: rows.length > 0 ? rows.map((row) => this.subLine(row)).join("\n") : "no sub-agents", subagents: rows.map((row) => this.subJson(row)) };
      },
      "sub/link": (agentId, body) => {
        const row = deps.subs.link(agentId, str(body.thread), { task: body.task ? str(body.task) : null, title: body.title ? str(body.title) : null });
        return { text: `${row.thread_id} linked «${row.title}» · task ${row.task ?? "-"} · ${deps.subs.statusOf(row)}`, id: row.thread_id, title: row.title, task: row.task };
      },
      "sub/show": (agentId, body) => {
        const shown = deps.subs.show(agentId, str(body.id), Number(body.messages ?? 6));
        return { text: shown.text, id: shown.sub.thread_id };
      },
      "sub/instance": (agentId, body) => {
        if (body.reset === true) return deps.subs.setDefaultProvider(agentId, null);
        if (Array.isArray(body.instances) && body.instances.length > 0) return deps.subs.setDefaultProvider(agentId, body.instances.map((item) => str(item)));
        if (body.instance) return deps.subs.setDefaultProvider(agentId, str(body.instance));
        return deps.subs.instanceReport(agentId);
      },
      "sub/switch": async (agentId, body) => {
        const switched = await deps.subs.switchInstance(agentId, str(body.id), str(body.instance));
        return { ...switched, id: switched.threadId };
      },
      "sub/park": (agentId, body) => {
        const row = deps.subs.park(agentId, str(body.id), body.reason ? str(body.reason) : null);
        return { text: `${row.thread_id} «${row.title}» parked: the watchdog does not report it idle until its next report; a stuck or failed run is still reported`, id: row.thread_id };
      },
      "sub/done": (agentId, body) => this.closeSub(agentId, body, "done"),
      "sub/stop": (agentId, body) => this.closeSub(agentId, body, "stopped"),
      model: (agentId, body, threadId) => this.selfSettings(agentId, threadId, "model", body),
      voice: (agentId, body, threadId) => this.selfSettings(agentId, threadId, "voiceId", body),
      reset: (agentId, body) => {
        const reason = str(body.reason).trim();
        if (!reason) throw new UserError("--reason is required");
        deps.agents.requestReset(agentId, reason);
        return { text: "this context will be dropped after this turn; your next input starts a new one" };
      },
      status: (agentId) => this.status(agentId),
      tell: (agentId, body) => {
        const sent = this.peers().tell(agentId, str(body.agent), str(body.text), body.task ? str(body.task) : null);
        return { text: sent.text, id: sent.id, to: sent.to };
      },
      reply: (agentId, body) => {
        const sent = this.peers().reply(agentId, str(body.id), str(body.text), body.task ? str(body.task) : null);
        return { text: sent.text, id: sent.id, to: sent.to };
      },
      meeting: (agentId, body, threadId) => {
        if (!deps.meeting || deps.store.agent(agentId)?.current_thread_id !== threadId) throw new UserError("Only the current agent can invite birds.", 403);
        return deps.meeting.invite(agentId, { target: str(body.target), taskId: str(body.taskId), text: str(body.text) });
      },
      transfer: async (agentId, body) => {
        if (!this.deps.transfers) throw new UserError("calls cannot be transferred here", 503);
        const done = await this.deps.transfers.transfer(agentId, { target: body.target, thread: body.thread, note: body.note });
        return { text: done.text, callId: done.callId, to: done.to };
      },
      directory: async (agentId, body) => {
        if (!this.deps.directory) throw new UserError("the directory is not available", 503);
        if (body.server !== undefined && body.server !== null && typeof body.server !== "string") throw new UserError(TRANSFER_TEXT.directoryUsage);
        const report = await this.deps.directory.report(typeof body.server === "string" && body.server.trim() ? body.server : null);
        const route = this.deps.meeting?.guestRoute(agentId);
        return { text: route ? route + "\n" + report.text : report.text, servers: report.servers };
      },
      project: async (agentId, body) => {
        if (!this.deps.projects) throw new UserError("projects are not managed here", 503);
        const done = await this.deps.projects.run(agentId, { command: body.command, id: body.id, title: body.title, about: body.about, on: body.on, all: body.all });
        return { text: done.text };
      },
    };
  }

  private peers(): Peers {
    if (!this.deps.peers) throw new UserError("messages between super agents are not available", 503);
    return this.deps.peers;
  }

  private memory(): MemoryCommands {
    if (!this.deps.memory) throw new UserError("memory commands are not available", 503);
    return this.deps.memory;
  }

  private todos(): Todos {
    if (!this.deps.todos) throw new UserError("the to-do list is not available", 503);
    return this.deps.todos;
  }

  private todoEach(body: Body, action: string, apply: (id: string) => string | null): Result {
    const ids = (Array.isArray(body.ids) ? body.ids : [body.id]).map((id) => str(id).trim()).filter(Boolean);
    if (ids.length === 0) throw new UserError(`usage: crew todo ${action} <id> [<id>…]`);
    const lines: string[] = [];
    let known = 0;
    for (const id of ids) {
      const said = apply(id);
      if (said === null) lines.push(unknownTodo(id));
      else {
        known += 1;
        lines.push(`${todoLabel(id)} ${said}`);
      }
    }
    if (known === 0) throw new UserError(lines.join("\n"), 404);
    return { text: lines.join("\n") };
  }

  private scheduler(): Scheduler {
    if (!this.deps.schedules) throw new UserError("reminders are not available", 503);
    return this.deps.schedules;
  }

  private scheduleList(agentId: string, kind: "reminder" | "watch"): Result {
    const scheduler = this.scheduler();
    const rows = orderSchedules(this.deps.store.schedules(agentId)).filter((row) => row.kind === kind);
    const lines = rows.map((row) => (row.check ? `${scheduler.line(row)}\n    check: ${row.check}` : scheduler.line(row)));
    return { text: lines.length > 0 ? lines.join("\n") : "(none)", items: rows.map((row) => itemId(row)) };
  }

  private async closeSub(agentId: string, body: Body, state: "done" | "stopped"): Promise<Result> {
    const { subs, store, tempFolders } = this.deps;
    const row = subs.mark(agentId, str(body.id), state);
    const worktree = await subs.closeWorktree(row, body.unmerged === true);
    const folder = await tempFolders?.fate(store.sub(row.thread_id) ?? row);
    return { text: [`${row.thread_id} marked ${state}${row.linked ? " (Crew no longer follows it)" : ""}`, worktree, folder].filter(Boolean).join("\n"), id: row.thread_id };
  }

  private startReply(started: StartResult): Result {
    const text = `${started.threadId} starting${started.background ? ` «${started.title}»` : ""}`;
    return { text, threadId: started.threadId, title: started.title, branch: started.branch, base: started.base, background: started.background };
  }

  private subJson(row: SubRow): Record<string, unknown> {
    return { id: row.thread_id, title: row.title, state: row.state, status: this.deps.subs.statusOf(row), runStatus: row.last_run_status, activity: row.activity_text, activityAt: row.activity_at, link: row.link, branch: row.branch, task: row.task, linked: row.linked === 1, instance: row.provider };
  }

  private subLine(row: SubRow): string {
    const now = this.deps.clock();
    const activity = row.activity_text ? ` "${short(row.activity_text, 60)}"` : "";
    const status = row.state === "active" || row.state === "queued" ? this.deps.subs.statusOf(row) : (row.last_run_status ?? "-");
    return `${row.thread_id} · ${row.state}${row.linked ? " · linked" : ""} · ${status} · task ${row.task ?? "-"}${row.provider ? ` · on ${row.provider}` : ""} · last ${ago(row.activity_at ?? row.updated_at, now)}${activity} · «${row.title}»`;
  }

  private status(agentId: string): Result {
    const deps = this.deps;
    const agent = deps.agents.config(agentId);
    const row = deps.agents.row(agentId);
    const view = deps.supervisor.agentView(agentId);
    let tokens: T3ContextTokens | null = null;
    if (row.current_thread_id) {
      try {
        tokens = deps.t3.contextTokens(row.current_thread_id);
      } catch {}
    }
    const start = deps.store.lastEvent(agentId, "context-start");
    const questions = deps.store.openQuestions(agentId);
    const subs = deps.subs.listed(agentId);
    const active = subs.filter((sub) => sub.state === "active" || sub.state === "queued");
    const refresh = row.stale
      ? `dropped (${row.reset_reason ?? "stale"}); the next input starts a new context`
      : row.reset_requested_at
        ? `drop requested (${row.reset_reason ?? "no reason"})`
        : row.prepare_run_id
          ? `checkpoint in progress (${row.reset_reason ?? "context size"})`
          : "none pending";
    const agenda = deps.store.agenda(agentId);
    const schedules = deps.schedules?.lines(agentId) ?? [];
    const sleep = deps.sleep?.state() ?? null;
    let instance: string | null = null;
    if (row.current_thread_id) {
      try {
        instance = deps.t3.thread(row.current_thread_id)?.selection?.instanceId ?? null;
      } catch {}
    }
    const lines = [
      `${deps.agents.displayName(agentId)} (${agent.id}${row.alias ? `, ${agent.name}` : ""}) · ${view.status} · model ${view.model}`,
      `context: ${tokens ? `${tokens.used} tokens (${deps.agents.capLine(agentId, tokens)})` : "unknown"}`,
      `start: ${startLine(start, row.current_thread_id)}`,
      `Thread: ${row.current_thread_id ?? "-"}${instance ? ` · on ${instance}` : ""}${deps.agents.ownChainLine(agentId, "agent")}`,
      `Open questions: ${questions.length}`,
      ...questions.map((q) => `  ${q.body.questionId} «${short(String(q.body.task ?? ""), 60)}»: ${short(String(q.body.question ?? ""), 120)}`),
      `Sub-agents: ${active.length} open (${deps.subs.runningCount(agentId)} running), ${subs.length - active.length} finished; ${deps.subs.startStatus(agentId)}${deps.agents.ownChainLine(agentId, "sub")}`,
      ...subs.map((sub) => `  ${this.subLine(sub)}`),
      `To discuss with ${ownerName()}: ${agenda.length}`,
      ...agenda.map((item) => `  ${agendaLine(item)}`),
      `Reminders and watchers: ${schedules.length}`,
      ...schedules.map((line) => `  ${line}`),
      `sleep: ${sleep ? `on since ${deps.agents.stamp(new Date(sleep.since))}` : "off"}`,
      `Context refresh: ${refresh}`,
    ];
    return { text: lines.join("\n"), status: view.status, model: view.model, contextTokens: tokens, openQuestions: questions.map((q) => q.body.questionId), subagents: subs.map((sub) => this.subJson(sub)), agenda: agenda.map((item) => `a${item.id}`), schedules: orderSchedules(deps.store.schedules(agentId)).map((row) => itemId(row)), sleep };
  }

  private async selfSettings(agentId: string, threadId: string, field: "model" | "voiceId", body: Body): Promise<Result> {
    const { agents, t3 } = this.deps;
    const catalog = field === "model" && agents.has(agentId) && agents.isCodex(agentId)
      ? await providerModels(t3) : undefined;
    const row = agents.row(agentId);
    if (!agents.has(agentId) || row.current_thread_id !== threadId || row.stale) throw new UserError("Only the current agent thread may use these settings.", 403);
    let thread;
    try {
      thread = t3.thread(threadId);
    } catch {
      throw new UserError("Crew could not verify the current thread. Try again.", 503);
    }
    if (!thread || threadGone(thread)) throw new UserError("The current thread is unavailable.", 409);
    if (Object.keys(body).some((key) => key !== field)) throw new UserError("Only your own selection can be changed here.");
    const allowSelfChanges = agents.allowSelfChanges(agentId);
    const access = allowSelfChanges ? "You have permission to change your own settings." : "Only the owner can make changes. The owner can grant access in Subscriptions.";
    if (Object.hasOwn(body, field)) {
      if (!allowSelfChanges) throw new UserError(access, 403);
      const value = body[field];
      if (typeof value !== "string" || !value) throw new UserError("Choose a value from the list.");
      if (field === "model") {
        const model = agents.setModel(agentId, value, catalog);
        return { text: `model from your next message on: ${model}`, model };
      }
      agents.setVoice(agentId, value);
      return { text: `Selected voice ${value} for new speech.`, voiceId: value };
    }
    if (field === "model") {
      const current = safeModelId(thread.selection?.model || thread.model);
      const linked = Boolean(agents.config(agentId).sourceThreadId);
      const model = linked ? null : safeModelId(agents.modelFor(agentId));
      const choices = agents.modelChoices(agentId, catalog);
      const commands = choices.map(slug => {
        const alias = Object.keys(MODEL_SLUGS).find(key => MODEL_SLUGS[key] === slug);
        return alias ? `crew model ${alias} · ${slug}` : `crew model ${slug}`;
      });
      const text = [
        `Thread model · ${current ?? "unavailable"}`,
        linked ? "The linked copy keeps its T3 model." : `Next turn · ${model ?? "unavailable"}`,
        access,
        ...(commands.length ? commands : ["No model choices available for this thread."]),
      ];
      return { text: text.join("\n"), current, model, choices, allowSelfChanges };
    }
    const choices = agents.voices.map(({ id, name }) => ({ id, name }));
    const selected = agents.voiceId(agentId, row);
    const voiceId = choices.some(({ id }) => id === selected) ? selected : null;
    const commands = choices.map(({ id, name }) => `crew voice ${id} · ${name}`);
    const text = [`Selected voice · ${voiceId ?? "unavailable"}`, access, ...(commands.length ? commands : ["No voices available."])];
    return { text: text.join("\n"), voiceId, choices, allowSelfChanges };
  }

  private present(agentId: string, threadId: string, command: "draw" | "demo", body: Body): Promise<Result> {
    const agent = this.deps.agents.row(agentId);
    if (!this.deps.presentation || agent.current_thread_id !== threadId || agent.stale) throw new UserError("Only the current agent thread may present.", 403);
    return this.deps.presentation(agentId, threadId, command, body);
  }

  async cli(req: IncomingMessage, res: ServerResponse, command: string): Promise<void> {
    try {
      const auth = str(req.headers.authorization);
      const given = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (!tokenEqual(given, this.deps.token())) return sendJson(res, 401, { ok: false, error: "bad or missing token" });
      const threadId = str(req.headers["x-crew-thread"]).trim();
      if (!threadId) return sendJson(res, 403, { ok: false, error: "X-Crew-Thread is missing (T3CODE_THREAD_ID not set)" });
      const agentId = this.deps.agents.agentForThread(threadId);
      if (!agentId) return sendJson(res, 403, { ok: false, error: `thread ${threadId} is not a Crew super agent` });
      const handler = Object.hasOwn(this.cliHandlers, command) ? this.cliHandlers[command] : null;
      if (!handler) return sendJson(res, 404, { ok: false, error: `unknown command ${command}` });
      if (req.method !== "POST" && req.method !== "GET") return sendJson(res, 405, { ok: false, error: "use POST" });
      const body = req.method === "POST" ? await readBody(req) : {};
      const result = await handler(agentId, body, threadId);
      this.deps.store.addEvent("cli", agentId, { command, threadId });
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      const status = error instanceof UserError ? error.status : 500;
      sendJson(res, status, { ok: false, error: errorText(error) });
    }
  }

  private async tokenOnly(req: IncomingMessage, res: ServerResponse, run: (body: Body) => Promise<Result> | Result): Promise<void> {
    try {
      const auth = str(req.headers.authorization);
      const given = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (!tokenEqual(given, this.deps.token())) return sendJson(res, 401, { ok: false, error: "bad or missing token" });
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "use POST" });
      const result = await run(await readBody(req));
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      const status = error instanceof UserError ? error.status : 500;
      sendJson(res, status, { ok: false, error: errorText(error) });
    }
  }

  private toolMessage(body: Body): { agentId: string; tool: Tool; text: string } {
    const agentId = str(body.agent).trim();
    if (!this.deps.agents.list.some((agent) => agent.id === agentId)) throw new UserError(`unknown agent ${agentId || "(none)"}`);
    const text = str(body.text).trim();
    if (!text) throw new UserError("text is required");
    if (text.length > NOTIFY_MAX) throw new UserError(`text is longer than ${NOTIFY_MAX} characters`);
    const from = label(str(body.from)) || "external";
    if (reservedSender().test(from)) throw new UserError(`"${from}" is reserved for Crew's own messages`);
    return { agentId, tool: { from, re: label(str(body.re)) || null }, text };
  }

  async compactHook(req: IncomingMessage, res: ServerResponse, part: number): Promise<void> {
    const auth = str(req.headers.authorization);
    if (!tokenEqual(auth.startsWith("Bearer ") ? auth.slice(7).trim() : "", this.deps.token())) return sendJson(res, 401, { ok: false, error: "bad or missing token" });
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "use POST" });
    const threadId = str(req.headers["x-crew-thread"]).trim();
    let answer: HookPart | null = null;
    try {
      answer = this.deps.subs.reminders?.hookPart(await readBody(req), threadId, part) ?? null;
    } catch (error) {
      this.deps.store.addEvent("compact-hook-error", null, { threadId, part, error: errorText(error) });
    }
    await delay(HOOK_GONE_MS);
    if (!answer) {
      res.writeHead(204).end();
      return;
    }
    res.once("finish", answer.delivered);
    sendJson(res, 200, { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: answer.text } });
  }

  notify(req: IncomingMessage, res: ServerResponse): Promise<void> {
    return this.tokenOnly(req, res, (body) => {
      const { agentId, tool, text } = this.toolMessage(body);
      const id = this.deps.agents.queue(agentId, toolText(tool, text), "external", { payload: tool, summary: `${toolSummary(tool)}: ${short(text, 200)}` });
      void this.deps.agents.kick(agentId).catch(() => {});
      return { text: `queued for ${agentId}`, outboxId: id };
    });
  }

  notifySub(req: IncomingMessage, res: ServerResponse): Promise<void> {
    return this.tokenOnly(req, res, async (body) => {
      const { agentId, tool, text } = this.toolMessage(body);
      const { agents, subs } = this.deps;
      const from = plainName(tool.from);
      if (agents.list.some((agent) => [agent.id, agent.name, agents.displayName(agent.id)].some((name) => plainName(name) === from))) throw new UserError(`"${tool.from}" is a super agent's name: name the tool that sends this`);
      const sent = await subs.notify(agentId, label(str(body.sub)), tool, text);
      return { text: notifiedText(agentId, sent), ...sent };
    });
  }

  private pushLine(): string {
    const push = this.deps.push;
    if (!push.enabled) return pushOffText(push.status);
    const problem = push.keyProblem();
    return `push on (bundle ${push.bundleId})${problem ? `, but ${problem}` : ""}`;
  }

  private deviceLine(device: DeviceRow): string {
    const skipped = this.deps.push.skipReason(device);
    const parts = [
      shortId(device.deviceId),
      device.env,
      device.bundleId,
      `app ${device.appVersion ?? "-"}`,
      `apns ${device.apnsToken ? tail(device.apnsToken) : "none"}`,
      `voip ${device.voipToken ? tail(device.voipToken) : "none"}`,
      this.cardText(device),
      `updated ${this.deps.agents.stamp(new Date(device.updatedAt))} (${ago(device.updatedAt, this.deps.clock())})`,
    ];
    if (skipped) parts.push(`no pushes: ${skipped}`);
    return parts.join(" · ");
  }

  private cardText(device: DeviceRow): string {
    if (!this.deps.push.liveCards || device.liveActivities === false) return "cards off";
    return `card ${device.liveActivityToken ? tail(device.liveActivityToken) : "none"}`;
  }

  private clientLine(client: ClientState, now: number): string {
    const parts = [`client ${client.kind}`];
    const presence = client.presence;
    if (!presence) parts.push("no presence yet");
    else {
      parts.push(presence.visible ? (fresh(client, now) ? "visible" : "visible but stale, ignored") : presence.why ? `not visible (${presence.why})` : "not visible", screen(presence.agentId));
    }
    parts.push(`last frame ${seconds(now - client.heardAt)} ago`);
    return parts.join(" · ");
  }

  devices(req: IncomingMessage, res: ServerResponse): Promise<void> {
    return this.tokenOnly(req, res, () => {
      const devices = this.deps.store.devices();
      const clients = this.deps.clients();
      const now = this.deps.clock().getTime();
      const lines = [
        this.pushLine(),
        ...(devices.length > 0 ? devices.map((device) => this.deviceLine(device)) : ["no devices registered yet: open Crew on the iPhone"]),
        ...(clients.length > 0 ? clients.map((client) => this.clientLine(client, now)) : ["no clients connected"]),
      ];
      return {
        text: lines.join("\n"),
        push: { enabled: this.deps.push.enabled, missing: this.deps.push.status.missing },
        devices: devices.map((device) => ({
          deviceId: device.deviceId,
          env: device.env,
          bundleId: device.bundleId,
          appVersion: device.appVersion,
          apnsToken: device.apnsToken ? tail(device.apnsToken) : null,
          voipToken: device.voipToken ? tail(device.voipToken) : null,
          liveActivityToken: device.liveActivityToken ? tail(device.liveActivityToken) : null,
          liveActivities: device.liveActivities,
          updatedAt: device.updatedAt,
          pushes: this.deps.push.skipReason(device) === null,
          cards: this.deps.push.cardsOn && this.deps.push.cardSkipReason(device) === null,
        })),
        clients: clients.map((client) => ({
          kind: client.kind,
          visible: client.presence?.visible ?? null,
          agentId: client.presence?.agentId ?? null,
          lastFrameMs: Math.max(0, now - client.heardAt),
          fresh: fresh(client, now),
        })),
      };
    });
  }

  private testLine(result: TestPushResult): string {
    const head = `${shortId(result.deviceId)} · ${result.env} · apns ${result.token ? tail(result.token) : "none"}`;
    if (result.skipped) return `${head} · skipped: ${result.skipped}`;
    return `${head} · ${outcome(result.status, result.reason)}${result.tokenCleared ? " · token cleared" : ""}`;
  }

  private testCardLine(result: TestCardResult): string {
    const head = `${shortId(result.deviceId)} · ${result.env} · card ${result.token ? tail(result.token) : "none"}`;
    if (result.skipped) return `${head} · skipped: ${result.skipped}`;
    if (result.noChannel) return `${head} · no card channel: ${outcome(result.status, result.reason)}`;
    return `${head} · ${outcome(result.status, result.reason)}${result.tokenCleared ? " · token cleared" : ""}`;
  }

  private async pushTestCard(text: string): Promise<Result> {
    const results = await this.deps.push.sendTestCard(text);
    if (!results.some((result) => !result.skipped)) {
      const why = results.length === 0 ? "no devices registered yet: open Crew on the iPhone" : `no device can show a card: ${results.map((result) => `${shortId(result.deviceId)} ${result.skipped}`).join("; ")}`;
      throw new UserError(why, 409);
    }
    return {
      text: results.map((result) => this.testCardLine(result)).join("\n"),
      results: results.map((result) => ({ ...result, token: result.token ? tail(result.token) : null })),
    };
  }

  pushTest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    return this.tokenOnly(req, res, async (body) => {
      const push = this.deps.push;
      if (!push.enabled) throw new UserError(pushOffText(push.status), 409);
      const problem = push.keyProblem();
      if (problem) throw new UserError(`push is on, but ${problem}`, 409);
      const card = body.card === true;
      const text = str(body.text).trim() || (card ? TEST_CARD_TEXT : TEST_TEXT);
      if (text.length > NOTIFY_MAX) throw new UserError(`text is longer than ${NOTIFY_MAX} characters`);
      if (card) return this.pushTestCard(text);
      const results = await push.sendTest(text);
      if (!results.some((result) => !result.skipped)) {
        const why = results.length === 0 ? "no devices registered yet: open Crew on the iPhone" : `no device can get a push: ${results.map((result) => `${shortId(result.deviceId)} ${result.skipped}`).join("; ")}`;
        throw new UserError(why, 409);
      }
      return {
        text: results.map((result) => this.testLine(result)).join("\n"),
        results: results.map((result) => ({ ...result, token: result.token ? tail(result.token) : null })),
      };
    });
  }

  private pushLogLine(event: EventRow): string {
    const detail = (event.detail && typeof event.detail === "object" ? event.detail : {}) as Record<string, unknown>;
    const head = `${this.deps.agents.stamp(new Date(event.at), true)} · ${event.kind}`;
    const agent = event.agentId ?? "-";
    switch (event.kind) {
      case "push": {
        const status = typeof detail.status === "number" ? detail.status : null;
        const reason = typeof detail.reason === "string" ? detail.reason : null;
        const what = [str(detail.purpose) || "-", str(detail.action)].filter(Boolean).join(" ");
        const where = detail.device ? `${shortId(str(detail.device))} ${str(detail.env)}` : str(detail.env);
        const extra = [detail.channel ? `channel ${str(detail.channel)}` : "", detail.alert === true ? "with alert" : "", detail.tokenCleared ? "token cleared" : "", quietText(detail), nobodyText(detail)].filter(Boolean);
        return [`${head} · ${agent} · ${what} · ${outcome(status, reason)} · ${where}`, ...extra].join(" · ");
      }
      case "push-suppressed": {
        const by = Array.isArray(detail.by) ? (detail.by as Looker[]) : [];
        const why = by.length > 0 ? `Andrei looks: ${by.map((looker) => lookerText(looker)).join("; ")}` : leftText(detail) ? `held back: ${leftText(detail)}` : "a visible presence (no details recorded)";
        return [`${head} · ${agent} · ${str(detail.purpose) || "-"} · ${why}`, by.length > 0 ? "" : nobodyText(detail)].filter(Boolean).join(" · ");
      }
      case "push-skipped": {
        const where = detail.device ? `${shortId(str(detail.device))} ${str(detail.env)}` : "";
        return [`${head} · ${agent} · ${str(detail.purpose) || "-"} · ${str(detail.why) || "skipped"}`, where].filter(Boolean).join(" · ");
      }
      case "push-config": {
        const missing = Array.isArray(detail.missing) ? detail.missing.map(String) : [];
        return `${head} · ${detail.enabled ? "push on" : `push off: missing ${missing.join(", ") || "?"}`}`;
      }
      default:
        return `${head} · ${agent} · ${str(detail.event) || "-"}: ${short(str(detail.detail), 200)}`;
    }
  }

  pushLog(req: IncomingMessage, res: ServerResponse): Promise<void> {
    return this.tokenOnly(req, res, (body) => {
      const limit = body.limit === undefined || body.limit === null ? PUSH_LOG_DEFAULT : Number(body.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > PUSH_LOG_MAX) throw new UserError(`N must be a whole number from 1 to ${PUSH_LOG_MAX}`);
      const events = this.deps.store.eventsOfKinds(PUSH_LOG_KINDS, limit).reverse();
      return {
        text: events.length > 0 ? events.map((event) => this.pushLogLine(event)).join("\n") : "no push events yet",
        events: events.map((event) => ({ at: event.at, kind: event.kind, agentId: event.agentId, detail: event.detail })),
      };
    });
  }

  private diagLine(event: EventRow): string {
    const detail = (event.detail && typeof event.detail === "object" ? event.detail : {}) as Record<string, unknown>;
    const callId = str(detail.callId);
    const head = `${this.deps.agents.stamp(new Date(event.at), true)} · ${event.kind} · ${event.agentId ?? "-"}${callId ? ` · call ${callId}` : ""}`;
    if (event.kind === "call-turn" || event.kind === "call-say") {
      const say = event.kind === "call-say";
      const rest = Object.entries(detail)
        .filter(([key, value]) => key !== "callId" && key !== "outcome" && (!say || key !== "source") && value !== null && value !== undefined && value !== "")
        .map(([key, value]) => `${key}=${say && key === "tts" && Array.isArray(value) ? value.map(ttsPart).join(",") : typeof value === "string" ? value : JSON.stringify(value)}`)
        .join(" ");
      const label = say ? `${str(detail.source) || "-"}/${str(detail.outcome) || "-"}` : str(detail.outcome) || "-";
      return `${head} · ${label}: ${short(rest, DIAG_DETAIL)}`;
    }
    return `${head} · ${str(detail.event) || "-"}: ${short(str(detail.detail), DIAG_DETAIL)}`;
  }

  diag(req: IncomingMessage, res: ServerResponse): Promise<void> {
    return this.tokenOnly(req, res, (body) => {
      const limit = body.limit === undefined || body.limit === null ? DIAG_DEFAULT : Number(body.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > DIAG_MAX) throw new UserError(`N must be a whole number from 1 to ${DIAG_MAX}`);
      const callId = str(body.callId).trim() || null;
      const agentId = str(body.agentId).trim() || null;
      const events = this.deps.store.eventsOfKinds(DIAG_KINDS, limit, { callId, agentId }).reverse();
      const scope = [callId ? `call ${callId}` : "", agentId ? `agent ${agentId}` : ""].filter(Boolean).join(" and ");
      return {
        text: events.length > 0 ? events.map((event) => this.diagLine(event)).join("\n") : `no diagnostic events${scope ? ` for ${scope}` : " yet"}`,
        events: events.map((event) => ({ at: event.at, kind: event.kind, agentId: event.agentId, detail: event.detail })),
      };
    });
  }

  private when(name: string, value: unknown): Date | null {
    if (value === undefined || value === null) return null;
    const parsed = parseWhen(str(value), this.deps.clock(), this.deps.timezone);
    if (!parsed.ok) throw new UserError(`--${name}: ${parsed.error}`);
    return parsed.value;
  }

  private appLogEvent(event: EventRow): AppLogEvent {
    const detail = (event.detail && typeof event.detail === "object" ? event.detail : {}) as Record<string, unknown>;
    const clientAt = Number.isNaN(Date.parse(str(detail.clientAt))) ? event.at : str(detail.clientAt);
    return { at: event.at, clientAt, app: str(detail.app), build: str(detail.build), launch: str(detail.launch), seq: typeof detail.seq === "number" ? detail.seq : 0, event: str(detail.event), detail: str(detail.detail) };
  }

  private appLogLines(event: AppLogEvent): string[] {
    const sent = new Date(event.clientAt);
    const stamp = this.deps.agents.stamp(sent, true);
    const [first = "", ...rest] = event.detail.replace(/\s+$/, "").split(/\r?\n/);
    let arrived = "";
    if (Date.parse(event.at) - sent.getTime() > APP_LOG_LATE_MS) {
      const got = this.deps.agents.stamp(new Date(event.at), true);
      arrived = ` · arrived ${got.slice(0, -9) === stamp.slice(0, -9) ? got.slice(-8) : got}`;
    }
    const head = `${stamp}.${String(sent.getUTCMilliseconds()).padStart(3, "0")} · ${event.app}${event.build ? ` ${event.build}` : ""} · ${event.launch || "-"} · ${event.event}${first ? `: ${first}` : ""}${arrived}`;
    return [head, ...rest.map((line) => `    ${line}`)];
  }

  appLog(req: IncomingMessage, res: ServerResponse): Promise<void> {
    return this.tokenOnly(req, res, (body) => {
      const limit = body.limit === undefined || body.limit === null ? APP_LOG_DEFAULT : Number(body.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > APP_LOG_MAX) throw new UserError(`N must be a whole number from 1 to ${APP_LOG_MAX}`);
      const since = this.when("since", body.since);
      const until = this.when("until", body.until);
      if (since && until && since.getTime() > until.getTime()) throw new UserError("--since is after --until");
      const app = str(body.app).trim() || null;
      if (app !== null && app !== "mac" && app !== "iphone") throw new UserError("app must be mac or iphone");
      const launch = str(body.launch).trim() || null;
      const rows = this.deps.store.eventsOfKinds(["app-diag"], APP_LOG_SCAN, { since: since ? new Date(since.getTime() - APP_LOG_EARLY_MS).toISOString() : null }).reverse();
      const matched = rows
        .map((row) => this.appLogEvent(row))
        .filter((event) => {
          const at = Date.parse(event.clientAt);
          return (!since || at >= since.getTime()) && (!until || at <= until.getTime()) && (!app || event.app === app) && (!launch || event.launch === launch);
        })
        .sort((a, b) => Date.parse(a.clientAt) - Date.parse(b.clientAt) || a.seq - b.seq);
      const events = matched.slice(-limit);
      const hidden = matched.length - events.length;
      const scope = [since ? ` since ${this.deps.agents.stamp(since, true)}` : "", until ? ` until ${this.deps.agents.stamp(until, true)}` : "", app ? ` from ${app}` : "", launch ? ` of launch ${launch}` : ""].join("");
      const lines = [...(hidden > 0 ? [`… ${hidden} earlier event${hidden === 1 ? "" : "s"} not shown (raise N or narrow --since)`] : []), ...events.flatMap((event) => this.appLogLines(event))];
      return {
        text: events.length > 0 ? lines.join("\n") : `no app diagnostics${scope}`,
        events,
      };
    });
  }

  async dev(req: IncomingMessage, res: ServerResponse, command: string): Promise<void> {
    const fake = this.deps.fake;
    if (!fake) return sendJson(res, 404, { ok: false, error: "dev endpoints exist only with CREW_T3=fake" });
    try {
      const deps = this.deps;
      const body = req.method === "POST" ? await readBody(req) : {};
      const agentId = str(body.agentId);
      const threadOf = (): string => {
        if (body.threadId) return str(body.threadId);
        const row = deps.agents.row(agentId);
        if (!row.current_thread_id) throw new UserError(`agent ${agentId} has no thread yet`);
        return row.current_thread_id;
      };
      let result: unknown;
      switch (command) {
        case "state":
          result = {
            agents: deps.agents.list.map((agent) => {
              const row = deps.agents.row(agent.id);
              return { id: agent.id, name: agent.name, threadId: row.current_thread_id, subagents: deps.store.subs(agent.id).map((sub) => this.subJson(sub)) };
            }),
          };
          break;
        case "question": {
          const message = deps.actions.ask(agentId, {
            task: str(body.task) || "Тестовая задача",
            context: str(body.context) || "Саб-агент закончил первую часть работы и ждёт решения.",
            question: str(body.question) || "Продолжаем по плану?",
            options: Array.isArray(body.options) ? body.options.map(String) : ["Да", "Нет, подожди"],
            recommendation: str(body.recommendation) || "Продолжаем по плану",
            ifNoAnswer: str(body.ifNoAnswer) || "Подожду ответа и ничего не буду менять.",
            urgent: body.urgent === true,
          });
          result = { questionId: message.body.questionId, messageId: message.id };
          break;
        }
        case "ring": {
          const call = deps.actions.ring(agentId, str(body.reason) || "Тестовый звонок");
          result = { callId: call.id };
          break;
        }
        case "transfer": {
          const call = await deps.actions.transferCall(str(body.callId), agentId, str(body.note) || null);
          result = { callId: call.id, call };
          break;
        }
        case "agent-message": {
          const message = deps.actions.say(agentId, str(body.text) || "Тестовое сообщение агента.");
          result = { messageId: message.id };
          break;
        }
        case "subagent": {
          const agent = deps.agents.config(agentId);
          const title = str(body.title) || "Тестовый саб-агент";
          const status = str(body.status) || "running";
          const threadId = fake.createThread({ title, projectRoot: agent.projectRoot, branch: body.branch ? str(body.branch) : `crew/${agent.id}/test` });
          await fake.send(threadId, str(body.brief) || "Тестовый бриф.");
          if (body.activity) fake.narrate(threadId, str(body.activity));
          if (status !== "running") fake.reply(threadId, body.text === undefined ? "Готово." : str(body.text), status);
          deps.store.addSub({
            thread_id: threadId,
            agent_id: agent.id,
            title,
            project_root: agent.projectRoot,
            branch: body.branch ? str(body.branch) : `crew/${agent.id}/test`,
            link: fake.link(threadId),
            model: DEFAULT_MODEL,
            state: (["active", "done", "stopped"].includes(str(body.state)) ? str(body.state) : "active") as "active",
            last_run_status: status,
            activity_text: body.activity ? str(body.activity) : null,
            activity_at: body.activity ? deps.clock().toISOString() : null,
          });
          if (str(body.state) === "done" || str(body.state) === "stopped") {
            for (const run of fake.runs(threadId)) deps.store.markProcessed(run.runId, threadId);
          }
          result = { threadId, link: fake.link(threadId) };
          break;
        }
        case "launch": {
          const agent = deps.agents.config(agentId);
          const threadId = fake.createThread({ title: str(body.title) || "vw-1 · Тестовый тикет", projectRoot: agent.projectRoot, launchedBy: str(body.launchedBy) || "fake-orchestrator" });
          await fake.send(threadId, str(body.brief) || "/ticket https://example.invalid/issues/1 lead");
          if (body.activity) fake.narrate(threadId, str(body.activity));
          result = { threadId, link: fake.link(threadId) };
          break;
        }
        case "helper": {
          const status = str(body.status) || "running";
          if (!DEV_HELPER_STATUSES.has(status)) throw new UserError("status must be running, completed, failed or waiting");
          result = fake.addHelper(body.parentThreadId ? str(body.parentThreadId) : threadOf(), {
            title: str(body.title) || "Тестовый помощник",
            origin: body.origin === "app_owned" ? "app_owned" : "provider_native",
            status,
            progress: body.progress ? str(body.progress) : null,
            result: body.result ? str(body.result) : null,
          });
          break;
        }
        case "helper-status": {
          const status = str(body.status);
          if (!DEV_HELPER_STATUSES.has(status)) throw new UserError("status must be running, completed, failed or waiting");
          fake.setHelper(str(body.id), { status, ...(body.progress !== undefined ? { progress: str(body.progress) || null } : {}), ...(body.result !== undefined ? { result: str(body.result) || null } : {}) });
          result = {};
          break;
        }
        case "bg-task":
          result = { taskId: fake.addBackgroundTask(threadOf(), { kind: str(body.kind) || "command", command: body.command ? str(body.command) : null, description: body.description ? str(body.description) : null }) };
          break;
        case "bg-task-end":
          fake.endBackgroundTask(str(body.threadId), str(body.taskId));
          result = {};
          break;
        case "thread": {
          const agent = deps.agents.config(agentId);
          const threadId = fake.createThread({ title: str(body.title) || "Тред вне Crew", projectRoot: agent.projectRoot });
          if (body.running === true) fake.inject(threadId, str(body.text) || "Тестовая задача.", "user");
          result = { threadId, link: fake.link(threadId) };
          break;
        }
        case "thread-message": {
          const from = str(body.fromThreadId);
          if (!from) throw new UserError("fromThreadId is missing");
          result = { runId: fake.inject(threadOf(), str(body.text) || "Сообщение из другого треда.", "agent", from) };
          break;
        }
        case "peer": {
          const from = str(body.from);
          const to = str(body.to);
          if (!deps.agents.has(from) || !deps.agents.has(to) || from === to) throw new UserError("from and to must be two different agents");
          const row = deps.store.addPeerMessage({ conversation: null, from, to, text: str(body.text) || "Тестовое сообщение.", task: null });
          result = { id: `t${row.conversation}`, messageId: row.id };
          break;
        }
        case "tree":
          result = { tree: deps.tree?.() ?? null };
          break;
        case "complete": {
          const threadId = threadOf();
          const runId = fake.reply(threadId, body.text === undefined ? "Готово." : str(body.text), str(body.status) || "completed");
          result = { runId };
          break;
        }
        case "narrate":
          fake.narrate(threadOf(), str(body.text));
          result = {};
          break;
        case "think":
          fake.think(threadOf(), str(body.text));
          result = {};
          break;
        case "work":
          fake.work(threadOf(), { type: str(body.type) || "command_execution", ...(body.toolName ? { toolName: str(body.toolName) } : {}), ...(body.command ? { command: str(body.command) } : {}), ...(body.path ? { path: str(body.path) } : {}) });
          result = {};
          break;
        case "compact":
          result = { runId: fake.compact(threadOf(), str(body.status) || "completed", body.reason ? str(body.reason) : null) };
          break;
        case "archive":
          await fake.archive(threadOf());
          result = {};
          break;
        case "delete-thread":
          fake.remove(threadOf());
          result = {};
          break;
        case "interrupt":
          result = { runId: fake.interrupt(threadOf(), body.reason ? str(body.reason) : null) };
          break;
        case "tokens":
          fake.setTokens(threadOf(), Number(body.used ?? 0), Number(body.max ?? 1_000_000));
          result = {};
          break;
        case "cache":
          fake.setCacheExpiry(threadOf(), body.expiresAt ? str(body.expiresAt) : null);
          result = {};
          break;
        case "request":
          result = { requestId: fake.addRequest(threadOf(), str(body.kind) || "user_input", body.payload ?? { questions: ["Тестовый вопрос T3"] }) };
          break;
        case "secret":
          result = {
            requestId: fake.requestSecret(threadOf(), {
              label: str(body.label) || "Test API key",
              reason: str(body.reason) || "For a test of the secret card.",
              ...(body.url ? { url: str(body.url) } : {}),
              ...(body.placeholder ? { placeholder: str(body.placeholder) } : {}),
              ...(body.delivery === "file" ? { delivery: "file" as const } : {}),
            }),
          };
          break;
        case "prompt": {
          const type = str(body.type);
          if (type !== "approval_request" && type !== "user_input_request" && type !== "link_request") throw new UserError("type must be approval_request, user_input_request or link_request");
          const payload = body.payload && typeof body.payload === "object" ? (body.payload as Record<string, unknown>) : {};
          result = { itemId: fake.addPrompt(threadOf(), type, payload, { requestId: body.requestId ? str(body.requestId) : null }) };
          break;
        }
        case "end-prompt":
          fake.endPrompt(str(body.itemId), body.status === "saved" || body.status === "declined" ? body.status : "cancelled");
          result = {};
          break;
        case "fail":
          if ("start" in body) fake.failNextStart = body.start ? str(body.start) : null;
          if ("send" in body) fake.failNextSend = body.send ? str(body.send) : null;
          if ("db" in body) fake.dbError = body.db ? str(body.db) : null;
          if ("cli" in body) fake.cliError = body.cli ? str(body.cli) : null;
          if ("afterStart" in body) fake.failAfterStart = body.afterStart ? str(body.afterStart) : null;
          if ("afterSend" in body) fake.failAfterSend = body.afterSend ? str(body.afterSend) : null;
          result = {};
          break;
        case "auto-reply-delay":
          fake.autoReplyDelayMs = Math.max(0, Number(body.ms ?? 1000));
          result = { ms: fake.autoReplyDelayMs };
          break;
        case "poll":
          await deps.supervisor.poll();
          result = {};
          break;
        case "watchdog":
          result = { findings: await deps.watchdog.pass() };
          break;
        case "sent":
          result = { messages: fake.userMessages(threadOf()) };
          break;
        default:
          return sendJson(res, 404, { ok: false, error: `unknown dev command ${command}` });
      }
      sendJson(res, 200, { ok: true, ...(result as object) });
    } catch (error) {
      const status = error instanceof UserError ? error.status : 500;
      sendJson(res, status, { ok: false, error: errorText(error) });
    }
  }
}
