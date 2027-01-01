import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { WebSocket, WebSocketServer } from "ws";
import { filePolicy, handleServerFile } from "../../server/serverFiles.ts";
import { seatRoom, sentRoom, type RoomSeat, type SeatTask } from "../../server/voice/room.ts";
import { AGENT_AREA_MAX, AGENT_PERSONA_MAX, agentNameValid, agentSlug, cleanAgentName } from "../../web/src/agentSlug.ts";
import { BIRD_VERSION, LOOK_COLORS, LOOK_CRESTS, LOOK_SHAPES, lookKey, parseLook, type Look } from "../../web/src/brand/bird.ts";

type SubView = { id: string; title: string; state: "active" | "queued" | "done" | "stopped"; runStatus: string | null; activity: string | null; activityAt: string | null; link: string; branch: string | null; task?: string | null; linked?: boolean; callable?: boolean };
type AgendaItem = { id: string; text: string; task: string | null; createdAt: string; updatedAt: string };
type ScheduleItem = { id: string; kind: "reminder" | "watch"; text: string; task: string | null; createdAt: string; nextAt: string | null; repeat: string | null; every: number | null; until: string | null; check: string | null; lastCheckAt: string | null; failing: boolean };
type AgentActivity = { kind: "thinking" | "agents" | "web" | "memory" | "tools"; at: string };
type AgentView = {
  id: string;
  name: string;
  status: string;
  unread: number;
  readMessageId?: number;
  openQuestions: number;
  attention: number;
  contextTokens: number | null;
  model: string;
  voiceId: string | null;
  link: string | null;
  subagents: SubView[];
  projectName: string;
  alias: string | null;
  persona: string | null;
  activity: AgentActivity | null;
  agenda: AgendaItem[];
  schedules: ScheduleItem[];
  pinnedAt: string | null;
  lastMessageAt: string | null;
  deliveredUpTo: number | null;
  readUpTo: number | null;
  look: Look | null;
  baseLook: Look | null;
};
type ArchivedAgent = { id: string; name: string; archivedAt: string; look: Look | null; baseLook: Look | null };
type Sleep = { since: string; by: string | null } | null;
type VoiceView = { id: string; name: string; gender: "female" | "male" | "neutral"; description: string; preview: string };
type Message = { id: number; agentId: string; role: "andrei" | "agent" | "system"; kind: "text" | "question" | "call" | "notice" | "secret"; body: any; createdAt: string; topic?: string | null };
type CallPeer = { agentId: string; name: string; callId?: string; environment?: { name: string; url: string }; ticket?: string; look?: string | null };
type CallView = { id: string; agentId: string; direction: "in" | "out"; status: string; reason: string | null; startedAt: string; endedAt: string | null; transcript: { who: "andrei" | "agent"; text: string; at: string }[]; from?: CallPeer & { note: string | null }; to?: CallPeer; room?: RoomSeat[]; firstAt?: string };
type SwitchTo = { agentId: string } | { environment: string; agentId?: string } | { threadId: string };
type Frame = Record<string, any>;
type PullRequest = { repo: string; number: number; title: string; url: string; createdAt: string; updatedAt: string; review: "approved" | "changes_requested" | "review_required" | null; checks: "passing" | "failing" | "running" | null; conflicts: boolean; author: string | null };
type OpenPr = { agentId: string | null; pr: PullRequest };
type InboxItem = { id: string; agentId: string | null; kind: "question" | "secret" | "prompt" | "missed-call" | "pr" | "agenda"; urgent: boolean; at: string; message?: Message; agenda?: AgendaItem; prompt?: { text: string; kind: string; link: string }; pr?: PullRequest };
type Prompt = { id: string; agentId: string; text: string; kind: string; link: string; at: string };
type TodoItem = { id: string; title: string; done: boolean; createdAt: string; updatedAt: string; doneAt: string | null };
type UsageSeverity = "normal" | "warning" | "critical";
type UsageLimit = { label: string; usedPercent: number; resetsAt: string | null; severity: UsageSeverity };
type UsageMeter = { id: "claude" | "elevenlabs"; name: string; leftPercent: number; severity: UsageSeverity; resetsAt: string | null; spent24h: number | null; spentSince: string | null; pace: boolean; limits: UsageLimit[]; detail: string | null; checkedAt: string; error: string | null };
type MemoryKey = "rules" | "tasks" | "now" | "other" | "decisions";
type MemoryFix = { action: "forget" | "correct"; text: string | null; at: string };
type MemoryItem = { id: string; text: string; task?: string; title?: string; state?: string; date?: string; pending?: MemoryFix };
type MemoryLines = { key: MemoryKey; title: string; file: string; lines: string[] };
type MemoryView = { agentId: string; sections: { key: MemoryKey; title: string; file: string; items: MemoryItem[] }[]; updatedAt: string | null };

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "..", "..", "web", "dist");
const args = process.argv.slice(2);
const argPort = args.indexOf("--port") >= 0 ? Number(args[args.indexOf("--port") + 1]) : NaN;
const port = Number.isFinite(argPort) ? argPort : Number(process.env.MOCK_PORT ?? 4873);
const host = process.env.MOCK_HOST ?? "127.0.0.1";
const replyDelay = Number(process.env.MOCK_REPLY_MS ?? 700);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".onnx": "application/octet-stream",
  ".mp3": "audio/mpeg"
};

const T3 = "https://app.t3.codes/threads/env-mock";

const VOICES: VoiceView[] = [
  { id: "v-river", name: "River", gender: "neutral", description: "Relaxed, calm and neutral; speaks Russian too.", preview: "/voices/v-river/preview" },
  { id: "v-artem", name: "Artem Lebedev", gender: "male", description: "Rich, calm and commanding Russian podcast voice.", preview: "/voices/v-artem/preview" },
  { id: "v-kari", name: "Kari", gender: "female", description: "Young, warm and thoughtful; clear and natural Russian.", preview: "/voices/v-kari/preview" },
  { id: "v-marina", name: "Marina", gender: "female", description: "Soft, gentle and warm with rich intonation.", preview: "/voices/v-marina/preview" }
];

function ago(minutes: number): string {
  return new Date(Date.now() - minutes * 60000).toISOString();
}

function silentMp3(): Buffer {
  const frameBytes = 417;
  const frames = 8;
  const buf = Buffer.alloc(frameBytes * frames);
  for (let i = 0; i < frames; i++) {
    const at = i * frameBytes;
    buf[at] = 0xff;
    buf[at + 1] = 0xfb;
    buf[at + 2] = 0x90;
    buf[at + 3] = 0x64;
  }
  return buf;
}

function silenceMp3(ms: number): Buffer {
  const frameBytes = 104;
  const frames = Math.max(1, Math.ceil(ms / 26.122));
  const buf = Buffer.alloc(frameBytes * frames);
  for (let i = 0; i < frames; i++) {
    const at = i * frameBytes;
    buf[at] = 0xff;
    buf[at + 1] = 0xfb;
    buf[at + 2] = 0x10;
    buf[at + 3] = 0xc4;
  }
  return buf;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function pngBytes(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = Array.from({ length: height }, (_, y) => {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) row.set([91 + Math.round((y / height) * 120), 91, 214 - Math.round((x / width) * 120)], 1 + x * 3);
    return row;
  });
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(Buffer.concat(rows))), pngChunk("IEND", Buffer.alloc(0))]);
}

const NOTES_MD = [
  "# Release notes",
  "",
  "Crew now opens **files from the server** right in the chat.",
  "",
  "## What changed",
  "",
  "- Paths in agent messages are links",
  "- Markdown files render formatted",
  "- Text files show line numbers",
  "",
  "| File | Kind | Size |",
  "| --- | --- | --- |",
  "| notes.md | Markdown | small |",
  "| log.txt | Text | 240 lines |",
  "",
  "See [the other note](./other.md) and the build log at ~/log.txt:150.",
  "",
  "> Paths inside a fenced block stay plain text.",
  "",
  "```bash",
  "tail -n 20 ~/log.txt",
  "```",
  ""
].join("\n");

const OTHER_MD = "# The other note\n\nIt links back to [the release notes](notes.md).\n";

function logText(): string {
  const lines: string[] = [];
  for (let i = 1; i <= 240; i++) {
    const extra = i === 42 ? ` payload=${"x".repeat(260)}` : "";
    lines.push(`2026-12-02 12:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")} INFO build step ${i}: compiled module-${i}.ts${extra}`);
  }
  return `${lines.join("\n")}\n`;
}

function sweepServerFiles(): void {
  for (const name of readdirSync(tmpdir())) {
    const owner = Number(/^crew-e2e-files-(\d+)-/.exec(name)?.[1]);
    if (!owner || owner === process.pid) continue;
    try {
      process.kill(owner, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ESRCH") rmSync(join(tmpdir(), name), { recursive: true, force: true });
    }
  }
}

sweepServerFiles();
const serverFiles = mkdtempSync(join(tmpdir(), `crew-e2e-files-${process.pid}-`));
writeFileSync(join(serverFiles, "notes.md"), NOTES_MD);
writeFileSync(join(serverFiles, "other.md"), OTHER_MD);
writeFileSync(join(serverFiles, "log.txt"), logText());
writeFileSync(join(serverFiles, "pic.png"), pngBytes(96, 64));
writeFileSync(join(serverFiles, "clip.mp3"), silenceMp3(1500));
writeFileSync(join(serverFiles, "data.bin"), Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 37) % 256)));
writeFileSync(join(serverFiles, ".env"), "TOKEN=not-a-real-token\n");
const filesPolicy = filePolicy({ home: serverFiles, roots: [serverFiles] });

function removeServerFiles(): void {
  rmSync(serverFiles, { recursive: true, force: true });
}

process.on("exit", removeServerFiles);

let seq = 0;
let agents: AgentView[] = [];
let messages: Message[] = [];
let calls = new Map<string, CallView>();
let frames: Frame[] = [];
let timers: ReturnType<typeof setTimeout>[] = [];
const DEFAULT_CONFIG = { createError: "", createMs: 400, lookError: "", archiveError: "", restoreError: "", greetingAfterMs: 700, callReplies: true, voiceFail: false, dropNext: 0, offline: false, rejectNext: "", raceRing: false, noMoved: false, greetingMs: 0, ttsDown: false, secretError: "", secretReplyMs: 150, secretSettleMs: 0, secretSilent: false, uploadFail: 0, uploadDelayMs: 0, uploadHold: false, memoryHold: false, memoryApplyMs: replyDelay, environments: [] as { name: string; url: string; front?: { agentId: string; name: string } | null }[], handoverMs: 300, handoverHold: false, handoverSpeechMs: 2400, legSpeechMs: 150, followMs: 8000, claimMs: 42000, switchError: "", switchSilent: false, switchAckEarly: false, switchNoLeg: false };
let config = { ...DEFAULT_CONFIG };
let accepted = new Map<string, string | null>();
let successors = new Map<string, string>();
let preopened = new Map<string, CallView>();
let followed = new Set<string>();
let moving = new Set<string>();
let held: (() => void)[] = [];
let audioSeq = new Map<string, { seq: number; item: number }>();
let ignored: Frame[] = [];
let bound = new Map<string, WebSocket>();
let switchAcks = new Map<string, object>();
let missedUnseen = new Map<string, number>();
let t3Pending = new Map<string, number>();
let stale: { ids: string[]; until: number } = { ids: [], until: 0 };
let previewLog: string[] = [];
let speechRate = 1.5;
type Transcript = { state: string; id?: string; name?: string; words?: number; language?: string; speakers?: number; error?: string };
type StoredFile = { meta: { id: string; name: string; mime: string; size: number; width?: number; height?: number; duration?: number; transcript?: Transcript }; agentId: string; bytes: Buffer };
let files = new Map<string, StoredFile>();
let uploads: { agentId: string; name: string; mime: string; size: number }[] = [];
let heldUploads: (() => void)[] = [];
let sleep: Sleep = null;
let agendaSeq = 0;
let todos: TodoItem[] = [];
let todoSeq = 0;
let prompts: Prompt[] = [];
let prs: OpenPr[] = [];
let prsOnRefresh: OpenPr[] | null = null;
let refreshes = 0;
let usage: UsageMeter[] = [];
let usageOnRefresh: UsageMeter[] | null = null;
let usageRefreshes = 0;
let lastUsage = "";
let promptSeq = 0;
let lastInbox = "";
let inboxQueued = false;
let memory = new Map<string, { sections: MemoryLines[]; updatedAt: string | null }>();
let memoryFixes = new Map<string, MemoryFix>();
let heldFixes: (() => void)[] = [];
const watchers = new Map<WebSocket, string>();
let reminderSeq = 0;
let watchSeq = 0;
let archived: ArchivedAgent[] = [];
let shelved = new Map<string, AgentView>();
const dead = new WeakSet<WebSocket>();
const pingMs = Number(process.env.MOCK_PING_MS ?? 25000);

function later(ms: number, fn: () => void): void {
  timers.push(setTimeout(fn, ms));
}

function msg(agentId: string, role: Message["role"], kind: Message["kind"], body: any, minutesAgo: number): Message {
  const m: Message = { id: ++seq, agentId, role, kind, body, createdAt: ago(minutesAgo), topic: null };
  messages.push(m);
  return m;
}

function callMsg(agentId: string, direction: "in" | "out", status: string, minutesAgo: number, durationSec: number, reason: string | null, transcript: [string, string][]): void {
  const id = seq + 1;
  const startedAt = ago(minutesAgo);
  const endedAt = status === "ended" ? new Date(Date.parse(startedAt) + durationSec * 1000).toISOString() : status === "active" || status === "ringing" ? null : startedAt;
  const lines = transcript.map(([who, text], i) => ({ who: who as "andrei" | "agent", text, at: new Date(Date.parse(startedAt) + i * 15000).toISOString() }));
  const body = { callId: `c${id}`, direction, status, reason, startedAt, endedAt, transcript: lines };
  msg(agentId, "agent", "call", body, minutesAgo);
  calls.set(`c${id}`, { id: `c${id}`, agentId, direction, status, reason, startedAt, endedAt, transcript: lines });
}

function reset(): void {
  for (const t of timers) clearTimeout(t);
  timers = [];
  seq = 100;
  config = { ...DEFAULT_CONFIG };
  accepted = new Map();
  successors = new Map();
  preopened = new Map();
  followed = new Set();
  moving = new Set();
  held = [];
  audioSeq = new Map();
  ignored = [];
  bound = new Map();
  switchAcks = new Map();
  missedUnseen = new Map();
  t3Pending = new Map();
  stale = { ids: [], until: 0 };
  previewLog = [];
  speechRate = 1.5;
  files = new Map();
  uploads = [];
  for (const release of heldUploads.splice(0)) release();
  sleep = null;
  agendaSeq = 0;
  todos = [];
  todoSeq = 0;
  prompts = [];
  promptSeq = 0;
  prs = [];
  prsOnRefresh = null;
  refreshes = 0;
  usage = sampleUsage();
  usageOnRefresh = null;
  usageRefreshes = 0;
  lastUsage = JSON.stringify(usage);
  memory = seedMemory();
  memoryFixes = new Map();
  heldFixes = [];
  reminderSeq = 0;
  watchSeq = 0;
  archived = [];
  shelved = new Map();
  messages = [];
  calls = new Map();
  frames = [];
  agents = [
    {
      id: "rvn",
      name: "RVN",
      status: "waiting-for-you",
      unread: 2,
      openQuestions: 2,
      attention: 2,
      contextTokens: 84210,
      model: "claude-opus-5-6",
      voiceId: "v-river",
      link: `${T3}/rvn-main`,
      ...profile("rvn", "RVN"),
      subagents: [
        { id: "t-rvn-1", title: "Миграция отчётов на новый API", state: "active", runStatus: "running", activity: "Прогоняю тесты отчётов после переноса эндпоинтов", activityAt: ago(3), link: `${T3}/t-rvn-1`, branch: "crew/rvn/reports-a1b2", callable: true },
        { id: "t-rvn-2", title: "Письмо клиенту по счёту", state: "active", runStatus: "completed", activity: "Черновик готов, жду решения супер-агента", activityAt: ago(26), link: `${T3}/t-rvn-2`, branch: null, callable: true },
        { id: "t-rvn-3", title: "Аудит прав доступа", state: "done", runStatus: "completed", activity: "Отчёт по доступам отправлен супер-агенту", activityAt: ago(300), link: `${T3}/t-rvn-3`, branch: null, task: "access-audit", callable: true },
        { id: "pending-7f3a", title: "Сверка выгрузки с бухгалтерией", state: "queued", runStatus: null, activity: null, activityAt: ago(2), link: "", branch: null, task: "reports-reconcile", callable: false }
      ]
    },
    {
      id: "heartbit",
      name: "HeartBit",
      status: "working",
      unread: 1,
      openQuestions: 0,
      attention: 0,
      contextTokens: 31800,
      model: "claude-opus-5-6",
      voiceId: "v-artem",
      link: `${T3}/hb-main`,
      ...profile("heartbit", "HeartBit"),
      subagents: [
        { id: "t-hb-1", title: "Экран онбординга", state: "active", runStatus: "running", activity: "Собираю экран выбора целей, осталось два состояния", activityAt: ago(1), link: `${T3}/t-hb-1`, branch: "crew/heartbit/onboarding-x9k2", callable: true },
        { id: "t-hb-2", title: "Пуш-уведомления iOS", state: "active", runStatus: "failed", activity: "Сборка упала: нет профиля подписи", activityAt: ago(42), link: `${T3}/t-hb-2`, branch: "crew/heartbit/push-77aa", callable: true },
        { id: "mcp:launch:hb-12", title: "hb-12 · Экран тарифов", state: "active", runStatus: "completed", activity: "Спек готов, жду ок на два вопроса", activityAt: ago(12), link: `${T3}/mcp%3Alaunch%3Ahb-12`, branch: null, task: "hb-12", linked: true, callable: true }
      ]
    },
    { id: "recapp", name: "RECAPP", status: "idle", unread: 0, openQuestions: 0, attention: 0, contextTokens: 12000, model: "claude-fable-5-2", voiceId: "v-kari", link: `${T3}/recapp-main`, ...profile("recapp", "RECAPP"), subagents: [] },
    { id: "life", name: "Жизнь", status: "refreshing", unread: 0, openQuestions: 0, attention: 0, contextTokens: null, model: "claude-opus-5-6", voiceId: "v-marina", link: null, ...profile("life", "Жизнь"), subagents: [] }
  ];

  msg("rvn", "system", "notice", { text: "Context refreshed from memory" }, 26 * 60);
  msg("rvn", "andrei", "text", { text: "Проверь, что с отчётами для бухгалтерии, и запусти миграцию, если всё готово", via: "voice" }, 25 * 60 + 50);
  msg(
    "rvn",
    "agent",
    "text",
    {
      text: "Понял. План такой:\n\n1. Перенести **три эндпоинта** отчётов на новый API.\n2. Прогнать тесты и сравнить выгрузки за ноябрь.\n3. Показать тебе разницу, если она есть.\n\nЗапустил саб-агента *«Миграция отчётов на новый API»*, он работает в отдельной ветке. Главный файл — `reports/export.ts`, подробности [в T3](https://app.t3.codes/threads/env-mock/t-rvn-1).",
      via: "text"
    },
    25 * 60 + 48
  );
  callMsg("rvn", "in", "ended", 25 * 60, 192, null, [
    ["andrei", "Что там с миграцией?"],
    ["agent", "Два эндпоинта перенесены, третий в работе. Тесты зелёные."],
    ["andrei", "Хорошо, вечером покажи разницу в выгрузках."],
    ["agent", "Договорились, напишу, когда будет готово."]
  ]);
  msg("rvn", "system", "notice", { text: "Sub-agent “Письмо клиенту по счёту” started" }, 120);
  msg(
    "rvn",
    "agent",
    "question",
    {
      questionId: "q1",
      task: "Письмо клиенту по счёту",
      context: "Клиент просил перенести оплату счёта №214 на декабрь. Саб-агент подготовил вежливый ответ с новой датой.",
      question: "Согласовать перенос оплаты на 15 декабря?",
      options: ["Предложить 10 декабря"],
      recommendation: "Согласовать 15 декабря — клиент платит стабильно",
      ifNoAnswer: "Оставлю черновик в почте до завтра",
      urgent: false,
      status: "answered",
      answer: "Да — принимаю рекомендацию: Согласовать 15 декабря — клиент платит стабильно",
      answeredAt: ago(95)
    },
    110
  );
  msg("rvn", "agent", "text", { text: "Черновик письма лежит в почте, отправку оставил тебе.", via: "text" }, 90);
  callMsg("rvn", "out", "missed", 50, 0, "Нужно решение по доступу подрядчика к базе", []);
  msg(
    "rvn",
    "agent",
    "question",
    {
      questionId: "q2",
      task: "Миграция отчётов на новый API",
      context: "Все три эндпоинта перенесены, тесты зелёные. Выгрузка за ноябрь совпала со старой до копейки, кроме **двух строк** с округлением НДС — в новой версии округление правильное.",
      question: "Выкатывать новую выгрузку сегодня вечером?",
      options: ["Подождать сверки с бухгалтерией", "Выкатить только для меня"],
      recommendation: "Выкатить сегодня в 19:00, старую выгрузку оставить на неделю как запасную",
      ifNoAnswer: "Подожду до завтра 10:00 и выкачу с запасной выгрузкой",
      urgent: false,
      status: "open"
    },
    12
  );
  msg(
    "rvn",
    "agent",
    "question",
    {
      questionId: "q3",
      task: "Аудит прав доступа",
      context: "У бывшего подрядчика остался доступ на чтение к продовой базе. Последний вход — 40 дней назад.",
      question: "Отозвать доступ прямо сейчас?",
      options: ["Отозвать завтра утром"],
      recommendation: "Отозвать сейчас",
      ifNoAnswer: "Через час отзову сам и напишу, что сделал",
      urgent: true,
      status: "open"
    },
    4
  );

  msg("heartbit", "andrei", "text", { text: "Как дела с онбордингом?", via: "text" }, 70);
  msg(
    "heartbit",
    "agent",
    "text",
    {
      text: "Экран выбора целей почти готов. Осталось:\n\n- пустое состояние\n- состояние ошибки сети\n\nПуш-уведомления упали на сборке — нет профиля подписи. Это можно починить только из твоего аккаунта Apple, напишу вопросом, когда дойдём.\n\n```\nerror: No profiles for 'app.heartbit' were found\n```",
      via: "text"
    },
    66
  );
  callMsg("heartbit", "out", "declined", 30, 0, "Хотел показать экран онбординга", []);
  msg("heartbit", "agent", "text", { text: "Ок, позже. Продолжаю с пустым состоянием.", via: "text" }, 29);

  msg("life", "system", "notice", { text: "Refreshing memory, back in a minute" }, 2);

  for (const a of agents) a.lastMessageAt = lastMessageAt(a.id);
  for (const a of agents) a.readMessageId = markFor(a.id, a.unread);
  lastInbox = JSON.stringify(inboxItems());
}

function seedMemory(): Map<string, { sections: MemoryLines[]; updatedAt: string | null }> {
  const sections = (rules: string[], tasks: string[], other: [string, string[]][], now: string[], decisions: string[]): MemoryLines[] => [
    { key: "rules", title: "Standing rules", file: "memory.md", lines: rules },
    { key: "tasks", title: "Open tasks", file: "tasks", lines: tasks },
    ...other.map(([title, lines]) => ({ key: "other" as const, title, file: "memory.md", lines })),
    { key: "now", title: "Recent", file: "recent.md", lines: now },
    { key: "decisions", title: "Recently replaced", file: "decisions.md", lines: decisions }
  ];
  return new Map([
    [
      "rvn",
      {
        updatedAt: ago(38),
        sections: sections(
          [
            "Answer Andrei in Russian: short, the most important thing first.",
            "Never push to main in client repositories; open a branch and ask.",
            "Accounting exports go out only after Andrei's OK."
          ],
          [
            "reports-migration · Move the reports to the new API · tests green, waits for the release decision (q2)",
            "invoice-214 · Reply to the client about invoice 214 · draft in the mailbox, sending is Andrei's",
            "access-audit · Contractor access review · report sent, one account still to revoke (q3)",
            "reports-reconcile · Reconcile the export with accounting · queued after the migration"
          ],
          [
            [
              "Facts",
              [
                "Accounting closes the month on the 5th; exports must be ready by the 3rd.",
                "Staging database reports-staging is read-only for sub-agents.",
                "Andrei prefers a call for anything that needs a decision within the hour."
              ]
            ]
          ],
          ["2026-12-02 11:40: waiting for Andrei on the release time of the new export and on the contractor access."],
          [
            "2026-12-02 11:40 Keep the old export for a week as a fallback after the release.",
            "2026-12-01 Round VAT per line, as the new API does.",
            "2026-11-28 The reports migration runs in its own branch with a sub-agent.",
            "2026-11-27 Client letters: polite tone, no discounts without Andrei."
          ]
        )
      }
    ],
    [
      "heartbit",
      {
        updatedAt: ago(70),
        sections: sections(
          ["Andrei tests builds on his own iPhone; never ask him to install TestFlight betas at night.", "Design decisions go to Andrei as one question with screenshots."],
          ["onboarding · Goal picker onboarding screen · empty and network error states left", "ios-push · Push notifications on iOS · blocked: no signing profile, needs Andrei's Apple account"],
          [["Facts", ["Bundle id app.heartbit; the team is the free Personal Team for now."]]],
          ["Building the empty state of the goal picker."],
          ["2026-12-01 Onboarding asks for at most three goals.", "2026-11-30 Pushes wait until the paid Apple account is set up."]
        )
      }
    ],
    [
      "recapp",
      {
        updatedAt: ago(26 * 60),
        sections: sections(["Keep the demo video under two minutes."], [], [], [], ["2026-11-29 Demo recorded on the staging build."])
      }
    ],
    ["life", { updatedAt: null, sections: sections([], [], [], [], []) }]
  ]);
}

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const DATED = /^(\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?)\s+(.+)$/;

function memoryItem(key: MemoryKey, line: string, taken: Set<string>): MemoryItem {
  const base = `m${createHash("sha1").update(`${key}\n${line}`).digest("hex").slice(0, 12)}`;
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  const item: MemoryItem = { id, text: line };
  if (key === "tasks") {
    const [task, title, ...rest] = line.split(" · ");
    if (title !== undefined && SLUG.test(task)) Object.assign(item, { task, title, ...(rest.length ? { state: rest.join(" · ") } : {}) });
  }
  if (key === "decisions") {
    const m = DATED.exec(line);
    if (m) Object.assign(item, { date: m[1], text: m[2] });
  }
  return item;
}

function memoryView(agentId: string): MemoryView | null {
  const mem = memory.get(agentId);
  if (!mem) return null;
  return {
    agentId,
    updatedAt: mem.updatedAt,
    sections: mem.sections.map((s) => {
      const taken = new Set<string>();
      const items = s.lines.map((line) => memoryItem(s.key, line, taken));
      for (const item of items) {
        const fix = memoryFixes.get(`${agentId}:${item.id}`);
        if (fix) item.pending = fix;
      }
      return { key: s.key, title: s.title, file: s.file, items };
    })
  };
}

function findMemoryLine(agentId: string, itemId: string): { section: MemoryLines; index: number; item: MemoryItem } | null {
  const mem = memory.get(agentId);
  for (const section of mem?.sections ?? []) {
    const taken = new Set<string>();
    for (let index = 0; index < section.lines.length; index++) {
      const item = memoryItem(section.key, section.lines[index], taken);
      if (item.id === itemId) return { section, index, item };
    }
  }
  return null;
}

function pushMemory(agentId: string): void {
  const view = memoryView(agentId);
  for (const [ws, watched] of watchers) if (watched === agentId) send(ws, { t: "memory", memory: view });
}

function applyFix(agentId: string, itemId: string): void {
  const key = `${agentId}:${itemId}`;
  const fix = memoryFixes.get(key);
  const found = findMemoryLine(agentId, itemId);
  memoryFixes.delete(key);
  const mem = memory.get(agentId);
  if (!fix || !found || !mem) return;
  if (fix.action === "forget") found.section.lines.splice(found.index, 1);
  else found.section.lines[found.index] = found.item.date ? `${found.item.date} ${fix.text}` : String(fix.text);
  mem.updatedAt = new Date().toISOString();
  pushMemory(agentId);
}

function rank(item: InboxItem): number {
  if (item.kind === "question") return item.urgent ? 0 : 2;
  if (item.kind === "secret" || item.kind === "prompt") return 1;
  if (item.kind === "missed-call") return 3;
  return item.kind === "pr" ? 4 : 5;
}

function sampleUsage(): UsageMeter[] {
  const week = ago(-3 * 24 * 60 - 140);
  const month = ago(-19 * 24 * 60 - 300);
  return [
    {
      id: "claude",
      name: "Claude",
      leftPercent: 81,
      severity: "normal",
      resetsAt: week,
      spent24h: 19.2,
      spentSince: null,
      pace: false,
      limits: [
        { label: "Session (5 h)", usedPercent: 12.5, resetsAt: ago(-140), severity: "normal" },
        { label: "Week, all models", usedPercent: 19, resetsAt: week, severity: "normal" },
        { label: "Week, Fable only", usedPercent: 6.4, resetsAt: week, severity: "normal" }
      ],
      detail: null,
      checkedAt: ago(2),
      error: null
    },
    {
      id: "elevenlabs",
      name: "ElevenLabs",
      leftPercent: 52.9,
      severity: "normal",
      resetsAt: month,
      spent24h: 6.3,
      spentSince: null,
      pace: false,
      limits: [{ label: "Month", usedPercent: 47.1, resetsAt: month, severity: "normal" }],
      detail: "62,061 of 131,840 credits used",
      checkedAt: ago(4),
      error: null
    }
  ];
}

function setUsage(next: UsageMeter[]): void {
  usage = next;
  const json = JSON.stringify(usage);
  if (json === lastUsage) return;
  lastUsage = json;
  for (const ws of clients) send(ws, { t: "usage", meters: usage });
}

function samplePrs(): OpenPr[] {
  const pr = (repo: string, number: number, title: string, hoursAgo: number, review: PullRequest["review"], checks: PullRequest["checks"], conflicts: boolean, author: string | null = null): PullRequest => ({
    repo,
    number,
    title,
    url: `https://github.com/${repo}/pull/${number}`,
    createdAt: ago(hoursAgo * 60),
    updatedAt: ago(Math.max(1, hoursAgo * 30)),
    review,
    checks,
    conflicts,
    author
  });
  return [
    { agentId: "rvn", pr: pr("acme/reports-api", 42, "Move the November export to the new reports API", 50, "approved", "passing", false) },
    { agentId: "heartbit", pr: pr("acme/heartbit-ios", 118, "Goal picker onboarding screen with the empty and error states", 5, "changes_requested", "failing", true) },
    { agentId: null, pr: pr("acme/infra", 7, "Run CI on Node 22", 26, "review_required", "running", false) }
  ];
}

function openPr(raw: any): OpenPr | null {
  if (!raw || typeof raw !== "object" || typeof raw.repo !== "string") return null;
  const number = Number(raw.number ?? 1);
  const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString();
  return {
    agentId: typeof raw.agentId === "string" ? raw.agentId : null,
    pr: {
      repo: raw.repo,
      number,
      title: String(raw.title ?? "Pull request"),
      url: String(raw.url ?? `https://github.com/${raw.repo}/pull/${number}`),
      createdAt,
      updatedAt: createdAt,
      review: raw.review ?? null,
      checks: raw.checks ?? null,
      conflicts: raw.conflicts === true,
      author: typeof raw.author === "string" ? raw.author : null
    }
  };
}

function inboxItems(): InboxItem[] {
  const out: InboxItem[] = [];
  for (const m of messages) {
    if (m.role !== "agent") continue;
    if (m.kind === "question" && m.body?.status === "open") out.push({ id: `q${m.id}`, agentId: m.agentId, kind: "question", urgent: m.body?.urgent === true, at: m.createdAt, message: m });
    else if (m.kind === "secret" && m.body?.status === "pending") out.push({ id: `s${m.id}`, agentId: m.agentId, kind: "secret", urgent: false, at: m.createdAt, message: m });
    else if (m.kind === "call" && m.body?.status === "missed" && m.id > (agentById(m.agentId)?.readMessageId ?? 0)) out.push({ id: `c${m.id}`, agentId: m.agentId, kind: "missed-call", urgent: false, at: m.createdAt, message: m });
  }
  for (const p of prompts) out.push({ id: p.id, agentId: p.agentId, kind: "prompt", urgent: false, at: p.at, prompt: { text: p.text, kind: p.kind, link: p.link } });
  for (const { agentId, pr } of prs) out.push({ id: `pr:${pr.repo}#${pr.number}`, agentId, kind: "pr", urgent: false, at: pr.createdAt, pr });
  for (const a of agents) for (const item of a.agenda) out.push({ id: item.id, agentId: a.id, kind: "agenda", urgent: false, at: item.createdAt, agenda: item });
  return out.sort((x, y) => rank(x) - rank(y) || (x.at < y.at ? -1 : x.at > y.at ? 1 : 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

const TODO_MAX = 200;
const TODO_DONE_SHOWN = 20;

function todoTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const title = value.replace(/\s+/g, " ").trim();
  return title && title.length <= TODO_MAX ? title : null;
}

function todoNum(t: TodoItem): number {
  return Number(t.id.slice(1));
}

function todoList(): TodoItem[] {
  const open = todos.filter((t) => !t.done).sort((a, b) => todoNum(a) - todoNum(b));
  const done = todos.filter((t) => t.done).sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? "") || todoNum(b) - todoNum(a));
  return [...open, ...done.slice(0, TODO_DONE_SHOWN)];
}

function addTodo(title: string, done = false): TodoItem {
  const now = new Date().toISOString();
  const item: TodoItem = { id: `t${++todoSeq}`, title, done, createdAt: now, updatedAt: now, doneAt: done ? now : null };
  todos.push(item);
  broadcast({ t: "todos", items: todoList() });
  return item;
}

function setTodo(id: unknown, change: { done?: unknown; title?: unknown }): void {
  const item = todos.find((t) => t.id === id);
  if (!item) return;
  const done = typeof change.done === "boolean" ? change.done : undefined;
  const title = change.title === undefined ? undefined : todoTitle(change.title);
  if (done === undefined && title === undefined) return;
  if (title === null) return;
  if ((done === undefined || done === item.done) && (title === undefined || title === item.title)) return;
  const now = new Date().toISOString();
  if (done !== undefined && done !== item.done) {
    item.done = done;
    item.doneAt = done ? now : null;
  }
  if (title !== undefined) item.title = title;
  item.updatedAt = now;
  broadcast({ t: "todos", items: todoList() });
}

function removeTodo(id: unknown): void {
  if (!todos.some((t) => t.id === id)) return;
  todos = todos.filter((t) => t.id !== id);
  broadcast({ t: "todos", items: todoList() });
}

function scheduleInbox(): void {
  if (inboxQueued) return;
  inboxQueued = true;
  setImmediate(() => {
    inboxQueued = false;
    const items = inboxItems();
    const json = JSON.stringify(items);
    if (json === lastInbox) return;
    lastInbox = json;
    for (const ws of clients) send(ws, { t: "inbox", items });
  });
}

function countsUnread(m: Message): boolean {
  return m.role === "agent" && !(m.kind === "text" && m.body?.via === "call");
}

function lastId(agentId: string): number {
  return messages.filter((m) => m.agentId === agentId).reduce((n, m) => Math.max(n, m.id), 0);
}

function markFor(agentId: string, unread: number): number {
  const counted = messages.filter((m) => m.agentId === agentId && countsUnread(m));
  if (unread <= 0 || counted.length === 0) return lastId(agentId);
  return counted[Math.max(0, counted.length - unread)].id - 1;
}

function pngSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function attachedFiles(agentId: string, raw: unknown): StoredFile["meta"][] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out: StoredFile["meta"][] = [];
  for (const id of raw) {
    const file = files.get(String(id));
    if (!file || file.agentId !== agentId) return null;
    if (file.meta.duration !== undefined && !file.meta.transcript) file.meta.transcript = { state: "pending" };
    out.push({ ...file.meta });
  }
  return out;
}

function lastMessageAt(agentId: string): string | null {
  let at: string | null = null;
  for (const m of messages) if (m.agentId === agentId && (m.role === "andrei" || m.role === "agent") && (at === null || m.createdAt > at)) at = m.createdAt;
  return at;
}

function profile(id: string, name: string, extra: Partial<AgentView> = {}): Pick<AgentView, "projectName" | "alias" | "persona" | "activity" | "agenda" | "schedules" | "pinnedAt" | "lastMessageAt" | "deliveredUpTo" | "readUpTo" | "look" | "baseLook"> {
  return { projectName: name, alias: null, persona: null, activity: null, agenda: [], schedules: [], pinnedAt: null, lastMessageAt: null, deliveredUpTo: null, readUpTo: null, look: null, baseLook: null, ...extra };
}

const NEW_AGENT = {
  projectsDir: "~/projects",
  voiceChats: true,
  looks: { shapes: LOOK_SHAPES.map((s) => ({ ...s })), colors: LOOK_COLORS.map((c) => ({ ...c })), crests: LOOK_CRESTS.map((c) => ({ ...c })), version: BIRD_VERSION }
};

function agentResult(ws: WebSocket, nonce: unknown, result: { agentId: string } | { error: string }): void {
  send(ws, { t: "agent.result", nonce: typeof nonce === "string" ? nonce : "", ...("error" in result ? { ok: false, error: result.error } : { ok: true, agentId: result.agentId }) });
}

function broadcastArchived(): void {
  broadcast({ t: "archived", archived });
}

function archiveAgent(agentId: string): string | null {
  const agent = agentById(agentId);
  if (!agent) return "There is no such agent.";
  if ([...calls.values()].some((c) => c.agentId === agentId && (c.status === "ringing" || c.status === "active"))) return `End the call with ${agent.name} first.`;
  agents = agents.filter((a) => a.id !== agentId);
  shelved.set(agentId, agent);
  archived = [{ id: agent.id, name: agent.name, archivedAt: new Date().toISOString(), look: agent.look, baseLook: agent.baseLook }, ...archived];
  broadcast({ t: "agent.removed", agentId });
  broadcastArchived();
  return null;
}

function createAgent(frame: Frame, ws: WebSocket): void {
  const name = typeof frame.name === "string" ? cleanAgentName(frame.name) : "";
  const look = parseLook(frame.look);
  const area = typeof frame.area === "string" ? frame.area.trim() : "";
  const persona = typeof frame.persona === "string" ? frame.persona.trim() || null : null;
  const fail = (error: string) => agentResult(ws, frame.nonce, { error });
  if (!agentNameValid(name)) return fail("Name: 1 to 32 characters.");
  const id = agentSlug(name);
  if (!id) return fail("The name needs a letter or a digit.");
  if (!look) return fail("Pick a look.");
  if (area.length < 1 || area.length > AGENT_AREA_MAX) return fail("Say what it does: up to 4000 characters.");
  if ((persona?.length ?? 0) > AGENT_PERSONA_MAX) return fail("Character: up to 1500 characters.");
  if (agentById(id) || archived.some((a) => a.id === id)) return fail(`There is already an agent called ${id}: pick another name.`);
  if (config.createError) {
    const error = config.createError;
    config.createError = "";
    return fail(error);
  }
  later(config.createMs, () => {
    const agent: AgentView = {
      id,
      name,
      status: "idle",
      unread: 0,
      openQuestions: 0,
      attention: 0,
      contextTokens: null,
      model: "claude-opus-5-6",
      voiceId: "v-kari",
      link: `${T3}/${id}-main`,
      subagents: [],
      ...profile(id, name, { persona, look })
    };
    agents.push(agent);
    broadcast({ t: "agent", agent });
    agentResult(ws, frame.nonce, { agentId: id });
    later(config.greetingAfterMs, () => {
      if (agentById(id)) post(id, "agent", "text", { text: `Hi, I’m ${name}. I take care of: ${area.replace(/[.!?]+$/, "")}. First I need to know where to start.`, via: "text" });
    });
  });
}

function sortedAgents(): AgentView[] {
  const order = new Map(agents.map((a, i) => [a.id, i]));
  return agents.slice().sort((a, b) => {
    if (a.pinnedAt || b.pinnedAt) {
      if (!a.pinnedAt) return 1;
      if (!b.pinnedAt) return -1;
      if (a.pinnedAt !== b.pinnedAt) return a.pinnedAt < b.pinnedAt ? 1 : -1;
    }
    const x = a.lastMessageAt ?? "";
    const y = b.lastMessageAt ?? "";
    if (x !== y) return x < y ? 1 : -1;
    return (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
  });
}

reset();

const clients = new Set<WebSocket>();
const hosts = new WeakMap<WebSocket, string>();

function send(ws: WebSocket, frame: object): void {
  if (ws.readyState === WebSocket.OPEN && !dead.has(ws)) ws.send(JSON.stringify(frame));
}

function broadcast(frame: object): void {
  for (const ws of clients) send(ws, frame);
  scheduleInbox();
}

function snapshot(): object {
  const byAgent: Record<string, Message[]> = {};
  for (const a of agents) byAgent[a.id] = messages.filter((m) => m.agentId === a.id).slice(-200);
  return { t: "snapshot", agents: sortedAgents(), messages: byAgent, speechRate, sleep, inbox: inboxItems(), todos: todoList(), usage, archived, newAgent: NEW_AGENT };
}

function agentById(id: string): AgentView | undefined {
  return agents.find((a) => a.id === id);
}

function withCallable(sub: SubView): SubView {
  return { ...sub, callable: sub.callable ?? !(sub.id.startsWith("pending-") || sub.state === "queued") };
}

function updateAgent(id: string, patch: Partial<AgentView>): void {
  const a = agentById(id);
  if (!a) return;
  Object.assign(a, Array.isArray(patch.subagents) ? { ...patch, subagents: (patch.subagents as SubView[]).map(withCallable) } : patch);
  broadcast({ t: "agent", agent: a });
}

function refresh(agentId: string): void {
  const a = agentById(agentId);
  if (!a) return;
  const open = messages.filter((m) => m.agentId === agentId && m.kind === "question" && m.body?.status === "open").length;
  const secrets = messages.filter((m) => m.agentId === agentId && m.kind === "secret" && m.body?.status === "pending").length;
  const ringing = [...calls.values()].some((c) => c.agentId === agentId && c.status === "ringing") ? 1 : 0;
  const attention = open + secrets + ringing + (missedUnseen.get(agentId) ?? 0) + (t3Pending.get(agentId) ?? 0);
  const busy = !!a.activity && secrets === 0 && !(t3Pending.get(agentId) ?? 0);
  const status = ringing > 0 ? "waiting-for-you" : busy ? "working" : attention > 0 ? "waiting-for-you" : a.status === "waiting-for-you" ? "idle" : a.status;
  if (a.openQuestions === open && a.attention === attention && a.status === status) return;
  updateAgent(agentId, { openQuestions: open, attention, status });
}

function post(agentId: string, role: Message["role"], kind: Message["kind"], body: any): Message {
  const m: Message = { id: ++seq, agentId, role, kind, body, createdAt: new Date().toISOString(), topic: null };
  messages.push(m);
  broadcast({ t: "message", message: m });
  if ((role === "andrei" || role === "agent") && agentById(agentId)) updateAgent(agentId, { lastMessageAt: m.createdAt });
  if (role === "andrei" && sleep && m.createdAt > sleep.since) setSleep(null, "andrei-input");
  return m;
}

function setSleep(next: Sleep, _why: string): void {
  sleep = next;
  broadcast({ t: "sleep", sleep });
}

function replyRef(agentId: string, raw: unknown): object | undefined {
  const m = messages.find((x) => x.id === Number(raw) && x.agentId === agentId && x.kind === "text" && (x.role === "andrei" || x.role === "agent"));
  if (!m) return undefined;
  const flat = String(m.body?.text ?? "").replace(/[*_~#>`]+/g, "").replace(/\s+/g, " ").trim();
  return { id: m.id, role: m.role, text: flat.length > 280 ? `${flat.slice(0, 279)}…` : flat, ...(m.body?.via === "voice" ? { via: "voice" } : {}) };
}

function callBody(c: CallView): object {
  return { callId: c.id, direction: c.direction, status: c.status, reason: c.reason, startedAt: c.startedAt, endedAt: c.endedAt, transcript: c.transcript, ...(c.from ? { from: c.from } : {}), ...(c.to ? { to: c.to } : {}), ...(c.room ? { room: c.room } : {}), firstAt: c.firstAt ?? c.startedAt };
}

function saveCall(c: CallView): void {
  calls.set(c.id, c);
  const m = messages.find((x) => x.kind === "call" && x.body?.callId === c.id);
  if (m) {
    m.body = callBody(c);
    broadcast({ t: "message", message: m });
  }
  broadcast({ t: "call", call: c });
  refresh(c.agentId);
}

function liveCallId(id: string): string {
  let at = id;
  for (let hops = 0; successors.has(at) && hops < 20; hops++) at = successors.get(at) as string;
  return at;
}

function peerOf(c: CallView, extra: Partial<CallPeer> = {}): CallPeer {
  return { agentId: c.agentId, name: agentById(c.agentId)?.name ?? c.agentId, ...extra };
}

function audioFrame(callId: string): { t: string; callId: string; seq: number; item: number; mime: string } {
  const at = audioSeq.get(callId) ?? { seq: 0, item: 0 };
  const next = { seq: at.seq + 1, item: at.item + 1 };
  audioSeq.set(callId, next);
  return { t: "call.audio", callId, seq: next.seq, item: next.item, mime: "audio/mpeg" };
}

function sayBeforeMove(old: CallView, text: string): void {
  phase(old.id, "speaking");
  const header = JSON.stringify(audioFrame(old.id));
  const audio = silenceMp3(config.handoverSpeechMs);
  for (const ws of clients) {
    if (ws.readyState !== WebSocket.OPEN || dead.has(ws)) continue;
    ws.send(header);
    ws.send(audio, { binary: true });
  }
  old.transcript.push({ who: "agent", text, at: new Date().toISOString() });
}

function afterHandover(step: () => void): void {
  if (config.handoverHold) held.push(step);
  else later(config.handoverMs, step);
}

function announce(c: CallView): void {
  calls.set(c.id, c);
  post(c.agentId, c.direction === "in" ? "andrei" : "agent", "call", callBody(c));
  broadcast({ t: "call", call: c });
  refresh(c.agentId);
  phase(c.id, "thinking");
}

function speakLeg(c: CallView): void {
  later(config.legSpeechMs, () => {
    if (calls.get(c.id)?.status === "active") speak(c, "Я на связи, продолжаем.", silenceMp3(1500));
  });
}

function endLeg(c: CallView, to?: CallPeer): void {
  c.status = "ended";
  c.endedAt = new Date().toISOString();
  if (to) c.to = to;
  saveCall(c);
}

function legId(): string {
  return `c${randomBytes(6).toString("hex")}`;
}

function seatOf(agentId: string, task: SeatTask | null = null): RoomSeat {
  const a = agentById(agentId);
  return { agentId, name: a?.name ?? agentId, look: a?.look ? lookKey(a.look) : null, environment: null, task, state: "here", leftAt: null };
}

function roomOf(c: CallView): RoomSeat[] {
  return c.room ?? [seatOf(c.agentId)];
}

type Handover = { farewell?: boolean; task?: SeatTask | null; host?: string; settled?: () => void };

function hereFor(target: { url: string }, host: string | undefined): { name: string; url: string } {
  const own = host ? config.environments.find((e) => URL.canParse(e.url) && new URL(e.url).host === host) : undefined;
  return own ?? config.environments.find((e) => e.url !== target.url) ?? { name: "Here", url: "http://127.0.0.1" };
}

function transferCall(oldId: string, agentId: string, note: string | null, endFirst: boolean, how: Handover = {}): { id: string } | string {
  const old = calls.get(liveCallId(oldId));
  const target = agentById(agentId);
  if (!old || old.status !== "active") return "You are not in a live call: crew transfer moves a live call.";
  if (moving.has(old.id)) return "This call is already being transferred.";
  if (!target) return `There is no agent ${agentId}.`;
  if (target.id === old.agentId) return "You already hold this call.";
  if ([...calls.values()].some((c) => c.agentId === target.id && c.status === "active" && c.id !== old.id)) return `${target.name} is already in a call.`;
  moving.add(old.id);
  const from = peerOf(old, { callId: old.id });
  const room = seatRoom(roomOf(old), seatOf(target.id, how.task ?? null), { agentId: old.agentId, name: from.name }, Date.now());
  const next: CallView = { id: legId(), agentId: target.id, direction: "in", status: "active", reason: null, startedAt: new Date().toISOString(), endedAt: null, transcript: [], from: { ...from, note }, room, firstAt: old.firstAt ?? old.startedAt };
  const to = { agentId: target.id, name: target.name, callId: next.id, look: target.look ? lookKey(target.look) : null };
  if (how.farewell !== false) sayBeforeMove(old, `Переключаю на ${target.name}.`);
  post(old.agentId, "system", "notice", { text: `Call transferred to ${target.name}.`, transfer: { from, to } });
  post(target.id, "system", "notice", { text: note ? `Call transferred from ${from.name}: ${note}` : `Call transferred from ${from.name}`, transfer: { from, to } });
  saveCall(old);
  afterHandover(() => {
    moving.delete(old.id);
    if (calls.get(old.id)?.status !== "active") return;
    const ws = bound.get(old.id);
    if (ws) bound.set(next.id, ws);
    successors.set(old.id, next.id);
    if (endFirst) endLeg(old, to);
    announce(next);
    if (!endFirst) endLeg(old, to);
    later(config.followMs, () => {
      if (followed.has(next.id) || calls.get(next.id)?.status !== "active") return;
      endLeg(next);
      post(target.id, "system", "notice", { text: `${from.name} transferred a call here, but the app did not follow it: call ${target.name} to go on.` });
    });
    how.settled?.();
    speakLeg(next);
  });
  return { id: next.id };
}

function transferAway(oldId: string, agentId: string, environment: { name: string; url: string }, note: string | null, how: Handover = {}): { id: string } | string {
  const old = calls.get(liveCallId(oldId));
  const target = agentById(agentId);
  if (!old || old.status !== "active") return "You are not in a live call: crew transfer moves a live call.";
  if (moving.has(old.id)) return "This call is already being transferred.";
  if (!target) return `There is no agent ${agentId}.`;
  moving.add(old.id);
  const here = hereFor(environment, how.host);
  const ticket = randomBytes(16).toString("base64url");
  const room = seatRoom(sentRoom(roomOf(old), here), seatOf(target.id), { agentId: old.agentId, name: peerOf(old).name, environment: here }, Date.now(), environment);
  preopened.set(ticket, { id: legId(), agentId: target.id, direction: "in", status: "active", reason: null, startedAt: new Date().toISOString(), endedAt: null, transcript: [], from: { ...peerOf(old), environment: here, note }, room, firstAt: old.firstAt ?? old.startedAt });
  later(config.claimMs, () => preopened.delete(ticket));
  if (how.farewell !== false) sayBeforeMove(old, `Передаю на ${environment.name}.`);
  post(old.agentId, "system", "notice", { text: `Call transferred to ${target.name} on ${environment.name}.`, transfer: { from: peerOf(old, { callId: old.id }), to: { agentId: target.id, name: target.name, environment } } });
  saveCall(old);
  afterHandover(() => {
    moving.delete(old.id);
    if (calls.get(old.id)?.status !== "active") return;
    endLeg(old, { agentId: target.id, name: target.name, environment, ticket, look: target.look ? lookKey(target.look) : null });
    how.settled?.();
  });
  return { id: old.id };
}

function newCall(agentId: string, direction: "in" | "out", status: string, reason: string | null): CallView {
  const id = seq + 1;
  const startedAt = new Date().toISOString();
  const c: CallView = { id: `c${id}`, agentId, direction, status, reason, startedAt, endedAt: null, transcript: [], room: [seatOf(agentId)], firstAt: startedAt };
  post(agentId, direction === "in" ? "andrei" : "agent", "call", callBody(c));
  calls.set(c.id, c);
  broadcast({ t: "call", call: c });
  refresh(agentId);
  return c;
}

function phase(callId: string, p: string): void {
  broadcast({ t: "call.phase", callId, phase: p });
}

function speak(c: CallView, text: string, audio = silentMp3()): void {
  phase(c.id, "speaking");
  const header = JSON.stringify(audioFrame(c.id));
  for (const ws of clients) {
    if (ws.readyState !== WebSocket.OPEN || dead.has(ws)) continue;
    ws.send(header);
    ws.send(audio, { binary: true });
  }
  c.transcript.push({ who: "agent", text, at: new Date().toISOString() });
  saveCall(c);
  later(900, () => {
    if (calls.get(c.id)?.status === "active") phase(c.id, "listening");
  });
}

function bind(callId: string, ws: WebSocket): void {
  const prev = bound.get(callId);
  if (prev && prev !== ws && !config.noMoved) send(prev, { t: "call.moved", callId });
  bound.set(callId, ws);
}

const SWITCHED_NOTE = "He switched to you himself.";
const SWITCH_UNREADABLE = "That switch could not be read.";

function switchName(value: unknown): string | null {
  return typeof value === "string" && value.trim() && value.length <= 200 ? value.trim() : null;
}

function switchTarget(raw: unknown): SwitchTo | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const to = raw as Record<string, unknown>;
  const keys = Object.keys(to).filter((key) => to[key] !== undefined && to[key] !== null);
  const threadId = switchName(to.threadId);
  const environment = switchName(to.environment);
  const agentId = switchName(to.agentId);
  if (keys.includes("threadId")) return threadId && keys.length === 1 ? { threadId } : null;
  if (keys.includes("environment")) {
    if (!environment || keys.some((key) => key !== "environment" && key !== "agentId")) return null;
    if (!keys.includes("agentId")) return { environment };
    return agentId ? { environment, agentId } : null;
  }
  return agentId && keys.length === 1 ? { agentId } : null;
}

function voiceChatFor(threadId: string): { agentId: string; task: SeatTask } | null {
  const sub = agents.flatMap((a) => a.subagents as SubView[]).find((one) => one.id === threadId);
  if (!sub || sub.callable === false) return null;
  const agentId = `vc-${createHash("sha1").update(threadId).digest("hex").slice(0, 8)}`;
  if (!agentById(agentId)) {
    const chat: AgentView = { id: agentId, name: sub.title.slice(0, 60), status: "idle", unread: 0, openQuestions: 0, attention: 0, contextTokens: null, model: "claude-opus-5-6", voiceId: null, link: null, ...profile(agentId, sub.title), subagents: [] } as AgentView;
    agents.push(chat);
    broadcast({ t: "agent", agent: chat });
  }
  return { agentId, task: { threadId, title: sub.title } };
}

function moved(result: { id: string } | string): string | null {
  return typeof result === "string" ? result : null;
}

function unknownServer(name: string, host: string | undefined): string {
  const own = hereFor({ url: "" }, host);
  const names = config.environments.filter((e) => e.name !== own.name).map((e) => e.name).join(", ") || "none";
  return `Unknown server "${name.slice(0, 60)}"; the servers: ${names}.`;
}

function startSwitch(callId: string, to: SwitchTo, how: Handover): string | null {
  const old = calls.get(liveCallId(callId));
  if (!old || old.status !== "active") return "You are not in a live call: crew transfer moves a live call.";
  const quiet = { ...how, farewell: false };
  if ("threadId" in to) {
    const chat = voiceChatFor(to.threadId);
    if (!chat) return `There is no T3 thread ${to.threadId.slice(0, 200)} on this server.`;
    return moved(transferCall(old.id, chat.agentId, SWITCHED_NOTE, false, { ...quiet, task: chat.task }));
  }
  if ("environment" in to) {
    const env = config.environments.find((e) => e.name.toLowerCase() === to.environment.toLowerCase());
    if (!env) return unknownServer(to.environment, how.host);
    return moved(transferAway(old.id, to.agentId ?? agents[0]!.id, env, SWITCHED_NOTE, quiet));
  }
  return moved(transferCall(old.id, to.agentId, SWITCHED_NOTE, false, quiet));
}

function answerSwitch(ws: WebSocket, clientId: string | null, error: string | null): void {
  if (!clientId) return;
  const frame = error ? { t: "ack", clientId, error } : { t: "ack", clientId };
  switchAcks.set(clientId, frame);
  send(ws, frame);
}

function switchCall(ws: WebSocket, frame: Frame): void {
  const callId = String(frame.callId ?? "");
  const clientId = typeof frame.clientId === "string" && frame.clientId ? frame.clientId : null;
  if (bound.get(callId) !== ws && bound.get(liveCallId(callId)) !== ws) {
    ignored.push(frame);
    return;
  }
  const known = clientId ? switchAcks.get(clientId) : undefined;
  if (known) {
    send(ws, known);
    return;
  }
  const to = switchTarget(frame.to);
  if (!to) return answerSwitch(ws, clientId, SWITCH_UNREADABLE);
  if (config.switchSilent) return;
  if (config.switchError) return answerSwitch(ws, clientId, config.switchError);
  const cut = (): void => broadcast({ t: "call.stopAudio", callId: liveCallId(callId) });
  if (config.switchNoLeg) {
    cut();
    later(config.handoverMs, () => answerSwitch(ws, clientId, null));
    return;
  }
  const settled = (): void => answerSwitch(ws, clientId, null);
  const error = startSwitch(callId, to, { host: hosts.get(ws), settled: config.switchAckEarly ? undefined : settled });
  if (error) return answerSwitch(ws, clientId, error);
  cut();
  if (config.switchAckEarly) settled();
}

const rejected = new Map<string, string>();

function ack(ws: WebSocket, clientId: string, callId: string | null = null): void {
  accepted.set(clientId, callId);
  const error = rejected.get(clientId);
  send(ws, error ? { t: "ack", clientId, error } : callId ? { t: "ack", clientId, callId } : { t: "ack", clientId });
}

function transcribe(bytes: Buffer): string {
  const head = bytes.subarray(0, 5).toString("latin1");
  return head === "FAKE:" ? bytes.subarray(5).toString("utf8") : "тестовая фраза";
}

function answerQuestion(m: Message, answer: string): void {
  m.body = { ...m.body, status: "answered", answer, answeredAt: new Date().toISOString() };
  broadcast({ t: "message", message: m });
  refresh(m.agentId);
}

const SECRET_TEXT: Record<string, string> = { saved: "saved securely", declined: "declined", cancelled: "request ended" };

function secretText(label: string, status: string): string {
  return status === "pending" ? `Needs a secret: ${label}. Enter it on Crew’s web page, or in T3.` : `Secret “${label}”: ${SECRET_TEXT[status] ?? SECRET_TEXT.cancelled}.`;
}

function setSecret(m: Message, status: string): void {
  m.body = { ...m.body, status, answeredAt: new Date().toISOString(), text: secretText(m.body.label, status) };
  broadcast({ t: "message", message: m });
  refresh(m.agentId);
}

function answerSecret(frame: Frame, ws: WebSocket): void {
  const nonce = String(frame.nonce ?? "");
  const messageId = Number(frame.messageId);
  const reply = (error: string | null) => {
    if (config.secretSilent) return;
    send(ws, error ? { t: "secret.result", nonce, messageId, ok: false, error } : { t: "secret.result", nonce, messageId, ok: true });
  };
  const m = messages.find((x) => x.id === messageId && x.agentId === String(frame.agentId ?? "") && x.kind === "secret");
  const answer = frame.answer === "save" || frame.answer === "decline" ? frame.answer : null;
  const secret = typeof frame.secret === "string" ? frame.secret : "";
  later(config.secretReplyMs, () => {
    if (!m || !answer) return reply("This secret request is no longer open.");
    if (config.secretError) return reply(config.secretError);
    if (m.body.status !== "pending") return reply("This secret request was already answered.");
    if (answer === "save" && !secret.trim()) return reply("The secret is empty.");
    reply(null);
    if (config.secretSettleMs > 0) later(config.secretSettleMs, () => setSecret(m, answer === "save" ? "saved" : "declined"));
    else setSecret(m, answer === "save" ? "saved" : "declined");
  });
}

function findQuestion(agentId: string, questionId: unknown): Message | undefined {
  return messages.find((x) => x.agentId === agentId && x.kind === "question" && x.body?.questionId === questionId);
}

function handle(frame: Frame, bytes: Buffer | null, ws: WebSocket): void {
  const agentId = String(frame.agentId ?? "");
  const callId = liveCallId(String(frame.callId ?? ""));
  if (frame.callId) followed.add(callId);
  const clientId = typeof frame.clientId === "string" ? frame.clientId : "";
  if (clientId && accepted.has(clientId)) {
    ack(ws, clientId, accepted.get(clientId) ?? null);
    return;
  }
  if (clientId && config.rejectNext && ["send", "answer", "voice.message", "memory.fix"].includes(frame.t)) {
    rejected.set(clientId, config.rejectNext);
    config.rejectNext = "";
    ack(ws, clientId);
    return;
  }
  switch (frame.t) {
    case "send": {
      const text = String(frame.text ?? "").trim();
      const attached = attachedFiles(agentId, frame.attachments);
      if (attached === null) {
        if (clientId) send(ws, { t: "ack", clientId, error: "An attachment wasn’t found. Attach it again." });
        return;
      }
      if ((!text && attached.length === 0) || !agentById(agentId)) return;
      post(agentId, "andrei", "text", { text, via: "text", clientId: clientId || undefined, replyTo: replyRef(agentId, frame.replyTo), ...(attached.length > 0 ? { attachments: attached } : {}) });
      if (clientId) ack(ws, clientId);
      updateAgent(agentId, { status: "working", activity: { kind: "thinking", at: new Date().toISOString() }, unread: 0, readMessageId: lastId(agentId) });
      later(replyDelay, () => {
        post(agentId, "agent", "text", { text: attached.length > 0 && !text ? `Вижу ${attached.length === 1 ? "файл" : "файлы"}: ${attached.map((a) => a.name).join(", ")}.` : `Принял: «${text}». Сейчас посмотрю и вернусь с **планом**.`, via: "text" });
        const a = agentById(agentId);
        updateAgent(agentId, { status: a && a.attention > 0 ? "waiting-for-you" : "idle", activity: null, unread: (a?.unread ?? 0) + 1 });
      });
      return;
    }
    case "answer": {
      const m = findQuestion(agentId, frame.questionId);
      if (clientId) ack(ws, clientId);
      if (!m || m.body.status === "answered") return;
      const value = String(frame.value ?? "").trim();
      const answer = value.toLowerCase() === "yes" ? `Да — принимаю рекомендацию: ${m.body.recommendation}` : value;
      later(250, () => {
        if (m.body.status !== "answered") answerQuestion(m, answer);
      });
      return;
    }
    case "voice.message": {
      if (!bytes || !agentById(agentId)) return;
      if (clientId) ack(ws, clientId);
      later(300, () => {
        if (config.voiceFail) {
          post(agentId, "system", "notice", { text: "Couldn’t recognize the voice message. Try again.", clientId: clientId || undefined });
          return;
        }
        const text = transcribe(bytes);
        const q = frame.questionId ? findQuestion(agentId, frame.questionId) : undefined;
        if (q && q.body.status !== "answered") {
          answerQuestion(q, text);
          return;
        }
        const attached = frame.questionId ? [] : (attachedFiles(agentId, frame.attachments) ?? []);
        post(agentId, "andrei", "text", { text, via: "voice", language: "ru", clientId: clientId || undefined, replyTo: frame.questionId ? undefined : replyRef(agentId, frame.replyTo), ...(attached.length > 0 ? { attachments: attached } : {}) });
      });
      return;
    }
    case "agent.voice": {
      const agent = agentById(agentId);
      const voiceId = String(frame.voiceId ?? "");
      if (!agent) return;
      if (!VOICES.some((v) => v.id === voiceId)) {
        post(agentId, "system", "notice", { text: "No such voice." });
        return;
      }
      if (agent.voiceId === voiceId) return;
      updateAgent(agentId, { voiceId });
      return;
    }
    case "agent.profile": {
      const agent = agentById(agentId);
      if (!agent) return;
      const clean = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
      const alias = clean(frame.alias);
      const persona = clean(frame.persona);
      if ((alias?.length ?? 0) > 32 || (persona?.length ?? 0) > 1500) {
        post(agentId, "system", "notice", { text: "Name up to 32 characters, character up to 1500." });
        return;
      }
      if (alias === agent.alias && persona === agent.persona) return;
      updateAgent(agentId, { alias, persona, name: alias ?? agent.projectName });
      return;
    }
    case "agent.create":
      createAgent(frame, ws);
      return;
    case "agent.look": {
      const agent = agentById(agentId);
      const look = parseLook(frame.look);
      if (!agent) return agentResult(ws, frame.nonce, { error: "There is no such agent." });
      if (!look) return agentResult(ws, frame.nonce, { error: "Pick a look." });
      if (config.lookError) {
        const error = config.lookError;
        config.lookError = "";
        return agentResult(ws, frame.nonce, { error });
      }
      updateAgent(agentId, { look });
      agentResult(ws, frame.nonce, { agentId });
      return;
    }
    case "agent.archive": {
      if (config.archiveError) {
        const error = config.archiveError;
        config.archiveError = "";
        return agentResult(ws, frame.nonce, { error });
      }
      const error = archiveAgent(agentId);
      agentResult(ws, frame.nonce, error ? { error } : { agentId });
      return;
    }
    case "agent.restore": {
      const entry = archived.find((a) => a.id === agentId);
      if (!entry) return agentResult(ws, frame.nonce, { error: `${agentId} has no definition any more: it was removed from the agents file.` });
      if (config.restoreError) {
        const error = config.restoreError;
        config.restoreError = "";
        return agentResult(ws, frame.nonce, { error });
      }
      const agent = shelved.get(agentId);
      if (!agent) return agentResult(ws, frame.nonce, { error: `${agentId} has no definition any more: it was removed from the agents file.` });
      shelved.delete(agentId);
      archived = archived.filter((a) => a.id !== agentId);
      agents.push(agent);
      broadcast({ t: "agent", agent });
      broadcastArchived();
      for (const client of clients) send(client, snapshot());
      agentResult(ws, frame.nonce, { agentId });
      return;
    }
    case "todo.add": {
      const title = todoTitle(frame.title);
      if (title) addTodo(title);
      return;
    }
    case "todo.set":
      setTodo(frame.id, { done: frame.done, title: frame.title });
      return;
    case "todo.remove":
      removeTodo(frame.id);
      return;
    case "agenda.done": {
      const agent = agentById(agentId);
      if (!agent || !agent.agenda.some((i) => i.id === frame.itemId)) return;
      updateAgent(agentId, { agenda: agent.agenda.filter((i) => i.id !== frame.itemId) });
      return;
    }
    case "schedule.cancel": {
      const agent = agentById(agentId);
      if (!agent || !agent.schedules.some((i) => i.id === frame.itemId)) return;
      updateAgent(agentId, { schedules: agent.schedules.filter((i) => i.id !== frame.itemId) });
      return;
    }
    case "agent.pin": {
      const agent = agentById(agentId);
      if (!agent || typeof frame.pinned !== "boolean") return;
      updateAgent(agentId, { pinnedAt: frame.pinned ? new Date().toISOString() : null });
      return;
    }
    case "sleep.set": {
      if (typeof frame.on !== "boolean") return;
      if (frame.on && !sleep) setSleep({ since: new Date().toISOString(), by: null }, "andrei");
      else if (!frame.on && sleep) setSleep(null, "andrei");
      else broadcast({ t: "sleep", sleep });
      return;
    }
    case "settings.speechRate": {
      const rate = frame.rate;
      if (typeof rate !== "number" || !Number.isFinite(rate)) return;
      speechRate = Math.min(2, Math.max(1, rate));
      broadcast({ t: "settings", speechRate });
      return;
    }
    case "read":
      if (!agentById(agentId)) return;
      missedUnseen.delete(agentId);
      updateAgent(agentId, { unread: 0, readMessageId: lastId(agentId) });
      refresh(agentId);
      return;
    case "pong":
      return;
    case "usage.refresh":
      usageRefreshes++;
      if (usageOnRefresh) {
        const next = usageOnRefresh;
        usageOnRefresh = null;
        setUsage(next);
      }
      return;
    case "inbox.refresh":
      refreshes++;
      if (prsOnRefresh) {
        prs = prsOnRefresh;
        prsOnRefresh = null;
        scheduleInbox();
      }
      return;
    case "memory.get": {
      if (frame.agentId === null) {
        watchers.delete(ws);
        return;
      }
      const view = memoryView(agentId);
      if (!view) {
        watchers.delete(ws);
        send(ws, { t: "memory", agentId, memory: null });
        return;
      }
      watchers.set(ws, agentId);
      send(ws, { t: "memory", memory: view });
      return;
    }
    case "memory.fix": {
      const itemId = String(frame.itemId ?? "");
      const action = frame.action === "forget" || frame.action === "correct" ? frame.action : null;
      const text = typeof frame.text === "string" ? frame.text.replace(/\s+/g, " ").trim() : "";
      const found = agentById(agentId) && action ? findMemoryLine(agentId, itemId) : null;
      const refuse = !agentById(agentId) || !action ? "No such agent." : !found ? "This line has changed. Look again." : action === "correct" && (!text || text === found.item.text || text.length > 1000) ? "Write the corrected line, up to 1000 characters." : "";
      if (refuse) {
        if (clientId) {
          rejected.set(clientId, refuse);
          ack(ws, clientId);
        }
        return;
      }
      if (clientId) ack(ws, clientId);
      memoryFixes.set(`${agentId}:${itemId}`, { action: action as MemoryFix["action"], text: action === "correct" ? text : null, at: new Date().toISOString() });
      const name = agentById(agentId)?.name ?? agentId;
      post(agentId, "system", "notice", { text: action === "forget" ? `Asked ${name} to forget: «${found!.item.text.slice(0, 120)}»` : `Asked ${name} to correct: «${found!.item.text.slice(0, 120)}» → «${text.slice(0, 120)}»` });
      pushMemory(agentId);
      const apply = () => applyFix(agentId, itemId);
      if (config.memoryHold) heldFixes.push(apply);
      else later(config.memoryApplyMs, apply);
      return;
    }
    case "secret.answer":
      answerSecret(frame, ws);
      return;
    case "call.start": {
      if (!agentById(agentId)) return;
      const ticket = typeof frame.ticket === "string" ? frame.ticket : "";
      const claimed = ticket ? preopened.get(ticket) : undefined;
      if (claimed && claimed.agentId === agentId) {
        preopened.delete(ticket);
        bind(claimed.id, ws);
        announce(claimed);
        if (clientId) ack(ws, clientId, claimed.id);
        speakLeg(claimed);
        return;
      }
      for (const [key, leg] of preopened) if (leg.agentId === agentId) preopened.delete(key);
      if (config.raceRing) {
        config.raceRing = false;
        newCall(agentId, "out", "ringing", "Хотел сам тебе позвонить");
      }
      const existing = [...calls.values()].find((c) => c.agentId === agentId && c.status === "active");
      const ringing = existing ? undefined : [...calls.values()].find((c) => c.agentId === agentId && c.status === "ringing");
      if (ringing) {
        ringing.status = "active";
        saveCall(ringing);
      }
      const c = existing ?? ringing ?? newCall(agentId, "in", "active", null);
      bind(c.id, ws);
      if (clientId) ack(ws, clientId, c.id);
      if (!existing) phase(c.id, "listening");
      if (!existing && !ringing && config.ttsDown) {
        phase(c.id, "speaking");
        broadcast({ t: "banner", level: "error", text: "The agent’s voice is unavailable right now." });
        c.transcript.push({ who: "agent", text: "Да, слушаю.", at: new Date().toISOString() });
        saveCall(c);
        phase(c.id, "listening");
      } else if (!existing && !ringing) {
        const greetingMs = config.greetingMs > 0 ? config.greetingMs : 200;
        phase(c.id, "speaking");
        send(ws, audioFrame(c.id));
        if (ws.readyState === WebSocket.OPEN && !dead.has(ws)) ws.send(silenceMp3(greetingMs), { binary: true });
        c.transcript.push({ who: "agent", text: "Да, слушаю.", at: new Date().toISOString() });
        saveCall(c);
        later(greetingMs, () => {
          if (calls.get(c.id)?.status === "active") phase(c.id, "listening");
        });
      }
      return;
    }
    case "call.accept": {
      const c = calls.get(callId);
      if (!c) return;
      bind(c.id, ws);
      if (c.status !== "ringing") return;
      c.status = "active";
      saveCall(c);
      speak(c, c.reason ?? "Привет, есть вопрос.");
      return;
    }
    case "call.switch":
      switchCall(ws, frame);
      return;
    case "call.decline": {
      const c = calls.get(callId);
      if (!c || c.status !== "ringing") return;
      c.status = "declined";
      c.endedAt = new Date().toISOString();
      saveCall(c);
      return;
    }
    case "call.end": {
      const c = calls.get(callId);
      if (!c || (c.status !== "active" && c.status !== "ringing")) return;
      c.status = "ended";
      c.endedAt = new Date().toISOString();
      saveCall(c);
      return;
    }
    case "call.text": {
      const c = calls.get(callId);
      const text = String(frame.text ?? "").trim();
      const refuse = !c || c.status !== "active" || c.agentId !== agentId ? "The call has ended." : !text ? "The message is empty." : "";
      if (refuse || !c) {
        if (clientId) {
          rejected.set(clientId, refuse || "The call has ended.");
          ack(ws, clientId);
        }
        return;
      }
      if (clientId) ack(ws, clientId, c.id);
      bind(c.id, ws);
      c.transcript.push({ who: "andrei", text, at: new Date().toISOString() });
      saveCall(c);
      phase(c.id, "thinking");
      if (!config.callReplies) return;
      later(400, () => {
        if (calls.get(c.id)?.status === "active") speak(c, `Понял: ${text}`);
      });
      return;
    }
    case "call.utterance": {
      const c = calls.get(callId);
      if (!c || c.status !== "active" || !bytes) return;
      bind(c.id, ws);
      c.transcript.push({ who: "andrei", text: "тестовая фраза", at: new Date().toISOString() });
      saveCall(c);
      phase(c.id, "thinking");
      if (!config.callReplies) return;
      later(400, () => {
        if (calls.get(c.id)?.status === "active") speak(c, "Понял, сейчас всё идёт по плану.");
      });
      return;
    }
    case "call.bargein":
      broadcast({ t: "call.stopAudio", callId });
      phase(callId, "listening");
      return;
  }
}

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

async function control(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  if (path === "/__mock/frames") return json(res, 200, frames);
  if (path === "/__mock/uploads") return json(res, 200, uploads);
  if (path === "/__mock/previews") return json(res, 200, previewLog);
  if (path === "/__mock/ignored") return json(res, 200, ignored);
  if (req.method !== "POST") return json(res, 405, { error: "POST only" });
  const body = await readBody(req);
  switch (path) {
    case "/__mock/reset":
      reset();
      for (const ws of clients) send(ws, snapshot());
      for (const agentId of new Set(watchers.values())) pushMemory(agentId);
      return json(res, 200, { ok: true });
    case "/__mock/config":
      config = { ...config, ...body };
      return json(res, 200, config);
    case "/__mock/clear-frames":
      frames = [];
      return json(res, 200, { ok: true });
    case "/__mock/ring": {
      const c = newCall(String(body.agentId), "out", "ringing", body.reason ? String(body.reason) : null);
      const missAfter = Number(body.missAfterMs ?? 60000);
      later(missAfter, () => {
        if (c.status !== "ringing") return;
        c.status = "missed";
        c.endedAt = new Date().toISOString();
        missedUnseen.set(c.agentId, (missedUnseen.get(c.agentId) ?? 0) + 1);
        saveCall(c);
        if (c.reason) post(c.agentId, "agent", "text", { text: `Missed call. Reason: ${c.reason}`, via: "event", urgent: true });
        updateAgent(c.agentId, { status: "waiting-for-you" });
      });
      return json(res, 200, c);
    }
    case "/__mock/end-call": {
      const c = calls.get(String(body.callId));
      if (c && (c.status === "active" || c.status === "ringing")) {
        c.status = "ended";
        c.endedAt = new Date().toISOString();
        saveCall(c);
      }
      return json(res, 200, c ?? null);
    }
    case "/__mock/transfer": {
      const result = transferCall(String(body.callId ?? ""), String(body.agentId ?? ""), body.note ? String(body.note) : null, body.endFirst === true);
      return typeof result === "string" ? json(res, 409, { ok: false, error: result }) : json(res, 200, result);
    }
    case "/__mock/room": {
      const c = calls.get(liveCallId(String(body.callId ?? "")));
      if (!c || !Array.isArray(body.room)) return json(res, 404, { ok: false });
      c.room = body.room as RoomSeat[];
      saveCall(c);
      return json(res, 200, { ok: true, callId: c.id });
    }
    case "/__mock/release-transfer": {
      const steps = held;
      held = [];
      for (const step of steps) step();
      return json(res, 200, { ok: true, released: steps.length });
    }
    case "/__mock/transfer-away": {
      const env = body.environment && typeof body.environment.url === "string" ? { name: String(body.environment.name ?? "Elsewhere"), url: String(body.environment.url) } : null;
      if (!env) return json(res, 400, { ok: false, error: "environment: { name, url }" });
      const result = transferAway(String(body.callId ?? ""), String(body.agentId ?? ""), env, body.note ? String(body.note) : null, { host: req.headers.host });
      return typeof result === "string" ? json(res, 409, { ok: false, error: result }) : json(res, 200, result);
    }
    case "/__mock/move": {
      const id = String(body.callId);
      const prev = bound.get(id);
      if (prev) send(prev, { t: "call.moved", callId: id });
      bound.delete(id);
      return json(res, 200, { ok: !!prev });
    }
    case "/__mock/deaf":
      for (const ws of clients) dead.add(ws);
      return json(res, 200, { ok: true });
    case "/__mock/offline":
      config.offline = !!body.on;
      if (config.offline) for (const ws of clients) ws.terminate();
      return json(res, 200, { ok: true });
    case "/__mock/message": {
      const m = post(String(body.agentId), body.role ?? "agent", body.kind ?? "text", body.body ?? {});
      refresh(m.agentId);
      return json(res, 200, m);
    }
    case "/__mock/transcript": {
      const agentId = String(body.agentId);
      const message = [...messages].reverse().find((m) => m.agentId === agentId && Array.isArray(m.body?.attachments) && m.body.attachments.some((a: StoredFile["meta"]) => a.transcript));
      if (!message) return json(res, 404, { error: "no recording" });
      const attachments = message.body.attachments.map((a: StoredFile["meta"]) => {
        if (!a.transcript) return a;
        let transcript: Transcript = { state: String(body.state), ...(body.error ? { error: String(body.error) } : {}) };
        if (body.state === "done") {
          const id = `f${randomBytes(10).toString("hex")}`;
          const name = a.name.replace(/\.[^.]+$/, "") + ".transcript.md";
          const text = String(body.text ?? "# Transcript\n\n[00:00] Speaker 1: Привет.\n");
          files.set(id, { meta: { id, name, mime: "text/plain", size: Buffer.byteLength(text) }, agentId, bytes: Buffer.from(text) });
          transcript = { state: "done", id, name, words: Number(body.words ?? 8912), language: "ru", speakers: 2 };
        }
        const file = files.get(a.id);
        if (file) file.meta.transcript = transcript;
        return { ...a, transcript };
      });
      message.body = { ...message.body, attachments };
      broadcast({ t: "message", message });
      return json(res, 200, message);
    }
    case "/__mock/t3": {
      const agentId = String(body.agentId);
      const name = agentById(agentId)?.name ?? agentId;
      t3Pending.set(agentId, (t3Pending.get(agentId) ?? 0) + 1);
      const text = String(body.text ?? `${name} is waiting in T3: a question`);
      const kind = String(body.kind ?? "user_input");
      const link = String(body.link ?? `${T3}/${agentId}-main`);
      const m = post(agentId, "system", "notice", { text, t3Request: { kind, link } });
      prompts.push({ id: `p${++promptSeq}`, agentId, text, kind, link, at: m.createdAt });
      refresh(agentId);
      return json(res, 200, { ...m, promptId: `p${promptSeq}` });
    }
    case "/__mock/end-prompt": {
      const p = prompts.find((x) => x.id === String(body.id));
      if (!p) return json(res, 404, { error: "no prompt" });
      prompts = prompts.filter((x) => x !== p);
      t3Pending.set(p.agentId, Math.max(0, (t3Pending.get(p.agentId) ?? 0) - 1));
      refresh(p.agentId);
      scheduleInbox();
      return json(res, 200, { ok: true });
    }
    case "/__mock/prs": {
      const list = body.clear ? [] : body.seed ? samplePrs() : prs.slice();
      const extra = (Array.isArray(body.add) ? body.add : body.add ? [body.add] : []).map(openPr).filter((x: OpenPr | null): x is OpenPr => x !== null);
      const next = [...list, ...extra];
      if (body.onRefresh) prsOnRefresh = next;
      else {
        prs = next;
        scheduleInbox();
      }
      return json(res, 200, { prs: next.map((x) => ({ id: `pr:${x.pr.repo}#${x.pr.number}`, agentId: x.agentId })), refreshes });
    }
    case "/__mock/usage": {
      const next = body.clear ? [] : body.seed ? sampleUsage() : Array.isArray(body.meters) ? (body.meters as UsageMeter[]) : null;
      if (next && body.onRefresh) usageOnRefresh = next;
      else if (next) setUsage(next);
      return json(res, 200, { meters: usage, refreshes: usageRefreshes });
    }
    case "/__mock/inbox-clear": {
      for (const m of messages) {
        if (m.kind === "question" && m.body?.status === "open") answerQuestion(m, "Да");
        else if (m.kind === "secret" && m.body?.status === "pending") setSecret(m, "cancelled");
      }
      prompts = [];
      prs = [];
      prsOnRefresh = null;
      t3Pending = new Map();
      missedUnseen = new Map();
      for (const a of agents) {
        updateAgent(a.id, { agenda: [], unread: 0, readMessageId: lastId(a.id) });
        refresh(a.id);
      }
      return json(res, 200, { ok: true });
    }
    case "/__mock/memory-apply":
      config.memoryHold = false;
      for (const apply of heldFixes.splice(0)) apply();
      return json(res, 200, { ok: true });
    case "/__mock/memory": {
      const agentId = String(body.agentId);
      return json(res, 200, memoryView(agentId));
    }
    case "/__mock/secret": {
      const agentId = String(body.agentId);
      const label = String(body.label ?? "OpenAI API key");
      const status = String(body.status ?? "pending");
      const id = seq + 1;
      const m = post(agentId, "agent", "secret", {
        requestId: `turn-item:secret-request:${agentId}-main:req-${id}`,
        threadId: `${agentId}-main`,
        label,
        reason: String(body.reason ?? "The reports sub-agent needs it to call the **OpenAI API** for the November summary."),
        ...(body.url ? { url: String(body.url) } : {}),
        ...(body.placeholder ? { placeholder: String(body.placeholder) } : {}),
        delivery: body.delivery === "ref" ? "ref" : "file",
        status,
        ...(status !== "pending" ? { answeredAt: new Date().toISOString() } : {}),
        from: body.from ?? { kind: "agent" },
        link: `${T3}/${agentId}-main`,
        text: secretText(label, status)
      });
      refresh(agentId);
      return json(res, 200, m);
    }
    case "/__mock/secret-status": {
      const m = messages.find((x) => x.id === Number(body.messageId) && x.kind === "secret");
      if (m) setSecret(m, String(body.status ?? "cancelled"));
      return json(res, 200, m ?? null);
    }
    case "/__mock/restart": {
      const ids: string[] = [];
      for (const ws of clients) ws.terminate();
      for (const c of calls.values()) {
        if (c.status !== "active" && c.status !== "ringing") continue;
        c.status = c.status === "active" ? "ended" : "missed";
        c.endedAt = new Date().toISOString();
        const m = messages.find((x) => x.kind === "call" && x.body?.callId === c.id);
        if (m) m.body = { ...m.body, status: c.status, endedAt: c.endedAt };
        ids.push(c.id);
      }
      for (const t of timers) clearTimeout(t);
      timers = [];
      bound = new Map();
      stale = { ids, until: Date.now() + 15 * 60000 };
      return json(res, 200, { stale: ids });
    }
    case "/__mock/agent":
      updateAgent(String(body.id), body);
      return json(res, 200, agentById(String(body.id)) ?? null);
    case "/__mock/archive":
      return json(res, 200, { error: archiveAgent(String(body.id)) });
    case "/__mock/release-uploads":
      config.uploadHold = false;
      for (const release of heldUploads.splice(0)) release();
      return json(res, 200, { ok: true });
    case "/__mock/unread": {
      const agentId = String(body.agentId);
      const count = Number(body.count ?? 0);
      updateAgent(agentId, { unread: count, readMessageId: markFor(agentId, count) });
      return json(res, 200, agentById(agentId) ?? null);
    }
    case "/__mock/agenda": {
      const a = agentById(String(body.agentId));
      if (!a) return json(res, 404, { error: "no agent" });
      const now = new Date().toISOString();
      const item: AgendaItem = { id: `a${++agendaSeq}`, text: String(body.text ?? ""), task: body.task ? String(body.task) : null, createdAt: body.createdAt ?? now, updatedAt: now };
      updateAgent(a.id, { agenda: [...a.agenda, item] });
      return json(res, 200, item);
    }
    case "/__mock/todo": {
      const title = todoTitle(body.title);
      if (!title) return json(res, 400, { error: "bad title" });
      return json(res, 200, addTodo(title, body.done === true));
    }
    case "/__mock/schedule": {
      const a = agentById(String(body.agentId));
      if (!a) return json(res, 404, { error: "no agent" });
      const watch = body.kind === "watch";
      const str = (v: unknown) => (typeof v === "string" && v ? v : null);
      const item: ScheduleItem = {
        id: watch ? `w${++watchSeq}` : `r${++reminderSeq}`,
        kind: watch ? "watch" : "reminder",
        text: String(body.text ?? ""),
        task: str(body.task),
        createdAt: new Date().toISOString(),
        nextAt: str(body.nextAt),
        repeat: watch ? null : str(body.repeat),
        every: watch && typeof body.every === "number" ? body.every : null,
        until: str(body.until),
        check: watch ? str(body.check) : null,
        lastCheckAt: watch ? str(body.lastCheckAt) : null,
        failing: watch && body.failing === true
      };
      const num = (s: ScheduleItem) => Number(s.id.slice(1));
      const schedules = [...a.schedules, item].sort((x, y) => {
        if (x.kind !== y.kind) return x.kind === "reminder" ? -1 : 1;
        if (x.kind === "reminder") return (x.nextAt ?? "").localeCompare(y.nextAt ?? "") || num(x) - num(y);
        return num(x) - num(y);
      });
      updateAgent(a.id, { schedules });
      return json(res, 200, item);
    }
    case "/__mock/sleep":
      setSleep(body.on ? { since: body.since ?? new Date().toISOString(), by: body.by ?? null } : null, "mock");
      return json(res, 200, { sleep });
    case "/__mock/speak": {
      const c = calls.get(String(body.callId ?? "")) ?? [...calls.values()].find((one) => one.status === "active" && one.agentId === body.agentId);
      if (c && c.status === "active") speak(c, String(body.text ?? "Говорю поверх."));
      return json(res, 200, { ok: !!c });
    }
    case "/__mock/broadcast":
      for (const frame of Array.isArray(body) ? body : [body]) broadcast(frame);
      return json(res, 200, { ok: true });
    case "/__mock/drop":
      for (const ws of clients) ws.terminate();
      return json(res, 200, { ok: true });
  }
  json(res, 404, { error: "unknown control" });
}

async function upload(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const bytes = Buffer.concat(chunks);
  const agentId = url.searchParams.get("agent") ?? "";
  const name = url.searchParams.get("name") || "file";
  const mime = String(req.headers["content-type"] ?? "application/octet-stream").split(";")[0].trim().toLowerCase();
  uploads.push({ agentId, name, mime, size: bytes.length });
  if (config.uploadDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, config.uploadDelayMs));
  if (config.uploadHold) await new Promise<void>((resolve) => heldUploads.push(resolve));
  if (config.uploadFail > 0) {
    config.uploadFail--;
    return json(res, 500, { ok: false, error: "Disk is full" });
  }
  if (!agentById(agentId)) return json(res, 400, { ok: false, error: "No such agent." });
  const id = `f${randomBytes(10).toString("hex")}`;
  const size = pngSize(bytes);
  const audio = mime.startsWith("audio/") || /\.m4a$/i.test(name);
  const meta = { id, name, mime: size ? "image/png" : mime, size: bytes.length, ...(size ?? {}), ...(audio ? { duration: 2832 } : {}) };
  files.set(id, { meta, agentId, bytes });
  json(res, 200, { ok: true, file: meta });
}

async function serveStatic(res: ServerResponse, path: string): Promise<void> {
  const rel = normalize(decodeURIComponent(path)).replace(/^([/\\])+/, "");
  let file = join(dist, rel);
  if (!file.startsWith(dist + sep) && file !== dist) {
    res.writeHead(403);
    res.end();
    return;
  }
  try {
    const s = await stat(file);
    if (s.isDirectory()) file = join(file, "index.html");
  } catch {
    file = join(dist, "index.html");
  }
  try {
    const data = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("web/dist is missing: run npm run build");
  }
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://mock");
  const path = url.pathname;
  if (path.startsWith("/__mock/")) {
    control(req, res, path).catch((err) => json(res, 500, { error: String(err) }));
    return;
  }
  if (path === "/healthz") return json(res, 200, { ok: true });
  if (path === "/api/environments") return json(res, 200, { ok: true, environments: config.environments.map((e) => ({ name: e.name, url: e.url, front: e.front ?? null })) });
  if (path === "/api/files") {
    void upload(req, res, url);
    return;
  }
  if (path === "/api/fs" || path === "/api/fs/raw") {
    handleServerFile(filesPolicy, req, res, url, { raw: path === "/api/fs/raw" }).catch((err) => {
      if (!res.headersSent) json(res, 500, { ok: false, error: String(err) });
      else res.destroy();
    });
    return;
  }
  const stored = /^\/files\/([^/]+)$/.exec(path);
  if (stored) {
    const file = files.get(stored[1]);
    if (!file) return json(res, 404, { ok: false, error: "not found" });
    res.writeHead(200, { "content-type": file.meta.mime.startsWith("text/") ? `${file.meta.mime}; charset=utf-8` : file.meta.mime, "content-length": file.bytes.length, "cache-control": "no-store" });
    res.end(file.bytes);
    return;
  }
  const voice = /^\/voices\/([^/]+)\/preview$/.exec(path);
  if (voice) {
    const known = VOICES.some((v) => v.id === voice[1]);
    previewLog.push(`${voice[1]}:${url.searchParams.get("lang") ?? "ru"}`);
    res.writeHead(known ? 200 : 404, { "content-type": known ? "audio/mpeg" : "text/plain", "cache-control": "no-store" });
    res.end(known ? silenceMp3(1200) : "unknown voice");
    return;
  }
  void serveStatic(res, path);
});
server.keepAliveTimeout = 120_000;

const wss =new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });

server.on("upgrade", (req, socket, head) => {
  const path = new URL(req.url ?? "/", "http://mock").pathname;
  if (path !== "/ws") {
    socket.destroy();
    return;
  }
  if (config.offline) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    clients.add(ws);
    hosts.set(ws, req.headers.host ?? "");
    send(ws, snapshot());
    send(ws, { t: "voices", voices: VOICES });
    if (Date.now() < stale.until) {
      for (const id of stale.ids) {
        const c = calls.get(id);
        const m = messages.find((x) => x.kind === "call" && x.body?.callId === id);
        if (m) send(ws, { t: "message", message: m });
        if (c) send(ws, { t: "call", call: c });
      }
    }
    const ping = setInterval(() => send(ws, { t: "ping" }), pingMs);
    let pending: Frame | null = null;
    const take = (frame: Frame, bytes: Buffer | null): void => {
      let record = bytes ? { ...frame, binarySize: bytes.length } : frame;
      if (frame.t === "secret.answer") {
        const { secret, ...rest } = frame;
        record = typeof secret === "string" ? { ...rest, secretLength: secret.length } : rest;
      }
      if (dead.has(ws)) {
        ignored.push(record);
        return;
      }
      if (config.dropNext > 0 && frame.t !== "pong" && frame.t !== "read" && frame.t !== "presence" && frame.t !== "call.stream") {
        config.dropNext--;
        ignored.push(record);
        return;
      }
      frames.push(record);
      handle(frame, bytes, ws);
    };
    ws.on("message", (data: Buffer, isBinary: boolean) => {
      if (isBinary) {
        const frame = pending;
        pending = null;
        if (frame) take(frame, data);
        return;
      }
      let frame: Frame;
      try {
        frame = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (frame.t === "voice.message" || frame.t === "call.utterance" || frame.t === "call.stream") {
        pending = frame;
        return;
      }
      take(frame, null);
    });
    ws.on("close", () => {
      clearInterval(ping);
      clients.delete(ws);
      watchers.delete(ws);
    });
    ws.on("error", () => {
      clients.delete(ws);
      watchers.delete(ws);
    });
  });
});

server.listen(port, host, () => {
  console.log(`mock crew server on http://${host}:${port}`);
});

function shutdown(): void {
  for (const t of timers) clearTimeout(t);
  for (const ws of clients) ws.terminate();
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
