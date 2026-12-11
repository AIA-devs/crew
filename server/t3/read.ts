import { readFileSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { LaunchedThread, ModelSelection, PromptType, T3Message, T3Prompt, T3Request, T3Run, T3Secret, T3Limit, T3Thread, T3TurnItem } from "./types.ts";
import { T3ReadError, threadLink, toSecret } from "./types.ts";

export { T3ReadError };

type Row = Record<string, unknown>;

function str(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function json(value: unknown): any {
  if (typeof value !== "string") return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const HIDDEN_REQUEST_KEYS = new Set(["id", "nodeId", "providerTurnId", "nativeRequestRef", "responseCapability", "kind", "status", "createdAt", "resolvedAt"]);

const NOT_THINKING = "instr(message_id, '%3Athinking%3A') = 0";

const HIDDEN_ITEM_KEYS = new Set(["id", "threadId", "runId", "nodeId", "providerThreadId", "providerTurnId", "nativeItemRef", "parentItemId", "ordinal", "status", "title", "startedAt", "completedAt", "updatedAt", "type"]);

export const WAITING_PROMPTS_SQL =
  "SELECT turn_item_id, thread_id, run_id, type, ordinal, payload_json FROM orchestration_v2_projection_turn_items WHERE status IN ('pending', 'running', 'waiting') AND type IN ('secret_request', 'approval_request', 'user_input_request', 'link_request')";

export const BACKGROUND_TASKS_SQL = `SELECT COUNT(DISTINCT task) AS n FROM (
  SELECT json_extract(roster.value, '$.taskId') AS task
  FROM orchestration_v2_projection_provider_threads p, json_each(p.payload_json, '$.pendingBackgroundTasks') roster
  WHERE p.thread_id = ? AND json_type(p.payload_json, '$.pendingBackgroundTasks') = 'array'
    AND p.provider_thread_id = COALESCE((SELECT json_extract(t.payload_json, '$.activeProviderThreadId') FROM orchestration_v2_projection_threads t WHERE t.thread_id = ?), p.provider_thread_id)
  UNION ALL
  SELECT COALESCE(json_extract(i.payload_json, '$.nativeItemRef.nativeId'), i.turn_item_id) AS task
  FROM orchestration_v2_projection_turn_items i
  WHERE i.thread_id = ? AND i.type IN ('command_execution', 'dynamic_tool', 'subagent') AND i.status IN ('pending', 'running', 'waiting')
    AND NOT (i.type = 'dynamic_tool' AND json_extract(i.payload_json, '$.input.persistent') IS 1)
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.run_id = i.run_id AND r.status = 'rolled_back')
) WHERE task IS NOT NULL AND task <> ''`;

const PROMPT_TYPES = new Set<string>(["secret_request", "approval_request", "user_input_request", "link_request"]);

function stillWaiting(type: string, payload: Record<string, any>): boolean {
  if (type === "secret_request") return payload.secretStatus === "pending";
  if (type === "link_request") return payload.linkStatus === undefined || payload.linkStatus === "pending";
  return true;
}

export class T3Reader {
  private readonly path: string;
  private readonly environmentIdFile: string;
  private db: DatabaseSync | null = null;
  private statements = new Map<string, StatementSync>();
  private environmentId: string | null = null;
  lastError: string | null = null;

  constructor(path: string, environmentIdFile: string) {
    this.path = path;
    this.environmentIdFile = environmentIdFile;
  }

  close(): void {
    this.statements.clear();
    if (this.db) {
      try {
        this.db.close();
      } catch {}
    }
    this.db = null;
  }

  private query<T>(fn: (stmt: (sql: string) => StatementSync) => T): T {
    try {
      if (!this.db) {
        this.db = new DatabaseSync(this.path, { readOnly: true });
        this.db.exec("PRAGMA busy_timeout = 2000");
      }
      const db = this.db;
      const prepare = (sql: string): StatementSync => {
        let stmt = this.statements.get(sql);
        if (!stmt) {
          stmt = db.prepare(sql);
          this.statements.set(sql, stmt);
        }
        return stmt;
      };
      const result = fn(prepare);
      this.lastError = null;
      return result;
    } catch (error) {
      this.close();
      this.lastError = (error as Error).message;
      throw new T3ReadError(`T3 database: ${(error as Error).message}`);
    }
  }

  link(threadId: string): string {
    if (this.environmentId === null) {
      try {
        this.environmentId = readFileSync(this.environmentIdFile, "utf8").trim() || "local";
      } catch {
        this.environmentId = "local";
      }
    }
    return threadLink(this.environmentId, threadId);
  }

  probe(): boolean {
    try {
      this.query((sql) => sql("SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads WHERE thread_id = ''").get());
      return true;
    } catch {
      return false;
    }
  }

  private toThread(row: Row): T3Thread {
    const payload = json(row.payload_json) ?? {};
    return {
      threadId: String(row.thread_id),
      projectId: String(row.project_id),
      title: String(row.title),
      model: String(payload.modelSelection?.model ?? ""),
      worktreePath: payload.worktreePath ?? null,
      branch: payload.branch ?? null,
      link: this.link(String(row.thread_id)),
      createdAt: String(row.created_at ?? ""),
      archivedAt: str(row.archived_at),
      deletedAt: str(row.deleted_at),
      settled: payload.settledOverride === "settled" || payload.settledOverride === "active" ? payload.settledOverride : null,
      limitAutoResume: payload.limitRecovery?.autoResume === true,
      parentThreadId: typeof payload.lineage?.parentThreadId === "string" ? payload.lineage.parentThreadId : null,
    };
  }

  thread(threadId: string): T3Thread | null {
    const row = this.query((sql) =>
      sql("SELECT thread_id, project_id, title, created_at, archived_at, deleted_at, payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?").get(threadId),
    );
    return row ? this.toThread(row) : null;
  }

  findThread(query: { projectRoot: string; title: string; since: string }): T3Thread | null {
    const row = this.query((sql) =>
      sql(
        "SELECT t.thread_id, t.project_id, t.title, t.created_at, t.archived_at, t.deleted_at, t.payload_json FROM orchestration_v2_projection_threads t JOIN projection_projects p ON p.project_id = t.project_id WHERE p.workspace_root = ? AND p.deleted_at IS NULL AND t.title = ? AND t.created_at >= ? AND t.deleted_at IS NULL ORDER BY t.created_at DESC LIMIT 1",
      ).get(query.projectRoot, query.title, query.since),
    );
    return row ? this.toThread(row) : null;
  }

  launchedThreads(query: { projectRoot: string; since: string }): LaunchedThread[] {
    const rows = this.query((sql) =>
      sql(
        "SELECT t.thread_id, t.project_id, t.title, t.created_at, t.archived_at, t.deleted_at, t.payload_json, (SELECT json_extract(i.payload_json, '$.senderThreadId') FROM orchestration_v2_projection_turn_items i WHERE i.thread_id = t.thread_id AND i.type = 'user_message' ORDER BY i.ordinal LIMIT 1) AS launcher FROM orchestration_v2_projection_threads t JOIN projection_projects p ON p.project_id = t.project_id WHERE p.workspace_root = ? AND p.deleted_at IS NULL AND t.created_at >= ? AND t.archived_at IS NULL AND t.deleted_at IS NULL AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL ORDER BY t.created_at, t.thread_id",
      ).all(query.projectRoot, query.since),
    );
    return rows.filter((row) => typeof row.launcher === "string" && row.launcher !== "").map((row) => ({ ...this.toThread(row), launcherThreadId: String(row.launcher) }));
  }

  private toRun(row: Row): T3Run {
    return {
      runId: String(row.run_id),
      threadId: String(row.thread_id),
      ordinal: Number(row.ordinal),
      status: String(row.status),
      requestedAt: String(row.requested_at),
      completedAt: str(row.completed_at),
    };
  }

  runs(threadId: string, afterOrdinal = 0): T3Run[] {
    const rows = this.query((sql) =>
      sql("SELECT run_id, thread_id, ordinal, status, requested_at, completed_at FROM orchestration_v2_projection_runs WHERE thread_id = ? AND ordinal > ? ORDER BY ordinal").all(threadId, afterOrdinal),
    );
    return rows.map((row) => this.toRun(row));
  }

  latestRun(threadId: string): T3Run | null {
    const row = this.query((sql) =>
      sql(
        "SELECT run_id, thread_id, ordinal, status, requested_at, completed_at FROM orchestration_v2_projection_runs WHERE thread_id = ? AND NOT (status IN ('queued', 'cancelled') AND json_extract(payload_json, '$.steerWhenReadyRunId') IS NOT NULL) ORDER BY ordinal DESC LIMIT 1",
      ).get(threadId),
    );
    return row ? this.toRun(row) : null;
  }

  private toMessage(row: Row): T3Message {
    return {
      id: String(row.message_id),
      threadId: String(row.thread_id),
      runId: str(row.run_id),
      role: String(row.role),
      text: String(row.text ?? ""),
      createdAt: String(row.created_at),
      streaming: Number(row.streaming) === 1,
    };
  }

  messages(threadId: string, opts: { runId?: string; afterCreatedAt?: string; limit?: number } = {}): T3Message[] {
    const limit = opts.limit ?? 1000;
    const rows = this.query((sql) => {
      const base = "SELECT message_id, thread_id, run_id, role, streaming, created_at, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages";
      if (opts.runId) return sql(`${base} WHERE run_id = ? AND thread_id = ? AND created_at > ? AND ${NOT_THINKING} ORDER BY created_at DESC, message_id DESC LIMIT ?`).all(opts.runId, threadId, opts.afterCreatedAt ?? "", limit);
      return sql(`${base} WHERE thread_id = ? AND created_at > ? AND ${NOT_THINKING} ORDER BY created_at DESC, message_id DESC LIMIT ?`).all(threadId, opts.afterCreatedAt ?? "", limit);
    });
    return rows.map((row) => this.toMessage(row)).reverse();
  }

  finalAssistantText(runId: string): string | null {
    const row = this.query((sql) =>
      sql(`SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages WHERE run_id = ? AND role = 'assistant' AND ${NOT_THINKING} ORDER BY created_at DESC, message_id DESC LIMIT 1`).get(runId),
    );
    return row ? String(row.text ?? "") : null;
  }

  contextTokens(threadId: string): { used: number; max: number } | null {
    const row = this.query((sql) =>
      sql(
        "SELECT json_extract(payload_json, '$.tokenUsage.usedTokens') AS used, json_extract(payload_json, '$.tokenUsage.maxTokens') AS max FROM orchestration_v2_projection_provider_turns WHERE thread_id = ? AND json_extract(payload_json, '$.tokenUsage.usedTokens') IS NOT NULL ORDER BY COALESCE(started_at, completed_at) DESC, ordinal DESC LIMIT 1",
      ).get(threadId),
    );
    if (!row || row.used == null) return null;
    return { used: Number(row.used), max: Number(row.max ?? 0) };
  }

  firstContextTokens(threadId: string): number | null {
    const row = this.query((sql) =>
      sql(
        "SELECT json_extract(payload_json, '$.tokenUsage.usedTokens') AS used FROM orchestration_v2_projection_provider_turns WHERE thread_id = ? AND json_extract(payload_json, '$.tokenUsage.usedTokens') IS NOT NULL ORDER BY COALESCE(started_at, completed_at) ASC, ordinal ASC LIMIT 1",
      ).get(threadId),
    );
    return row && row.used != null ? Number(row.used) : null;
  }

  cacheExpiresAt(threadId: string): string | null {
    const row = this.query((sql) =>
      sql(
        "SELECT json_extract(payload_json, '$.tokenUsage.promptCacheExpiresAt') AS expires FROM orchestration_v2_projection_provider_turns WHERE thread_id = ? AND json_extract(payload_json, '$.tokenUsage.promptCacheExpiresAt') IS NOT NULL ORDER BY COALESCE(started_at, completed_at) DESC, ordinal DESC LIMIT 1",
      ).get(threadId),
    );
    return row?.expires ? String(row.expires) : null;
  }

  lastActivity(threadId: string): { at: string; text: string } | null {
    const row = this.query((sql) =>
      sql(`SELECT created_at, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages WHERE thread_id = ? AND role = 'assistant' ORDER BY created_at DESC, message_id DESC LIMIT 1`).get(threadId),
    );
    return row ? { at: String(row.created_at), text: String(row.text ?? "") } : null;
  }

  pendingRequests(threadId: string): T3Request[] {
    const rows = this.query((sql) =>
      sql("SELECT runtime_request_id, kind, created_at, payload_json FROM orchestration_v2_projection_runtime_requests WHERE thread_id = ? AND status = 'pending' ORDER BY created_at").all(threadId),
    );
    return rows.map((row) => {
      const payload = json(row.payload_json) ?? {};
      const visible: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(payload)) if (!HIDDEN_REQUEST_KEYS.has(key)) visible[key] = value;
      return { id: String(row.runtime_request_id), kind: String(row.kind), createdAt: String(row.created_at), payload: visible };
    });
  }

  waitingPrompts(): T3Prompt[] {
    const rows = this.query((sql) => sql(WAITING_PROMPTS_SQL).all());
    const prompts: (T3Prompt & { ordinal: number })[] = [];
    for (const row of rows) {
      const type = String(row.type);
      const payload = json(row.payload_json) ?? {};
      if (!PROMPT_TYPES.has(type) || !stillWaiting(type, payload)) continue;
      const visible: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(payload)) if (!HIDDEN_ITEM_KEYS.has(key) && key !== "requestId") visible[key] = value;
      prompts.push({
        id: String(row.turn_item_id),
        threadId: String(row.thread_id),
        runId: str(row.run_id),
        type: type as PromptType,
        startedAt: String(payload.startedAt ?? payload.updatedAt ?? ""),
        requestId: typeof payload.requestId === "string" ? payload.requestId : null,
        payload: visible,
        ordinal: Number(row.ordinal ?? 0),
      });
    }
    prompts.sort((a, b) => (a.startedAt === b.startedAt ? a.ordinal - b.ordinal : a.startedAt < b.startedAt ? -1 : 1));
    return prompts.map(({ ordinal: _ordinal, ...prompt }) => prompt);
  }

  secretRequest(threadId: string, id: string): T3Secret | null {
    const row = this.query((sql) =>
      sql("SELECT turn_item_id, thread_id, run_id, payload_json FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ? AND thread_id = ? AND type = 'secret_request'").get(id, threadId),
    );
    if (!row) return null;
    return toSecret(String(row.turn_item_id), String(row.thread_id), str(row.run_id), json(row.payload_json) ?? {});
  }

  backgroundTasks(threadId: string): number {
    const row = this.query((sql) => sql(BACKGROUND_TASKS_SQL).get(threadId, threadId, threadId));
    return row ? Number(row.n ?? 0) : 0;
  }

  messageRun(threadId: string, messageId: string): { runId: string | null } | null {
    const row = this.query((sql) => sql("SELECT run_id FROM orchestration_v2_projection_messages WHERE thread_id = ? AND message_id = ? LIMIT 1").get(threadId, messageId));
    return row ? { runId: row.run_id === null ? null : String(row.run_id) } : null;
  }

  runForMessage(threadId: string, messageId: string): { runId: string; status: string; steerInto: string | null } | null {
    const row = this.query((sql) =>
      sql("SELECT run_id, status, json_extract(payload_json, '$.steerWhenReadyRunId') AS steer_into FROM orchestration_v2_projection_runs WHERE thread_id = ? AND json_extract(payload_json, '$.userMessageId') = ? LIMIT 1").get(threadId, messageId),
    );
    return row ? { runId: String(row.run_id), status: String(row.status), steerInto: typeof row.steer_into === "string" ? row.steer_into : null } : null;
  }

  projectDefaultSelection(root: string): ModelSelection | null {
    const row = this.query((sql) => sql("SELECT default_model_selection_json AS selection FROM projection_projects WHERE workspace_root = ? AND deleted_at IS NULL ORDER BY created_at LIMIT 1").get(root));
    if (!row || typeof row.selection !== "string") return null;
    try {
      return JSON.parse(row.selection) as ModelSelection;
    } catch {
      return null;
    }
  }

  projectIdForRoot(root: string): string | null {
    const row = this.query((sql) => sql("SELECT project_id FROM projection_projects WHERE workspace_root = ? AND deleted_at IS NULL ORDER BY created_at LIMIT 1").get(root));
    return row ? String(row.project_id) : null;
  }

  projectRootForThread(threadId: string): string | null {
    const row = this.query((sql) => sql(`
      SELECT p.workspace_root FROM orchestration_v2_projection_threads t
      JOIN projection_projects p ON p.project_id = t.project_id AND p.deleted_at IS NULL
      WHERE t.thread_id = ?`).get(threadId));
    return str(row?.workspace_root);
  }

  runUserMessage(runId: string): { text: string; createdBy: string | null } | null {
    const row = this.query((sql) =>
      sql(
        "SELECT json_extract(payload_json, '$.text') AS text, json_extract(payload_json, '$.createdBy') AS created_by FROM orchestration_v2_projection_messages WHERE run_id = ? AND role = 'user' ORDER BY created_at ASC, message_id ASC LIMIT 1",
      ).get(runId),
    );
    return row ? { text: String(row.text ?? ""), createdBy: row.created_by == null ? null : String(row.created_by) } : null;
  }

  runActivity(runId: string): { at: string; text: string } | null {
    const rows = this.query((sql) =>
      sql(
        "SELECT updated_at, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_turn_items WHERE run_id = ? AND type IN ('reasoning', 'assistant_message') ORDER BY ordinal DESC LIMIT 8",
      ).all(runId),
    );
    for (const row of rows) {
      const text = String(row.text ?? "").trim();
      if (text) return { at: String(row.updated_at), text };
    }
    return null;
  }

  latestTurnItem(runId: string): T3TurnItem | null {
    const row = this.query((sql) =>
      sql(
        "SELECT type, status, updated_at, json_extract(payload_json, '$.startedAt') AS started, json_extract(payload_json, '$.toolName') AS tool, CASE json_type(payload_json, '$.input') WHEN 'text' THEN json_extract(payload_json, '$.input') END AS command, COALESCE(json_extract(payload_json, '$.fileName'), json_extract(payload_json, '$.input.file_path'), json_extract(payload_json, '$.input.notebook_path'), json_extract(payload_json, '$.input.path')) AS path FROM orchestration_v2_projection_turn_items WHERE run_id = ? ORDER BY ordinal DESC LIMIT 1",
      ).get(runId),
    );
    if (!row) return null;
    return {
      type: String(row.type),
      status: String(row.status),
      at: String(row.started ?? row.updated_at),
      toolName: typeof row.tool === "string" ? row.tool : null,
      command: typeof row.command === "string" ? row.command : null,
      path: typeof row.path === "string" ? row.path : null,
    };
  }

  usageLimit(runId: string): T3Limit | null {
    const row = this.query((sql) =>
      sql(
        "SELECT json_extract(payload_json, '$.failure.resetAt') AS reset_at, json_extract(payload_json, '$.failure.message') AS message FROM orchestration_v2_projection_turn_items WHERE run_id = ? AND type = 'error' AND json_extract(payload_json, '$.failure.class') = 'usage_limit' ORDER BY ordinal DESC LIMIT 1",
      ).get(runId),
    );
    if (!row) return null;
    const resetAt = typeof row.reset_at === "string" && Number.isFinite(Date.parse(row.reset_at)) ? new Date(Date.parse(row.reset_at)).toISOString() : null;
    return { resetAt, message: String(row.message ?? "") };
  }

  interruptReason(runId: string): string | null {
    const row = this.query((sql) =>
      sql("SELECT json_extract(payload_json, '$.message') AS message FROM orchestration_v2_projection_turn_items WHERE run_id = ? AND type = 'run_interrupt_request' ORDER BY ordinal DESC LIMIT 1").get(runId),
    );
    if (!row) return null;
    return String(row.message ?? "interrupt requested");
  }
}
