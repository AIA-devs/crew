import { CREW_MESSAGES, ownerHeader } from "./protocol.ts";
import type { Message, SendRow } from "./store.ts";
import type { Said } from "./memoryPass.ts";

export const REPORT_CHARS = 4000;
export const AGENT_CHARS = 12_000;
export const OWNER_CHARS = 20_000;
export const REPORT_SOURCES: ReadonlySet<string> = new Set(["subagent-event", "watchdog", "external", "peer", "schedule"]);

export function cutReport(text: string, max = REPORT_CHARS): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  const tail = Math.floor(max / 4);
  return `${clean.slice(0, max - tail)}\n(… ${clean.length - max} characters left out …)\n${clean.slice(-tail)}`;
}

function files(body: any): string {
  const names = Array.isArray(body.attachments) ? body.attachments.map((file: any) => String(file?.name ?? "")).filter(Boolean) : [];
  return names.length > 0 ? `(files: ${names.join(", ")})` : "";
}

function ofMessage(message: Message, spoken: ReadonlySet<string>): Said[] {
  const { body } = message;
  const base = { topic: message.topic ?? null };
  const id = `#${message.id}`;
  if (message.kind === "text" && (message.role === "andrei" || message.role === "agent")) {
    if (body.via === "call" && spoken.has(String(body.text ?? ""))) return [];
    const reply = body.replyTo?.text ? `(in reply to ${body.replyTo.id ? `#${body.replyTo.id}` : "an earlier message"}: «${String(body.replyTo.text).slice(0, 280)}»)` : "";
    const text = [reply, String(body.text ?? "").trim(), files(body)].filter(Boolean).join("\n");
    return text ? [{ ...base, id, at: message.createdAt, who: message.role === "andrei" ? "owner" : "agent", text }] : [];
  }
  if (message.kind === "question") {
    const asked = [`(question card${body.task ? `, ${body.task}` : ""})`, body.context, body.question, body.options?.length ? `Options: ${body.options.join(" / ")}` : "", body.recommendation ? `Recommends: ${body.recommendation}` : ""].filter(Boolean).join("\n");
    const out: Said[] = [{ ...base, id, at: message.createdAt, who: "agent", text: asked }];
    if (body.status === "answered" && body.answer) out.push({ ...base, id: `${id}.answer`, at: String(body.answeredAt ?? message.createdAt), who: "owner", text: String(body.answer) });
    return out;
  }
  if (message.kind === "call" && Array.isArray(body.transcript)) {
    return body.transcript
      .map((entry: any, index: number) => ({ ...base, id: `${id}.${index}`, at: String(entry.at ?? message.createdAt), who: entry.who === "andrei" ? ("owner" as const) : ("agent" as const), text: `(in a call) ${String(entry.text ?? "").trim()}` }))
      .filter((entry: Said) => entry.text !== "(in a call) ");
  }
  return [];
}

export type SaidRange = { after: string; upTo: string };

export function conversation(messages: Message[], sends: SendRow[], range: SaidRange, taskOf: (payload: Record<string, any>) => string | null = () => null): Said[] {
  const spoken = new Set(messages.filter((message) => message.kind === "call").flatMap((message) => (Array.isArray(message.body.transcript) ? message.body.transcript.map((entry: any) => String(entry.text ?? "")) : [])));
  const out = messages.flatMap((message) => ofMessage(message, spoken));
  const cards = new Set(messages.filter((message) => message.kind === "question").map((message) => String(message.body.questionId)));
  let n = 0;
  for (const send of sends) {
    const text = typeof send.payload.text === "string" ? send.payload.text : "";
    if (!text.trim() || text === CREW_MESSAGES.keepalive) continue;
    if (send.source === "andrei-memory") out.push({ id: `@${(n += 1)}`, at: send.created_at, who: "owner", topic: null, text: text.replace(ownerHeader("memory"), "(in Crew's \"What I remember\")") });
    else if (send.source === "answer" && !cards.has(String(send.payload.questionId))) out.push({ id: `@${(n += 1)}`, at: send.created_at, who: "owner", topic: null, text });
    else if (REPORT_SOURCES.has(send.source)) out.push({ id: `@${(n += 1)}`, at: send.created_at, who: "report", topic: taskOf(send.payload), text: cutReport(text) });
  }
  return out
    .filter((said) => said.at > range.after && said.at <= range.upTo)
    .map((said) => ({ ...said, text: cutReport(said.text, said.who === "owner" ? OWNER_CHARS : AGENT_CHARS) }))
    .map((said, index) => ({ said, index }))
    .sort((a, b) => a.said.at.localeCompare(b.said.at) || a.index - b.index)
    .map(({ said }) => said);
}
