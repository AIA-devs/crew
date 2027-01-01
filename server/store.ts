import { DatabaseSync } from "node:sqlite";

export type Role = "andrei" | "agent" | "system";
export type Kind = "text" | "question" | "call" | "notice" | "secret";

export type Message = {
  id: number;
  agentId: string;
  role: Role;
  kind: Kind;
  body: any;
  createdAt: string;
  updatedAt?: string;
  topic?: string | null;
};

export type MessageStamp = { id: number; at: string };

export type AgentRow = {
  id: string;
  name: string;
  current_thread_id: string | null;
  model: string | null;
  reset_requested_at: string | null;
  reset_reason: string | null;
  prepare_run_id: string | null;
  last_nightly_date: string | null;
  read_message_id: number;
  stale: number;
  last_real_turn_at: string | null;
  last_andrei_at: string | null;
  last_keepalive_at: string | null;
  voice_id: string | null;
  alias: string | null;
  persona: string | null;
  pinned_at: string | null;
  delivered_up_to: number | null;
  read_up_to: number | null;
  look: string | null;
  archived_at: string | null;
  sub_provider: string | null;
  created_at: string;
  updated_at: string;
};

export type AgendaRow = { id: number; agentId: string; text: string; task: string | null; createdAt: string; updatedAt: string; doneAt: string | null; doneBy: string | null };

export type TodoRow = { id: number; title: string; createdAt: string; updatedAt: string; doneAt: string | null; createdBy: string | null };

export type PeerMessageRow = { id: number; conversation: number; from: string; to: string; text: string; task: string | null; createdAt: string };

export type ScheduleKind = "reminder" | "watch";

export type ScheduleRow = {
  id: number;
  agentId: string;
  kind: ScheduleKind;
  text: string;
  task: string | null;
  rule: Record<string, unknown> | null;
  check: string | null;
  everyMs: number | null;
  untilAt: string | null;
  nextAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastAt: string | null;
  runs: number;
  lastExit: number | null;
  lastOutput: string | null;
  failStreak: number;
  doneAt: string | null;
  doneBy: string | null;
};

export type ScheduleInput = { agentId: string; kind: ScheduleKind; text: string; task: string | null; rule: Record<string, unknown> | null; check: string | null; everyMs: number | null; untilAt: string | null; nextAt: string };

export type ScheduleUpdate = Partial<{ nextAt: string | null; lastAt: string | null; runs: number; lastExit: number | null; lastOutput: string | null; failStreak: number; doneAt: string | null; doneBy: string | null }>;

export type SubState = "active" | "queued" | "done" | "stopped";

export type SubRow = {
  thread_id: string;
  agent_id: string;
  title: string;
  project_root: string;
  branch: string | null;
  link: string;
  model: string | null;
  state: SubState;
  created_at: string;
  updated_at: string;
  last_run_id: string | null;
  last_run_status: string | null;
  last_handled_run_id: string | null;
  activity_text: string | null;
  activity_at: string | null;
  watchdog_json: string | null;
  task: string | null;
  alias: string | null;
  bg: number;
  linked: number;
  base: string | null;
  worktree_removed_at: string | null;
  provider: string | null;
  pinned: number;
  by_choice: number;
  parked_json: string | null;
};

export type QueueRow = { id: number; agent_id: string; thread_id: string | null; kind: "start" | "send"; payload: Record<string, unknown>; created_at: string };

export type SendRow = {
  run_id: string;
  agent_id: string;
  thread_id: string;
  source: string;
  call_id: string | null;
  payload: Record<string, unknown>;
  created_at: string;
};

export type OutboxRow = {
  id: number;
  agent_id: string;
  text: string;
  source: string;
  call_id: string | null;
  payload: Record<string, unknown>;
  created_at: string;
  thread_id: string | null;
  first_attempt_at: string | null;
  attempts: number;
};

export type ClientFrameRow = { clientId: string; kind: string; agentId: string | null; ack: Record<string, unknown>; createdAt: string };

export type DeviceEnv = "sandbox" | "production";

export type DeviceInput = { deviceId: string; platform: "ios"; env: DeviceEnv; bundleId: string; apnsToken?: string; voipToken?: string; liveActivityToken?: string; liveActivities?: boolean; appVersion?: string };

export type DeviceRow = {
  deviceId: string;
  platform: string;
  env: DeviceEnv;
  bundleId: string;
  apnsToken: string | null;
  voipToken: string | null;
  liveActivityToken: string | null;
  liveActivities: boolean | null;
  appVersion: string | null;
  lastBadge: number | null;
  createdAt: string;
  updatedAt: string;
};

export type LiveCardRow = { env: DeviceEnv; channelId: string | null; startedAt: string | null; lastStartAt: string | null; lastTimestamp: number; content: unknown; devices: string[]; endedAt: string | null };

export type TranscriptState = "pending" | "done" | "failed" | "skipped";
export type TranscriptInfo = { state: TranscriptState; id?: string; name?: string; words?: number; language?: string; speakers?: number; duration?: number; error?: string };
export type FileMedia = { audio: boolean; poster?: boolean; frames?: { count: number; width: number; height: number; size: number; at: number[] } };
export type FileRow = {
  id: string;
  agentId: string;
  name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  transcript: TranscriptInfo | null;
  media: FileMedia | null;
  messageId: number | null;
  createdAt: string;
};

export type MemoryFixRow = { id: number; agentId: string; itemId: string; section: string; file: string; action: "forget" | "correct"; oldText: string; newText: string | null; createdAt: string; doneAt: string | null };

export type MemoryPassState = "queued" | "running" | "done";

export type MemoryTold = "no" | "lines" | "yes";

const TOLD: Record<MemoryTold, number> = { no: 0, yes: 1, lines: 2 };

export type MemoryPassRow = {
  id: number;
  agentId: string;
  afterAt: string;
  upTo: string;
  state: MemoryPassState;
  decisions: boolean;
  threadId: string | null;
  runId: string | null;
  firstRunId: string | null;
  instance: string | null;
  tries: number;
  nextAt: string | null;
  startedAt: string | null;
  doneAt: string | null;
  told: MemoryTold;
  refs: unknown;
  result: unknown;
  error: string | null;
};

export type MemoryPassUpdate = Partial<Omit<MemoryPassRow, "id" | "agentId">>;

export type SteerBody = { items: OutboxRow[]; source: string; callId: string | null; payload: Record<string, any> } | { text: string };

export type SteerRow<T extends SteerBody = SteerBody> = { messageId: string; threadId: string; runId: string; body: T };

export type ForgottenRow = { text: string; now: string | null; at: string };

export type EventRow = { id: number; at: string; kind: string; agentId: string | null; detail: unknown };

export type UsageSampleRow = { at: string; used: number; resetsAt: string | null };

const STEER_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agents(id TEXT PRIMARY KEY, name TEXT, current_thread_id TEXT, model TEXT, reset_requested_at TEXT, reset_reason TEXT, prepare_run_id TEXT, last_nightly_date TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS agent_threads(thread_id TEXT PRIMARY KEY, agent_id TEXT, started_at TEXT, ended_at TEXT, reason TEXT);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, role TEXT, kind TEXT, body_json TEXT, created_at TEXT, updated_at TEXT);
CREATE INDEX IF NOT EXISTS messages_agent_idx ON messages(agent_id, id);
CREATE TABLE IF NOT EXISTS sends(run_id TEXT PRIMARY KEY, agent_id TEXT, thread_id TEXT, source TEXT, call_id TEXT, payload_json TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS subagents(thread_id TEXT PRIMARY KEY, agent_id TEXT, title TEXT, project_root TEXT, branch TEXT, link TEXT, model TEXT, state TEXT, created_at TEXT, updated_at TEXT, last_run_id TEXT, last_run_status TEXT, last_handled_run_id TEXT, activity_text TEXT, activity_at TEXT, watchdog_json TEXT);
CREATE TABLE IF NOT EXISTS processed_runs(run_id TEXT PRIMARY KEY, thread_id TEXT, handled_at TEXT);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, kind TEXT, agent_id TEXT, detail_json TEXT);
CREATE INDEX IF NOT EXISTS events_kind_idx ON events(kind, id);
CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, text TEXT, source TEXT, call_id TEXT, payload_json TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS outbox_agent_idx ON outbox(agent_id, id);
CREATE INDEX IF NOT EXISTS messages_agent_role_idx ON messages(agent_id, role, id);
CREATE INDEX IF NOT EXISTS messages_agent_kind_idx ON messages(agent_id, kind, id);
CREATE INDEX IF NOT EXISTS messages_status_idx ON messages(agent_id, kind, json_extract(body_json, '$.status'));
CREATE INDEX IF NOT EXISTS messages_call_idx ON messages(json_extract(body_json, '$.callId')) WHERE kind = 'call';
CREATE INDEX IF NOT EXISTS messages_via_idx ON messages(agent_id, role, json_extract(body_json, '$.via'), id) WHERE kind = 'text';
CREATE INDEX IF NOT EXISTS agent_threads_agent_idx ON agent_threads(agent_id);
CREATE INDEX IF NOT EXISTS subagents_agent_idx ON subagents(agent_id, state);
CREATE TABLE IF NOT EXISTS client_frames(client_id TEXT PRIMARY KEY, kind TEXT, agent_id TEXT, ack_json TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS client_frames_created_idx ON client_frames(created_at);
CREATE TABLE IF NOT EXISTS subagent_queue(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, thread_id TEXT, kind TEXT, payload_json TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS subagent_queue_agent_idx ON subagent_queue(agent_id, id);
CREATE INDEX IF NOT EXISTS events_agent_kind_idx ON events(agent_id, kind, at);
CREATE TABLE IF NOT EXISTS devices(device_id TEXT PRIMARY KEY, platform TEXT, env TEXT, bundle_id TEXT, apns_token TEXT, voip_token TEXT, app_version TEXT, last_badge INTEGER, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value_json TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS live_cards(env TEXT PRIMARY KEY, channel_id TEXT, started_at TEXT, last_start_at TEXT, last_timestamp INTEGER, content_json TEXT, devices_json TEXT, ended_at TEXT);
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, agent_id TEXT, name TEXT, mime TEXT, size INTEGER, width INTEGER, height INTEGER, message_id INTEGER, created_at TEXT);
CREATE INDEX IF NOT EXISTS files_unused_idx ON files(created_at) WHERE message_id IS NULL;
CREATE TABLE IF NOT EXISTS agenda(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, text TEXT, task TEXT, created_at TEXT, updated_at TEXT, done_at TEXT, done_by TEXT);
CREATE INDEX IF NOT EXISTS agenda_agent_idx ON agenda(agent_id, done_at, id);
CREATE TABLE IF NOT EXISTS todos(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, created_at TEXT, updated_at TEXT, done_at TEXT, created_by TEXT);
CREATE INDEX IF NOT EXISTS todos_done_idx ON todos(done_at, id);
CREATE TABLE IF NOT EXISTS memory_fixes(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, item_id TEXT, section TEXT, file TEXT, action TEXT, old_text TEXT, new_text TEXT, created_at TEXT, done_at TEXT);
CREATE INDEX IF NOT EXISTS memory_fixes_agent_idx ON memory_fixes(agent_id, done_at, id);
CREATE TABLE IF NOT EXISTS memory_passes(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, after_at TEXT, up_to TEXT, state TEXT, decisions INTEGER NOT NULL DEFAULT 0, thread_id TEXT, run_id TEXT, first_run_id TEXT, instance TEXT, tries INTEGER NOT NULL DEFAULT 0, next_at TEXT, started_at TEXT, done_at TEXT, told INTEGER NOT NULL DEFAULT 1, refs_json TEXT, result_json TEXT, error TEXT);
CREATE INDEX IF NOT EXISTS memory_passes_agent_idx ON memory_passes(agent_id, up_to);
CREATE INDEX IF NOT EXISTS memory_passes_state_idx ON memory_passes(state, after_at);
CREATE TABLE IF NOT EXISTS memory_forgotten(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, text TEXT, now_text TEXT, at TEXT);
CREATE INDEX IF NOT EXISTS memory_forgotten_agent_idx ON memory_forgotten(agent_id, id);
CREATE INDEX IF NOT EXISTS sends_agent_idx ON sends(agent_id, created_at);
CREATE TABLE IF NOT EXISTS steers(message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, body_json TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS steers_run_idx ON steers(run_id);
CREATE INDEX IF NOT EXISTS messages_agent_time_idx ON messages(agent_id, created_at);
CREATE TABLE IF NOT EXISTS schedules(id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT, kind TEXT, text TEXT, task TEXT, rule_json TEXT, check_cmd TEXT, every_ms INTEGER, until_at TEXT, next_at TEXT, created_at TEXT, updated_at TEXT, last_at TEXT, runs INTEGER NOT NULL DEFAULT 0, last_exit INTEGER, last_output TEXT, fail_streak INTEGER NOT NULL DEFAULT 0, done_at TEXT, done_by TEXT);
CREATE INDEX IF NOT EXISTS schedules_agent_idx ON schedules(agent_id, done_at, id);
CREATE INDEX IF NOT EXISTS schedules_due_idx ON schedules(done_at, next_at);
CREATE TABLE IF NOT EXISTS peer_messages(id INTEGER PRIMARY KEY AUTOINCREMENT, conversation INTEGER, from_agent TEXT, to_agent TEXT, text TEXT, task TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS peer_messages_conversation_idx ON peer_messages(conversation, id);
CREATE INDEX IF NOT EXISTS peer_messages_from_idx ON peer_messages(from_agent, created_at);
CREATE INDEX IF NOT EXISTS peer_messages_to_idx ON peer_messages(to_agent, created_at);
CREATE TABLE IF NOT EXISTS rule_texts(agent_id TEXT, version TEXT, text TEXT, created_at TEXT, PRIMARY KEY(agent_id, version));
CREATE TABLE IF NOT EXISTS usage_samples(meter TEXT, at TEXT, used REAL, resets_at TEXT);
CREATE INDEX IF NOT EXISTS usage_samples_meter_idx ON usage_samples(meter, at);
`;

const AFTER_MIGRATIONS = `
CREATE INDEX IF NOT EXISTS messages_topic_idx ON messages(agent_id, topic, id);
CREATE INDEX IF NOT EXISTS subagents_alias_idx ON subagents(alias);
`;

const MIGRATIONS: [table: string, column: string, ddl: string][] = [
  ["agents", "read_message_id", "ALTER TABLE agents ADD COLUMN read_message_id INTEGER NOT NULL DEFAULT 0"],
  ["outbox", "thread_id", "ALTER TABLE outbox ADD COLUMN thread_id TEXT"],
  ["outbox", "first_attempt_at", "ALTER TABLE outbox ADD COLUMN first_attempt_at TEXT"],
  ["outbox", "attempts", "ALTER TABLE outbox ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0"],
  ["messages", "topic", "ALTER TABLE messages ADD COLUMN topic TEXT"],
  ["subagents", "task", "ALTER TABLE subagents ADD COLUMN task TEXT"],
  ["subagents", "alias", "ALTER TABLE subagents ADD COLUMN alias TEXT"],
  ["subagents", "bg", "ALTER TABLE subagents ADD COLUMN bg INTEGER NOT NULL DEFAULT 0"],
  ["subagents", "linked", "ALTER TABLE subagents ADD COLUMN linked INTEGER NOT NULL DEFAULT 0"],
  ["subagents", "base", "ALTER TABLE subagents ADD COLUMN base TEXT"],
  ["subagents", "worktree_removed_at", "ALTER TABLE subagents ADD COLUMN worktree_removed_at TEXT"],
  ["agents", "stale", "ALTER TABLE agents ADD COLUMN stale INTEGER NOT NULL DEFAULT 0"],
  ["agents", "last_real_turn_at", "ALTER TABLE agents ADD COLUMN last_real_turn_at TEXT"],
  ["agents", "last_andrei_at", "ALTER TABLE agents ADD COLUMN last_andrei_at TEXT"],
  ["agents", "last_keepalive_at", "ALTER TABLE agents ADD COLUMN last_keepalive_at TEXT"],
  ["agents", "voice_id", "ALTER TABLE agents ADD COLUMN voice_id TEXT"],
  ["agents", "alias", "ALTER TABLE agents ADD COLUMN alias TEXT"],
  ["agents", "persona", "ALTER TABLE agents ADD COLUMN persona TEXT"],
  ["agents", "pinned_at", "ALTER TABLE agents ADD COLUMN pinned_at TEXT"],
  ["agents", "delivered_up_to", "ALTER TABLE agents ADD COLUMN delivered_up_to INTEGER"],
  ["agents", "read_up_to", "ALTER TABLE agents ADD COLUMN read_up_to INTEGER"],
  ["agents", "look", "ALTER TABLE agents ADD COLUMN look TEXT"],
  ["agents", "archived_at", "ALTER TABLE agents ADD COLUMN archived_at TEXT"],
  ["agents", "sub_provider", "ALTER TABLE agents ADD COLUMN sub_provider TEXT"],
  ["subagents", "provider", "ALTER TABLE subagents ADD COLUMN provider TEXT"],
  ["subagents", "pinned", "ALTER TABLE subagents ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0"],
  [
    "subagents",
    "by_choice",
    `ALTER TABLE subagents ADD COLUMN by_choice INTEGER NOT NULL DEFAULT 0;
     UPDATE subagents SET by_choice = 1 WHERE pinned = 1 AND state IN ('active', 'queued') AND provider = (
       SELECT json_extract(detail_json, '$.provider') FROM events
       WHERE kind = 'sub-provider' AND events.agent_id = subagents.agent_id AND at <= subagents.created_at ORDER BY id DESC LIMIT 1)`,
  ],
  ["subagents", "parked_json", "ALTER TABLE subagents ADD COLUMN parked_json TEXT"],
  ["devices", "live_activity_token", "ALTER TABLE devices ADD COLUMN live_activity_token TEXT"],
  ["devices", "live_activities", "ALTER TABLE devices ADD COLUMN live_activities INTEGER"],
  ["files", "duration", "ALTER TABLE files ADD COLUMN duration REAL"],
  ["files", "transcript_json", "ALTER TABLE files ADD COLUMN transcript_json TEXT"],
  ["files", "media_json", "ALTER TABLE files ADD COLUMN media_json TEXT"],
  ["agent_threads", "rules", "ALTER TABLE agent_threads ADD COLUMN rules TEXT"],
  ["agent_threads", "recent", "ALTER TABLE agent_threads ADD COLUMN recent TEXT"],
];

const RULE_TEXTS_KEPT = 10;

function parse(json: unknown): any {
  if (typeof json !== "string") return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export class Store {
  readonly db: DatabaseSync;
  private readonly clock: () => Date;

  constructor(path: string, clock: () => Date = () => new Date()) {
    this.clock = clock;
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    for (const [table, column, ddl] of MIGRATIONS) {
      const columns = this.db.prepare(`PRAGMA table_info(${table})`).all().map((row) => String(row.name));
      if (!columns.includes(column)) this.db.exec(ddl);
    }
    this.db.exec(AFTER_MIGRATIONS);
  }

  now(): string {
    return this.clock().toISOString();
  }

  close(): void {
    try {
      this.db.close();
    } catch {}
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  ensureAgent(id: string, name: string): AgentRow {
    const now = this.now();
    this.db
      .prepare("INSERT INTO agents(id, name, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name")
      .run(id, name, now, now);
    return this.agent(id)!;
  }

  archivedAgents(): AgentRow[] {
    return this.db.prepare("SELECT * FROM agents WHERE archived_at IS NOT NULL ORDER BY archived_at DESC, id").all() as unknown as AgentRow[];
  }

  agent(id: string): AgentRow | null {
    const row = this.db.prepare("SELECT * FROM agents WHERE id = ?").get(id);
    return row ? (row as unknown as AgentRow) : null;
  }

  updateAgent(id: string, fields: Partial<Omit<AgentRow, "id" | "created_at">>): void {
    const keys = Object.keys(fields);
    if (keys.length === 0) return;
    const sets = keys.map((key) => `${key} = ?`).join(", ");
    const values = keys.map((key) => (fields as Record<string, string | number | null>)[key] ?? null);
    this.db.prepare(`UPDATE agents SET ${sets}, updated_at = ? WHERE id = ?`).run(...values, this.now(), id);
  }

  advanceTicks(id: string, delivered: number | null, read: number | null): boolean {
    const row = this.agent(id);
    if (!row) return false;
    const readUpTo = read !== null && read > (row.read_up_to ?? 0) ? read : row.read_up_to;
    const floor = Math.max(delivered ?? 0, readUpTo ?? 0);
    const deliveredUpTo = floor > (row.delivered_up_to ?? 0) ? floor : row.delivered_up_to;
    if (deliveredUpTo === row.delivered_up_to && readUpTo === row.read_up_to) return false;
    this.updateAgent(id, { delivered_up_to: deliveredUpTo, read_up_to: readUpTo });
    return true;
  }

  addAgentThread(threadId: string, agentId: string, reason: string, rules: string | null = null): void {
    this.db
      .prepare("INSERT OR REPLACE INTO agent_threads(thread_id, agent_id, started_at, ended_at, reason, rules) VALUES (?, ?, ?, NULL, ?, ?)")
      .run(threadId, agentId, this.now(), reason, rules);
  }

  reopenAgentThread(threadId: string, reason: string): void {
    this.db.prepare("UPDATE agent_threads SET ended_at = NULL, reason = COALESCE(reason, '') || ' → ' || ? WHERE thread_id = ?").run(reason, threadId);
  }

  agentThreadRules(threadId: string): string | null {
    const row = this.db.prepare("SELECT rules FROM agent_threads WHERE thread_id = ?").get(threadId);
    return row?.rules ? String(row.rules) : null;
  }

  setAgentThreadRules(threadId: string, rules: string | null): void {
    this.db.prepare("UPDATE agent_threads SET rules = ? WHERE thread_id = ?").run(rules, threadId);
  }

  agentThreadRecent(threadId: string): string | null {
    const row = this.db.prepare("SELECT recent FROM agent_threads WHERE thread_id = ?").get(threadId);
    return typeof row?.recent === "string" ? row.recent : null;
  }

  setAgentThreadRecent(threadId: string, recent: string | null): void {
    this.db.prepare("UPDATE agent_threads SET recent = ? WHERE thread_id = ?").run(recent, threadId);
  }

  ruleText(agentId: string, version: string): string | null {
    const row = this.db.prepare("SELECT text FROM rule_texts WHERE agent_id = ? AND version = ?").get(agentId, version);
    return typeof row?.text === "string" ? row.text : null;
  }

  saveRuleText(agentId: string, version: string, text: string): void {
    this.db.prepare("INSERT OR REPLACE INTO rule_texts(agent_id, version, text, created_at) VALUES (?, ?, ?, ?)").run(agentId, version, text, this.now());
    this.db
      .prepare("DELETE FROM rule_texts WHERE agent_id = ? AND version <> ? AND version NOT IN (SELECT rules FROM agent_threads WHERE agent_id = ? AND rules IS NOT NULL ORDER BY started_at DESC LIMIT ?)")
      .run(agentId, version, agentId, RULE_TEXTS_KEPT);
  }

  endAgentThread(threadId: string, reason: string): void {
    this.db
      .prepare("UPDATE agent_threads SET ended_at = ?, reason = COALESCE(reason, '') || ' → ' || ? WHERE thread_id = ? AND ended_at IS NULL")
      .run(this.now(), reason, threadId);
  }

  firstMessageOf(threadId: string): number | null {
    const row = this.db.prepare("SELECT payload_json FROM sends WHERE thread_id = ? ORDER BY created_at, rowid LIMIT 1").get(threadId);
    const id = Number(parse(row?.payload_json)?.messageId);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  agentThreadStartedAt(threadId: string): string | null {
    const row = this.db.prepare("SELECT started_at FROM agent_threads WHERE thread_id = ?").get(threadId);
    return row?.started_at ? String(row.started_at) : null;
  }

  crewThreadIds(): string[] {
    const rows = this.db
      .prepare("SELECT current_thread_id AS id FROM agents WHERE current_thread_id IS NOT NULL UNION SELECT thread_id FROM agent_threads UNION SELECT thread_id FROM subagents WHERE linked = 0")
      .all();
    return rows.map((row) => String(row.id));
  }

  threadOwners(): Map<string, string> {
    const rows = this.db.prepare("SELECT thread_id AS thread, agent_id AS agent FROM agent_threads UNION ALL SELECT current_thread_id, id FROM agents WHERE current_thread_id IS NOT NULL").all();
    return new Map(rows.map((row) => [String(row.thread), String(row.agent)]));
  }

  agentForThread(threadId: string): string | null {
    const current = this.db.prepare("SELECT id FROM agents WHERE current_thread_id = ?").get(threadId);
    if (current) return String(current.id);
    const past = this.db.prepare("SELECT agent_id FROM agent_threads WHERE thread_id = ?").get(threadId);
    return past ? String(past.agent_id) : null;
  }

  private toMessage(row: Record<string, unknown>): Message {
    return {
      id: Number(row.id),
      agentId: String(row.agent_id),
      role: String(row.role) as Role,
      kind: String(row.kind) as Kind,
      body: parse(row.body_json) ?? {},
      createdAt: String(row.created_at),
      ...(row.updated_at == null || row.updated_at === row.created_at ? {} : { updatedAt: String(row.updated_at) }),
      topic: row.topic == null ? null : String(row.topic),
    };
  }

  addMessage(agentId: string, role: Role, kind: Kind, body: unknown, topic: string | null = null): Message {
    const now = this.now();
    const result = this.db
      .prepare("INSERT INTO messages(agent_id, role, kind, body_json, created_at, updated_at, topic) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(agentId, role, kind, JSON.stringify(body), now, now, topic);
    return this.message(Number(result.lastInsertRowid))!;
  }

  updateMessage(id: number, body: unknown): Message | null {
    this.db.prepare("UPDATE messages SET body_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(body), this.now(), id);
    return this.message(id);
  }

  message(id: number): Message | null {
    const row = this.db.prepare("SELECT * FROM messages WHERE id = ?").get(id);
    return row ? this.toMessage(row) : null;
  }

  messageOfClient(agentId: string, clientId: string): Message | null {
    const row = this.db.prepare("SELECT * FROM messages WHERE agent_id = ? AND role = 'andrei' AND kind = 'text' AND json_extract(body_json, '$.clientId') = ? ORDER BY id DESC LIMIT 1").get(agentId, clientId);
    return row ? this.toMessage(row) : null;
  }

  recentMessages(agentId: string, limit: number): Message[] {
    return this.db
      .prepare("SELECT * FROM (SELECT * FROM messages WHERE agent_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id ASC")
      .all(agentId, limit)
      .map((row) => this.toMessage(row));
  }

  recentStamps(agentId: string, limit: number): MessageStamp[] {
    return this.db
      .prepare("SELECT id, COALESCE(updated_at, created_at) AS at FROM messages WHERE agent_id = ? ORDER BY id DESC LIMIT ?")
      .all(agentId, limit)
      .map((row) => ({ id: Number(row.id), at: String(row.at) }))
      .reverse();
  }

  shownMessages(agentId: string): Message[] {
    return this.db
      .prepare("SELECT * FROM messages WHERE agent_id = ? AND role != 'system' AND NOT (kind = 'text' AND json_extract(body_json, '$.via') IS 'call') ORDER BY id")
      .all(agentId)
      .map((row) => this.toMessage(row));
  }

  messagesBeside(agentId: string, side: "before" | "after", id: number, limit: number): Message[] {
    const where = "agent_id = ? AND NOT (kind = 'text' AND json_extract(body_json, '$.via') IS 'call')";
    const sql = side === "before" ? `SELECT * FROM (SELECT * FROM messages WHERE ${where} AND id < ? ORDER BY id DESC LIMIT ?) ORDER BY id` : `SELECT * FROM messages WHERE ${where} AND id > ? ORDER BY id LIMIT ?`;
    return this.db
      .prepare(sql)
      .all(agentId, id, limit)
      .map((row) => this.toMessage(row));
  }

  messagesBetween(agentId: string, after: string, upTo: string): Message[] {
    return this.db
      .prepare("SELECT * FROM messages WHERE agent_id = ? AND created_at > ? AND created_at <= ? ORDER BY id")
      .all(agentId, after, upTo)
      .map((row) => this.toMessage(row));
  }

  lastCallBefore(agentId: string, at: string): Message | null {
    const row = this.db.prepare("SELECT * FROM messages WHERE agent_id = ? AND kind = 'call' AND created_at <= ? ORDER BY id DESC LIMIT 1").get(agentId, at);
    return row ? this.toMessage(row) : null;
  }

  otherAgents(agentId: string): string[] {
    return this.db.prepare("SELECT id FROM agents WHERE id <> ? ORDER BY id").all(agentId).map((row) => String(row.id));
  }

  ownerWords(agentId: string, since = ""): { at: string; text: string }[] {
    const rows = this.db
      .prepare(
        `SELECT created_at AS at, json_extract(body_json, '$.text') AS text FROM messages WHERE agent_id = ? AND role = 'andrei' AND kind = 'text' AND created_at > ?
         UNION ALL SELECT coalesce(json_extract(body_json, '$.answeredAt'), created_at), json_extract(body_json, '$.answer') FROM messages WHERE agent_id = ? AND kind = 'question' AND json_extract(body_json, '$.status') = 'answered' AND created_at > ?
         UNION ALL SELECT coalesce(json_extract(line.value, '$.at'), created_at), json_extract(line.value, '$.text') FROM messages, json_each(body_json, '$.transcript') AS line WHERE agent_id = ? AND kind = 'call' AND json_extract(line.value, '$.who') = 'andrei' AND created_at > ?
         UNION ALL SELECT created_at, new_text FROM memory_fixes WHERE agent_id = ? AND created_at > ?
         ORDER BY at`,
      )
      .all(agentId, since, agentId, since, agentId, since, agentId, since);
    return rows.map((row) => ({ at: String(row.at), text: String(row.text ?? "") })).filter((item) => item.text.trim());
  }

  findQuestion(agentId: string, questionId: string): Message | null {
    const numeric = /^q(\d+)$/.exec(questionId);
    if (numeric) {
      const direct = this.message(Number(numeric[1]));
      if (direct && direct.agentId === agentId && direct.kind === "question" && direct.body.questionId === questionId) return direct;
    }
    const row = this.db
      .prepare("SELECT * FROM messages WHERE agent_id = ? AND kind = 'question' AND json_extract(body_json, '$.questionId') = ?")
      .get(agentId, questionId);
    return row ? this.toMessage(row) : null;
  }

  openQuestions(agentId: string): Message[] {
    return this.db
      .prepare("SELECT * FROM messages WHERE agent_id = ? AND kind = 'question' AND json_extract(body_json, '$.status') = 'open' ORDER BY id")
      .all(agentId)
      .map((row) => this.toMessage(row));
  }

  pendingSecrets(): Message[] {
    return this.db
      .prepare("SELECT * FROM messages WHERE kind = 'secret' AND json_extract(body_json, '$.status') = 'pending' ORDER BY id")
      .all()
      .map((row) => this.toMessage(row));
  }

  pendingSecretCount(agentId: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND kind = 'secret' AND json_extract(body_json, '$.status') = 'pending'").get(agentId);
    return Number(row?.n ?? 0);
  }

  findCall(callId: string): Message | null {
    const row = this.db.prepare("SELECT * FROM messages WHERE kind = 'call' AND json_extract(body_json, '$.callId') = ?").get(callId);
    return row ? this.toMessage(row) : null;
  }

  callsWithStatus(agentId: string, statuses: string[]): Message[] {
    const stmt = this.db.prepare("SELECT * FROM messages WHERE agent_id = ? AND kind = 'call' AND json_extract(body_json, '$.status') = ?");
    return statuses
      .flatMap((status) => stmt.all(agentId, status))
      .map((row) => this.toMessage(row))
      .sort((a, b) => a.id - b.id);
  }

  countCalls(agentId: string, status: string, afterId = 0): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND kind = 'call' AND json_extract(body_json, '$.status') = ? AND id > ?").get(agentId, status, afterId);
    return Number(row?.n ?? 0);
  }

  openQuestionCount(agentId: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND kind = 'question' AND json_extract(body_json, '$.status') = 'open'").get(agentId);
    return Number(row?.n ?? 0);
  }

  lastMessageId(agentId: string): number {
    const row = this.db.prepare("SELECT MAX(id) AS id FROM messages WHERE agent_id = ?").get(agentId);
    return Number(row?.id ?? 0);
  }

  lastMessageAt(agentId: string): string | null {
    const stmt = this.db.prepare("SELECT id, created_at FROM messages WHERE agent_id = ? AND role = ? ORDER BY id DESC LIMIT 1");
    const rows = [stmt.get(agentId, "andrei"), stmt.get(agentId, "agent")].filter((row) => row !== undefined);
    const newest = rows.sort((a, b) => Number(b!.id) - Number(a!.id))[0];
    return newest ? String(newest.created_at) : null;
  }

  lastAndreiAt(agentId: string): string | null {
    const row = this.db.prepare("SELECT created_at AS at FROM messages WHERE agent_id = ? AND role = 'andrei' ORDER BY id DESC LIMIT 1").get(agentId);
    return row?.at ? String(row.at) : null;
  }

  unread(agentId: string, afterId: number): number {
    const all = this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND role = 'agent' AND id > ?").get(agentId, afterId);
    const hidden = this.db
      .prepare("SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND role = 'agent' AND kind = 'text' AND json_extract(body_json, '$.via') = 'call' AND id > ?")
      .get(agentId, afterId);
    return Number(all?.n ?? 0) - Number(hidden?.n ?? 0);
  }

  addSend(row: Omit<SendRow, "created_at">): void {
    this.db
      .prepare("INSERT OR REPLACE INTO sends(run_id, agent_id, thread_id, source, call_id, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(row.run_id, row.agent_id, row.thread_id, row.source, row.call_id, JSON.stringify(row.payload ?? {}), this.now());
  }

  send(runId: string): SendRow | null {
    const row = this.db.prepare("SELECT * FROM sends WHERE run_id = ?").get(runId);
    return row ? this.toSend(row) : null;
  }

  sendsBetween(agentId: string, after: string, upTo: string): SendRow[] {
    return this.db
      .prepare("SELECT * FROM sends WHERE agent_id = ? AND created_at > ? AND created_at <= ? ORDER BY created_at, rowid")
      .all(agentId, after, upTo)
      .map((row) => this.toSend(row));
  }

  private toSend(row: Record<string, unknown>): SendRow {
    return {
      run_id: String(row.run_id),
      agent_id: String(row.agent_id),
      thread_id: String(row.thread_id),
      source: String(row.source),
      call_id: row.call_id == null ? null : String(row.call_id),
      payload: parse(row.payload_json) ?? {},
      created_at: String(row.created_at),
    };
  }

  addSteer(row: SteerRow): void {
    this.db.prepare("DELETE FROM steers WHERE created_at < ?").run(new Date(Date.parse(this.now()) - STEER_KEEP_MS).toISOString());
    this.db.prepare("INSERT OR REPLACE INTO steers(message_id, thread_id, run_id, body_json, created_at) VALUES (?, ?, ?, ?, ?)").run(row.messageId, row.threadId, row.runId, JSON.stringify(row.body), this.now());
  }

  steers(runId: string): SteerRow[] {
    return this.db.prepare("SELECT * FROM steers WHERE run_id = ? ORDER BY created_at, rowid").all(runId).map((row) => this.toSteer(row));
  }

  steer(messageId: string): SteerRow | null {
    const row = this.db.prepare("SELECT * FROM steers WHERE message_id = ?").get(messageId);
    return row ? this.toSteer(row) : null;
  }

  private toSteer(row: Record<string, unknown>): SteerRow {
    return { messageId: String(row.message_id), threadId: String(row.thread_id), runId: String(row.run_id), body: parse(row.body_json) };
  }

  moveSteer(messageId: string, runId: string): void {
    this.db.prepare("UPDATE steers SET run_id = ? WHERE message_id = ?").run(runId, messageId);
  }

  dropSteer(messageId: string): void {
    this.db.prepare("DELETE FROM steers WHERE message_id = ?").run(messageId);
  }

  sentToCall(agentId: string, callId: string): boolean {
    return this.db.prepare("SELECT 1 AS x FROM sends WHERE agent_id = ? AND call_id = ? LIMIT 1").get(agentId, callId) !== undefined;
  }

  transferTurns(since: string, marker: string): { agentId: string; callId: string; text: string }[] {
    return this.db
      .prepare(
        "SELECT agent_id, call_id, json_extract(payload_json, '$.text') AS text, created_at FROM sends WHERE source = 'andrei-call' AND call_id IS NOT NULL AND created_at >= ? AND instr(json_extract(payload_json, '$.text'), ?) > 0 UNION ALL SELECT agent_id, call_id, text, created_at FROM outbox WHERE source = 'andrei-call' AND call_id IS NOT NULL AND created_at >= ? AND instr(text, ?) > 0 ORDER BY created_at",
      )
      .all(since, marker, since, marker)
      .map((row) => ({ agentId: String(row.agent_id), callId: String(row.call_id), text: String(row.text) }));
  }

  enqueue(agentId: string, text: string, source: string, callId: string | null, payload: Record<string, unknown>): number {
    const result = this.db
      .prepare("INSERT INTO outbox(agent_id, text, source, call_id, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(agentId, text, source, callId, JSON.stringify(payload), this.now());
    return Number(result.lastInsertRowid);
  }

  private toOutbox(row: Record<string, unknown>): OutboxRow {
    return {
      id: Number(row.id),
      agent_id: String(row.agent_id),
      text: String(row.text),
      source: String(row.source),
      call_id: row.call_id == null ? null : String(row.call_id),
      payload: parse(row.payload_json) ?? {},
      created_at: String(row.created_at),
      thread_id: row.thread_id == null ? null : String(row.thread_id),
      first_attempt_at: row.first_attempt_at == null ? null : String(row.first_attempt_at),
      attempts: Number(row.attempts ?? 0),
    };
  }

  outbox(agentId: string): OutboxRow[] {
    return this.db
      .prepare("SELECT * FROM outbox WHERE agent_id = ? ORDER BY id")
      .all(agentId)
      .map((row) => this.toOutbox(row));
  }

  firstOutbox(agentId: string): OutboxRow | null {
    const row = this.db.prepare("SELECT * FROM outbox WHERE agent_id = ? ORDER BY id LIMIT 1").get(agentId);
    return row ? this.toOutbox(row) : null;
  }

  outboxSize(agentId: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE agent_id = ?").get(agentId);
    return Number(row?.n ?? 0);
  }

  outboxAttempted(threadId: string): boolean {
    return this.db.prepare("SELECT 1 AS x FROM outbox WHERE thread_id = ? AND attempts > 0 LIMIT 1").get(threadId) !== undefined;
  }

  markAttempt(id: number, threadId: string, firstAttemptAt: string): void {
    this.db.prepare("UPDATE outbox SET thread_id = ?, first_attempt_at = COALESCE(first_attempt_at, ?), attempts = attempts + 1 WHERE id = ?").run(threadId, firstAttemptAt, id);
  }

  updateOutbox(id: number, text: string, payload: Record<string, unknown>): void {
    this.db.prepare("UPDATE outbox SET text = ?, payload_json = ? WHERE id = ?").run(text, JSON.stringify(payload), id);
  }

  heldOutbox(): OutboxRow[] {
    return this.db
      .prepare("SELECT * FROM outbox WHERE json_array_length(payload_json, '$.transcribing') > 0 ORDER BY id")
      .all()
      .map((row) => this.toOutbox(row));
  }

  dequeue(id: number): void {
    this.db.prepare("DELETE FROM outbox WHERE id = ?").run(id);
  }

  clientFrame(clientId: string): ClientFrameRow | null {
    const row = this.db.prepare("SELECT * FROM client_frames WHERE client_id = ?").get(clientId);
    if (!row) return null;
    return { clientId: String(row.client_id), kind: String(row.kind), agentId: row.agent_id == null ? null : String(row.agent_id), ack: parse(row.ack_json) ?? {}, createdAt: String(row.created_at) };
  }

  addClientFrame(clientId: string, kind: string, agentId: string | null, ack: Record<string, unknown>): void {
    this.db.prepare("INSERT OR IGNORE INTO client_frames(client_id, kind, agent_id, ack_json, created_at) VALUES (?, ?, ?, ?, ?)").run(clientId, kind, agentId, JSON.stringify(ack), this.now());
  }

  updateClientFrame(clientId: string, ack: Record<string, unknown>): void {
    this.db.prepare("UPDATE client_frames SET ack_json = ? WHERE client_id = ?").run(JSON.stringify(ack), clientId);
  }

  deleteClientFrame(clientId: string): void {
    this.db.prepare("DELETE FROM client_frames WHERE client_id = ?").run(clientId);
  }

  pruneClientFrames(before: string): void {
    this.db.prepare("DELETE FROM client_frames WHERE created_at < ?").run(before);
  }

  addSub(row: Omit<SubRow, "created_at" | "updated_at" | "last_run_id" | "last_run_status" | "last_handled_run_id" | "activity_text" | "activity_at" | "watchdog_json" | "task" | "alias" | "bg" | "linked" | "base" | "worktree_removed_at" | "provider" | "pinned" | "by_choice" | "parked_json"> & Partial<SubRow>): SubRow {
    const now = this.now();
    this.db
      .prepare(
        "INSERT INTO subagents(thread_id, agent_id, title, project_root, branch, link, model, state, created_at, updated_at, last_run_id, last_run_status, last_handled_run_id, activity_text, activity_at, watchdog_json, task, alias, bg, linked, base, provider, pinned, by_choice) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        row.thread_id,
        row.agent_id,
        row.title,
        row.project_root,
        row.branch,
        row.link,
        row.model,
        row.state,
        now,
        now,
        row.last_run_id ?? null,
        row.last_run_status ?? null,
        null,
        row.activity_text ?? null,
        row.activity_at ?? null,
        null,
        row.task ?? null,
        row.alias ?? null,
        row.bg ?? 0,
        row.linked ?? 0,
        row.base ?? null,
        row.provider ?? null,
        row.pinned ?? 0,
        row.by_choice ?? 0,
      );
    return this.sub(row.thread_id)!;
  }

  subByAlias(alias: string): SubRow | null {
    const row = this.db.prepare("SELECT * FROM subagents WHERE alias = ?").get(alias);
    return row ? (row as unknown as SubRow) : null;
  }

  renameSub(oldId: string, newId: string): void {
    this.tx(() => {
      this.db.prepare("UPDATE subagents SET thread_id = ?, alias = COALESCE(alias, ?), updated_at = ? WHERE thread_id = ?").run(newId, oldId, this.now(), oldId);
      this.db.prepare("UPDATE subagent_queue SET thread_id = ? WHERE thread_id = ?").run(newId, oldId);
    });
  }

  enqueueSub(agentId: string, threadId: string | null, kind: "start" | "send", payload: Record<string, unknown>): number {
    const result = this.db
      .prepare("INSERT INTO subagent_queue(agent_id, thread_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(agentId, threadId, kind, JSON.stringify(payload), this.now());
    return Number(result.lastInsertRowid);
  }

  subQueue(agentId: string): QueueRow[] {
    return this.db
      .prepare("SELECT * FROM subagent_queue WHERE agent_id = ? ORDER BY id")
      .all(agentId)
      .map((row) => ({
        id: Number(row.id),
        agent_id: String(row.agent_id),
        thread_id: row.thread_id == null ? null : String(row.thread_id),
        kind: String(row.kind) as "start" | "send",
        payload: parse(row.payload_json) ?? {},
        created_at: String(row.created_at),
      }));
  }

  dequeueSub(ids: number[]): void {
    const stmt = this.db.prepare("DELETE FROM subagent_queue WHERE id = ?");
    for (const id of ids) stmt.run(id);
  }

  dropSubQueue(threadId: string): void {
    this.db.prepare("DELETE FROM subagent_queue WHERE thread_id = ?").run(threadId);
  }

  queuedFor(threadId: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM subagent_queue WHERE thread_id = ?").get(threadId);
    return Number(row?.n ?? 0);
  }

  setTopic(ids: number[], topic: string): void {
    const stmt = this.db.prepare("UPDATE messages SET topic = ? WHERE id = ? AND topic IS NULL");
    for (const id of ids) stmt.run(topic, id);
  }

  recall(agentId: string, topic: string, limit: number): Message[] {
    return this.db
      .prepare("SELECT * FROM (SELECT * FROM messages WHERE agent_id = ? AND topic = ? AND kind IN ('text', 'question', 'call') ORDER BY id DESC LIMIT ?) ORDER BY id ASC")
      .all(agentId, topic, limit)
      .map((row) => this.toMessage(row));
  }

  eventsSince(agentId: string, kind: string, since: string | null): EventRow[] {
    return this.db
      .prepare("SELECT * FROM events WHERE agent_id = ? AND kind = ? AND at > ? ORDER BY id")
      .all(agentId, kind, since ?? "")
      .map((row) => ({ id: Number(row.id), at: String(row.at), kind: String(row.kind), agentId: String(row.agent_id), detail: parse(row.detail_json) }));
  }

  sub(threadId: string): SubRow | null {
    const row = this.db.prepare("SELECT * FROM subagents WHERE thread_id = ?").get(threadId);
    return row ? (row as unknown as SubRow) : null;
  }

  subs(agentId?: string): SubRow[] {
    const rows = agentId
      ? this.db.prepare("SELECT * FROM subagents WHERE agent_id = ? ORDER BY created_at, thread_id").all(agentId)
      : this.db.prepare("SELECT * FROM subagents ORDER BY created_at, thread_id").all();
    return rows as unknown as SubRow[];
  }

  recentSubs(since: string): SubRow[] {
    return this.db.prepare("SELECT * FROM subagents WHERE state IN ('active', 'queued') OR updated_at >= ? ORDER BY created_at, thread_id").all(since) as unknown as SubRow[];
  }

  removedWorktrees(before: string): { threadId: string; agentId: string; path: string }[] {
    return this.db
      .prepare(
        "SELECT s.thread_id, s.agent_id, json_extract(e.detail_json, '$.path') AS path FROM events e JOIN subagents s ON s.thread_id = json_extract(e.detail_json, '$.threadId') WHERE e.kind = 'worktree-removed' AND s.worktree_removed_at <= ? AND s.state IN ('done', 'stopped') AND s.branch IS NOT NULL AND s.linked = 0 AND s.bg = 0 ORDER BY e.id",
      )
      .all(before)
      .filter((row) => typeof row.path === "string")
      .map((row) => ({ threadId: String(row.thread_id), agentId: String(row.agent_id), path: String(row.path) }));
  }

  activeSubs(agentId?: string): SubRow[] {
    const rows = agentId
      ? this.db.prepare("SELECT * FROM subagents WHERE state = 'active' AND agent_id = ? ORDER BY created_at, thread_id").all(agentId)
      : this.db.prepare("SELECT * FROM subagents WHERE state = 'active' ORDER BY created_at, thread_id").all();
    return rows as unknown as SubRow[];
  }

  updateSub(threadId: string, fields: Partial<Omit<SubRow, "thread_id" | "created_at">>): void {
    const keys = Object.keys(fields);
    if (keys.length === 0) return;
    const sets = keys.map((key) => `${key} = ?`).join(", ");
    const values = keys.map((key) => (fields as Record<string, string | number | null>)[key] ?? null);
    this.db.prepare(`UPDATE subagents SET ${sets}, updated_at = ? WHERE thread_id = ?`).run(...values, this.now(), threadId);
  }

  isProcessed(runId: string): boolean {
    return this.db.prepare("SELECT 1 AS x FROM processed_runs WHERE run_id = ?").get(runId) !== undefined;
  }

  markProcessed(runId: string, threadId: string): void {
    this.db.prepare("INSERT OR IGNORE INTO processed_runs(run_id, thread_id, handled_at) VALUES (?, ?, ?)").run(runId, threadId, this.now());
  }

  addEvent(kind: string, agentId: string | null, detail: unknown): void {
    this.db.prepare("INSERT INTO events(at, kind, agent_id, detail_json) VALUES (?, ?, ?, ?)").run(this.now(), kind, agentId, JSON.stringify(detail ?? null));
  }

  lastEvent(agentId: string, kind: string): EventRow | null {
    const row = this.db.prepare("SELECT * FROM events WHERE agent_id = ? AND kind = ? ORDER BY id DESC LIMIT 1").get(agentId, kind);
    return row ? { id: Number(row.id), at: String(row.at), kind: String(row.kind), agentId: String(row.agent_id), detail: parse(row.detail_json) } : null;
  }

  lastThreadEvent(kind: string, threadId: string): EventRow | null {
    const row = this.db.prepare("SELECT * FROM events WHERE kind = ? AND json_extract(detail_json, '$.threadId') = ? ORDER BY id DESC LIMIT 1").get(kind, threadId);
    return row ? { id: Number(row.id), at: String(row.at), kind: String(row.kind), agentId: row.agent_id == null ? null : String(row.agent_id), detail: parse(row.detail_json) } : null;
  }

  events(kind?: string, limit = 100): EventRow[] {
    const rows = kind
      ? this.db.prepare("SELECT * FROM events WHERE kind = ? ORDER BY id DESC LIMIT ?").all(kind, limit)
      : this.db.prepare("SELECT * FROM events ORDER BY id DESC LIMIT ?").all(limit);
    return rows.map((row) => ({
      id: Number(row.id),
      at: String(row.at),
      kind: String(row.kind),
      agentId: row.agent_id == null ? null : String(row.agent_id),
      detail: parse(row.detail_json),
    }));
  }

  eventsOfKinds(kinds: string[], limit: number, filter: { agentId?: string | null; callId?: string | null; since?: string | null } = {}): EventRow[] {
    if (kinds.length === 0) return [];
    const where = [`kind IN (${kinds.map(() => "?").join(", ")})`];
    const args: string[] = [...kinds];
    if (filter.agentId) {
      where.push("agent_id = ?");
      args.push(filter.agentId);
    }
    if (filter.callId) {
      where.push("json_extract(detail_json, '$.callId') = ?");
      args.push(filter.callId);
    }
    if (filter.since) {
      where.push("at >= ?");
      args.push(filter.since);
    }
    const rows = this.db.prepare(`SELECT * FROM events WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`).all(...args, limit);
    return rows.map((row) => ({
      id: Number(row.id),
      at: String(row.at),
      kind: String(row.kind),
      agentId: row.agent_id == null ? null : String(row.agent_id),
      detail: parse(row.detail_json),
    }));
  }

  pruneEvents(kind: string, before: string): number {
    return Number(this.db.prepare("DELETE FROM events WHERE kind = ? AND at < ?").run(kind, before).changes);
  }

  registerDevice(input: DeviceInput): DeviceRow {
    const now = this.now();
    return this.tx(() => {
      if (input.apnsToken) this.db.prepare("UPDATE devices SET apns_token = NULL, last_badge = NULL, updated_at = ? WHERE apns_token = ? AND device_id <> ?").run(now, input.apnsToken, input.deviceId);
      if (input.voipToken) this.db.prepare("UPDATE devices SET voip_token = NULL, updated_at = ? WHERE voip_token = ? AND device_id <> ?").run(now, input.voipToken, input.deviceId);
      if (input.liveActivityToken) this.db.prepare("UPDATE devices SET live_activity_token = NULL, updated_at = ? WHERE live_activity_token = ? AND device_id <> ?").run(now, input.liveActivityToken, input.deviceId);
      const liveActivities = input.liveActivities === undefined ? null : input.liveActivities ? 1 : 0;
      this.db
        .prepare(
          `INSERT INTO devices(device_id, platform, env, bundle_id, apns_token, voip_token, live_activity_token, live_activities, app_version, last_badge, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
           ON CONFLICT(device_id) DO UPDATE SET platform = excluded.platform, env = excluded.env, bundle_id = excluded.bundle_id,
             last_badge = CASE WHEN excluded.apns_token IS NOT NULL AND excluded.apns_token IS NOT apns_token THEN NULL WHEN excluded.env IS NOT env OR excluded.bundle_id IS NOT bundle_id THEN NULL ELSE last_badge END,
             apns_token = COALESCE(excluded.apns_token, apns_token), voip_token = COALESCE(excluded.voip_token, voip_token),
             live_activity_token = COALESCE(excluded.live_activity_token, live_activity_token), live_activities = COALESCE(excluded.live_activities, live_activities),
             app_version = COALESCE(excluded.app_version, app_version), updated_at = excluded.updated_at`,
        )
        .run(input.deviceId, input.platform, input.env, input.bundleId, input.apnsToken ?? null, input.voipToken ?? null, input.liveActivityToken ?? null, liveActivities, input.appVersion ?? null, now, now);
      return this.device(input.deviceId)!;
    });
  }

  private toDevice(row: Record<string, unknown>): DeviceRow {
    return {
      deviceId: String(row.device_id),
      platform: String(row.platform),
      env: row.env === "production" ? "production" : "sandbox",
      bundleId: String(row.bundle_id ?? ""),
      apnsToken: row.apns_token == null ? null : String(row.apns_token),
      voipToken: row.voip_token == null ? null : String(row.voip_token),
      liveActivityToken: row.live_activity_token == null ? null : String(row.live_activity_token),
      liveActivities: row.live_activities == null ? null : Number(row.live_activities) === 1,
      appVersion: row.app_version == null ? null : String(row.app_version),
      lastBadge: row.last_badge == null ? null : Number(row.last_badge),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  device(deviceId: string): DeviceRow | null {
    const row = this.db.prepare("SELECT * FROM devices WHERE device_id = ?").get(deviceId);
    return row ? this.toDevice(row) : null;
  }

  devices(): DeviceRow[] {
    return this.db
      .prepare("SELECT * FROM devices ORDER BY created_at, device_id")
      .all()
      .map((row) => this.toDevice(row));
  }

  clearDeviceToken(deviceId: string, kind: "apns" | "voip" | "liveactivity", token: string): boolean {
    const column = kind === "apns" ? "apns_token" : kind === "voip" ? "voip_token" : "live_activity_token";
    const result = this.db.prepare(`UPDATE devices SET ${column} = NULL, updated_at = ? WHERE device_id = ? AND ${column} = ?`).run(this.now(), deviceId, token);
    return Number(result.changes) > 0;
  }

  setDeviceBadge(deviceId: string, badge: number | null): void {
    this.db.prepare("UPDATE devices SET last_badge = ? WHERE device_id = ?").run(badge, deviceId);
  }

  private toLiveCard(row: Record<string, unknown>): LiveCardRow {
    const devices = parse(row.devices_json);
    return {
      env: row.env === "production" ? "production" : "sandbox",
      channelId: row.channel_id == null ? null : String(row.channel_id),
      startedAt: row.started_at == null ? null : String(row.started_at),
      lastStartAt: row.last_start_at == null ? null : String(row.last_start_at),
      lastTimestamp: Number(row.last_timestamp ?? 0),
      content: parse(row.content_json),
      devices: Array.isArray(devices) ? devices.map(String) : [],
      endedAt: row.ended_at == null ? null : String(row.ended_at),
    };
  }

  liveCard(env: DeviceEnv): LiveCardRow | null {
    const row = this.db.prepare("SELECT * FROM live_cards WHERE env = ?").get(env);
    return row ? this.toLiveCard(row) : null;
  }

  saveLiveCard(card: LiveCardRow): void {
    this.db
      .prepare(
        `INSERT INTO live_cards(env, channel_id, started_at, last_start_at, last_timestamp, content_json, devices_json, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(env) DO UPDATE SET channel_id = excluded.channel_id, started_at = excluded.started_at, last_start_at = excluded.last_start_at, last_timestamp = excluded.last_timestamp,
           content_json = excluded.content_json, devices_json = excluded.devices_json, ended_at = excluded.ended_at`,
      )
      .run(card.env, card.channelId, card.startedAt, card.lastStartAt, card.lastTimestamp, JSON.stringify(card.content ?? null), JSON.stringify(card.devices), card.endedAt);
  }

  badgeOverlap(agentId: string, afterId: number): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM messages WHERE agent_id = ? AND role = 'agent' AND id > ? AND (
           (kind = 'question' AND json_extract(body_json, '$.status') = 'open')
           OR (kind = 'secret' AND json_extract(body_json, '$.status') = 'pending')
           OR (kind = 'call' AND json_extract(body_json, '$.status') IN ('ringing', 'missed'))
           OR (kind = 'text' AND json_extract(body_json, '$.via') = 'event'))`,
      )
      .get(agentId, afterId);
    return Number(row?.n ?? 0);
  }

  maxMessageId(): number {
    const row = this.db.prepare("SELECT MAX(id) AS id FROM messages").get();
    return Number(row?.id ?? 0);
  }

  setting(key: string): unknown {
    const row = this.db.prepare("SELECT value_json FROM settings WHERE key = ?").get(key);
    return row ? parse(row.value_json) : null;
  }

  setSetting(key: string, value: unknown): void {
    this.db
      .prepare("INSERT INTO settings(key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at")
      .run(key, JSON.stringify(value ?? null), this.now());
  }

  addFile(row: Omit<FileRow, "messageId" | "createdAt" | "duration" | "transcript" | "media"> & { duration?: number | null; media?: FileMedia | null; messageId?: number | null }): FileRow {
    this.db
      .prepare("INSERT INTO files(id, agent_id, name, mime, size, width, height, duration, media_json, message_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.id, row.agentId, row.name, row.mime, row.size, row.width, row.height, row.duration ?? null, row.media ? JSON.stringify(row.media) : null, row.messageId ?? null, this.now());
    return this.file(row.id)!;
  }

  setFileTranscript(id: string, transcript: TranscriptInfo | null, duration?: number | null): FileRow | null {
    if (duration !== undefined) this.db.prepare("UPDATE files SET duration = ? WHERE id = ?").run(duration, id);
    this.db.prepare("UPDATE files SET transcript_json = ? WHERE id = ?").run(transcript ? JSON.stringify(transcript) : null, id);
    return this.file(id);
  }

  pendingTranscripts(): FileRow[] {
    return this.db
      .prepare("SELECT * FROM files WHERE json_extract(transcript_json, '$.state') = 'pending' ORDER BY created_at")
      .all()
      .map((row) => this.toFile(row));
  }

  private toFile(row: Record<string, unknown>): FileRow {
    return {
      id: String(row.id),
      agentId: String(row.agent_id),
      name: String(row.name),
      mime: String(row.mime),
      size: Number(row.size),
      width: row.width == null ? null : Number(row.width),
      height: row.height == null ? null : Number(row.height),
      duration: row.duration == null ? null : Number(row.duration),
      transcript: row.transcript_json == null ? null : ((parse(row.transcript_json) as TranscriptInfo | null) ?? null),
      media: row.media_json == null ? null : ((parse(row.media_json) as FileMedia | null) ?? null),
      messageId: row.message_id == null ? null : Number(row.message_id),
      createdAt: String(row.created_at),
    };
  }

  file(id: string): FileRow | null {
    const row = this.db.prepare("SELECT * FROM files WHERE id = ?").get(id);
    return row ? this.toFile(row) : null;
  }

  attachFiles(ids: string[], messageId: number): void {
    const update = this.db.prepare("UPDATE files SET message_id = ? WHERE id = ? AND message_id IS NULL");
    for (const id of ids) update.run(messageId, id);
  }

  unusedFiles(before: string): FileRow[] {
    return this.db
      .prepare("SELECT * FROM files WHERE message_id IS NULL AND created_at < ? ORDER BY created_at")
      .all(before)
      .map((row) => this.toFile(row));
  }

  deleteFile(id: string): void {
    this.db.prepare("DELETE FROM files WHERE id = ?").run(id);
  }

  private toAgenda(row: Record<string, unknown>): AgendaRow {
    return {
      id: Number(row.id),
      agentId: String(row.agent_id),
      text: String(row.text ?? ""),
      task: row.task == null ? null : String(row.task),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      doneAt: row.done_at == null ? null : String(row.done_at),
      doneBy: row.done_by == null ? null : String(row.done_by),
    };
  }

  agenda(agentId: string): AgendaRow[] {
    return this.db
      .prepare("SELECT * FROM agenda WHERE agent_id = ? AND done_at IS NULL ORDER BY id")
      .all(agentId)
      .map((row) => this.toAgenda(row));
  }

  agendaItem(agentId: string, id: number): AgendaRow | null {
    const row = this.db.prepare("SELECT * FROM agenda WHERE id = ? AND agent_id = ?").get(id, agentId);
    return row ? this.toAgenda(row) : null;
  }

  addAgenda(agentId: string, text: string, task: string | null): { item: AgendaRow; updated: boolean } {
    return this.tx(() => {
      const now = this.now();
      const open = task ? this.db.prepare("SELECT id FROM agenda WHERE agent_id = ? AND task = ? AND done_at IS NULL ORDER BY id LIMIT 1").get(agentId, task) : undefined;
      if (open) {
        this.db.prepare("UPDATE agenda SET text = ?, updated_at = ? WHERE id = ?").run(text, now, Number(open.id));
        return { item: this.agendaItem(agentId, Number(open.id))!, updated: true };
      }
      const result = this.db.prepare("INSERT INTO agenda(agent_id, text, task, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(agentId, text, task, now, now);
      return { item: this.agendaItem(agentId, Number(result.lastInsertRowid))!, updated: false };
    });
  }

  doneAgenda(agentId: string, id: number, by: string): "done" | "already" | "unknown" {
    const item = this.agendaItem(agentId, id);
    if (!item) return "unknown";
    if (item.doneAt) return "already";
    this.db.prepare("UPDATE agenda SET done_at = ?, done_by = ? WHERE id = ? AND done_at IS NULL").run(this.now(), by, id);
    return "done";
  }

  private toTodo(row: Record<string, unknown>): TodoRow {
    return {
      id: Number(row.id),
      title: String(row.title ?? ""),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      doneAt: row.done_at == null ? null : String(row.done_at),
      createdBy: row.created_by == null ? null : String(row.created_by),
    };
  }

  todos(doneLimit: number): TodoRow[] {
    const open = this.db.prepare("SELECT * FROM todos WHERE done_at IS NULL ORDER BY id").all();
    const done = this.db.prepare("SELECT * FROM todos WHERE done_at IS NOT NULL ORDER BY done_at DESC, id DESC LIMIT ?").all(doneLimit);
    return [...open, ...done].map((row) => this.toTodo(row));
  }

  todo(id: number): TodoRow | null {
    const row = this.db.prepare("SELECT * FROM todos WHERE id = ?").get(id);
    return row ? this.toTodo(row) : null;
  }

  addTodo(title: string, createdBy: string): TodoRow {
    const now = this.now();
    const result = this.db.prepare("INSERT INTO todos(title, created_at, updated_at, created_by) VALUES (?, ?, ?, ?)").run(title, now, now, createdBy);
    return this.todo(Number(result.lastInsertRowid))!;
  }

  updateTodo(id: number, fields: { title?: string; doneAt?: string | null }): TodoRow | null {
    const sets: string[] = [];
    const values: (string | null)[] = [];
    if (fields.title !== undefined) {
      sets.push("title = ?");
      values.push(fields.title);
    }
    if (fields.doneAt !== undefined) {
      sets.push("done_at = ?");
      values.push(fields.doneAt);
    }
    this.db.prepare(`UPDATE todos SET ${[...sets, "updated_at = ?"].join(", ")} WHERE id = ?`).run(...values, this.now(), id);
    return this.todo(id);
  }

  deleteTodo(id: number): boolean {
    return Number(this.db.prepare("DELETE FROM todos WHERE id = ?").run(id).changes) > 0;
  }

  private toPeer(row: Record<string, unknown>): PeerMessageRow {
    return {
      id: Number(row.id),
      conversation: Number(row.conversation),
      from: String(row.from_agent),
      to: String(row.to_agent),
      text: String(row.text ?? ""),
      task: row.task == null ? null : String(row.task),
      createdAt: String(row.created_at),
    };
  }

  addPeerMessage(input: { conversation: number | null; from: string; to: string; text: string; task: string | null }): PeerMessageRow {
    return this.tx(() => {
      const result = this.db
        .prepare("INSERT INTO peer_messages(conversation, from_agent, to_agent, text, task, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(input.conversation, input.from, input.to, input.text, input.task, this.now());
      const id = Number(result.lastInsertRowid);
      if (input.conversation === null) this.db.prepare("UPDATE peer_messages SET conversation = ? WHERE id = ?").run(id, id);
      return this.toPeer(this.db.prepare("SELECT * FROM peer_messages WHERE id = ?").get(id)!);
    });
  }

  peerConversation(conversation: number): PeerMessageRow[] {
    return this.db
      .prepare("SELECT * FROM peer_messages WHERE conversation = ? ORDER BY id")
      .all(conversation)
      .map((row) => this.toPeer(row));
  }

  peerSentSince(from: string, since: string): PeerMessageRow[] {
    return this.db
      .prepare("SELECT * FROM peer_messages WHERE from_agent = ? AND created_at >= ? ORDER BY id")
      .all(from, since)
      .map((row) => this.toPeer(row));
  }

  peerPairsSince(agentIds: readonly string[], since: string): { from: string; to: string; count: number; lastAt: string }[] {
    const stmt = this.db.prepare("SELECT to_agent, COUNT(*) AS n, MAX(created_at) AS last_at FROM peer_messages WHERE from_agent = ? AND created_at >= ? GROUP BY to_agent ORDER BY to_agent");
    return agentIds.flatMap((from) => stmt.all(from, since).map((row) => ({ from, to: String(row.to_agent), count: Number(row.n), lastAt: String(row.last_at) })));
  }

  peerConversationsSince(agentId: string, since: string): PeerMessageRow[] {
    return this.db
      .prepare(
        "SELECT * FROM peer_messages WHERE conversation IN (SELECT conversation FROM peer_messages WHERE (from_agent = ? OR to_agent = ?) AND created_at >= ?) ORDER BY id",
      )
      .all(agentId, agentId, since)
      .map((row) => this.toPeer(row));
  }

  private toMemoryFix(row: Record<string, unknown>): MemoryFixRow {
    return {
      id: Number(row.id),
      agentId: String(row.agent_id),
      itemId: String(row.item_id),
      section: String(row.section ?? ""),
      file: String(row.file ?? ""),
      action: row.action === "correct" ? "correct" : "forget",
      oldText: String(row.old_text ?? ""),
      newText: row.new_text == null ? null : String(row.new_text),
      createdAt: String(row.created_at),
      doneAt: row.done_at == null ? null : String(row.done_at),
    };
  }

  openMemoryFixes(agentId: string): MemoryFixRow[] {
    return this.db
      .prepare("SELECT * FROM memory_fixes WHERE agent_id = ? AND done_at IS NULL ORDER BY id")
      .all(agentId)
      .map((row) => this.toMemoryFix(row));
  }

  addMemoryFix(fix: Omit<MemoryFixRow, "id" | "createdAt" | "doneAt">): MemoryFixRow {
    return this.tx(() => {
      const now = this.now();
      this.db.prepare("UPDATE memory_fixes SET done_at = ? WHERE agent_id = ? AND item_id = ? AND done_at IS NULL").run(now, fix.agentId, fix.itemId);
      const result = this.db
        .prepare("INSERT INTO memory_fixes(agent_id, item_id, section, file, action, old_text, new_text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(fix.agentId, fix.itemId, fix.section, fix.file, fix.action, fix.oldText, fix.newText, now);
      return this.toMemoryFix(this.db.prepare("SELECT * FROM memory_fixes WHERE id = ?").get(Number(result.lastInsertRowid))!);
    });
  }

  private toMemoryPass(row: Record<string, unknown>): MemoryPassRow {
    const text = (value: unknown) => (typeof value === "string" ? value : null);
    return {
      id: Number(row.id),
      agentId: String(row.agent_id),
      afterAt: String(row.after_at),
      upTo: String(row.up_to),
      state: String(row.state) as MemoryPassState,
      decisions: Number(row.decisions) === 1,
      threadId: text(row.thread_id),
      runId: text(row.run_id),
      firstRunId: text(row.first_run_id),
      instance: text(row.instance),
      tries: Number(row.tries),
      nextAt: text(row.next_at),
      startedAt: text(row.started_at),
      doneAt: text(row.done_at),
      told: Number(row.told) === TOLD.no ? "no" : Number(row.told) === TOLD.lines ? "lines" : "yes",
      refs: parse(row.refs_json),
      result: parse(row.result_json),
      error: text(row.error),
    };
  }

  addMemoryPass(agentId: string, afterAt: string, upTo: string, decisions = false): MemoryPassRow {
    const result = this.db.prepare("INSERT INTO memory_passes(agent_id, after_at, up_to, state, decisions) VALUES (?, ?, ?, 'queued', ?)").run(agentId, afterAt, upTo, decisions ? 1 : 0);
    return this.memoryPass(Number(result.lastInsertRowid))!;
  }

  memoryPass(id: number): MemoryPassRow | null {
    const row = this.db.prepare("SELECT * FROM memory_passes WHERE id = ?").get(id);
    return row ? this.toMemoryPass(row) : null;
  }

  lastMemoryPass(agentId: string): MemoryPassRow | null {
    const row = this.db.prepare("SELECT * FROM memory_passes WHERE agent_id = ? ORDER BY up_to DESC, id DESC LIMIT 1").get(agentId);
    return row ? this.toMemoryPass(row) : null;
  }

  openMemoryPasses(agentId: string | null = null): MemoryPassRow[] {
    return this.db
      .prepare("SELECT * FROM memory_passes WHERE state IN ('queued', 'running') AND (? IS NULL OR agent_id = ?) ORDER BY after_at, id")
      .all(agentId, agentId)
      .map((row) => this.toMemoryPass(row));
  }

  untoldMemoryPasses(agentId: string): MemoryPassRow[] {
    return this.db
      .prepare("SELECT * FROM memory_passes WHERE agent_id = ? AND state = 'done' AND told <> ? ORDER BY after_at, id")
      .all(agentId, TOLD.yes)
      .map((row) => this.toMemoryPass(row));
  }

  updateMemoryPass(id: number, change: MemoryPassUpdate): void {
    const columns: Record<string, string | number | null> = {};
    const names: Record<string, string> = { afterAt: "after_at", upTo: "up_to", state: "state", threadId: "thread_id", runId: "run_id", firstRunId: "first_run_id", instance: "instance", tries: "tries", nextAt: "next_at", startedAt: "started_at", doneAt: "done_at", error: "error" };
    for (const [key, value] of Object.entries(change)) {
      if (key === "refs" || key === "result") columns[`${key}_json`] = value === null || value === undefined ? null : JSON.stringify(value);
      else if (key === "told") columns.told = TOLD[value as MemoryTold];
      else if (key === "decisions") columns.decisions = value ? 1 : 0;
      else columns[names[key]!] = (value ?? null) as string | number | null;
    }
    const keys = Object.keys(columns);
    if (keys.length > 0) this.db.prepare(`UPDATE memory_passes SET ${keys.map((key) => `${key} = ?`).join(", ")} WHERE id = ?`).run(...keys.map((key) => columns[key]!), id);
  }

  setMemoryTold(ids: number[], told: MemoryTold): void {
    for (const id of ids) this.updateMemoryPass(id, { told });
  }

  addForgotten(agentId: string, text: string, now: string | null = null): void {
    this.db.prepare("INSERT INTO memory_forgotten(agent_id, text, now_text, at) VALUES (?, ?, ?, ?)").run(agentId, text, now, this.now());
  }

  forgotten(agentId: string): ForgottenRow[] {
    return this.db
      .prepare("SELECT text, now_text, at FROM memory_forgotten WHERE agent_id = ? ORDER BY id")
      .all(agentId)
      .map((row) => ({ text: String(row.text), now: typeof row.now_text === "string" ? row.now_text : null, at: String(row.at) }));
  }

  closeMemoryFix(id: number): void {
    this.db.prepare("UPDATE memory_fixes SET done_at = ? WHERE id = ? AND done_at IS NULL").run(this.now(), id);
  }

  missedCallsAfter(agentId: string, afterId: number): Message[] {
    return this.db
      .prepare("SELECT * FROM messages WHERE agent_id = ? AND kind = 'call' AND json_extract(body_json, '$.status') = 'missed' AND id > ? ORDER BY id")
      .all(agentId, afterId)
      .map((row) => this.toMessage(row));
  }

  pendingSecretsOf(agentId: string): Message[] {
    return this.db
      .prepare("SELECT * FROM messages WHERE agent_id = ? AND kind = 'secret' AND json_extract(body_json, '$.status') = 'pending' ORDER BY id")
      .all(agentId)
      .map((row) => this.toMessage(row));
  }

  private toSchedule(row: Record<string, unknown>): ScheduleRow {
    const text = (value: unknown) => (value == null ? null : String(value));
    const num = (value: unknown) => (value == null ? null : Number(value));
    return {
      id: Number(row.id),
      agentId: String(row.agent_id),
      kind: row.kind === "watch" ? "watch" : "reminder",
      text: String(row.text ?? ""),
      task: text(row.task),
      rule: parse(row.rule_json),
      check: text(row.check_cmd),
      everyMs: num(row.every_ms),
      untilAt: text(row.until_at),
      nextAt: text(row.next_at),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      lastAt: text(row.last_at),
      runs: Number(row.runs ?? 0),
      lastExit: num(row.last_exit),
      lastOutput: text(row.last_output),
      failStreak: Number(row.fail_streak ?? 0),
      doneAt: text(row.done_at),
      doneBy: text(row.done_by),
    };
  }

  schedules(agentId: string): ScheduleRow[] {
    return this.db
      .prepare("SELECT * FROM schedules WHERE agent_id = ? AND done_at IS NULL ORDER BY id")
      .all(agentId)
      .map((row) => this.toSchedule(row));
  }

  schedule(id: number): ScheduleRow | null {
    const row = this.db.prepare("SELECT * FROM schedules WHERE id = ?").get(id);
    return row ? this.toSchedule(row) : null;
  }

  dueSchedules(at: string): ScheduleRow[] {
    return this.db
      .prepare("SELECT * FROM schedules WHERE done_at IS NULL AND next_at IS NOT NULL AND next_at <= ? ORDER BY next_at, id")
      .all(at)
      .map((row) => this.toSchedule(row));
  }

  addSchedule(input: ScheduleInput): ScheduleRow {
    const now = this.now();
    const result = this.db
      .prepare("INSERT INTO schedules(agent_id, kind, text, task, rule_json, check_cmd, every_ms, until_at, next_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(input.agentId, input.kind, input.text, input.task, input.rule ? JSON.stringify(input.rule) : null, input.check, input.everyMs, input.untilAt, input.nextAt, now, now);
    return this.schedule(Number(result.lastInsertRowid))!;
  }

  updateSchedule(id: number, fields: ScheduleUpdate): void {
    const columns: Record<string, string> = { nextAt: "next_at", lastAt: "last_at", runs: "runs", lastExit: "last_exit", lastOutput: "last_output", failStreak: "fail_streak", doneAt: "done_at", doneBy: "done_by" };
    const keys = Object.keys(fields).filter((key) => key in columns);
    if (keys.length === 0) return;
    const sets = keys.map((key) => `${columns[key]} = ?`).join(", ");
    const values = keys.map((key) => (fields as Record<string, string | number | null>)[key] ?? null);
    this.db.prepare(`UPDATE schedules SET ${sets}, updated_at = ? WHERE id = ?`).run(...values, this.now(), id);
  }

  closeSchedule(id: number, by: string, at: string = this.now()): boolean {
    const result = this.db.prepare("UPDATE schedules SET done_at = ?, done_by = ?, next_at = NULL, updated_at = ? WHERE id = ? AND done_at IS NULL").run(at, by, at, id);
    return Number(result.changes) > 0;
  }

  addUsageSample(meter: string, at: string, used: number, resetsAt: string | null): void {
    this.db.prepare("INSERT INTO usage_samples(meter, at, used, resets_at) VALUES (?, ?, ?, ?)").run(meter, at, used, resetsAt);
  }

  usageSamples(meter: string, since: string): UsageSampleRow[] {
    const before = this.db.prepare("SELECT at, used, resets_at FROM usage_samples WHERE meter = ? AND at <= ? ORDER BY at DESC LIMIT 1").all(meter, since);
    const after = this.db.prepare("SELECT at, used, resets_at FROM usage_samples WHERE meter = ? AND at > ? ORDER BY at").all(meter, since);
    return [...before, ...after].map((row) => ({ at: String(row.at), used: Number(row.used), resetsAt: row.resets_at == null ? null : String(row.resets_at) }));
  }

  pruneUsageSamples(before: string): number {
    return Number(this.db.prepare("DELETE FROM usage_samples WHERE at < ?").run(before).changes);
  }

  dropOutbox(agentId: string, source: string): number {
    const result = this.db.prepare("DELETE FROM outbox WHERE agent_id = ? AND source = ? AND attempts = 0").run(agentId, source);
    return Number(result.changes);
  }

  heartbeat(): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM events WHERE kind = 'heartbeat'").run();
      this.addEvent("heartbeat", null, null);
    });
  }

  lastHeartbeat(): string | null {
    const row = this.db.prepare("SELECT at FROM events WHERE kind = 'heartbeat' ORDER BY id DESC LIMIT 1").get();
    return row ? String(row.at) : null;
  }
}
