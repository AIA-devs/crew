import type { Look } from "./brand/bird.ts";

export type { Look };

export type AgentStatus = "idle" | "working" | "waiting-for-you" | "refreshing" | "error";

export type SubView = {
  id: string;
  title: string;
  state: "active" | "queued" | "done" | "stopped";
  runStatus: string | null;
  activity: string | null;
  activityAt: string | null;
  link: string;
  branch: string | null;
  task?: string | null;
  linked?: boolean;
  waiting?: "secret" | "approval" | "question" | "link";
  callable?: boolean;
};

export type ActivityKind = "thinking" | "agents" | "web" | "memory" | "tools";

export type AgentActivity = { kind: ActivityKind; at: string };

export type AgendaItem = { id: string; text: string; task: string | null; createdAt: string; updatedAt: string };

export type ScheduleItem = {
  id: string;
  kind: "reminder" | "watch";
  text: string;
  task: string | null;
  createdAt: string;
  nextAt: string | null;
  repeat: string | null;
  every: number | null;
  until: string | null;
  check: string | null;
  lastCheckAt: string | null;
  failing: boolean;
};

export type AgentView = {
  id: string;
  name: string;
  status: AgentStatus;
  unread: number;
  readMessageId?: number;
  openQuestions: number;
  attention: number;
  contextTokens: number | null;
  model: string;
  voiceId?: string | null;
  link: string | null;
  subagents: SubView[];
  projectName?: string;
  projectDir?: string;
  alias?: string | null;
  persona?: string | null;
  activity?: AgentActivity | null;
  agenda?: AgendaItem[];
  schedules?: ScheduleItem[];
  pinnedAt?: string | null;
  lastMessageAt?: string | null;
  deliveredUpTo?: number | null;
  readUpTo?: number | null;
  look?: Look | null;
  baseLook?: Look | null;
};

export type ArchivedAgent = { id: string; name: string; archivedAt: string; look: Look | null; baseLook: Look | null };

export type LookCatalogue = {
  shapes: { id: string; label: string }[];
  colors: { id: string; label: string; base: string; deep: string; soft: string }[];
  crests: { id: string; label: string }[];
  version: number;
};

export type NewAgentInfo = { projectsDir: string; looks?: LookCatalogue; voiceChats?: boolean };

export type SleepState = { since: string; by: string | null } | null;

export type VoiceView = {
  id: string;
  name: string;
  gender: "female" | "male" | "neutral";
  description: string;
  preview: string;
};

export type CallStatus = "ringing" | "active" | "ended" | "missed" | "declined";

export type TranscriptLine = { who: "andrei" | "agent"; text: string; at: string; speaker?: RoomSeat; utteranceId?: string; floorVersion?: number };

export type CallEnvironment = { name: string; url: string };

export type CallPeer = { agentId: string; name: string; callId?: string; environment?: CallEnvironment; ticket?: string; look?: string | null };

export type CallOrigin = CallPeer & { note: string | null };

export type RoomSeat = {
  agentId: string;
  name: string;
  look: string | null;
  environment: CallEnvironment | null;
  taskOnly?: boolean;
  task: { threadId: string; title: string } | null;
  state: "here" | "left";
  leftAt: number | null;
  handRaised?: boolean;
  handOrder?: number;
};

export type MeetingScope = { kind: "server" | "project"; name: string; environment: string | null; agentId: string | null; agentName: string | null; error?: string; local?: boolean };

export type MeetingFloor = { scopes?: MeetingScope[]; roomId: string; pendingVersion?: number; utteranceId?: string; revision: number; floorVersion: number; activeSpeaker: RoomSeat; pendingSpeaker: RoomSeat | null; participants: RoomSeat[] };

export type SwitchTo = { agentId: string } | { environment: string; agentId?: string } | { threadId: string };
export type MeetingTarget = { agentId: string; environment?: string };

export type CallView = {
  floor?: MeetingFloor;
  id: string;
  agentId: string;
  direction: "in" | "out";
  status: CallStatus;
  reason: string | null;
  startedAt: string;
  endedAt: string | null;
  transcript: TranscriptLine[];
  from?: CallOrigin;
  to?: CallPeer;
  room?: RoomSeat[];
  firstAt?: string;
};

export type ReplyRef = { id: number; role: "andrei" | "agent"; text: string; via?: "voice" };

export type TranscriptInfo = { state: "pending" | "done" | "failed" | "skipped"; id?: string; name?: string; words?: number; language?: string; speakers?: number; duration?: number; error?: string };
export type Attachment = { id: string; name: string; mime: string; size: number; width?: number; height?: number; duration?: number; transcript?: TranscriptInfo };

export type TextBody = { text: string; via?: "text" | "voice" | "call" | "event"; language?: string; clientId?: string; replyTo?: ReplyRef; attachments?: Attachment[] };

export type QuestionBody = {
  questionId: string;
  task: string;
  context: string;
  question: string;
  options?: string[];
  recommendation: string;
  ifNoAnswer: string;
  urgent?: boolean;
  status: "open" | "answered";
  answer?: string;
  answeredAt?: string;
};

export type CallBody = {
  floor?: MeetingFloor;
  callId: string;
  direction: "in" | "out";
  status: CallStatus;
  reason?: string | null;
  startedAt: string;
  endedAt?: string | null;
  transcript?: TranscriptLine[];
  from?: CallOrigin;
  to?: CallPeer;
  room?: RoomSeat[];
  firstAt?: string;
};

export type T3Request = { kind: "user_input" | "command" | "link" | string; link: string; requestId?: string };

export type NoticeBody = { text: string; t3Request?: T3Request };

export type SecretBody = {
  requestId: string;
  threadId: string;
  label: string;
  reason: string;
  url?: string;
  placeholder?: string;
  delivery: "file" | "ref";
  status: "pending" | "saved" | "declined" | "cancelled";
  answeredAt?: string;
  from: { kind: "agent" } | { kind: "sub-agent" | "linked"; title: string };
  link: string;
  text: string;
};

export type Message = {
  id: number;
  agentId: string;
  role: "andrei" | "agent" | "system";
  kind: "text" | "question" | "call" | "notice" | "secret";
  body: any;
  createdAt: string;
  topic?: string | null;
};

export type Phase = "listening" | "thinking" | "speaking";

export type InboxKind = "question" | "secret" | "prompt" | "missed-call" | "pr" | "agenda";

export type PullRequest = {
  repo: string;
  number: number;
  title: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  review: "approved" | "changes_requested" | "review_required" | null;
  checks: "passing" | "failing" | "running" | null;
  conflicts: boolean;
  author?: string | null;
};

export type InboxItem = {
  id: string;
  agentId: string | null;
  kind: InboxKind;
  urgent: boolean;
  at: string;
  message?: Message;
  agenda?: AgendaItem;
  prompt?: { text: string; kind: string; link: string };
  pr?: PullRequest;
};

export type TodoItem = {
  id: string;
  title: string;
  done: boolean;
  createdAt: string;
  updatedAt: string;
  doneAt: string | null;
};

export type UsageSeverity = "normal" | "warning" | "critical";

export type UsageLimit = { label: string; usedPercent: number; resetsAt: string | null; severity: UsageSeverity };

export type UsageMeterId = "claude" | "elevenlabs";

export type UsageMeter = {
  id: UsageMeterId;
  name: string;
  leftPercent: number;
  severity: UsageSeverity;
  resetsAt: string | null;
  spent24h: number | null;
  spentSince: string | null;
  pace: boolean;
  limits: UsageLimit[];
  detail: string | null;
  checkedAt: string;
  error: string | null;
};

export type MemoryAction = "forget" | "correct";

export type MemoryItem = {
  id: string;
  text: string;
  task?: string;
  title?: string;
  state?: string;
  date?: string;
  pending?: { action: MemoryAction; text: string | null; at: string };
};

export type MemorySectionKey = "rules" | "tasks" | "now" | "other" | "decisions";

export type MemorySection = { key: MemorySectionKey; title: string; file: string; items: MemoryItem[] };

export type MemoryView = { agentId: string; sections: MemorySection[]; updatedAt: string | null };

export type ServerFrame =
  | import("./subscriptions.ts").SubscriptionResponse
  | { t: "subscriptions.changed" }
  | import("./presentation.ts").PresentationFrame
  | import("./presentation.ts").LocalDemoFrame
  | { t: "snapshot"; agents: AgentView[]; messages: Record<string, Message[]>; speechRate?: number; sleep?: SleepState; inbox?: InboxItem[]; todos?: TodoItem[]; usage?: UsageMeter[]; archived?: ArchivedAgent[]; newAgent?: NewAgentInfo }
  | { t: "agent.result"; nonce: string; ok: boolean; agentId?: string; error?: string }
  | { t: "agent.removed"; agentId: string }
  | { t: "archived"; archived: ArchivedAgent[] }
  | { t: "inbox"; items: InboxItem[] }
  | { t: "todos"; items: TodoItem[] }
  | { t: "usage"; meters: UsageMeter[] }
  | { t: "memory"; memory: MemoryView | null; agentId?: string }
  | { t: "sleep"; sleep: SleepState }
  | { t: "voices"; voices: VoiceView[] }
  | { t: "settings"; speechRate: number }
  | { t: "agent"; agent: AgentView }
  | { t: "message"; message: Message }
  | { t: "call"; call: CallView }
  | { t: "call.phase"; callId: string; phase: Phase }
  | { t: "call.audio"; callId: string; seq: number; item?: number; mime: string; kind?: string; speaker?: RoomSeat; floorVersion?: number }
  | { t: "call.stopAudio"; callId: string }
  | { t: "call.moved"; callId: string }
  | { t: "banner"; level: "info" | "error"; text: string }
  | { t: "ack"; clientId: string; callId?: string; error?: string }
  | { t: "secret.result"; nonce: string; messageId: number; ok: boolean; error?: string }
  | { t: "ping" }
  | { t: "version"; web: string };

export type PresenceWhy = "hidden" | "idle";

export type Presence = { visible: boolean; agentId: string | null; why?: PresenceWhy };

export type ClientFrame =
  | (import("./subscriptions.ts").SubscriptionRequest & { nonce: string })
  | import("./presentation.ts").PresentationControl
  | { t: "send"; agentId: string; text: string; clientId: string; replyTo?: number; attachments?: string[] }
  | { t: "answer"; agentId: string; questionId: string; value: string; clientId: string }
  | { t: "voice.message"; agentId: string; mime: string; clientId: string; questionId?: string; replyTo?: number; attachments?: string[] }
  | { t: "call.start"; meeting?: boolean; participants?: MeetingTarget[]; agentId: string; clientId?: string; ticket?: string }
  | { t: "call.text"; floorVersion?: number; agentId: string; callId: string; text: string; clientId: string }
  | { t: "call.accept"; meeting?: boolean; callId: string }
  | { t: "call.decline"; callId: string }
  | { t: "call.end"; callId: string }
  | { t: "call.switch"; callId: string; to: SwitchTo; clientId: string }
  | { t: "call.utterance"; floorVersion?: number; callId: string; mime: string; stream?: string }
  | { t: "call.stream"; floorVersion?: number; callId: string; stream: string }
  | { t: "call.muted"; callId: string }
  | { t: "call.bargein"; callId: string; stream?: string }
  | { t: "call.hearing"; callId: string; stream?: string }
  | { t: "call.quiet"; callId: string; stream?: string }
  | { t: "call.diag"; agentId: string; callId: string; event: string; detail: string }
  | { t: "diag"; agentId: string; event: string; detail: string }
  | { t: "read"; agentId: string }
  | { t: "agent.voice"; agentId: string; voiceId: string }
  | ({ t: "presence" } & Presence)
  | { t: "settings.speechRate"; rate: number }
  | { t: "secret.answer"; agentId: string; messageId: number; answer: "save" | "decline"; secret?: string; nonce: string }
  | { t: "agent.profile"; agentId: string; alias: string | null; persona: string | null }
  | { t: "agenda.done"; agentId: string; itemId: string }
  | { t: "schedule.cancel"; agentId: string; itemId: string }
  | { t: "agent.pin"; agentId: string; pinned: boolean }
  | { t: "sleep.set"; on: boolean }
  | { t: "memory.get"; agentId: string | null }
  | { t: "inbox.refresh" }
  | { t: "todo.add"; title: string }
  | { t: "todo.set"; id: string; done?: boolean; title?: string }
  | { t: "todo.remove"; id: string }
  | { t: "usage.refresh" }
  | { t: "memory.fix"; clientId: string; agentId: string; itemId: string; action: MemoryAction; text?: string }
  | { t: "agent.create"; nonce: string; name: string; look: Look; area: string; persona: string | null; threadUrl?: string }
  | { t: "agent.look"; nonce: string; agentId: string; look: Look }
  | { t: "agent.archive"; nonce: string; agentId: string }
  | { t: "agent.restore"; nonce: string; agentId: string }
  | { t: "pong" };
