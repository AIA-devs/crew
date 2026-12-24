import type { IncomingMessage, ServerResponse } from "node:http";
import { sendJson } from "./api.ts";
import { foreignRequest } from "./serverFiles.ts";
import type { Message, Store } from "./store.ts";
import { INTAKE_ERRORS } from "./texts.ts";

export const PAGE_LIMIT = 60;
const PAGE_MAX = 200;

const SPACE = "[^\\S\\r\\n]+";

export function searchPattern(query: string): RegExp | null {
  const words = query.normalize("NFC").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const parts = words.map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&").replace(/[её]/giu, "[её]"));
  return new RegExp(parts.join(SPACE), "iu");
}

const INLINE = new RegExp(
  [
    /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/.source,
    /\[([^\]\n]+)\]\(\s*<?([^)\s>]+)>?\s*\)/.source,
    /(https?:\/\/[^\s<>]*[^\s<>.,;:!?"'»)\]])/.source,
    /\*\*(?=\S)([\s\S]*?\S)\*\*/.source,
    /__(?=\S)([\s\S]*?\S)__/.source,
    /~~(?=\S)([\s\S]*?\S)~~/.source,
    /\*(?=[^\s*])([\s\S]*?[^\s*])\*/.source,
    /(?<![\p{L}\p{N}_])_(?=[^\s_])([\s\S]*?[^\s_])_(?![\p{L}\p{N}_])/u.source,
  ].join("|"),
  "gu",
);

function inlineText(text: string): string {
  return text.replace(INLINE, (all, _ticks, code, label, _target, url, ...rest) => {
    if (code !== undefined) return code;
    if (url !== undefined) return url;
    const inner = label ?? rest.slice(0, 5).find((part) => part !== undefined);
    return inner === undefined ? all : inlineText(inner);
  });
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*[A-Za-z0-9_+#.-]*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const LEAD = /^\s*(?:#{1,6}\s+|[-*+•]\s+|\d{1,9}[.)]\s+|>\s?)/;

export function shownText(markdown: string): string {
  const out: string[] = [];
  let text: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (text.length > 0) out.push(inlineText(text.join("\n")));
    text = [];
  };
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence !== null) {
      const end = line.trim();
      if (end.length >= fence.length && [...end].every((char) => char === fence![0])) fence = null;
      else out.push(line);
      continue;
    }
    const open = FENCE.exec(line);
    if (open) {
      flush();
      fence = open[1]!;
      continue;
    }
    if (line.trim() === "" || RULE.test(line) || TABLE_RULE.test(line)) {
      flush();
      continue;
    }
    if (LEAD.test(line)) flush();
    const body = line.replace(LEAD, "");
    if (body.trim().startsWith("|")) {
      flush();
      out.push(...body.split(/(?<!\\)\|/).map((cell) => inlineText(cell.trim())));
    } else text.push(body.trim());
  }
  flush();
  return out.join("\n");
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function searchedText(message: Message): string {
  const { body, kind, role } = message;
  if (role === "system" || kind === "notice") return "";
  if (kind === "text") {
    if (body.via === "call") return "";
    return role === "agent" && body.via !== "voice" ? shownText(text(body.text)) : text(body.text);
  }
  if (kind === "call") {
    const lines = Array.isArray(body.transcript) ? body.transcript.map((line: { text?: unknown }) => text(line?.text)) : [];
    return [text(body.reason), ...lines].join("\n");
  }
  if (kind === "question") {
    const advice = shownText(text(body.recommendation));
    if (body.status !== "answered") return [shownText(text(body.question)), shownText(text(body.context)), advice, text(body.ifNoAnswer)].join("\n");
    const answer = text(body.answer).trim();
    const yes = answer === "" || /^yes$/i.test(answer) || /^да\s*[—-]\s*принимаю рекомендацию/i.test(answer) || /^yes\s*[—-]\s*(i )?accept/i.test(answer);
    return [shownText(text(body.question)), yes ? "Yes" : answer, yes ? advice : ""].join("\n");
  }
  if (kind === "secret") return [text(body.label), body.status === "pending" ? text(body.reason) : ""].join("\n");
  return "";
}

export function searchChat(store: Store, agentId: string, query: string): number[] {
  const pattern = searchPattern(query);
  if (!pattern) return [];
  const found: number[] = [];
  for (const message of store.shownMessages(agentId)) {
    if (pattern.test(searchedText(message))) found.push(message.id);
  }
  return found;
}

export type HistoryPage = { messages: Message[]; older: boolean; newer: boolean };

export function historyPage(store: Store, agentId: string, at: { around?: number; before?: number; after?: number }, limit = PAGE_LIMIT): HistoryPage {
  const size = Math.max(2, Math.min(PAGE_MAX, limit));
  const half = Math.floor(size / 2);
  const back = at.around !== undefined ? { id: at.around + 1, count: half } : at.before !== undefined ? { id: at.before, count: size } : null;
  const forth = at.around !== undefined ? { id: at.around, count: size - half } : at.after !== undefined ? { id: at.after, count: size } : null;
  const earlier = back ? store.messagesBeside(agentId, "before", back.id, back.count + 1) : [];
  const later = forth ? store.messagesBeside(agentId, "after", forth.id, forth.count + 1) : [];
  return {
    messages: [...earlier.slice(back && earlier.length > back.count ? 1 : 0), ...later.slice(0, forth?.count ?? 0)],
    older: back ? earlier.length > back.count : true,
    newer: forth ? later.length > forth.count : true,
  };
}

function whole(value: string | null): number | undefined {
  return value !== null && /^\d{1,15}$/.test(value) ? Number(value) : undefined;
}

export type ChatSearchDeps = { store?: Store; agentIds?(): string[]; allowedOrigins?: string[] };

export function handleChatHistory(deps: ChatSearchDeps, req: IncomingMessage, res: ServerResponse, url: URL, what: "search" | "messages"): void {
  if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method not allowed" });
  if (foreignRequest(req, deps.allowedOrigins)) return sendJson(res, 403, { ok: false, error: "forbidden" });
  const agentId = url.searchParams.get("agent") ?? "";
  if (!deps.store || !(deps.agentIds?.() ?? []).includes(agentId)) return sendJson(res, 400, { ok: false, error: INTAKE_ERRORS.unknownAgent });
  if (what === "search") return sendJson(res, 200, { ok: true, ids: searchChat(deps.store, agentId, url.searchParams.get("q") ?? "") });
  const at = { around: whole(url.searchParams.get("around")), before: whole(url.searchParams.get("before")), after: whole(url.searchParams.get("after")) };
  if (Object.values(at).filter((id) => id !== undefined).length !== 1) return sendJson(res, 400, { ok: false, error: "use one of around, before or after with a message id" });
  sendJson(res, 200, { ok: true, ...historyPage(deps.store, agentId, at, whole(url.searchParams.get("limit")) ?? PAGE_LIMIT) });
}
