import type { AgentStatus, AgentView, InboxItem, InboxKind, Message, SecretBody, SleepState, SubView, TodoItem } from "./types.ts";

export function cls(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export const STATUS_LABEL: Record<AgentStatus, string> = {
  idle: "idle",
  working: "working",
  "waiting-for-you": "waiting for you",
  refreshing: "refreshing memory",
  error: "error"
};

export function statusLabel(status: string): string {
  return (STATUS_LABEL as Record<string, string>)[status] ?? status;
}

export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export type Dot = "wait" | "work" | "quiet" | "call" | "error" | "refresh";

export const DOT_LABEL: Record<Dot, string> = {
  wait: "waiting for you",
  work: "working",
  quiet: "idle",
  call: "in a call",
  error: "error",
  refresh: "refreshing memory"
};

export function agentDot(a: AgentView, inCall: boolean): Dot {
  if (inCall) return "call";
  switch (a.status) {
    case "waiting-for-you":
      return "wait";
    case "working":
      return "work";
    case "error":
      return "error";
    case "refreshing":
      return "refresh";
    default:
      return "quiet";
  }
}

export type SubTone = "wait" | "run" | "idle" | "fail" | "warn" | "done" | "stopped" | "queued";

export function subTone(s: SubView, waiting = false): SubTone {
  if (s.state === "done") return "done";
  if (s.state === "stopped") return "stopped";
  if (s.state === "queued") return "queued";
  if (waiting) return "wait";
  const r = s.runStatus;
  if (!r || r === "completed") return "idle";
  if (r === "failed") return "fail";
  if (r === "interrupted" || r === "cancelled" || r === "rolled_back") return "warn";
  return "run";
}

export const SUB_LABEL: Record<SubTone, string> = {
  wait: "needs you",
  run: "working",
  idle: "idle",
  fail: "failed",
  warn: "interrupted",
  done: "done",
  stopped: "stopped",
  queued: "queued"
};

function norm(s: unknown): string {
  return typeof s === "string" ? s.trim().toLowerCase().replace(/\s+/g, " ") : "";
}

export function waitingSubs(agent: AgentView, messages: Message[]): Set<string> {
  const open = messages.filter((m) => m.kind === "question" && m.body?.status === "open");
  const out = new Set<string>();
  for (const s of agent.subagents ?? []) {
    if (s.state !== "active") continue;
    const hit = !!s.waiting || open.some((m) => (m.topic && s.task && m.topic === s.task) || (norm(m.body?.task) !== "" && norm(m.body?.task) === norm(s.title)));
    if (hit) out.add(s.id);
  }
  return out;
}

export type SecretDone = Exclude<SecretBody["status"], "pending">;

export const SECRET_STATUS: Record<SecretDone, string> = {
  saved: "Saved securely and kept private",
  declined: "Declined",
  cancelled: "Request ended"
};

export function isPendingSecret(m: Message): boolean {
  return m.kind === "secret" && m.body?.status === "pending";
}

export function secretSummary(b: Partial<SecretBody> | null | undefined): string {
  const label = typeof b?.label === "string" ? b.label.trim() : "";
  const status = b?.status ?? "pending";
  if (status === "pending") return label ? `Needs a secret: ${label}` : "Needs a secret";
  return `${label || "Secret"} · ${SECRET_STATUS[status] ?? SECRET_STATUS.cancelled}`;
}

export function safeUrl(url: string | null | undefined): string | undefined {
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}

export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/~~|[*_#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

export function modelLabel(model: string): string {
  const m = /claude-(\w+)-(\d+)-(\d+)/.exec(model);
  if (!m) return model;
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}`;
}

export function tokensLabel(n: number | null): string | null {
  if (n === null || n === undefined) return null;
  if (n >= 1000) return `${Math.round(n / 1000)}k tokens`;
  return `${n} tokens`;
}

export function attentionOf(a: AgentView): number {
  return typeof a.attention === "number" ? a.attention : a.openQuestions || 0;
}

export function t3Link(m: Message): string | null {
  if (m.kind !== "notice") return null;
  const r = m.body?.t3Request as { link?: unknown } | undefined;
  if (!r || typeof r !== "object") return null;
  return safeUrl(typeof r.link === "string" ? r.link : null) ?? "";
}

const CALL_BANNER = /voice|speech|recogni|\bcalls?\b|голос|речь|распозна|звонк/i;

export function splitBanner(text: string): { call: string[]; other: string[] } {
  const parts = text
    .split(" · ")
    .map((p) => p.trim())
    .filter(Boolean);
  return { call: parts.filter((p) => CALL_BANNER.test(p)), other: parts.filter((p) => !CALL_BANNER.test(p)) };
}

export function isYesAnswer(answer: string | undefined): boolean {
  const a = (answer ?? "").trim();
  return !a || /^yes$/i.test(a) || /^да\s*[—-]\s*принимаю рекомендацию/i.test(a) || /^yes\s*[—-]\s*(i )?accept/i.test(a);
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function sortAgents(agents: AgentView[]): AgentView[] {
  return agents.slice().sort((a, b) => {
    const pa = a.pinnedAt ?? "";
    const pb = b.pinnedAt ?? "";
    if (pa || pb) {
      if (!pa) return 1;
      if (!pb) return -1;
      if (pa !== pb) return pa < pb ? 1 : -1;
    }
    const la = a.lastMessageAt ?? "";
    const lb = b.lastMessageAt ?? "";
    if (la === lb) return 0;
    return la < lb ? 1 : -1;
  });
}

export function sleepOf(value: unknown): SleepState {
  if (!value || typeof value !== "object") return null;
  const v = value as { since?: unknown; by?: unknown };
  if (typeof v.since !== "string") return null;
  return { since: v.since, by: typeof v.by === "string" ? v.by : null };
}

export function openTodos(todos: TodoItem[] | null | undefined): number {
  return todos ? todos.filter((t) => !t.done).length : 0;
}

export function inboxSummary(items: InboxItem[], todos = 0): string {
  if (items.length === 0 && todos === 0) return "Nothing waits for you";
  const n = (kind: InboxKind) => items.filter((i) => i.kind === kind).length;
  const parts: string[] = [];
  if (n("question")) parts.push(count(n("question"), "question"));
  if (n("secret")) parts.push(count(n("secret"), "secret"));
  if (n("prompt")) parts.push(count(n("prompt"), "prompt in T3", "prompts in T3"));
  if (n("missed-call")) parts.push(count(n("missed-call"), "missed call"));
  if (n("pr")) parts.push(count(n("pr"), "pull request"));
  if (n("agenda")) parts.push(`${n("agenda")} to discuss`);
  if (todos) parts.push(`${todos} to do`);
  return parts.join(" · ");
}

export function inboxTone(items: InboxItem[]): "wait" | "quiet" {
  return items.some((i) => i.kind !== "agenda" && i.kind !== "pr") ? "wait" : "quiet";
}
