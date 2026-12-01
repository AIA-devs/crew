import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";

export const T3_BIN = process.env.T3_BIN ?? "/home/orchestrator/.t3/runtime/versions/0.1.10/t3";
export const PROJECT_ROOT = "/home/orchestrator/projects/claude-workers";
export const T3_DB = process.env.T3_DB ?? `${homedir()}/.t3/userdata/statev2.sqlite`;

const db = new DatabaseSync(T3_DB, { readOnly: true });

export type Usage = {
  input: number;
  cached: number;
  created: number;
  uncached: number;
  output: number;
  reasoning: number;
  context: number;
  complete: boolean;
};

export type RunResult = {
  runId: string;
  threadId: string;
  ordinal: number;
  status: string;
  requestedAt: string;
  completedAt: string | null;
  latencyMs: number | null;
  text: string;
  tools: number;
  toolNames: string[];
  usage: Usage;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function cli(args: string[], stdin: string, timeoutMs = 120000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(T3_BIN, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`t3 ${args.slice(0, 2).join(" ")} timed out`));
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}

function parseJson(out: string): any {
  const start = out.indexOf("{");
  const end = out.lastIndexOf("}");
  if (start < 0 || end < 0) throw new Error(`no JSON in t3 output: ${out.slice(0, 300)}`);
  return JSON.parse(out.slice(start, end + 1));
}

async function cliJson(args: string[], stdin: string): Promise<any> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await cli(args, stdin);
      if (res.code !== 0) throw new Error(`t3 exit ${res.code}: ${res.stderr.slice(0, 400)} ${res.stdout.slice(0, 200)}`);
      return parseJson(res.stdout);
    } catch (e) {
      lastError = e;
      await sleep(2000 * (attempt + 1));
    }
  }
  throw lastError;
}

export async function startThread(title: string, message: string, model?: string): Promise<{ threadId: string; runId: string }> {
  const args = ["thread", "start", PROJECT_ROOT, "-", "--title", title, "--json"];
  if (model) args.push("--model", model);
  const j = await cliJson(args, message);
  return { threadId: j.threadId, runId: j.runId };
}

export async function sendMessage(threadId: string, message: string): Promise<{ runId: string }> {
  const j = await cliJson(["thread", "send", threadId, "-", "--json"], message);
  return { runId: j.runId };
}

const runStmt = db.prepare("select run_id, thread_id, ordinal, status, requested_at, completed_at from orchestration_v2_projection_runs where run_id = ?");
const turnStmt = db.prepare("select status, payload_json from orchestration_v2_projection_provider_turns where thread_id = ? and ordinal = ?");
const msgStmt = db.prepare("select payload_json from orchestration_v2_projection_messages where run_id = ? and role = 'assistant' order by created_at desc, rowid desc limit 1");
const itemStmt = db.prepare("select type, payload_json from orchestration_v2_projection_turn_items where run_id = ? and type in ('command_execution','dynamic_tool','file_change','subagent','web_search')");
const pendingStmt = db.prepare("select kind, status from orchestration_v2_projection_runtime_requests where thread_id = ? and status not in ('resolved','cancelled')");
const ctxStmt = db.prepare("select payload_json from orchestration_v2_projection_provider_turns where thread_id = ? order by ordinal desc limit 1");

const TERMINAL = new Set(["completed", "failed", "interrupted", "cancelled", "rolled_back"]);

function readUsage(threadId: string, ordinal: number): Usage {
  const rows = turnStmt.all(threadId, ordinal) as { status: string; payload_json: string }[];
  const usage: Usage = { input: 0, cached: 0, created: 0, uncached: 0, output: 0, reasoning: 0, context: 0, complete: rows.length > 0 };
  for (const row of rows) {
    const p = JSON.parse(row.payload_json);
    const t = p.turnTokenUsage;
    const u = p.tokenUsage;
    if (u?.usedTokens) usage.context = Math.max(usage.context, u.usedTokens);
    if (!t || t.usageStatus !== "complete") {
      usage.complete = false;
      continue;
    }
    usage.input += t.inputTokens ?? 0;
    usage.cached += t.cachedInputTokens ?? 0;
    usage.created += t.cacheCreationTokens ?? 0;
    usage.output += t.outputTokens ?? 0;
    usage.reasoning += t.reasoningTokens ?? 0;
  }
  usage.uncached = Math.max(0, usage.input - usage.cached - usage.created);
  return usage;
}

export function contextTokens(threadId: string): number {
  const row = ctxStmt.get(threadId) as { payload_json: string } | undefined;
  if (!row) return 0;
  return JSON.parse(row.payload_json).tokenUsage?.usedTokens ?? 0;
}

function toolsOf(runId: string): string[] {
  const rows = itemStmt.all(runId) as { type: string; payload_json: string }[];
  const names: string[] = [];
  for (const row of rows) {
    const p = JSON.parse(row.payload_json);
    const id = String(p.id ?? "");
    if (id.includes("workspace-preparation")) continue;
    const name = p.toolName ?? p.name ?? p.title ?? p.detail?.toolName ?? row.type;
    names.push(String(name).slice(0, 40));
  }
  return names;
}

export async function waitRun(runId: string, timeoutMs = 900000): Promise<RunResult> {
  const started = Date.now();
  let row: any = null;
  while (Date.now() - started < timeoutMs) {
    row = runStmt.get(runId);
    if (row && TERMINAL.has(row.status)) break;
    if (row) {
      const pending = pendingStmt.all(row.thread_id) as { kind: string; status: string }[];
      if (pending.length > 0 && Date.now() - started > 20000) {
        throw new Error(`run ${runId} is blocked on a T3 prompt (${pending.map((p) => p.kind).join(",")})`);
      }
    }
    await sleep(600);
  }
  if (!row || !TERMINAL.has(row.status)) throw new Error(`run ${runId} did not finish in ${timeoutMs} ms`);
  let usage = readUsage(row.thread_id, row.ordinal);
  const usageDeadline = Date.now() + 20000;
  while (!usage.complete && Date.now() < usageDeadline) {
    await sleep(700);
    usage = readUsage(row.thread_id, row.ordinal);
  }
  const msg = msgStmt.get(runId) as { payload_json: string } | undefined;
  const text = msg ? String(JSON.parse(msg.payload_json).text ?? "") : "";
  const toolNames = toolsOf(runId);
  return {
    runId,
    threadId: row.thread_id,
    ordinal: row.ordinal,
    status: row.status,
    requestedAt: row.requested_at,
    completedAt: row.completed_at,
    latencyMs: row.completed_at ? new Date(row.completed_at).getTime() - new Date(row.requested_at).getTime() : null,
    text: text.trim(),
    tools: toolNames.length,
    toolNames,
    usage,
  };
}

export function labThreads(): { threadId: string; title: string; archived: boolean }[] {
  const rows = db
    .prepare("select thread_id, title, archived_at, deleted_at from orchestration_v2_projection_threads where title like 'lab · %' order by created_at")
    .all() as { thread_id: string; title: string; archived_at: string | null; deleted_at: string | null }[];
  return rows.filter((r) => !r.deleted_at).map((r) => ({ threadId: r.thread_id, title: r.title, archived: Boolean(r.archived_at) }));
}

export function threadTotals(threadId: string): Usage & { turns: number } {
  const rows = db.prepare("select payload_json from orchestration_v2_projection_provider_turns where thread_id = ?").all(threadId) as { payload_json: string }[];
  const total = { input: 0, cached: 0, created: 0, uncached: 0, output: 0, reasoning: 0, context: 0, complete: true, turns: rows.length };
  for (const row of rows) {
    const p = JSON.parse(row.payload_json);
    const t = p.turnTokenUsage;
    if (p.tokenUsage?.usedTokens) total.context = Math.max(total.context, p.tokenUsage.usedTokens);
    if (!t) continue;
    total.input += t.inputTokens ?? 0;
    total.cached += t.cachedInputTokens ?? 0;
    total.created += t.cacheCreationTokens ?? 0;
    total.output += t.outputTokens ?? 0;
    total.reasoning += t.reasoningTokens ?? 0;
  }
  total.uncached = Math.max(0, total.input - total.cached - total.created);
  return total;
}
