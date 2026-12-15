import { open } from "node:fs/promises";
import { isAbsolute, normalize, sep } from "node:path";
import { escapeRegExp, isSilent, ownerName } from "./protocol.ts";
import type { T3 } from "./t3/types.ts";

export type SpeakFirstDeps = {
  t3: T3;
  transcriptsDir: string;
  moreTranscriptsDirs?(): string[];
  agentForThread(threadId: string): string | null;
  inCall(agentId: string): boolean;
  log?(kind: string, agentId: string, detail: object): void;
  waitMs?: number;
  pollMs?: number;
  now?(): number;
};

type Entry = { type?: string; promptId?: string; isMeta?: boolean; isSidechain?: boolean; isCompactSummary?: boolean; message?: { content?: unknown } };
type Turn = { prompt: string | null; text: boolean; tool: boolean };
type Cursor = { scan: TurnScan; offset: number };

const TAIL_BYTES = [512 * 1024, 4 * 1024 * 1024];
const WAIT_MS = 2000;
const POLL_MS = 50;
const AGAIN_MS = 3000;
const KEEP_DENIALS = 200;
const ALLOW = {};

export function denyReason(): string {
  return `Live call: ${ownerName()} hears nothing until you write text. Write one short spoken sentence first (what you are doing, or your answer), then call the tool again.`;
}

export function callPrompt(text: string): boolean {
  return new RegExp(`^\\[${escapeRegExp(ownerName())} · call(?: · [^\\]\\n]*)?\\]$`, "m").test(text);
}

export function spokenText(text: string): boolean {
  const bare = text.replace(/\[\[[^\]]*\]\]/g, " ").trim();
  return !isSilent(bare) && /[\p{L}\p{N}]/u.test(bare);
}

function promptText(entry: Entry): string | null {
  if (entry.type !== "user" || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return null;
  const content = entry.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.some((block) => block?.type === "tool_result")) return null;
  const texts = content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text as string);
  return texts.length > 0 ? texts.join("\n") : null;
}

class TurnScan {
  readonly turn: Turn = { prompt: null, text: false, tool: false };
  private readonly promptId: string;
  private readonly toolUseId: string;

  constructor(promptId: string, toolUseId: string) {
    this.promptId = promptId;
    this.toolUseId = toolUseId;
  }

  feed(lines: string[]): void {
    const turn = this.turn;
    for (const line of lines) {
      let entry: Entry;
      try {
        entry = JSON.parse(line) as Entry;
      } catch {
        continue;
      }
      if (entry.promptId === this.promptId) {
        const text = promptText(entry);
        if (text !== null) {
          turn.prompt = text;
          turn.text = false;
          continue;
        }
      }
      if (entry.type !== "assistant" || entry.isSidechain) continue;
      const content = entry.message?.content;
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (turn.prompt !== null && block?.type === "text" && typeof block.text === "string" && spokenText(block.text)) turn.text = true;
        if (block?.type === "tool_use" && block.id === this.toolUseId) turn.tool = true;
      }
    }
  }
}

async function readLines(path: string, from: number | null, tailBytes: number): Promise<{ lines: string[]; next: number; whole: boolean }> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const start = from ?? Math.max(0, size - tailBytes);
    const buffer = Buffer.alloc(Math.max(0, size - start));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const data = buffer.subarray(0, bytesRead);
    const last = data.lastIndexOf(0x0a);
    const lines = last < 0 ? [] : data.subarray(0, last + 1).toString("utf8").split("\n");
    if (from === null && start > 0) lines.shift();
    return { lines: lines.filter((line) => line.trim() !== ""), next: start + last + 1, whole: start === 0 };
  } finally {
    await file.close();
  }
}

export class SpeakFirst {
  private readonly deps: SpeakFirstDeps;
  private readonly denials = new Map<string, number>();

  constructor(deps: SpeakFirstDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private transcript(path: unknown): string | null {
    if (typeof path !== "string" || !isAbsolute(path) || !path.endsWith(".jsonl")) return null;
    const clean = normalize(path);
    let more: string[] = [];
    try {
      more = this.deps.moreTranscriptsDirs?.() ?? [];
    } catch {}
    const roots = [this.deps.transcriptsDir, ...more].map((dir) => normalize(dir).replace(/[\\/]+$/, "") + sep);
    return roots.some((root) => clean.startsWith(root)) ? clean : null;
  }

  private async look(path: string, promptId: string, toolUseId: string, cursor: Cursor | null): Promise<Cursor> {
    if (cursor) {
      const { lines, next } = await readLines(path, cursor.offset, 0);
      cursor.scan.feed(lines);
      cursor.offset = next;
      return cursor;
    }
    let found: Cursor = { scan: new TurnScan(promptId, toolUseId), offset: 0 };
    for (const bytes of TAIL_BYTES) {
      const { lines, next, whole } = await readLines(path, null, bytes);
      found = { scan: new TurnScan(promptId, toolUseId), offset: next };
      found.scan.feed(lines);
      if (found.scan.turn.prompt !== null || whole) break;
    }
    return found;
  }

  private t3Spoke(threadId: string, prompt: string): boolean {
    try {
      const messages = this.deps.t3.messages(threadId, { limit: 40 });
      const asked = messages.findLast((message) => message.role === "user" && message.text.trim() === prompt.trim());
      if (!asked) return false;
      return messages.some((message) => message.role === "assistant" && message.runId === asked.runId && message.createdAt >= asked.createdAt && spokenText(message.text));
    } catch {
      return false;
    }
  }

  async decide(input: Record<string, unknown>, threadId: string): Promise<object> {
    if (input.hook_event_name !== "PreToolUse" || typeof input.agent_id === "string") return ALLOW;
    const agentId = threadId ? this.deps.agentForThread(threadId) : null;
    if (!agentId || !this.deps.inCall(agentId)) return ALLOW;
    const started = this.now();
    const tool = typeof input.tool_name === "string" ? input.tool_name : null;
    const done = (decision: "allow" | "deny", why: string): object => {
      try {
        this.deps.log?.("speak-first", agentId, { decision, why, tool, waitedMs: this.now() - started });
      } catch {}
      return decision === "allow" ? ALLOW : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: denyReason() } };
    };
    const path = this.transcript(input.transcript_path);
    const promptId = typeof input.prompt_id === "string" ? input.prompt_id : "";
    const toolUseId = typeof input.tool_use_id === "string" ? input.tool_use_id : "";
    if (!path || !promptId || !toolUseId) return done("allow", "no transcript, prompt or tool id");
    const waitMs = this.deps.waitMs ?? WAIT_MS;
    const pollMs = this.deps.pollMs ?? POLL_MS;
    let cursor: Cursor | null = null;
    for (;;) {
      try {
        cursor = await this.look(path, promptId, toolUseId, cursor);
      } catch {
        return done("allow", "transcript unreadable");
      }
      const turn = cursor.scan.turn;
      if (turn.prompt !== null && !callPrompt(turn.prompt)) return ALLOW;
      if (turn.text) return done("allow", "spoke");
      if (turn.prompt !== null && this.t3Spoke(threadId, turn.prompt)) return done("allow", "spoke (T3)");
      if (turn.tool) {
        if (turn.prompt === null) return done("allow", "prompt not found");
        break;
      }
      if (this.now() - started >= waitMs) return done("allow", turn.prompt === null ? "prompt not found" : "tool call not written yet");
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    const key = `${String(input.session_id ?? "")}|${promptId}`;
    const first = this.denials.get(key);
    const now = this.now();
    if (first !== undefined && now - first > AGAIN_MS) return done("allow", "denied once already");
    if (first === undefined) {
      this.denials.set(key, now);
      if (this.denials.size > KEEP_DENIALS) this.denials.delete(this.denials.keys().next().value!);
    }
    return done("deny", "no text yet");
  }
}
