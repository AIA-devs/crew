import type { AgentStatus, AgentView, Message, SubView } from "./types.ts";

export function cls(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export const STATUS_LABEL: Record<AgentStatus, string> = {
  idle: "тихо",
  working: "работает",
  "waiting-for-you": "ждёт тебя",
  refreshing: "обновляет память",
  error: "ошибка"
};

export function statusLabel(status: string): string {
  return (STATUS_LABEL as Record<string, string>)[status] ?? status;
}

export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

export type SubTone = "run" | "idle" | "fail" | "warn" | "done" | "stopped" | "queued";

export function subTone(s: SubView): SubTone {
  if (s.state === "done") return "done";
  if (s.state === "stopped") return "stopped";
  if (s.state === "queued") return "queued";
  const r = s.runStatus;
  if (!r || r === "completed") return "idle";
  if (r === "failed") return "fail";
  if (r === "interrupted" || r === "cancelled" || r === "rolled_back") return "warn";
  return "run";
}

export const SUB_LABEL: Record<SubTone, string> = {
  run: "работает",
  idle: "ждёт",
  fail: "ошибка",
  warn: "прерван",
  done: "готово",
  stopped: "остановлен",
  queued: "в очереди"
};

export function safeUrl(url: string | null | undefined): string | undefined {
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}

export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_~#>]+/g, "")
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
  if (n >= 1000) return `${Math.round(n / 1000)} тыс. токенов`;
  return `${n} токенов`;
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

const CALL_BANNER = /голос|речь|распозна|звонк/i;

export function splitBanner(text: string): { call: string[]; other: string[] } {
  const parts = text
    .split(" · ")
    .map((p) => p.trim())
    .filter(Boolean);
  return { call: parts.filter((p) => CALL_BANNER.test(p)), other: parts.filter((p) => !CALL_BANNER.test(p)) };
}
