import type { Agents } from "./agents.ts";
import { CREW_MESSAGES, quoteReserved } from "./protocol.ts";
import type { QueueRow, SubRow } from "./store.ts";

export const TOOL_COLLECT_MS = 5_000;
export const TOOL_STEER_GAP_MS = 60_000;
export const TOOL_RETRY_MS = 15_000;
export const TOOL_GIVE_UP_MS = 10 * 60_000;
export const TOOL_BATCH_CHARS = 60_000;

export type Tool = { from: string; re: string | null };
export type ToolMessage = { tool: Tool; text: string };

const CREW_LINE = /^\s*(?:\((?:he sent this|sent|handed over) while your turn was running|\(From local tools, handed to you by Crew|## (?:Your brief|After the (?:move|compaction)))/;

export function toolText(tool: Tool, text: string): string {
  return `[${tool.from}${tool.re ? ` · re ${tool.re}` : ""}]\n${quoteReserved(text)}`;
}

export function toolSummary(tool: Tool): string {
  return `${tool.from}${tool.re ? ` (re ${tool.re})` : ""}`;
}

export function textForSub(tool: Tool, text: string): string {
  return toolText(
    tool,
    text
      .split("\n")
      .map((line) => (CREW_LINE.test(line) ? `> ${line}` : line))
      .join("\n"),
  );
}

export function toolMessage(row: QueueRow): ToolMessage | null {
  const tool = row.payload.tool as Tool | undefined;
  return tool ? { tool, text: String(row.payload.text ?? "") } : null;
}

export function batch(rows: QueueRow[], taken: number): QueueRow[] {
  const out: QueueRow[] = [];
  let chars = taken;
  for (const row of rows) {
    chars += String(row.payload.text ?? "").length;
    if (chars > TOOL_BATCH_CHARS && (out.length > 0 || taken > 0)) break;
    out.push(row);
  }
  return out;
}

export function whoIs(sub: SubRow | string): string {
  if (typeof sub === "string") return sub ? `sub-agent ${sub}` : "a sub-agent";
  return sub.linked ? `the linked thread ${sub.thread_id} «${sub.title}»` : `your sub-agent ${sub.thread_id} «${sub.title}»`;
}

export function giveToAgent(agents: Agents, agentId: string, sub: SubRow | string, message: ToolMessage, why: string): number {
  const at = message.text.indexOf("\n");
  const text = `${message.text.slice(0, at)}\n${CREW_MESSAGES.toolForSub(whoIs(sub), why)}${message.text.slice(at)}`;
  const id = typeof sub === "string" ? sub : sub.thread_id;
  const flat = message.text.slice(at + 1).replace(/\s+/g, " ");
  return agents.queue(agentId, text, "external", {
    payload: { ...message.tool, sub: id, why },
    summary: `${toolSummary(message.tool)}, for sub-agent ${id || "(none)"}, which did not get it (${why}): ${flat.length > 200 ? `${flat.slice(0, 200)}…` : flat}`,
  });
}
