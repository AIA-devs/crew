import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { resolve as resolvePath, sep } from "node:path";
import type { Agents } from "./agents.ts";
import { DEFAULT_MODEL, isReadError, MISSING_GRACE_MS, MODEL_SLUGS, MOVE_RETRY_MS, renderSections } from "./agents.ts";
import type { Chat } from "./chat.ts";
import { instanceNames } from "./config.ts";
import { errorText, UserError } from "./errors.ts";
import type { QueueRow, Store, SubRow, SubState } from "./store.ts";
import { clipLinked, CREW_MESSAGES, ownerName, quoteReserved, sentKey, sentParts, steeredLine, turnReport, withFinal } from "./protocol.ts";
import { activityLine, type Park, readPark } from "./supervisor.ts";
import { type LimitAccount, limitHit, type Limits } from "./limits.ts";
import { loginLost, loginResumeText, type Logins, loginSwitchText } from "./logins.ts";
import type { ModelSelection, StartResult as T3StartResult, T3, T3Instance, T3Thread } from "./t3/types.ts";
import { CLAUDE_DRIVER, currentRun, isTerminal, type SteerPlan, steerPlan, threadGone, turnActive } from "./t3/types.ts";
import { TEXT } from "./texts.ts";
import { batch, giveToAgent, textForSub, type Tool, TOOL_COLLECT_MS, TOOL_GIVE_UP_MS, TOOL_RETRY_MS, TOOL_STEER_GAP_MS, toolMessage, type ToolMessage } from "./toolMessages.ts";
import type { UsageMeter } from "./usage.ts";
import type { CloseWorktree, WorktreeOutcome } from "./worktrees.ts";
import { type Fallback, limitSwitchText, type LimitMove, moveLine, type MoveWhy, supportsModel } from "./fallback.ts";
import { type Reminder, Reminders } from "./reminder.ts";
import { BRIEF_HEAD, briefOf, reports, saidTo, sentLines, stoppedTurn, subHandover, unanswered } from "./handover.ts";

const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p",
  р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
  і: "i", ї: "i", є: "e", ў: "u",
};

export function slugify(title: string): string {
  const latin = [...title.toLowerCase()].map((ch) => CYRILLIC[ch] ?? ch).join("");
  const slug = latin
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "task";
}

export function randomSuffix(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  return [...randomBytes(4)].map((byte) => alphabet[byte % alphabet.length]).join("");
}

export function branchName(agentId: string, title: string, suffix: string = randomSuffix()): string {
  return `crew/${agentId}/${slugify(title)}-${suffix}`;
}

export function modelSlug(model: string | undefined | null): string {
  if (!model) return DEFAULT_MODEL;
  const slug = Object.hasOwn(MODEL_SLUGS, model) ? MODEL_SLUGS[model] : Object.values(MODEL_SLUGS).includes(model) ? model : null;
  if (!slug) throw new UserError(`unknown model ${model} (use opus or fable)`);
  return slug;
}

export function gitHead(root: string): Promise<string> {
  const git = (args: string[]) =>
    new Promise<string>((resolve, reject) => {
      execFile("git", ["-C", root, ...args], { timeout: 15_000 }, (error, stdout, stderr) => {
        if (error) reject(new Error(String(stderr || error.message).trim().split("\n")[0]));
        else resolve(String(stdout).trim());
      });
    });
  return git(["rev-parse", "--abbrev-ref", "HEAD"]).then((ref) => (ref === "HEAD" ? git(["rev-parse", "HEAD"]) : ref));
}

export type SubStartInput = { title: string; model?: string | null; noWorktree?: boolean; base?: string | null; brief: string; task?: string | null; background?: boolean; effort?: string | null; instance?: string | null };

export type InstanceView = { id: string; name: string; driver: string | null; home: string | null; own: boolean; known: boolean };

export type SwitchResult = { text: string; threadId: string; from: string; to: string; outcome: "resumed" | "held" | "idle" | "same" };

export { limitSwitchText, type LimitMove } from "./fallback.ts";

export function homeLabel(path: string): string {
  const home = homedir();
  return path === home ? "~" : path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

export function usageText(meter: UsageMeter | null, stamp: (date: Date) => string): string {
  if (!meter) return "usage not checked yet";
  const top = [...meter.limits].sort((a, b) => b.usedPercent - a.usedPercent)[0];
  const reset = top?.resetsAt ? `, resets ${stamp(new Date(top.resetsAt))}` : "";
  const failed = meter.error ? ` (last check failed: ${meter.error})` : "";
  return `${meter.leftPercent}% left${top ? ` (${top.label})` : ""}${reset}${failed}`;
}

export const BG_MODELS: Record<string, string> = { sonnet: "claude-sonnet-5-6", haiku: "claude-haiku-5-5", opus: MODEL_SLUGS.opus, fable: MODEL_SLUGS.fable };
export const BG_STRONG_EFFORT = "high";

export function backgroundModel(choice: string | null | undefined, defaults: { model: string; effort: string }): { model: string; effort: string } {
  const key = (choice ?? "").trim().toLowerCase();
  if (!key) return { model: Object.hasOwn(BG_MODELS, defaults.model) ? BG_MODELS[defaults.model] : defaults.model, effort: defaults.effort };
  const model = Object.hasOwn(BG_MODELS, key) ? BG_MODELS[key] : null;
  if (!model) throw new UserError(`unknown model ${choice} (use sonnet, haiku, opus or fable)`);
  return { model, effort: key === "opus" || key === "fable" ? BG_STRONG_EFFORT : defaults.effort };
}

export function backgroundLine(): string {
  return `This is a background job ${ownerName()} asked for during a live call with your super agent: do it, then end your turn with a short result for the super agent. Do not ask questions unless you are blocked.`;
}

export function backgroundTitle(text: string): string {
  const line = text.trim().split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const flat = line.replace(/\s+/g, " ").replace(/[\s.,;:!?…-]+$/u, "");
  if (flat.length <= 48) return flat;
  const cut = flat.slice(0, 48);
  const space = cut.lastIndexOf(" ");
  return `${(space >= 24 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/u, "")}…`;
}

export const LINK_WINDOW_MS = 24 * 60 * 60 * 1000;

export function taskFromTitle(title: string): string | null {
  const match = /^\s*([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)\s+·\s/i.exec(title);
  return match ? match[1]!.toLowerCase() : null;
}

export function threadRef(ref: string): string {
  const raw = (ref ?? "").trim();
  const match = /^t3-thread:\/\/v\d+\/[^/]+\/([^?#\s]+)$/.exec(raw) ?? /^https?:\/\/[^/]+\/threads\/[^/]+\/([^/?#\s]+)/.exec(raw);
  if (!match) return raw;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return match[1]!;
  }
}

export type SubsDeps = {
  store: Store;
  t3: T3;
  chat: Chat;
  agents: Agents;
  gitHead(root: string): Promise<string>;
  randomSuffix?(): string;
  banner(key: string, level: "info" | "error", text: string | null): void;
  onChange(agentId: string): void;
  clock?(): Date;
  bg?: { model: string; effort: string };
  provider?: string;
  claudeHome?: string;
  meter?(home: string | null): UsageMeter | null;
  limits?: Pick<Limits, "get" | "clear">;
  logins?: Pick<Logins, "holds" | "watching">;
  fallback?: Fallback;
  sendMaxTokens?: number;
  closeWorktree?: CloseWorktree;
  messagesDir?: string;
};

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function ownChainText(chain: string[]): string {
  return `This agent's own chain is ${chain.join(" → ")}: Crew starts each one on the first whose usage limit is not reached. One the limit stops goes on at once on the next, and stays there until that one's limit runs out too; one started with --instance never moves.`;
}

export const START_ADOPT_MS = 10 * 60 * 1000;
export const SUBAGENT_EFFORT = "xhigh";
export const BG_DEFAULTS = { model: BG_MODELS.sonnet!, effort: "high" };

class RouteUnavailable extends UserError {
  constructor() {
    super("This provider or model is unavailable for this project. Choose another Claude instance or model.", 409);
  }
}

type StartProviders = { provider: string | null; bgProvider: string | null };

type Prepared = { title: string; model: string; effort?: string; base: string | null; branch: string | null; message: string; task: string | null; projectRoot: string; background?: boolean; provider?: string; pinned?: boolean; byChoice?: boolean };

export type StartResult = { threadId: string; title: string; branch: string | null; base: string | null; background: boolean; started: Promise<string | null> };
export type SendOutcome = { threadId: string; runId: string | null; delivery: "delivered" | "steered" | "waiting" | "queued" | "held"; heldFor?: string; login?: boolean; movedTo?: string };
type Delivered = { runId: string; delivery: "delivered" | "steered" | "waiting"; movedTo?: string } | { held: string; login?: boolean; hold?: ToolHold };
export type ToolHold = "collecting" | "refused" | "stopped";
const REFUSED: { held: string; hold: ToolHold } = { held: "T3, which did not accept it", hold: "refused" };
export type NotifyOutcome =
  | { to: "sub"; threadId: string; delivery: "delivered" | "steered" | "waiting" | "queued" }
  | { to: "sub"; threadId: string; delivery: "held"; heldFor: string; hold?: ToolHold }
  | { to: "agent"; threadId: string | null; why: string };

function k(tokens: number): string {
  return `${Math.round(tokens / 1000)}k`;
}

export function steeredSubText(message: string, finishes = false): string {
  return `${steeredLine("steeredSub", finishes)}\n${message}`;
}

export class Subagents {
  private readonly deps: SubsDeps;
  private readonly failedStarts = new Map<string, number>();
  private readonly pumps = new Map<string, { again: boolean; done: Promise<void> }>();
  private readonly moveFailedAt = new Map<string, number>();
  private readonly steeredAt = new Map<string, number>();
  private readonly refusedTools = new Map<string, { since: number; at: number }>();
  readonly reminders: Reminders | null;

  constructor(deps: SubsDeps) {
    this.deps = deps;
    this.reminders = deps.messagesDir
      ? new Reminders({
          store: deps.store,
          t3: deps.t3,
          dir: deps.messagesDir,
          now: () => this.now(),
          stamp: (date) => deps.agents.stamp(date),
          sender: (sub) => deps.agents.displayName(sub.agent_id),
          brief: (sub, text) => this.briefText(sub.agent_id, text, this.instance(this.ranOn(sub)).own),
          instance: (sub) => this.ranOn(sub),
        })
      : null;
  }

  private now(): number {
    return (this.deps.clock ? this.deps.clock() : new Date()).getTime();
  }

  briefText(agentId: string, brief: string, ownProfile = false): string {
    return `${renderSections(this.deps.agents.subagentPreamble(agentId), { ownProfile })}\n\n${BRIEF_HEAD}\n\n${brief.trim()}\n`;
  }

  globalProvider(): string {
    return this.deps.provider || "claudeAgent";
  }

  configuredProvider(agentId: string): string {
    return this.deps.agents.config(agentId).subProvider?.join(" → ") ?? this.globalProvider();
  }

  ownChain(agentId: string): string[] | null {
    const own = this.deps.agents.ownInstances(agentId, "sub");
    return own.length > 1 ? own : null;
  }

  chosenProvider(agentId: string): string | null {
    const own = this.deps.agents.ownInstances(agentId, "sub");
    return own.length === 1 ? own[0]! : null;
  }

  private projectInstances(sub: SubRow): T3Instance[] | null {
    return this.deps.agents.projectInstances(sub.agent_id, sub.thread_id, sub.project_root);
  }

  private routeAllowed(agentId: string, id: string, model: string, list: T3Instance[] | null, explicit = false): boolean {
    if (list) return supportsModel(list.find(instance => instance.id === id), model);
    return !explicit && !this.deps.provider && id === "claudeAgent"
      && this.deps.agents.ownInstances(agentId, "sub").length === 0
      && !this.deps.fallback?.enabled("sub", agentId) && !this.deps.t3.instances?.(null, true);
  }

  private requireRoute(agentId: string, id: string, model: string, list: T3Instance[] | null, explicit = false): void {
    if (!this.routeAllowed(agentId, id, model, list, explicit)) throw new RouteUnavailable();
  }

  chainProvider(agentId: string, model: string | null, list = this.deps.agents.projectInstances(agentId, null)): string | null {
    const fallback = this.deps.fallback;
    if (!list || !fallback?.enabled("sub", agentId)) return null;
    if (!this.ownChain(agentId) && fallback.chain("sub", null)[0] !== this.globalProvider()) return null;
    return fallback.pick("sub", model, agentId, list)
      ?? fallback.chain("sub", agentId).find(id => supportsModel(list.find(item => item.id === id), model)) ?? null;
  }

  private defaultProvider(agentId: string, model: string, list: T3Instance[] | null): string | null {
    const id = this.chosenProvider(agentId) ?? this.chainProvider(agentId, model, list) ?? this.ownChain(agentId)?.[0] ?? this.globalProvider();
    return this.routeAllowed(agentId, id, model, list) ? id : null;
  }

  private startProviders(agentId: string, list: T3Instance[] | null): StartProviders {
    return {
      provider: this.defaultProvider(agentId, DEFAULT_MODEL, list),
      bgProvider: this.defaultProvider(agentId, backgroundModel(null, this.deps.bg ?? BG_DEFAULTS).model, list),
    };
  }

  private describeStarts(routes: StartProviders, list: T3Instance[] | null, prefix: "new ones" | "New sub-agents" | "new sub-agents"): string {
    const { provider, bgProvider } = routes;
    const label = (id: string) => prefix === "new ones" ? id : this.instanceLabel(this.instance(id, list));
    if (provider && provider === bgProvider) return `${prefix} and bg jobs start on ${label(provider)}`;
    const route = (id: string | null) => id ? `start on ${label(id)}` : "unavailable";
    return `${prefix} ${route(provider)} · bg jobs ${route(bgProvider)}`;
  }

  startStatus(agentId: string): string {
    const list = this.deps.agents.projectInstances(agentId, null);
    return this.describeStarts(this.startProviders(agentId, list), list, "new ones");
  }

  managed(sub: SubRow): boolean {
    const fallback = this.deps.fallback;
    if (!fallback?.enabled("sub", sub.agent_id) || sub.linked || sub.state !== "active") return false;
    if (sub.pinned && !(sub.by_choice && this.ownChain(sub.agent_id))) return false;
    return fallback.inChain("sub", sub.agent_id, sub.provider || this.globalProvider());
  }

  private threadSelection(threadId: string): ModelSelection | null {
    try {
      return this.deps.t3.thread(threadId)?.selection ?? null;
    } catch {
      return null;
    }
  }

  private selectionTo(sub: SubRow, current: ModelSelection | null, to: string): ModelSelection {
    const effort = sub.bg ? (this.deps.bg ?? BG_DEFAULTS).effort : SUBAGENT_EFFORT;
    return { instanceId: to, model: current?.model || sub.model || DEFAULT_MODEL, options: current?.options ?? [{ id: "effort", value: effort }] };
  }

  instanceOf(sub: SubRow): string {
    return this.threadSelection(sub.thread_id)?.instanceId || sub.provider || this.globalProvider();
  }

  private ranOn(sub: SubRow): string {
    try {
      return this.deps.t3.ranOn?.(sub.thread_id) ?? this.instanceOf(sub);
    } catch {
      return this.instanceOf(sub);
    }
  }

  loginResumeText(sub: SubRow, from: number): string {
    const { t3 } = this.deps;
    const first = t3.runs(sub.thread_id, 0)[0]?.runId ?? null;
    return loginResumeText("sub", unanswered(t3, sub.thread_id, from, (runId) => (runId === first ? "" : null)));
  }

  loginWaits(sub: SubRow): boolean {
    if (sub.linked) return false;
    const pause = this.deps.limits?.get(sub.thread_id) ?? null;
    if (pause?.login && pause.resumedAt === null) return true;
    return this.deps.logins?.watching() === true && this.deps.logins.holds(this.instanceOf(sub));
  }

  private nextOnLimit(sub: SubRow): { from: string; to: string; model: string; current: ModelSelection | null } | null {
    const fallback = this.deps.fallback;
    if (!fallback || !this.managed(sub) || !this.deps.t3.setSelection) return null;
    const current = this.threadSelection(sub.thread_id);
    const from = current?.instanceId || sub.provider || this.globalProvider();
    const model = current?.model || sub.model || DEFAULT_MODEL;
    const list = this.projectInstances(sub);
    if (!list) return null;
    const to = fallback.firstWithRoom(fallback.chain("sub", sub.agent_id), model, from, list);
    return to === null || to === from ? null : { from, to, model, current };
  }

  movesLater(sub: SubRow): string | null {
    const next = this.deps.t3.backgroundTasks(sub.thread_id) > 0 ? this.nextOnLimit(sub) : null;
    return next ? this.instanceLabel(this.instance(next.to)) : null;
  }

  async moveOnLimit(sub: SubRow, waiting = false): Promise<LimitMove | null> {
    const next = this.nextOnLimit(sub);
    if (!next) return null;
    const fallback = this.deps.fallback!;
    const { from, to } = next;
    const threadId = sub.thread_id;
    if (waiting && (fallback.room(from, next.model, this.projectInstances(sub)).ok || this.moveRefused(threadId))) return null;
    const ready = () => !turnActive(this.deps.t3, threadId) && this.deps.t3.backgroundTasks(threadId) === 0;
    let moved: boolean;
    try {
      moved = await this.deps.agents.withThread(threadId, async () => {
        if (!ready()) return false;
        const fresh = this.nextOnLimit(sub);
        if (!fresh || fresh.from !== from || fresh.to !== to || fresh.model !== next.model) return false;
        await this.deps.t3.setSelection!(threadId, this.selectionTo(sub, fresh.current, to));
        return true;
      });
    } catch (error) {
      if (isReadError(error)) throw error;
      this.moveFailedAt.set(threadId, this.now());
      this.deps.store.addEvent("subagent-switch-failed", sub.agent_id, { threadId, from, to, error: errorText(error), auto: "limit" });
      return null;
    }
    if (!moved) return null;
    this.moveFailedAt.delete(threadId);
    this.deps.store.updateSub(threadId, { provider: to });
    this.deps.store.addEvent("subagent-switched", sub.agent_id, { threadId, from, to, auto: "limit" });
    this.deps.onChange(sub.agent_id);
    const text = limitSwitchText(this.instanceLabel(this.instance(from)), this.instanceLabel(this.instance(to)), fallback.account(to).own);
    try {
      await this.deliver(sub.agent_id, this.deps.store.sub(threadId) ?? sub, text);
    } catch {
      return { from, to, outcome: "held" };
    }
    return { from, to, outcome: "resumed" };
  }

  async settleInstance(sub: SubRow): Promise<boolean> {
    const fallback = this.deps.fallback;
    if (!fallback || !this.managed(sub) || this.ownChain(sub.agent_id) || !this.deps.t3.setSelection) return false;
    const threadId = sub.thread_id;
    if (this.moveRefused(threadId)) return false;
    const current = this.threadSelection(threadId);
    const from = current?.instanceId || sub.provider || this.globalProvider();
    const model = current?.model || sub.model || DEFAULT_MODEL;
    const chain = fallback.chain("sub", sub.agent_id);
    const list = this.projectInstances(sub);
    if (!list) return false;
    const to = fallback.pick("sub", model, sub.agent_id, list);
    if (to === null || to === from || chain.indexOf(to) >= chain.indexOf(from)) return false;
    if (fallback.account(to, list).key === fallback.account(from, list).key) return false;
    const ready = () => !this.deps.limits?.get(threadId) && this.deps.store.queuedFor(threadId) === 0 && !this.isRunning(sub) && this.deps.t3.backgroundTasks(threadId) === 0 && !this.switchedByHand(threadId);
    if (!ready()) return false;
    let moved: boolean;
    try {
      moved = await this.deps.agents.withThread(threadId, async () => {
        const fresh = this.threadSelection(threadId);
        if (!ready() || (fresh?.instanceId ?? null) !== (current?.instanceId ?? null)) return false;
        const selection = this.selectionTo(sub, fresh, to);
        const routes = this.projectInstances(sub);
        if (!routes || fallback.pick("sub", selection.model, sub.agent_id, routes) !== to) return false;
        await this.deps.t3.setSelection!(threadId, selection);
        return true;
      });
    } catch (error) {
      this.moveFailedAt.set(threadId, this.now());
      this.deps.store.addEvent("subagent-switch-failed", sub.agent_id, { threadId, from, to, error: errorText(error), auto: "back" });
      return false;
    }
    if (!moved) return false;
    this.moveFailedAt.delete(threadId);
    this.deps.store.updateSub(threadId, { provider: to });
    this.deps.store.addEvent("subagent-switched", sub.agent_id, { threadId, from, to, auto: "back" });
    this.deps.onChange(sub.agent_id);
    return true;
  }

  private moveRefused(threadId: string): boolean {
    const failed = this.moveFailedAt.get(threadId);
    return failed !== undefined && this.now() - failed < MOVE_RETRY_MS;
  }

  private switchedByHand(threadId: string): boolean {
    const last = this.deps.store.lastThreadEvent("subagent-switched", threadId);
    return last !== null && !(last.detail as { auto?: string } | null)?.auto;
  }

  private requireCurrentRoute(sub: SubRow): void {
    const selected = this.deps.t3.thread(sub.thread_id)?.selection;
    this.requireRoute(sub.agent_id, selected?.instanceId || sub.provider || this.globalProvider(),
      selected?.model || sub.model || DEFAULT_MODEL, this.projectInstances(sub), Boolean(sub.pinned));
  }

  withHandover(sub: SubRow, message: string): string {
    this.requireCurrentRoute(sub);
    const text = this.handover(sub);
    return text === null ? message : `${message}\n\n${text}`;
  }

  private handover(sub: SubRow): string | null {
    const { t3, agents } = this.deps;
    const threadId = sub.thread_id;
    const ran = t3.ranOn?.(threadId) ?? null;
    const thread = t3.thread(threadId);
    const now = thread?.selection?.instanceId ?? null;
    if (!ran || !now || ran === now) return null;
    const stamp = (iso: string) => agents.stamp(new Date(iso));
    const messages = t3.userInputs?.(threadId) ?? [];
    const first = messages[0] ?? null;
    const to = this.instance(now, this.projectInstances(sub));
    const after = (t3.sessions?.(threadId) ?? []).findLast((session) => session.instance === now)?.lastRunOrdinal ?? 0;
    const known = new Set(t3.runs(threadId, 0).filter((run) => run.ordinal <= after).map((run) => run.runId));
    const { said, others } = saidTo(messages.slice(1).filter((message) => message.runId === null || !known.has(message.runId)), (id) => this.deps.store.agentForThread(id) === sub.agent_id);
    return subHandover({
      line: this.movedLine(sub, ran, now),
      returned: after > 0,
      sender: agents.displayName(sub.agent_id),
      brief: this.briefText(sub.agent_id, first ? briefOf(first.text) : "(the first message of this thread could not be read)", to.own),
      sent: sentLines(said, stamp),
      elsewhere: others.length,
      reports: reports(t3, threadId, after, stamp),
      stopped: stoppedTurn(t3, threadId, (runId) => ({ given: first?.runId === runId ? "Your brief, above." : null, before: null, repeated: false })),
      worktree: thread?.worktreePath ?? null,
      record: agents.recordPath(threadId, ran),
    });
  }

  private movedLine(sub: SubRow, from: string, to: string): string {
    const fallback = this.deps.fallback;
    const toLabel = this.instanceLabel(this.instance(to));
    if (!fallback) return `This thread now runs on ${toLabel}.`;
    const last = this.deps.store.lastThreadEvent("subagent-switched", sub.thread_id);
    const detail = last?.detail as { auto?: string; to?: string } | null;
    const why: MoveWhy = detail?.to !== to || !detail.auto || detail.auto === "missing" ? "chosen" : detail.auto === "back" ? "back" : "limit";
    const line = moveLine({ why, what: "this thread", from: fallback.account(from), to: fallback.account(to), toLabel, until: fallback.until(from, sub.model), stamp: (iso) => this.deps.agents.stamp(new Date(iso)) });
    return `${line[0]!.toUpperCase()}${line.slice(1)}`;
  }

  private async moveIdle(sub: SubRow): Promise<{ from: string; to: string } | null> {
    const fallback = this.deps.fallback;
    if (!fallback || !this.managed(sub) || !this.deps.t3.setSelection) return null;
    const threadId = sub.thread_id;
    const current = this.threadSelection(threadId);
    const from = current?.instanceId || sub.provider || this.globalProvider();
    const model = current?.model || sub.model || DEFAULT_MODEL;
    const list = this.projectInstances(sub);
    if (!list) return null;
    const room = fallback.room(from, model, list);
    if (room.ok) return null;
    const to = fallback.firstWithRoom(fallback.chain("sub", sub.agent_id), model, room.why === "missing" ? null : from, list);
    if (to === null || to === from) return null;
    try {
      await this.deps.t3.setSelection(threadId, this.selectionTo(sub, current, to));
    } catch (error) {
      this.deps.store.addEvent("subagent-switch-failed", sub.agent_id, { threadId, from, to, error: errorText(error), auto: room.why });
      return null;
    }
    this.deps.store.updateSub(threadId, { provider: to });
    this.deps.store.addEvent("subagent-switched", sub.agent_id, { threadId, from, to, auto: room.why });
    return { from, to };
  }

  instanceList(): T3Instance[] | null {
    try {
      return this.deps.t3.instances?.() ?? null;
    } catch {
      return null;
    }
  }

  instance(id: string, list: T3Instance[] | null = this.instanceList()): InstanceView {
    const found = list?.find((item) => item.id === id) ?? null;
    const home = found?.home ?? null;
    const own = found?.driver === CLAUDE_DRIVER && home !== null && (!this.deps.claudeHome || resolvePath(home) !== resolvePath(this.deps.claudeHome));
    return { id, name: found?.name ?? id, driver: found?.driver ?? null, home, own, known: found !== null };
  }

  instanceLabel(view: InstanceView): string {
    return view.name !== view.id ? `${view.id} (${view.name})` : view.id;
  }

  private claudeIds(list: T3Instance[]): string {
    return list.filter((item) => supportsModel(item, null)).map((item) => item.id).join(", ") || "none";
  }

  requireInstance(name: string, list = this.instanceList()): InstanceView {
    const id = (name ?? "").trim();
    if (!id) throw new UserError("name a T3 provider instance (crew sub instance lists them)");
    if (list === null) throw new UserError("Could not verify the provider for this project. Try again.", 503);
    const view = this.instance(id, list);
    if (!view.known) throw new UserError(`T3 has no provider instance ${id}; its Claude instances: ${this.claudeIds(list)}`, 404);
    if (list.some(item => item.id === id && item.enabled === false)) throw new UserError("This provider is disabled for this project.", 409);
    if (view.driver !== CLAUDE_DRIVER) throw new UserError(`${id} is a ${view.driver} instance, and Crew runs sub-agents and bg jobs on Claude models: pick a Claude instance (${this.claudeIds(list)})`);
    return view;
  }

  limitAccount(sub: SubRow): LimitAccount | null {
    if (!sub.provider) return null;
    const view = this.instance(sub.provider, this.projectInstances(sub));
    return view.own && view.home ? { provider: view.id, name: view.name, home: view.home } : null;
  }

  otherAccounts(sub: SubRow): boolean {
    const list = this.projectInstances(sub);
    if (!list) return false;
    const own = sub.provider ? this.instance(sub.provider, list) : null;
    const account = (view: InstanceView) => (view.own && view.home ? resolvePath(view.home) : "");
    const mine = own ? account(own) : "";
    return list.some((item) => supportsModel(item, sub.model) && account(this.instance(item.id, list)) !== mine);
  }

  instanceReport(agentId: string): StartProviders & { text: string; configured: string; chosen: boolean; instances: { id: string; name: string; profile: string; own: boolean; leftPercent: number | null }[] } {
    const list = this.deps.agents.projectInstances(agentId, null);
    const routes = this.startProviders(agentId, list);
    const starts = this.describeStarts(routes, list, "New sub-agents");
    const configured = this.configuredProvider(agentId);
    const chosen = Boolean(this.deps.store.agent(agentId)?.sub_provider);
    const pinned = this.chosenProvider(agentId) !== null;
    const own = this.ownChain(agentId);
    const stamp = (date: Date) => this.deps.agents.stamp(date);
    const fallback = this.deps.fallback;
    const chain = fallback?.enabled("sub", null) ? fallback.chain("sub", null) : null;
    const auto = own !== null ? ` ${ownChainText(own)}` : chain === null ? "" : pinned ? " Crew never moves them to another subscription by itself." : ` Crew picks the first eligible instance with room for each model in ${chain.join(" → ")}.`;
    const head = chosen
      ? `${starts}, chosen with crew sub instance. The configured default is ${configured}. Use crew sub instance --reset to resolve eligible routes again.${auto}`
      : `${starts} (${own !== null ? "from this agent's configuration" : "the default"}; crew sub instance <name> changes it).${auto}`;
    if (list === null) return { text: `${head}\nT3's provider instances could not be read.`, ...routes, configured, chosen, instances: [] };
    const rows = list
      .filter((item) => supportsModel(item, null))
      .map((item) => {
        const view = this.instance(item.id, list);
        const profile = homeLabel(view.home ?? this.deps.claudeHome ?? "~/.claude");
        const meter = this.deps.meter?.(view.own ? view.home : null) ?? null;
        return { view, profile, meter };
      });
    const reached = (id: string) => {
      if (!fallback) return "";
      const limit = (label: string, model: string | null) => {
        const room = fallback.room(id, model, list);
        if (room.ok || room.why === "missing") return "";
        return ` · ${label} limit reached${room.until ? ` until ${stamp(new Date(room.until))}` : ""}`;
      };
      return limit("Account", null) || Object.entries(BG_MODELS)
        .map(([name, model]) => limit(name[0].toUpperCase() + name.slice(1), model)).join("");
    };
    const lines = rows.map(({ view, profile, meter }) => `  ${this.instanceLabel(view)} · ${view.own ? "own profile" : "profile"} ${profile} · ${usageText(meter, stamp)}${reached(view.id)}`);
    return {
      text: [head, "Claude instances in T3:", ...lines].join("\n"),
      ...routes,
      configured,
      chosen,
      instances: rows.map(({ view, profile, meter }) => ({ id: view.id, name: view.name, profile, own: view.own, leftPercent: meter?.leftPercent ?? null })),
    };
  }

  setDefaultProvider(agentId: string, names: string | string[] | null): StartProviders & { text: string } {
    this.deps.agents.config(agentId);
    const list = this.deps.agents.projectInstances(agentId, null);
    const wanted = names === null ? [] : instanceNames(names);
    const ids = names === null ? [] : (wanted.length ? wanted : [""]).map(name => this.requireInstance(name, list).id);
    this.deps.store.updateAgent(agentId, { sub_provider: ids.join(" ") || null });
    this.deps.store.addEvent("sub-provider", agentId, { provider: ids[0] ?? null, ...(ids.length > 1 ? { chain: ids } : {}) });
    const routes = this.startProviders(agentId, list);
    const starts = this.describeStarts(routes, list, "new sub-agents");
    if (names === null) return { text: `back to the default: ${starts}`, ...routes };
    if (ids.length > 1) {
      return { text: `${starts}. ${ownChainText(ids)} The ones already started on one of these follow the chain too.`, ...routes };
    }
    return { text: `${starts}; the ones already started stay where they are (crew sub switch <id> ${ids[0]} moves one)`, ...routes };
  }

  async switchInstance(agentId: string, id: string, name: string): Promise<SwitchResult> {
    const sub = this.resolve(agentId, id);
    const threadId = sub.thread_id;
    if (sub.linked) throw new UserError(`${threadId} is a linked thread: Crew only follows it and never changes it.`, 409);
    if (sub.state === "queued") throw new UserError(`${threadId} «${sub.title}» is still starting: switch it once it has started (crew sub list).`, 409);
    if (sub.state !== "active") throw new UserError(`${threadId} «${sub.title}» is ${sub.state}: there is nothing to switch.`, 409);
    const list = this.projectInstances(sub);
    const to = this.requireInstance(name, list);
    if (!this.deps.t3.setSelection) throw new UserError("this T3 cannot move a thread to another instance", 503);
    let thread: T3Thread | null;
    try {
      thread = this.deps.t3.thread(threadId);
    } catch (error) {
      throw new UserError(`T3 could not be read: ${errorText(error)}`, 502);
    }
    if (!thread) throw new UserError(`T3 has no thread ${threadId}`, 404);
    const current = thread.selection ?? null;
    this.requireRoute(agentId, to.id, current?.model || sub.model || DEFAULT_MODEL, list, true);
    const from = current?.instanceId || sub.provider || this.globalProvider();
    const fromLabel = this.instanceLabel(this.instance(from));
    const toLabel = this.instanceLabel(to);
    const pause = () => {
      const held = this.deps.limits?.get(threadId) ?? null;
      return held !== null && held.resumedAt === null ? held : null;
    };
    const login = pause()?.login ? loginSwitchText(fromLabel, toLabel) : null;
    if (from === to.id) {
      if (sub.provider !== to.id) this.deps.store.updateSub(threadId, { provider: to.id });
      const held = pause();
      if (held && !login) return this.continueSwitched(agentId, sub, from, to.id, `${threadId} «${sub.title}» already runs on ${toLabel}`, limitSwitchText(this.instanceLabel(this.instance(held.provider || this.globalProvider())), toLabel, to.own));
      return { text: `${threadId} «${sub.title}» already runs on ${toLabel}`, threadId, from, to: to.id, outcome: "same" };
    }
    if (this.isRunning(sub)) throw new UserError(`${threadId} «${sub.title}» is running a turn on ${fromLabel}, and T3 moves a thread to another instance only between turns: switch it when this turn ends.`, 409);
    try {
      await this.deps.agents.withThread(threadId, () => {
        const fresh = this.deps.t3.thread(threadId)?.selection ?? null;
        if (fresh?.instanceId !== current?.instanceId || fresh?.model !== current?.model) throw new UserError("The thread selection changed. Try again.", 409);
        const selection = this.selectionTo(sub, fresh, to.id);
        this.requireRoute(agentId, to.id, selection.model, this.projectInstances(sub), true);
        return this.deps.t3.setSelection!(threadId, selection);
      });
    } catch (error) {
      if (error instanceof UserError) throw error;
      this.deps.store.addEvent("subagent-switch-failed", agentId, { threadId, from, to: to.id, error: errorText(error) });
      throw new UserError(`T3 did not move ${threadId} to ${to.id}: ${errorText(error)}`, 502);
    }
    this.deps.store.updateSub(threadId, { provider: to.id });
    this.deps.store.addEvent("subagent-switched", agentId, { threadId, from, to: to.id });
    this.deps.onChange(agentId);
    if (pause()) return this.continueSwitched(agentId, sub, from, to.id, `${threadId} «${sub.title}» moved from ${fromLabel} to ${toLabel}`, login ?? limitSwitchText(fromLabel, toLabel, to.own));
    return { text: `${threadId} «${sub.title}» moved from ${fromLabel} to ${toLabel}; its next message runs there and carries its rules, its brief, your messages and its last reports again, since the rest of its context stays behind`, threadId, from, to: to.id, outcome: "idle" };
  }

  private async continueSwitched(agentId: string, sub: SubRow, from: string, to: string, head: string, message: string): Promise<SwitchResult> {
    const threadId = sub.thread_id;
    let sent: Delivered | null;
    try {
      sent = await this.deliver(agentId, this.deps.store.sub(threadId) ?? sub, message, true);
    } catch (error) {
      return { text: `${head}, but the message to continue failed: ${errorText(error).replace(/\.+$/, "")}. It stays paused until the reset; run crew sub switch ${threadId} ${to} again to retry.`, threadId, from, to, outcome: "held" };
    }
    this.deps.limits!.clear(threadId, `switched to ${to}`);
    const held = sent !== null && "held" in sent;
    if (held && sent !== null && "login" in sent) return { text: `${head}; its Claude login is lost too, so it continues when ${ownerName()} has logged in again`, threadId, from, to, outcome: "held" };
    return { text: `${head}; ${held ? "Crew tells it to continue as soon as its turn can take a message" : "it continues there now"}`, threadId, from, to, outcome: "resumed" };
  }

  isRunning(sub: SubRow): boolean {
    if (sub.state !== "active") return false;
    if (this.deps.agents.inflightFor(sub.thread_id) > 0) return true;
    try {
      const run = currentRun(this.deps.t3, sub.thread_id);
      return run !== null && !isTerminal(run.status);
    } catch {
      return sub.last_run_status !== null && !isTerminal(sub.last_run_status);
    }
  }

  runningCount(agentId: string): number {
    return this.deps.store.activeSubs(agentId).filter((sub) => this.isRunning(sub)).length;
  }

  statusOf(sub: SubRow): string {
    if (sub.state === "queued") return this.startWaits(sub.provider) ? `starts when ${ownerName()} has logged in to Claude again: the login is lost` : "starting";
    if (this.isRunning(sub)) {
      const held = this.deps.store.queuedFor(sub.thread_id);
      return held > 0 ? `running, ${held === 1 ? "1 message" : `${held} messages`} held until its turn can take ${held === 1 ? "it" : "them"}` : "running";
    }
    if (sub.linked) return "idle";
    if (this.loginWaits(sub)) return `paused: the Claude login is lost, it continues when ${ownerName()} has logged in again`;
    if (this.deps.store.queuedFor(sub.thread_id) > 0) return "queued";
    const park = this.parkOf(sub);
    if (park) return `idle, parked${park.reason ? `: ${park.reason}` : ""}`;
    return this.worksBehind(sub) ? "idle, waits for its own background work" : "idle, waits for a message";
  }

  private worksBehind(sub: SubRow): boolean {
    try {
      return this.deps.t3.backgroundTasks(sub.thread_id) > 0;
    } catch {
      return false;
    }
  }

  parkOf(sub: SubRow): Park | null {
    const park = readPark(sub);
    if (!park) return null;
    try {
      return park.run === (this.deps.t3.latestRun(sub.thread_id)?.runId ?? null) ? park : null;
    } catch {
      return park;
    }
  }

  park(agentId: string, id: string, reason: string | null): SubRow {
    const sub = this.resolve(agentId, id);
    const threadId = sub.thread_id;
    if (sub.linked) throw new UserError(`${threadId} is a linked thread: the watchdog never reports it idle, so there is nothing to park.`, 409);
    if (sub.state === "queued") throw new UserError(`${threadId} «${sub.title}» is still starting: park it once it has started (crew sub list).`, 409);
    if (sub.state !== "active") throw new UserError(`${threadId} «${sub.title}» is ${sub.state}: the watchdog no longer watches it.`, 409);
    let run: string | null;
    try {
      run = this.deps.t3.latestRun(threadId)?.runId ?? null;
    } catch (error) {
      throw new UserError(`T3 could not be read: ${errorText(error)}`, 502);
    }
    const text = (reason ?? "").replace(/\s+/g, " ").trim();
    const park: Park = { at: new Date(this.now()).toISOString(), run, reason: text ? cut(text, 200) : null };
    this.deps.store.updateSub(threadId, { parked_json: JSON.stringify(park) });
    this.deps.store.addEvent("subagent-parked", agentId, { threadId, runId: run, reason: park.reason });
    this.deps.onChange(agentId);
    return this.deps.store.sub(threadId)!;
  }

  private idleSince(sub: SubRow): string | null {
    try {
      const run = this.deps.t3.latestRun(sub.thread_id);
      return run && isTerminal(run.status) ? (run.completedAt ?? run.requestedAt) : null;
    } catch {
      return null;
    }
  }

  subLine(sub: SubRow): string {
    const status = this.statusOf(sub);
    const since = status.startsWith("idle") ? this.idleSince(sub) : null;
    return `${sub.thread_id} · ${sub.title} · ${sub.state}${sub.linked ? " · linked" : ""} · ${status}${since ? ` · last turn ended ${this.deps.agents.stamp(new Date(since))}` : ""} · task ${sub.task ?? "-"}${sub.provider ? ` · on ${sub.provider}` : ""} · ${sub.link || "(not started yet)"}`;
  }

  bootstrapLines(agentId: string): string[] {
    return this.deps.store
      .subs(agentId)
      .filter((sub) => sub.state === "active" || sub.state === "queued")
      .map((sub) => this.subLine(sub));
  }

  private async prepare(agentId: string, input: SubStartInput): Promise<Prepared> {
    const agent = this.deps.agents.config(agentId);
    const title = (input.title ?? "").trim();
    if (!title) throw new UserError("--title is required");
    const brief = (input.brief ?? "").trim();
    if (!brief) throw new UserError("the brief is empty (pass it on stdin)");
    const model = input.background ? (input.model ?? DEFAULT_MODEL) : modelSlug(input.model);
    let base: string | null = null;
    let branch: string | null = null;
    if (agent.worktrees && !input.noWorktree) {
      base = input.base?.trim() || null;
      if (!base) {
        try {
          base = await this.deps.gitHead(agent.projectRoot);
        } catch (error) {
          throw new UserError(`cannot read the current branch of ${agent.projectRoot}: ${errorText(error)}; pass --base <ref> or --no-worktree`);
        }
      }
      branch = branchName(agentId, title, (this.deps.randomSuffix ?? randomSuffix)());
    }
    const task = input.task?.trim() || null;
    const list = this.deps.agents.projectInstances(agentId, null);
    const named = input.instance?.trim() ? this.requireInstance(input.instance, list).id : null;
    const byChoice = named === null && this.chosenProvider(agentId) !== null;
    const provider = named ?? this.defaultProvider(agentId, model, list);
    if (!provider) throw new RouteUnavailable();
    if (named) this.requireRoute(agentId, provider, model, list, true);
    const ownProfile = this.instance(provider, list).own;
    return { title, model, effort: input.effort?.trim() || SUBAGENT_EFFORT, base, branch, message: this.briefText(agentId, brief, ownProfile), task, projectRoot: agent.projectRoot, background: input.background === true, provider, pinned: named !== null || byChoice, byChoice };
  }

  async start(agentId: string, input: SubStartInput): Promise<StartResult> {
    const prepared = await this.prepare(agentId, input);
    const placeholder = `pending-${(this.deps.randomSuffix ?? randomSuffix)()}${randomSuffix()}`;
    this.deps.store.tx(() => {
      this.deps.store.addSub({
        thread_id: placeholder,
        agent_id: agentId,
        title: prepared.title,
        project_root: prepared.projectRoot,
        branch: prepared.branch,
        link: "",
        model: prepared.model,
        state: "queued",
        task: prepared.task,
        bg: prepared.background ? 1 : 0,
        base: prepared.base,
        provider: prepared.provider ?? null,
        pinned: prepared.pinned ? 1 : 0,
        by_choice: prepared.byChoice ? 1 : 0,
      });
      this.deps.store.enqueueSub(agentId, placeholder, "start", prepared as unknown as Record<string, unknown>);
    });
    this.deps.onChange(agentId);
    const started = this.pump(agentId)
      .catch(() => {})
      .then(() => this.idle(agentId))
      .then(() => this.deps.store.subByAlias(placeholder)?.thread_id ?? null)
      .catch(() => null);
    return { threadId: placeholder, title: prepared.title, branch: prepared.branch, base: prepared.base, background: prepared.background === true, started };
  }

  background(agentId: string, text: string, model: string | null = null, instance: string | null = null): Promise<StartResult> {
    const job = (text ?? "").trim();
    if (!job) return Promise.reject(new UserError('say what to do: crew bg "<what to do>"'));
    let picked: { model: string; effort: string };
    try {
      picked = backgroundModel(model, this.deps.bg ?? BG_DEFAULTS);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.start(agentId, { title: backgroundTitle(job) || "Background job", brief: `${job}\n\n${backgroundLine()}`, noWorktree: true, model: picked.model, effort: picked.effort, background: true, instance });
  }

  async finishBackground(threadId: string): Promise<void> {
    const sub = this.deps.store.sub(threadId);
    if (!sub || !sub.bg || sub.state !== "active") return;
    this.mark(sub.agent_id, threadId, "done");
    if (!this.deps.t3.archive) return;
    try {
      await this.deps.t3.archive(threadId);
      this.deps.store.addEvent("subagent-archived", sub.agent_id, { threadId });
    } catch (error) {
      this.deps.store.addEvent("archive-failed", sub.agent_id, { threadId, error: errorText(error) });
    }
  }

  private async failStart(agentId: string, placeholder: string, p: Prepared, error: unknown): Promise<void> {
    const store = this.deps.store;
    const sub = store.sub(placeholder);
    if (!sub) return;
    if (sub.state === "queued") store.updateSub(placeholder, { state: "stopped", last_run_status: "failed" });
    this.returnTools(agentId, sub, "it did not start");
    const dropped = store.queuedFor(placeholder);
    store.dropSubQueue(placeholder);
    const reason = errorText(error);
    const text = [
      `[Sub-agent ${placeholder} «${p.title}» · start failed]`,
      `It did not start: ${reason}`,
      `Crew marked it stopped${dropped > 0 ? ` and dropped ${dropped} message(s) queued for it` : ""}. Start it again when T3 works again.`,
    ].join("\n");
    this.deps.onChange(agentId);
    await this.deps.agents.sendToAgent(agentId, text, "subagent-event", { payload: { subThreadId: placeholder, startFailed: true }, summary: `sub-agent ${placeholder} «${p.title}» did not start: ${cut(reason, 200)}` });
  }

  private async startNow(agentId: string, p: Prepared, placeholder: string): Promise<{ threadId: string; link: string }> {
    const key = `${agentId}\n${p.title}`;
    const failedAt = this.failedStarts.get(key);
    let started: T3StartResult | null = null;
    let branch = p.branch;
    if (failedAt && this.now() - failedAt < START_ADOPT_MS) {
      let found: ReturnType<T3["findThread"]> = null;
      try {
        found = this.deps.t3.findThread({ projectRoot: p.projectRoot, title: p.title, since: new Date(failedAt - 60_000).toISOString() });
      } catch {}
      if (found && !found.archivedAt && !this.deps.store.sub(found.threadId) && !this.deps.store.agentForThread(found.threadId)) {
        started = { threadId: found.threadId, runId: this.deps.t3.runs(found.threadId, 0)[0]?.runId ?? "", link: found.link };
        branch = found.branch ?? branch;
        this.deps.store.addEvent("subagent-adopted", agentId, { threadId: found.threadId, title: p.title });
      }
    }
    const provider = p.provider || this.deps.provider || "";
    if (!started) {
      this.requireRoute(agentId, provider || this.globalProvider(), p.model, this.deps.agents.projectInstances(agentId, null, p.projectRoot), p.pinned);
      try {
        started = await this.deps.t3.startThread({
          projectRoot: p.projectRoot,
          message: p.message,
          title: p.title,
          model: p.model,
          ...(provider ? { provider } : {}),
          effort: p.effort || SUBAGENT_EFFORT,
          ...(p.base && p.branch ? { worktreeBase: p.base, branch: p.branch } : {}),
        });
        if (started.selectionError) this.deps.store.addEvent("subagent-effort-failed", agentId, { threadId: started.threadId, error: started.selectionError });
      } catch (error) {
        const message = errorText(error);
        if (!this.failedStarts.has(key)) this.failedStarts.set(key, this.now());
        this.deps.store.addEvent("subagent-start-failed", agentId, { title: p.title, error: message });
        this.deps.banner("t3cli", "error", TEXT.t3NotStarting);
        throw new UserError(`T3 could not start the sub-agent: ${message}`, 502);
      }
    }
    this.failedStarts.delete(key);
    this.deps.banner("t3cli", "info", null);
    const fresh = started;
    const waiting = this.deps.store.sub(placeholder)?.state === "queued";
    this.deps.store.renameSub(placeholder, fresh.threadId);
    this.deps.store.updateSub(fresh.threadId, { ...(waiting ? { state: "active" as const } : {}), link: fresh.link, branch, last_run_id: fresh.runId || null, last_run_status: "running" });
    this.deps.store.addEvent("subagent-start", agentId, { threadId: fresh.threadId, title: p.title, branch, base: p.base, model: p.model, effort: p.effort || SUBAGENT_EFFORT, provider: provider || "claudeAgent", task: p.task, from: placeholder });
    this.deps.chat.notice(agentId, TEXT.subStarted(p.title));
    this.deps.onChange(agentId);
    return { threadId: fresh.threadId, link: fresh.link };
  }

  resolve(agentId: string, id: string): SubRow {
    const key = (id ?? "").trim();
    if (!key) throw new UserError("sub-agent id is required");
    const subs = this.deps.store.subs(agentId);
    const exact = subs.find((sub) => sub.thread_id === key || sub.alias === key);
    if (exact) return exact;
    const matches = key.length >= 4 ? subs.filter((sub) => sub.thread_id.startsWith(key)) : [];
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) throw new UserError(`sub-agent id ${key} is ambiguous`);
    throw new UserError(`no sub-agent ${key} (see crew sub list)`, 404);
  }

  async send(agentId: string, id: string, text: string, force = false): Promise<SendOutcome> {
    const sub = this.resolve(agentId, id);
    if (sub.linked) throw new UserError(`${sub.thread_id} is a linked thread: Crew only follows it and never writes to it. Reach it through whoever started it.`, 409);
    const message = (text ?? "").trim();
    if (!message) throw new UserError("the message is empty");
    if (sub.worktree_removed_at) throw new UserError(`${sub.thread_id} «${sub.title}» is closed and its worktree was removed, so it cannot work again. Start a fresh sub-agent with crew sub start. Nothing was sent.`, 409);
    if (!force && sub.state !== "queued") this.refuseHuge(agentId, sub);
    if (sub.state === "queued") {
      this.deps.store.enqueueSub(agentId, sub.thread_id, "send", { text: message });
      this.deps.store.addEvent("subagent-send-queued", agentId, { threadId: sub.thread_id });
      this.deps.onChange(agentId);
      return { threadId: sub.thread_id, runId: null, delivery: "queued" };
    }
    const sent = (await this.deliver(agentId, sub, message))!;
    if (!("held" in sent)) return { threadId: sub.thread_id, ...sent };
    this.deps.store.addEvent("subagent-send-held", agentId, { threadId: sub.thread_id, reason: sent.held, held: this.deps.store.queuedFor(sub.thread_id) });
    this.deps.onChange(agentId);
    return { threadId: sub.thread_id, runId: null, delivery: "held", heldFor: sent.held, ...(sent.login ? { login: true } : {}) };
  }

  async notify(agentId: string, id: string, tool: Tool, text: string): Promise<NotifyOutcome> {
    const { store } = this.deps;
    const message: ToolMessage = { tool, text: textForSub(tool, text) };
    const found = this.addressee(agentId, id);
    const passed = (sub: SubRow | string, why: string): NotifyOutcome => {
      const outcome: NotifyOutcome = { to: "agent", threadId: typeof sub === "string" ? null : sub.thread_id, why };
      this.passToAgent(agentId, sub, [{ message }], why);
      store.addEvent("subagent-notified", agentId, { ...tool, ...outcome });
      return outcome;
    };
    if ("why" in found) return passed(found.sub, found.why);
    const { sub } = found;
    const threadId = sub.thread_id;
    const why = this.unreachable(sub);
    if (why !== null) return passed(sub, why);
    const row = store.enqueueSub(agentId, threadId, "send", { text: message.text, tool });
    let sent: Delivered | { passed: string } | null = null;
    try {
      if (sub.state !== "queued") sent = await this.deliverQueued(agentId, threadId);
    } catch {
      sent = REFUSED;
    }
    const waits = store.subQueue(agentId).some((queued) => queued.id === row);
    let outcome: NotifyOutcome;
    if (sent && "passed" in sent) outcome = { to: "agent", threadId, why: sent.passed };
    else if (sub.state === "queued") outcome = { to: "sub", threadId, delivery: "queued" };
    else if (sent && "held" in sent) outcome = { to: "sub", threadId, delivery: "held", heldFor: sent.held, ...(sent.hold ? { hold: sent.hold } : {}) };
    else if (waits) outcome = { to: "sub", threadId, delivery: "held", heldFor: "its running turn", hold: "collecting" };
    else outcome = { to: "sub", threadId, delivery: sent?.delivery ?? "delivered" };
    store.addEvent("subagent-notified", agentId, { ...tool, ...outcome });
    this.deps.onChange(agentId);
    return outcome;
  }

  private addressee(agentId: string, id: string): { sub: SubRow } | { sub: string; why: string } {
    const { store, agents } = this.deps;
    const key = id.trim();
    if (!key) return { sub: key, why: "no sub-agent id was given" };
    try {
      return { sub: this.resolve(agentId, key) };
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      const other = store.sub(key) ?? store.subByAlias(key);
      if (other) return { sub: key, why: `it belongs to ${agents.displayName(other.agent_id)}, not to you` };
      return { sub: key, why: error.status === 404 ? "you have no sub-agent with this id" : "the id fits more than one of your sub-agents" };
    }
  }

  private unreachable(sub: SubRow): string | null {
    const { t3, limits, agents } = this.deps;
    const threadId = sub.thread_id;
    const lost = "it is paused, as its Claude login is lost";
    if (sub.linked) return "Crew only follows it and never writes to it";
    if (sub.state === "queued") return this.startWaits(sub.provider) ? "it has not started, as its Claude login is lost" : null;
    if (sub.state !== "active") return `it is marked ${sub.state}`;
    try {
      const gone = threadGone(t3.thread(threadId));
      if (gone && (gone !== "thread missing" || this.now() - Date.parse(sub.created_at) >= MISSING_GRACE_MS)) return `its T3 thread is ${gone.slice("thread ".length)}`;
    } catch {
      return null;
    }
    if (!this.isRunning(sub)) {
      if (this.loginWaits(sub)) return lost;
      const pause = limits?.get(threadId) ?? null;
      if (pause && pause.resumedAt === null && !pause.moved) return pause.login ? lost : `it is paused by the usage limit until ${agents.stamp(new Date(pause.resetAt ?? pause.resumeAt))}`;
    }
    const over = this.overContext(sub);
    return over ? `its context holds ${k(over.used)} tokens, over the ${k(over.max)} up to which it takes new messages` : null;
  }

  private passToAgent(agentId: string, sub: SubRow | string, items: { id?: number; message: ToolMessage }[], why: string): void {
    const { store, agents } = this.deps;
    store.tx(() => {
      for (const item of items) giveToAgent(agents, agentId, sub, item.message, why);
      store.dequeueSub(items.flatMap((item) => (item.id === undefined ? [] : [item.id])));
      store.addEvent("subagent-notify-passed", agentId, { sub: typeof sub === "string" ? sub : sub.thread_id, count: items.length, why });
    });
    void agents.kick(agentId).catch(() => {});
  }

  private sendRows(agentId: string, threadId: string): QueueRow[] {
    return this.deps.store.subQueue(agentId).filter((row) => row.kind === "send" && row.thread_id === threadId);
  }

  private returnTools(agentId: string, sub: SubRow | string, why: string): void {
    const items = this.sendRows(agentId, typeof sub === "string" ? sub : sub.thread_id).flatMap((row) => {
      const message = toolMessage(row);
      return message ? [{ id: row.id, message }] : [];
    });
    if (items.length > 0) this.passToAgent(agentId, sub, items, why);
  }

  private toolsWait(sub: SubRow): { held: string; hold: ToolHold } | null {
    const { store, t3 } = this.deps;
    const refused = this.refusedTools.get(sub.thread_id);
    if (refused && this.now() - refused.at < TOOL_RETRY_MS) return REFUSED;
    try {
      const latest = t3.latestRun(sub.thread_id);
      if (latest && isTerminal(latest.status) && !store.isProcessed(latest.runId) && (limitHit(t3, latest) !== null || loginLost(t3, latest))) return { held: "its last turn, which was just stopped", hold: "stopped" };
    } catch {}
    return null;
  }

  private toolsCollect(threadId: string, rows: QueueRow[]): boolean {
    const now = this.now();
    const steered = this.steeredAt.get(threadId);
    return now - Math.min(...rows.map((row) => Date.parse(row.created_at))) < TOOL_COLLECT_MS || (steered !== undefined && now - steered < TOOL_STEER_GAP_MS);
  }

  private toolsRefused(sub: SubRow, error: unknown): void {
    const now = this.now();
    const since = this.refusedTools.get(sub.thread_id)?.since ?? now;
    this.refusedTools.set(sub.thread_id, { since, at: now });
    if (now - since < TOOL_GIVE_UP_MS) return;
    this.refusedTools.delete(sub.thread_id);
    this.returnTools(sub.agent_id, sub, `T3 has not accepted it for ${Math.round((now - since) / 60_000)} minutes (${errorText(error)})`);
  }

  private overContext(sub: SubRow): { used: number; max: number } | null {
    const max = this.deps.sendMaxTokens ?? 0;
    if (max <= 0) return null;
    try {
      const used = this.deps.t3.contextTokens(sub.thread_id)?.used ?? 0;
      return used > max ? { used, max } : null;
    } catch {
      return null;
    }
  }

  private refuseHuge(agentId: string, sub: SubRow): void {
    const over = this.overContext(sub);
    if (!over) return;
    const { used, max } = over;
    this.deps.store.addEvent("subagent-send-refused", agentId, { threadId: sub.thread_id, tokens: used, max });
    throw new UserError(
      [
        `Not sent: ${sub.thread_id} «${sub.title}» holds ${k(used)} tokens of context (over ${k(max)}). Every request there re-reads all of it, so new work in it is slow and costly.`,
        `For a new task start a fresh sub-agent: crew sub start --title "<title>" --task ${sub.task ?? "<slug>"} with a brief that carries what it needs (the task file and crew sub show ${sub.thread_id} have the history).`,
        `If this message continues its current work (an answer it waits for, a correction), send it again with --force: crew sub send --force ${sub.thread_id} …`,
      ].join("\n"),
      409,
    );
  }

  async closeWorktree(sub: SubRow, unmerged = false): Promise<string | null> {
    const closer = this.deps.closeWorktree;
    if (!closer || sub.linked || sub.worktree_removed_at || (sub.state !== "done" && sub.state !== "stopped")) return null;
    let path: string | null = null;
    let running = false;
    try {
      path = this.deps.t3.thread(sub.thread_id)?.worktreePath ?? null;
      const latest = path ? this.deps.t3.latestRun(sub.thread_id) : null;
      running = latest !== null && !isTerminal(latest.status);
    } catch (error) {
      return `worktree kept: T3 could not be read (${errorText(error)}); run crew sub ${sub.state === "done" ? "done" : "stop"} ${sub.thread_id} again later to remove it`;
    }
    if (!path) return null;
    const agentId = sub.agent_id;
    const command = `crew sub ${sub.state === "done" ? "done" : "stop"} ${sub.thread_id}`;
    const again = `${command}${unmerged ? " --unmerged" : ""}`;
    if (running) {
      this.deps.store.addEvent("worktree-kept", agentId, { threadId: sub.thread_id, path, reason: "still running" });
      return `worktree kept: ${path}: its thread is still running in T3. Run ${again} again once it has stopped.`;
    }
    const bases: string[] = [];
    if (sub.base) bases.push(sub.base);
    try {
      bases.push(await this.deps.gitHead(sub.project_root));
    } catch {}
    const outcome = await closer({ projectRoot: sub.project_root, path, bases, ...(unmerged ? { unmerged } : {}) }).catch((error: unknown): WorktreeOutcome => ({ removed: false, reason: errorText(error) }));
    if (outcome.removed) {
      this.deps.store.updateSub(sub.thread_id, { worktree_removed_at: new Date(this.now()).toISOString() });
      this.deps.store.addEvent("worktree-removed", agentId, { threadId: sub.thread_id, path, branch: sub.branch, ...(unmerged ? { unmerged } : {}) });
      return `worktree removed: ${path}${sub.branch ? ` (branch ${sub.branch} kept)` : ""}`;
    }
    this.deps.store.addEvent("worktree-kept", agentId, { threadId: sub.thread_id, path, reason: outcome.reason });
    if (outcome.onlyUnmerged) return `worktree kept, nothing deleted: ${path}: ${outcome.reason}. Merge that work and run ${command} again, or, once ${ownerName()} has agreed to leave it unmerged, run ${command} --unmerged: the worktree goes, the branch stays.`;
    return `worktree kept, nothing deleted: ${path}: ${outcome.reason}. Merge or drop that work first if it is not needed, then run ${again} again to remove it.`;
  }

  private async deliver(agentId: string, sub: SubRow, message: string | null, switched = false): Promise<Delivered | null> {
    const threadId = sub.thread_id;
    let result: { runId: string; delivery: string } | null;
    let plan: SteerPlan = { steer: false, running: false };
    let merged = 0;
    let movedTo: string | null = null;
    let login = false;
    let collecting = false;
    try {
      result = await this.deps.agents.withThread(threadId, async () => {
        const queued = this.sendRows(agentId, threadId);
        const words = queued.filter((row) => !toolMessage(row));
        const own = [...words.map((row) => String(row.payload.text ?? "")), ...(message === null ? [] : [message])];
        const tools = batch(queued.filter((row) => toolMessage(row)), own.join("\n\n").length);
        const rows = [...words, ...tools];
        if (own.length === 0 && tools.length === 0) return null;
        plan = steerPlan(this.deps.t3, threadId);
        if (plan.unread && message === null) plan = { ...plan, blocked: "T3, which could not be read" };
        if (plan.blocked && sub.state !== "active") plan = { steer: false, running: true };
        if (plan.blocked) {
          if (message !== null) this.deps.store.enqueueSub(agentId, threadId, "send", { text: message });
          return null;
        }
        if (!plan.running && (switched ? this.deps.logins?.holds(this.instanceOf(sub)) : this.loginWaits(sub))) {
          login = true;
          if (message !== null) this.deps.store.enqueueSub(agentId, threadId, "send", { text: message });
          return null;
        }
        if (plan.running && own.length === 0 && this.toolsCollect(threadId, tools)) {
          collecting = true;
          return null;
        }
        const moved = plan.running ? null : await this.moveIdle(sub);
        if (moved) movedTo = moved.to;
        if (plan.running) this.requireCurrentRoute(sub);
        const fromTools = tools.length > 0 ? [[CREW_MESSAGES.fromTools(this.deps.agents.displayName(agentId)), tools.map((row) => String(row.payload.text ?? "")).join("\n\n")].join("\n")] : [];
        const body = [...own, ...fromTools].join("\n\n");
        const handed = plan.running ? body : this.withHandover(sub, body);
        const reminder: Reminder | null = handed === body ? (this.reminders?.forMessage(sub, body.length) ?? null) : null;
        const whole = reminder ? `${body}\n\n${reminder.text}` : handed;
        const finishes = this.deps.t3.finishesAnswers();
        const steered = own.length > 0 ? steeredSubText(whole, finishes) : `${steeredLine("steeredTools", finishes)}\n${whole}`;
        const sent = await this.deps.t3.send(threadId, plan.steer && plan.running ? steered : whole, plan.steer ? { steer: true } : {});
        if (sent.delivery === "steered") {
          this.steeredAt.set(threadId, this.now());
          if (sent.messageId) this.deps.store.addSteer({ messageId: sent.messageId, threadId, runId: sent.runId, body: { text: whole } });
        }
        this.deps.store.dequeueSub(rows.map((row) => row.id));
        if (reminder) this.reminders!.given(sub, "message", reminder);
        merged = rows.length;
        return sent;
      });
    } catch (error) {
      if (message === null && error instanceof RouteUnavailable) throw error;
      const reason = errorText(error);
      this.deps.store.addEvent("send-failed", agentId, { source: "subagent", threadId, error: reason });
      if (error instanceof UserError) throw error;
      this.deps.banner("t3cli", "error", TEXT.t3NotAccepting);
      throw new UserError(`T3 did not accept the message: ${reason}`, 502);
    }
    if (login) return { held: "a lost Claude login", login: true };
    if (collecting) return { held: "its running turn", hold: "collecting" };
    if (result === null) return plan.blocked ? { held: plan.blocked } : null;
    this.deps.banner("t3cli", "info", null);
    if (sub.state !== "active") {
      this.deps.store.updateSub(threadId, { state: "active" });
      this.deps.store.addEvent("subagent-reactivated", agentId, { threadId });
    }
    this.deps.store.updateSub(threadId, { last_run_id: result.runId, last_run_status: "running" });
    const delivery = result.delivery === "steered" ? "steered" : result.delivery === "queued" ? "waiting" : "delivered";
    if (delivery === "steered") this.deps.store.addEvent("subagent-steered", agentId, { threadId, into: result.runId });
    if (delivery === "waiting") this.deps.store.addEvent("subagent-send-waiting", agentId, { threadId, runId: result.runId, steerable: plan.steer });
    if (merged > 0) this.deps.store.addEvent("subagent-queue-delivered", agentId, { threadId, merged: merged + (message === null ? 0 : 1), delivery });
    this.deps.onChange(agentId);
    return { runId: result.runId, delivery, ...(movedTo ? { movedTo } : {}) };
  }

  private async deliverQueued(agentId: string, threadId: string): Promise<Delivered | { passed: string } | null> {
    const { store } = this.deps;
    const sub = store.sub(threadId);
    const rows = this.sendRows(agentId, threadId);
    const own = rows.some((row) => !toolMessage(row));
    const tools = rows.some((row) => toolMessage(row));
    const why = !tools ? null : sub ? this.unreachable(sub) : "Crew no longer knows it";
    if (why) this.returnTools(agentId, sub ?? threadId, why);
    if (!sub || sub.state === "done" || sub.state === "stopped") {
      store.dequeueSub(rows.map((row) => row.id));
      return why ? { passed: why } : null;
    }
    if (!own) {
      if (why) return { passed: why };
      if (!tools) return null;
      const wait = this.toolsWait(sub);
      if (wait) return wait;
    }
    try {
      const sent = await this.deliver(agentId, sub, null);
      this.refusedTools.delete(threadId);
      return sent;
    } catch (error) {
      if (tools && !why) this.toolsRefused(sub, error);
      if (own && error instanceof RouteUnavailable) return { held: "an unavailable provider or model" };
      if (own) throw error;
      return REFUSED;
    }
  }

  pump(agentId: string): Promise<void> {
    const busy = this.pumps.get(agentId);
    if (busy) {
      busy.again = true;
      return Promise.resolve();
    }
    const state = { again: false, done: Promise.resolve() };
    this.pumps.set(agentId, state);
    state.done = (async () => {
      try {
        do {
          state.again = false;
          await this.pumpOnce(agentId);
        } while (state.again);
      } finally {
        this.pumps.delete(agentId);
      }
    })();
    return state.done;
  }

  idle(agentId: string): Promise<void> {
    return this.pumps.get(agentId)?.done.catch(() => {}) ?? Promise.resolve();
  }

  private startWaits(provider: string | null | undefined): boolean {
    return this.deps.logins?.watching() === true && this.deps.logins.holds(provider || this.globalProvider());
  }

  private async pumpOnce(agentId: string): Promise<void> {
    const store = this.deps.store;
    if (store.subQueue(agentId).length === 0) return;
    const sendTargets = [...new Set(store.subQueue(agentId).filter((row) => row.kind === "send").map((row) => row.thread_id!))];
    const held = new Set<string>();
    for (const target of sendTargets) {
      const sub = store.sub(target);
      if (sub && sub.state === "active" && this.isRunning(sub)) {
        try {
          const sent = await this.deliverQueued(agentId, target);
          if (sent && "held" in sent) held.add(target);
        } catch {
          return;
        }
      }
    }
    for (;;) {
      const rows = store.subQueue(agentId);
      const row = rows.find((r) => (r.kind === "start" && !this.startWaits((r.payload as unknown as Prepared).provider)) || (r.kind !== "start" && r.thread_id !== null && !held.has(r.thread_id) && store.sub(r.thread_id)?.state !== "queued"));
      if (!row) return;
      if (row.kind === "start") {
        const placeholder = row.thread_id;
        const sub = placeholder ? store.sub(placeholder) : null;
        store.dequeueSub([row.id]);
        if (!placeholder || !sub || sub.state !== "queued") continue;
        const prepared = row.payload as unknown as Prepared;
        try {
          await this.startNow(agentId, prepared, placeholder);
        } catch (error) {
          store.addEvent("subagent-queue-failed", agentId, { rowId: row.id, kind: row.kind, error: errorText(error) });
          await this.failStart(agentId, placeholder, prepared, error);
        }
        continue;
      }
      try {
        const sent = await this.deliverQueued(agentId, row.thread_id!);
        if (sent && "held" in sent) held.add(row.thread_id!);
      } catch (error) {
        store.addEvent("subagent-queue-failed", agentId, { rowId: row.id, kind: row.kind, error: errorText(error) });
        return;
      }
    }
  }

  link(agentId: string, ref: string, opts: { task?: string | null; title?: string | null } = {}): SubRow {
    const threadId = threadRef(ref);
    if (!threadId) throw new UserError("usage: crew sub link <thread id or T3 link> [--task <slug>] [--title <t>]");
    const store = this.deps.store;
    if (store.agentForThread(threadId)) throw new UserError(`${threadId} is a super agent thread, not one to follow`);
    const existing = store.sub(threadId);
    if (existing && existing.agent_id !== agentId) throw new UserError(`${threadId} is followed by another agent`);
    if (existing && !existing.linked) throw new UserError(`${threadId} is already your sub-agent`);
    if (existing && existing.state === "active") return existing;
    const thread = this.deps.t3.thread(threadId);
    const gone = threadGone(thread);
    if (gone) throw new UserError(`${threadId}: ${gone} in T3`, 404);
    return this.adopt(agentId, thread!, { task: opts.task ?? null, title: opts.title ?? null, launcher: null });
  }

  async adoptLaunched(): Promise<void> {
    const since = new Date(this.now() - LINK_WINDOW_MS).toISOString();
    for (const agent of this.deps.agents.list) {
      if (!agent.linkLaunched) continue;
      for (const thread of this.deps.t3.launchedThreads({ projectRoot: agent.projectRoot, since })) {
        const store = this.deps.store;
        if (thread.settled === "settled" || store.sub(thread.threadId) || store.agentForThread(thread.threadId)) continue;
        const row = this.adopt(agent.id, thread, { task: null, title: null, launcher: thread.launcherThreadId });
        await this.announce(row);
      }
    }
  }

  private adopt(agentId: string, thread: T3Thread, opts: { task: string | null; title: string | null; launcher: string | null }): SubRow {
    const store = this.deps.store;
    const runs = this.deps.t3.runs(thread.threadId, 0);
    const latest = runs.at(-1) ?? null;
    const ended = latest !== null && isTerminal(latest.status);
    const finalText = ended ? turnReport(this.deps.t3.finalAnswers(latest.runId), false).last : "";
    const title = opts.title?.trim() || thread.title.trim() || thread.threadId;
    const task = opts.task?.trim() || taskFromTitle(title);
    const fields: Partial<SubRow> = {
      state: "active",
      title,
      task,
      last_run_id: latest?.runId ?? null,
      last_run_status: latest?.status ?? null,
      last_handled_run_id: ended ? latest.runId : null,
      watchdog_json: null,
      ...(finalText ? { activity_text: activityLine(finalText), activity_at: latest!.completedAt } : {}),
    };
    store.tx(() => {
      for (const run of runs) if (isTerminal(run.status)) store.markProcessed(run.runId, thread.threadId);
      if (!store.sub(thread.threadId)) {
        store.addSub({ thread_id: thread.threadId, agent_id: agentId, title, project_root: this.deps.agents.config(agentId).projectRoot, branch: thread.branch, link: thread.link, model: thread.model || null, state: "active", linked: 1 });
      }
      store.updateSub(thread.threadId, fields);
    });
    store.addEvent("subagent-linked", agentId, { threadId: thread.threadId, title, task, launcher: opts.launcher, how: opts.launcher ? "launched" : "manual" });
    this.deps.chat.notice(agentId, TEXT.linked(title));
    this.deps.onChange(agentId);
    return store.sub(thread.threadId)!;
  }

  private async announce(sub: SubRow): Promise<void> {
    const runId = sub.last_run_id;
    if (!runId || (sub.last_run_status !== "completed" && sub.last_run_status !== "failed")) return;
    const { text } = turnReport(this.deps.t3.finalAnswers(runId), false);
    const sent = this.deps.t3.sentToUser?.(runId) ?? [];
    const body = withFinal(sentParts(sent, text, (date) => this.deps.agents.stamp(date)), clipLinked(quoteReserved(text) || "(no text)", sub.thread_id));
    const header = `[Linked thread ${sub.thread_id} «${sub.title}» · linked · last turn ended · ${sub.last_run_status}]`;
    const note = "(Another thread started this one outside Crew. Crew follows it from now on: its next turn ends reach you like this.)";
    for (const item of sent) this.deps.store.markProcessed(sentKey(item.id), sub.thread_id);
    await this.deps.agents.sendToAgent(sub.agent_id, `${header}\n${body}\n${note}`, "subagent-event", {
      payload: { subThreadId: sub.thread_id, runId, linked: true },
      summary: `linked thread ${sub.thread_id} «${sub.title}», last turn (${sub.last_run_status}): ${cut((text || sent.at(-1)?.text || "(no text)").replace(/\s+/g, " "), 259)}`,
    });
  }

  listed(agentId: string): SubRow[] {
    const subs = this.deps.store.subs(agentId);
    const open = subs.filter((sub) => sub.state === "active" || sub.state === "queued");
    const finished = subs.filter((sub) => sub.state === "done" || sub.state === "stopped").sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1)).slice(0, 10);
    return [...open, ...finished];
  }

  show(agentId: string, id: string, count = 6): { sub: SubRow; text: string } {
    const sub = this.resolve(agentId, id);
    const header = `${sub.thread_id} · ${sub.state} · ${sub.last_run_status ?? "-"} · «${sub.title}»`;
    if (sub.state === "queued") return { sub, text: `${header}\n(not started yet: starting)` };
    const limit = Math.max(1, Math.min(50, Math.trunc(count) || 6));
    const messages = this.deps.t3.messages(sub.thread_id, { limit });
    const blocks = messages.map((m) => `--- ${m.role} · ${m.createdAt.slice(0, 16).replace("T", " ")}\n${cut(m.text.trim(), 1500)}`);
    return { sub, text: [header, ...(blocks.length > 0 ? blocks : ["(no messages yet)"])].join("\n") };
  }

  mark(agentId: string, id: string, state: SubState): SubRow {
    const sub = this.resolve(agentId, id);
    this.deps.store.updateSub(sub.thread_id, { state });
    if (state === "done" || state === "stopped") {
      this.returnTools(agentId, sub, `it was marked ${state} before Crew could deliver it`);
      this.deps.store.dropSubQueue(sub.thread_id);
      this.reminders?.forget(sub.thread_id);
    }
    this.deps.store.addEvent(`subagent-${state}`, agentId, { threadId: sub.thread_id, ...(sub.linked ? { linked: true } : {}) });
    const finished = state === "done" || state === "stopped";
    this.deps.chat.notice(agentId, finished && sub.linked ? TEXT.linkedDone(sub.title) : state === "done" ? TEXT.subDone(sub.title) : state === "stopped" ? TEXT.subStopped(sub.title) : TEXT.subActive(sub.title));
    this.deps.onChange(agentId);
    return this.deps.store.sub(sub.thread_id)!;
  }
}
