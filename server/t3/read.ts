import { readFileSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { ContinuationFacts } from "./continuation.ts";
import type { LaunchedThread, ModelSelection, PromptType, SteerFate, T3Answer, T3BackgroundTask, T3Call, T3Compaction, T3ContextTokens, T3Helper, T3Message, T3Origin, T3Prompt, T3Request, T3Run, T3Secret, T3Sender, T3SentText, T3Session, T3Step, T3Limit, T3Thread, T3TurnItem, WorkFolder } from "./types.ts";
import { groupSenders, helperOrder, IDLE_ITEMS, selectionOf, SEND_TO_USER, STEP_TYPES, T3ReadError, textOrNull, threadLink, toSecret } from "./types.ts";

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

const LOGIN_FAILURE = "Claude could not authenticate";

const NOT_THINKING = "instr(message_id, '%3Athinking%3A') = 0";

const HIDDEN_ITEM_KEYS = new Set(["id", "threadId", "runId", "nodeId", "providerThreadId", "providerTurnId", "nativeItemRef", "parentItemId", "ordinal", "status", "title", "startedAt", "completedAt", "updatedAt", "type"]);

export const WAITING_PROMPTS_SQL =
  "SELECT turn_item_id, thread_id, run_id, type, ordinal, payload_json FROM orchestration_v2_projection_turn_items WHERE status IN ('pending', 'running', 'waiting') AND type IN ('secret_request', 'approval_request', 'user_input_request', 'link_request')";

export const ASKED_CALL_SQL = `SELECT i.type, i.payload_json FROM orchestration_v2_projection_turn_items a
JOIN orchestration_v2_projection_turn_items i ON i.thread_id = a.thread_id AND i.type IN ('command_execution', 'file_change', 'dynamic_tool', 'web_search', 'subagent') AND i.status IN ('pending', 'running', 'waiting')
  AND json_extract(i.payload_json, '$.nativeItemRef.nativeId') = json_extract(a.payload_json, '$.nativeItemRef.nativeId')
WHERE a.turn_item_id = ? LIMIT 1`;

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

export const HELPER_ITEMS_SQL = `SELECT i.turn_item_id, i.run_id, i.ordinal, i.status, i.updated_at,
  (SELECT r.status FROM orchestration_v2_projection_runs r WHERE r.run_id = i.run_id) AS run_status
FROM orchestration_v2_projection_turn_items i WHERE i.thread_id = ? AND i.type = 'subagent'`;

export const ITEM_PAYLOAD_SQL = "SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?";

export const BACKGROUND_TASK_LIST_SQL = `SELECT p.payload_json FROM orchestration_v2_projection_provider_threads p
WHERE p.thread_id = ? AND p.provider_thread_id = COALESCE((SELECT json_extract(t.payload_json, '$.activeProviderThreadId') FROM orchestration_v2_projection_threads t WHERE t.thread_id = ?), p.provider_thread_id)`;

export const SENDER_ITEMS_SQL =
  "SELECT turn_item_id, ordinal FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type = 'user_message' AND ordinal > ? ORDER BY ordinal DESC LIMIT 200";

export const SENDER_SQL =
  "SELECT json_extract(payload_json, '$.senderThreadId') AS sender, COALESCE(json_extract(payload_json, '$.startedAt'), updated_at) AS at FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ?";

export const SENT_TO_USER_SQL =
  "SELECT turn_item_id, json_extract(payload_json, '$.toolName') AS tool, json_extract(payload_json, '$.input.message') AS text, COALESCE(json_extract(payload_json, '$.completedAt'), updated_at) AS at FROM orchestration_v2_projection_turn_items WHERE run_id = ? AND type = 'dynamic_tool' AND status = 'completed' ORDER BY ordinal";

export const FINAL_ANSWERS_SQL =
  "SELECT json_extract(payload_json, '$.messageId') AS message_id FROM orchestration_v2_projection_turn_items WHERE run_id = ? AND type = 'assistant_message' AND json_extract(payload_json, '$.phase') = 'final_answer'";

export const COMPACTIONS_SQL =
  "SELECT turn_item_id, run_id, COALESCE(json_extract(payload_json, '$.startedAt'), updated_at) AS at, json_extract(payload_json, '$.beforeTokenCount') AS before, json_extract(payload_json, '$.afterTokenCount') AS after FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type = 'compaction' AND status = 'completed' ORDER BY +ordinal";

export const DID_SOMETHING_SQL = `SELECT EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items WHERE run_id = ? AND type NOT IN (${[...IDLE_ITEMS].map((type) => `'${type}'`).join(", ")}))
  OR EXISTS (SELECT 1 FROM orchestration_v2_projection_messages WHERE run_id = ? AND role = 'assistant') AS did`;

export const ORIGIN_SQL =
  "SELECT json_extract(payload_json, '$.userMessageId') AS message, json_extract(payload_json, '$.restartContinuationOfRunId') AS continues FROM orchestration_v2_projection_runs WHERE run_id = ?";

export const CONTINUATION_EFFECT_SQL = "SELECT status, available_at FROM orchestration_v2_effect_outbox WHERE effect_id = ?";

export const CONTINUATION_RUN_SQL =
  "SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.restartContinuationOfRunId') = ? ORDER BY ordinal LIMIT 1";

export const RESTART_CUT_SQL = "SELECT 1 FROM orchestration_v2_projection_turn_items WHERE run_id = ? AND type = 'system_notice' AND turn_item_id LIKE '%:signal:server-recovery' LIMIT 1";

export const STEER_ITEM_SQL =
  "SELECT status, json_extract(payload_json, '$.completedAt') AS completed_at FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND type = 'user_message' AND json_valid(payload_json) AND json_extract(payload_json, '$.messageId') = ? ORDER BY ordinal DESC LIMIT 1";

export const HELD_RUNS_SQL =
  "SELECT run_id, thread_id, ordinal, status, requested_at, completed_at FROM orchestration_v2_projection_runs WHERE thread_id = ? AND status = 'queued' AND json_extract(payload_json, '$.queueHeld') = 1 ORDER BY ordinal";

const RESULT_KEPT = 2000;
const CACHED_MAX = 5000;
const SENDERS_KEPT = 200;
const SENDERS_RESCAN = 1_000_000;

type SenderRow = { id: string; ordinal: number; sender: string | null; at: string };

type HelperFields = { key: string; childThreadId: string | null; title: string; origin: string; progress: string | null; result: string | null; startedAt: string | null; completedAt: string | null };

function helperFields(key: string, payload: Record<string, any>): HelperFields {
  return {
    key,
    childThreadId: textOrNull(payload.childThreadId),
    title: String(payload.title ?? ""),
    origin: String(payload.origin ?? ""),
    progress: textOrNull(payload.progress),
    result: textOrNull(payload.result)?.slice(0, RESULT_KEPT) ?? null,
    startedAt: textOrNull(payload.startedAt),
    completedAt: textOrNull(payload.completedAt),
  };
}

function stepText(type: string, payload: Record<string, any>): string {
  if (type === "assistant_message") return String(payload.text ?? "");
  if (type === "command_execution") return typeof payload.input === "string" ? payload.input : JSON.stringify(payload.input ?? "");
  if (type === "file_change") return Array.isArray(payload.changes) && payload.changes.length > 0 ? payload.changes.map((change: any) => String(change?.path ?? "")).join(", ") : String(payload.fileName ?? "");
  if (type === "subagent") return String(payload.title ?? payload.prompt ?? "");
  if (type === "web_search") return Array.isArray(payload.patterns) ? payload.patterns.join(", ") : "";
  return `${String(payload.toolName ?? "tool")} ${JSON.stringify(payload.input ?? {})}`;
}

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
  private senderRows = new Map<string, SenderRow[]>();
  private helperItems = new Map<string, HelperFields>();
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
      selection: selectionOf(payload.modelSelection),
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

  workFolders(): WorkFolder[] {
    const rows = this.query((sql) =>
      sql(
        "SELECT t.thread_id, COALESCE(json_extract(t.payload_json, '$.worktreePath'), p.workspace_root) AS path, json_extract(t.payload_json, '$.lineage.relationshipToParent') AS relation, json_extract(t.payload_json, '$.lineage.parentThreadId') AS parent, json_extract(t.payload_json, '$.lineage.rootThreadId') AS root FROM orchestration_v2_projection_threads t LEFT JOIN projection_projects p ON p.project_id = t.project_id",
      ).all(),
    );
    return rows
      .filter((row) => typeof row.path === "string" && row.path !== "")
      .map((row) => ({ threadId: String(row.thread_id), path: String(row.path), parents: row.relation === "subagent" ? [row.parent, row.root].filter((id): id is string => typeof id === "string") : [] }));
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

  ranOn(threadId: string, runId?: string): string | null {
    if (runId !== undefined) {
      const row = this.query(sql => sql(`SELECT provider_instance_id AS instance FROM orchestration_v2_projection_runs
        WHERE thread_id = ? AND run_id = ? AND status <> 'queued'
        AND NOT (status = 'cancelled' AND json_extract(payload_json, '$.startedAt') IS NULL)`).get(threadId, runId));
      return str(row?.instance);
    }
    const row = this.query((sql) =>
      sql(
        "SELECT provider_instance_id AS instance FROM orchestration_v2_projection_runs WHERE thread_id = ? AND status <> 'queued' AND NOT (status = 'cancelled' AND json_extract(payload_json, '$.startedAt') IS NULL) AND provider_instance_id IS NOT NULL ORDER BY ordinal DESC LIMIT 1",
      ).get(threadId),
    );
    return row ? str(row.instance) : null;
  }

  ranInstances(threadId: string): string[] {
    const rows = this.query((sql) =>
      sql(
        "SELECT provider_instance_id AS instance, MAX(ordinal) AS last FROM orchestration_v2_projection_runs WHERE thread_id = ? AND status <> 'queued' AND NOT (status = 'cancelled' AND json_extract(payload_json, '$.startedAt') IS NULL) AND provider_instance_id IS NOT NULL GROUP BY provider_instance_id ORDER BY last",
      ).all(threadId),
    );
    return rows.map((row) => String(row.instance));
  }

  sessions(threadId: string): T3Session[] {
    const rows = this.query((sql) =>
      sql(
        "SELECT json_extract(payload_json, '$.providerInstanceId') AS instance, json_extract(payload_json, '$.nativeThreadRef.nativeId') AS native, json_extract(payload_json, '$.lastRunOrdinal') AS last FROM orchestration_v2_projection_provider_threads WHERE thread_id = ? ORDER BY last",
      ).all(threadId),
    );
    return rows.filter((row) => typeof row.instance === "string" && typeof row.native === "string" && row.native !== "").map((row) => ({ instance: String(row.instance), nativeId: String(row.native), lastRunOrdinal: Number(row.last ?? 0) }));
  }

  userInputs(threadId: string, runId?: string): T3Message[] {
    const rows = this.query((sql) => {
      const base = "SELECT message_id, thread_id, run_id, role, streaming, created_at, json_extract(payload_json, '$.text') AS text, json_extract(payload_json, '$.createdBy') AS created_by, json_extract(payload_json, '$.creationSource') AS source, json_extract(payload_json, '$.senderThreadId') AS sender FROM orchestration_v2_projection_messages WHERE thread_id = ? AND role = 'user'";
      return runId ? sql(`${base} AND run_id = ? ORDER BY created_at, message_id`).all(threadId, runId) : sql(`${base} ORDER BY created_at, message_id`).all(threadId);
    });
    return rows.map((row) => ({ ...this.toMessage(row), createdBy: str(row.created_by), creationSource: str(row.source), senderThreadId: str(row.sender) }));
  }

  runSteps(runId: string): T3Step[] {
    const rows = this.query((sql) => sql("SELECT type, status, updated_at, payload_json FROM orchestration_v2_projection_turn_items WHERE run_id = ? ORDER BY ordinal").all(runId));
    return rows.filter((row) => STEP_TYPES.has(String(row.type))).map((row) => {
      const payload = json(row.payload_json) ?? {};
      return { type: String(row.type), status: String(row.status), at: String(payload.startedAt ?? row.updated_at), text: stepText(String(row.type), payload) };
    });
  }

  sentToUser(runId: string): T3SentText[] {
    const rows = this.query((sql) => sql(SENT_TO_USER_SQL).all(runId));
    return rows
      .filter((row) => SEND_TO_USER.test(String(row.tool ?? "")) && textOrNull(row.text) !== null)
      .map((row) => ({ id: String(row.turn_item_id), text: String(row.text), at: String(row.at ?? "") }));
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

  finalAnswers(runId: string): T3Answer[] {
    const marked = new Set(this.query((sql) => sql(FINAL_ANSWERS_SQL).all(runId)).map((row) => String(row.message_id)));
    const rows = this.query((sql) =>
      sql(`SELECT message_id, created_at, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages WHERE run_id = ? AND role = 'assistant' AND ${NOT_THINKING} ORDER BY created_at, message_id`).all(runId),
    );
    return rows
      .filter((row, index) => index === rows.length - 1 || marked.has(String(row.message_id)))
      .map((row) => ({ id: String(row.message_id), text: String(row.text ?? ""), at: String(row.created_at), marked: marked.has(String(row.message_id)) }));
  }

  contextTokens(threadId: string): T3ContextTokens | null {
    const row = this.query((sql) =>
      sql(
        "SELECT json_extract(payload_json, '$.tokenUsage.usedTokens') AS used, json_extract(payload_json, '$.tokenUsage.maxTokens') AS max, json_extract(payload_json, '$.tokenUsage.autoCompactThreshold') AS compacts FROM orchestration_v2_projection_provider_turns WHERE thread_id = ? AND json_extract(payload_json, '$.tokenUsage.usedTokens') IS NOT NULL ORDER BY COALESCE(started_at, completed_at) DESC, ordinal DESC LIMIT 1",
      ).get(threadId),
    );
    if (!row || row.used == null) return null;
    return { used: Number(row.used), max: Number(row.max ?? 0), ...(typeof row.compacts === "number" ? { compactsAt: row.compacts } : {}) };
  }

  firstContextTokens(threadId: string): number | null {
    const row = this.query((sql) =>
      sql(
        "SELECT json_extract(payload_json, '$.tokenUsage.usedTokens') AS used FROM orchestration_v2_projection_provider_turns WHERE thread_id = ? AND json_extract(payload_json, '$.tokenUsage.usedTokens') IS NOT NULL ORDER BY COALESCE(started_at, completed_at) ASC, ordinal ASC LIMIT 1",
      ).get(threadId),
    );
    return row && row.used != null ? Number(row.used) : null;
  }

  compactions(threadId: string): T3Compaction[] {
    const rows = this.query((sql) => sql(COMPACTIONS_SQL).all(threadId));
    const size = (value: unknown) => (typeof value === "number" ? value : null);
    return rows.map((row) => ({ id: String(row.turn_item_id), runId: str(row.run_id), at: String(row.at), before: size(row.before), after: size(row.after) }));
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

  askedCall(promptId: string): T3Call | null {
    const row = this.query((sql) => sql(ASKED_CALL_SQL).get(promptId));
    if (!row) return null;
    const type = String(row.type);
    const payload = json(row.payload_json) ?? {};
    return { type, tool: str(payload.toolName), label: str(payload.input?.label), text: stepText(type, payload) };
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

  helpers(threadId: string): T3Helper[] {
    const helpers = this.query((sql) =>
      sql(HELPER_ITEMS_SQL)
        .all(threadId)
        .map((row) => {
          const id = String(row.turn_item_id);
          const fields = this.helperItem(id, `${String(row.updated_at)}|${String(row.status)}`, sql);
          const { key: _key, ...rest } = fields;
          return { id, threadId, runId: str(row.run_id), ...rest, status: row.run_status === "rolled_back" ? "stopped" : String(row.status), ordinal: Number(row.ordinal ?? 0) };
        }),
    );
    return helpers.sort(helperOrder).map(({ ordinal: _ordinal, ...helper }) => helper);
  }

  private helperItem(id: string, key: string, sql: (sql: string) => StatementSync): HelperFields {
    const cached = this.helperItems.get(id);
    if (cached && cached.key === key) return cached;
    const fields = helperFields(key, json(sql(ITEM_PAYLOAD_SQL).get(id)?.payload_json) ?? {});
    if (!cached && this.helperItems.size >= CACHED_MAX) this.helperItems.clear();
    this.helperItems.set(id, fields);
    return fields;
  }

  backgroundTaskList(threadId: string): T3BackgroundTask[] {
    const rows = this.query((sql) => sql(BACKGROUND_TASK_LIST_SQL).all(threadId, threadId));
    const seen = new Set<string>();
    const tasks: T3BackgroundTask[] = [];
    for (const row of rows) {
      const roster = json(row.payload_json)?.pendingBackgroundTasks;
      if (!Array.isArray(roster)) continue;
      for (const entry of roster) {
        const taskId = textOrNull(entry?.taskId);
        const kind = String(entry?.kind ?? "");
        if (!taskId || kind === "subagent" || seen.has(taskId)) continue;
        seen.add(taskId);
        tasks.push({ taskId, kind, command: textOrNull(entry.command), description: textOrNull(entry.description) });
      }
    }
    return tasks;
  }

  threadSenders(threadId: string, since: string): T3Sender[] {
    const cached = this.senderRows.get(threadId) ?? [];
    const after = cached.length > 0 ? cached[0]!.ordinal - SENDERS_RESCAN : -1;
    const known = new Map(cached.map((row) => [row.id, row]));
    const rows = this.query((sql) => {
      const items = sql(SENDER_ITEMS_SQL).all(threadId, after);
      const fresh = items.map((item) => {
        const id = String(item.turn_item_id);
        const found = known.get(id);
        if (found) return found;
        const row = sql(SENDER_SQL).get(id);
        return { id, ordinal: Number(item.ordinal), sender: textOrNull(row?.sender), at: String(row?.at ?? "") };
      });
      const ids = new Set(fresh.map((row) => row.id));
      return [...fresh, ...cached.filter((row) => !ids.has(row.id))].sort((a, b) => b.ordinal - a.ordinal).slice(0, SENDERS_KEPT);
    });
    if (!this.senderRows.has(threadId) && this.senderRows.size >= CACHED_MAX) this.senderRows.clear();
    this.senderRows.set(threadId, rows);
    return groupSenders(rows, threadId, since);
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

  origin(runId: string): T3Origin | null {
    const row = this.query((sql) => sql(ORIGIN_SQL).get(runId));
    return row ? { messageId: textOrNull(row.message), continues: textOrNull(row.continues) } : null;
  }

  continuationFacts(run: T3Run): ContinuationFacts {
    return this.query((sql) => {
      const effect = sql(CONTINUATION_EFFECT_SQL).get(`effect:restart-continuation:${run.runId}`);
      const by = sql(CONTINUATION_RUN_SQL).get(run.threadId, run.runId);
      return {
        by: by ? String(by.run_id) : null,
        effect: effect ? { status: String(effect.status), availableAt: String(effect.available_at ?? "") } : null,
        cut: sql(RESTART_CUT_SQL).get(run.runId) !== undefined,
        continues: textOrNull(sql(ORIGIN_SQL).get(run.runId)?.continues) !== null,
        empty: Number(sql(DID_SOMETHING_SQL).get(run.runId, run.runId)?.did ?? 1) === 0,
      };
    });
  }

  steerFate(threadId: string, messageId: string): SteerFate | null {
    const own = this.runForMessage(threadId, messageId);
    if (own && (own.steerInto === null || own.status !== "cancelled")) return "own";
    const row = this.query((sql) => sql(STEER_ITEM_SQL).get(threadId, messageId));
    if (row?.status === "completed") return "read";
    return row?.status === "cancelled" ? "unread" : null;
  }

  readAt(threadId: string, messageId: string): string | null {
    const row = this.query((sql) => sql(STEER_ITEM_SQL).get(threadId, messageId));
    return row?.status === "completed" && typeof row.completed_at === "string" ? row.completed_at : null;
  }

  heldRuns(threadId: string): T3Run[] {
    return this.query((sql) => sql(HELD_RUNS_SQL).all(threadId)).map((row) => this.toRun(row));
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

  projectRoutes(resolveDefault: (id: string, legacy: ModelSelection | null) => ModelSelection | null) {
    return this.query(sql => {
      const hasDefault = sql("SELECT 1 FROM pragma_table_info('projection_projects') WHERE name = 'default_model_selection_json'").get();
      const projects = sql(`SELECT project_id, title, workspace_root, ${hasDefault ? "default_model_selection_json" : "NULL"} AS legacy
        FROM projection_projects WHERE deleted_at IS NULL`).all();
      const defaults = projects.map(row => {
        const selected = resolveDefault(String(row.project_id), selectionOf(json(row.legacy)));
        return { root: String(row.workspace_root), name: String(row.title), instanceId: selected?.instanceId ?? null, model: selected?.model ?? null };
      });
      const threads = sql(`SELECT DISTINCT p.workspace_root AS root, p.title AS name,
          json_extract(t.payload_json, '$.modelSelection.instanceId') AS instance,
          json_extract(t.payload_json, '$.modelSelection.model') AS model
        FROM projection_projects p JOIN orchestration_v2_projection_threads t ON t.project_id = p.project_id
        WHERE p.deleted_at IS NULL AND t.deleted_at IS NULL AND t.archived_at IS NULL AND json_valid(t.payload_json)`).all();
      return defaults.concat(threads.flatMap(({ root, name, instance, model }) =>
        typeof root === "string" && typeof name === "string" && typeof instance === "string" && instance
          ? [{ root, name, instanceId: instance, model: textOrNull(model) }] : []));
    });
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

  didNothing(runId: string): boolean {
    return Number(this.query((sql) => sql(DID_SOMETHING_SQL).get(runId, runId))?.did ?? 1) === 0;
  }

  loginFailure(runId: string): boolean {
    const row = this.query((sql) =>
      sql("SELECT json_extract(payload_json, '$.failure.message') AS message FROM orchestration_v2_projection_turn_items WHERE run_id = ? AND type = 'error' ORDER BY ordinal DESC LIMIT 1").get(runId),
    );
    return typeof row?.message === "string" && row.message.trimStart().startsWith(LOGIN_FAILURE);
  }

  interruptReason(runId: string): string | null {
    const row = this.query((sql) =>
      sql("SELECT json_extract(payload_json, '$.message') AS message FROM orchestration_v2_projection_turn_items WHERE run_id = ? AND type = 'run_interrupt_request' ORDER BY ordinal DESC LIMIT 1").get(runId),
    );
    if (!row) return null;
    return String(row.message ?? "interrupt requested");
  }
}
