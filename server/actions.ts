import type { Agents, SendResult } from "./agents.ts";
import type { Chat } from "./chat.ts";
import { type Ack, ClientFrames } from "./delivery.ts";
import { errorText, UserError } from "./errors.ts";
import { type AttachedFile, attachmentLabel, attachmentLines, type Files, isAttachmentList, publicAttachment, videoLine } from "./files.ts";
import { correctedLine, FIX_TEXT_MAX, fixMessage, type Memory, type MemoryLine } from "./memory.ts";
import { purgeArchive } from "./memoryFiles.ts";
import { tombstone } from "./memoryPass.ts";
import { CREW_MESSAGES, isOwnerHeader, ownerHeader, stripControl } from "./protocol.ts";
import { INTAKE_ERRORS, TEXT } from "./texts.ts";
import type { Message, Store } from "./store.ts";
import { transcriptLine, type Transcripts } from "./transcripts.ts";
import { type Announcement, type CallView, noticeCallText, TRANSFERRED } from "./voice/call.ts";
import type { MeetingBird, Meetings } from "./voice/meeting.ts";
import type { VoiceProvider } from "./voice/provider.ts";

export type QuestionInput = {
  task: string;
  context: string;
  question: string;
  options?: string[];
  recommendation: string;
  ifNoAnswer: string;
  urgent?: boolean;
};

export type CallControl = {
  ring(agentId: string, reason: string): CallView;
  activeCall(agentId: string): CallView | null;
  start?(agentId: string): CallView;
  get?(callId: string): CallView | null;
  follow?(callId: string): CallView | null;
  typed?(callId: string, text: string): Promise<void>;
  announce?(agentId: string, notice: Announcement): CallView | null;
  withdraw?(callId: string): void;
  claim?(callId: string): CallView | null;
  transfer?(callId: string, to: { agentId: string; note?: string | null; intro?: string[] }): Promise<CallView>;
};

export type IntakeFrame = { floorVersion?: unknown; t?: unknown; clientId?: unknown; agentId?: unknown; text?: unknown; questionId?: unknown; value?: unknown; mime?: unknown; replyTo?: unknown; attachments?: unknown; callId?: unknown; itemId?: unknown; action?: unknown; ticket?: unknown; meeting?: unknown; participants?: unknown };

export type Intake = { ack: Ack | null; duplicate: boolean; callId: string | null; guests?: MeetingBird[]; error: string | null; run: () => Promise<unknown> };

const NOTHING = async () => null;

export const STALE_CALL_NOTICE_MS = 15 * 60 * 1000;

const LOST_TRANSFER_MS = 24 * 60 * 60 * 1000;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export type ReplyRef = { id: number; role: "andrei" | "agent"; text: string; via?: "voice" };

export const QUOTE_CHARS = 280;

export function quoteText(text: string): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/~~|[*_#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > QUOTE_CHARS ? `${flat.slice(0, QUOTE_CHARS - 1).trimEnd()}…` : flat;
}

export type ActionsDeps = {
  transcripts?: Transcripts;
  store: Store;
  files: Files;
  chat: Chat;
  agents: Agents;
  voice: () => VoiceProvider;
  calls: () => CallControl;
  clock: () => Date;
  onChange(agentId: string): void;
  broadcast(msg: object): void;
  wake?(how: string): void;
  memory?: Memory;
  memoryChanged?(agentId: string): void;
};

export function normalizeCallText(text: string, source: string): string {
  if (source !== "andrei-call") return text;
  return isOwnerHeader(text, "call") ? text : `${ownerHeader("call")}\n${text}`;
}

export class Actions {
  private readonly deps: ActionsDeps;
  private readonly callMessages = new Map<string, number>();
  private readonly staleCalls: { at: number; messageId: number }[] = [];
  readonly frames: ClientFrames;

  constructor(deps: ActionsDeps) {
    this.deps = deps;
    this.frames = new ClientFrames(deps.store, deps.clock);
  }

  intake(frame: IntakeFrame, bytes: Buffer | null = null, meeting?: Meetings): Intake {
    const kind = str(frame.t);
    const clientId = str(frame.clientId) || null;
    const agentId = str(frame.agentId);
    const known = this.frames.seen(clientId);
    if (known) return { ack: known, duplicate: true, callId: known.callId ?? null, error: null, run: NOTHING };
    const reject = (error: string): Intake => ({ ack: this.frames.accept(clientId, kind, agentId || null, { error }), duplicate: false, callId: null, error, run: NOTHING });
    if (!this.deps.agents.has(agentId)) return reject(INTAKE_ERRORS.unknownAgent);
    if (kind === "send") {
      const text = str(frame.text).trim();
      const files = this.deps.files.claim(agentId, frame.attachments);
      if (!Array.isArray(files)) return reject(files.error);
      if (!text && files.length === 0) return reject(INTAKE_ERRORS.emptyMessage);
      const replyTo = this.replyRef(agentId, frame.replyTo);
      return { ack: this.frames.accept(clientId, kind, agentId), duplicate: false, callId: null, error: null, run: () => this.andreiText(agentId, text, clientId, replyTo, files) };
    }
    if (kind === "answer") {
      const questionId = str(frame.questionId);
      const value = str(frame.value).trim();
      const question = this.deps.store.findQuestion(agentId, questionId);
      if (!question) return reject(INTAKE_ERRORS.noQuestion);
      if (!value) return reject(INTAKE_ERRORS.emptyAnswer);
      return { ack: this.frames.accept(clientId, kind, agentId), duplicate: false, callId: null, error: null, run: () => this.answer(agentId, questionId, value, "text", clientId) };
    }
    if (kind === "voice.message") {
      if (!bytes || bytes.length === 0) return reject(INTAKE_ERRORS.noAudio);
      const mime = str(frame.mime) || "audio/webm";
      const questionId = str(frame.questionId) || null;
      const replyTo = questionId ? null : this.replyRef(agentId, frame.replyTo);
      const files = questionId ? [] : this.deps.files.claim(agentId, frame.attachments);
      if (!Array.isArray(files)) return reject(files.error);
      return { ack: this.frames.accept(clientId, kind, agentId), duplicate: false, callId: null, error: null, run: () => this.andreiVoice(agentId, bytes, mime, questionId, clientId, replyTo, files) };
    }
    if (kind === "call.start") {
      const calls = this.deps.calls();
      if (!calls.start) return reject(INTAKE_ERRORS.noCalls);
      let guests: MeetingBird[] | undefined;
      let call: CallView;
      try {
        if (frame.participants !== undefined) {
          if (!meeting || frame.meeting !== true || frame.ticket) return reject("Choose birds for a new meeting.");
          guests = meeting.group(agentId, frame.participants);
        }
        this.wake("call");
        const ticket = str(frame.ticket);
        const claimed = ticket && calls.get?.(ticket)?.agentId === agentId ? (calls.claim?.(ticket) ?? null) : null;
        call = claimed ?? calls.start(agentId);
      } catch (error) {
        if (error instanceof UserError) return reject(error.message);
        throw error;
      }
      return { ack: this.frames.accept(clientId, kind, agentId, { callId: call.id }), duplicate: false, callId: call.id, guests, error: null, run: NOTHING };
    }
    if (kind === "call.text") {
      const callId = str(frame.callId);
      const text = str(frame.text).trim();
      const calls = this.deps.calls();
      if (!text) return reject(INTAKE_ERRORS.emptyMessage);
      const call = calls.get?.(callId) ?? null;
      const live = call ? (calls.follow?.(callId) ?? call) : null;
      if (!calls.typed || !call || !live || (call.agentId !== agentId && live.agentId !== agentId) || live.status !== "active") return reject(INTAKE_ERRORS.noActiveCall);
      if (live.floor && (live.floor.pendingSpeaker || frame.floorVersion !== live.floor.floorVersion)) return reject("The speaker changed. Please address your message again.");
      const typed = calls.typed.bind(calls);
      return { ack: this.frames.accept(clientId, kind, agentId, { callId }), duplicate: false, callId, error: null, run: () => typed(callId, text) };
    }
    if (kind === "memory.fix") {
      const memory = this.deps.memory;
      const action = frame.action === "forget" || frame.action === "correct" ? frame.action : null;
      const line = memory ? memory.line(agentId, str(frame.itemId)) : null;
      if (!action || !line) return reject(INTAKE_ERRORS.memoryLineChanged);
      const text = action === "correct" ? str(frame.text).replace(/\s+/g, " ").trim() : null;
      if (action === "correct" && (!text || text.length > FIX_TEXT_MAX || text === line.text || text === line.raw)) return reject(INTAKE_ERRORS.memoryCorrection);
      return { ack: this.frames.accept(clientId, kind, agentId), duplicate: false, callId: null, error: null, run: () => this.memoryFix(agentId, action, line, text) };
    }
    return { ack: null, duplicate: false, callId: null, error: null, run: NOTHING };
  }

  async memoryFix(agentId: string, action: "forget" | "correct", line: MemoryLine, text: string | null): Promise<void> {
    this.requireAgent(agentId);
    this.wake("memory");
    const store = this.deps.store;
    const fix = store.addMemoryFix({ agentId, itemId: line.id, section: line.section, file: line.file, action, oldText: line.raw, newText: text });
    const gone = tombstone(line.raw, action === "correct" ? correctedLine(line, text ?? "") : null);
    store.addForgotten(agentId, gone.text, gone.now);
    purgeArchive(this.deps.agents.memoryDir(agentId), store.forgotten(agentId).slice(-1));
    store.addEvent("memory-fix", agentId, { fixId: fix.id, itemId: line.id, section: line.section, file: line.file, action });
    const name = this.deps.agents.displayName(agentId);
    const shown = clip(line.raw, 120);
    this.deps.chat.notice(agentId, action === "forget" ? TEXT.memoryForget(name, shown) : TEXT.memoryCorrect(name, `«${shown}» → «${clip(text ?? "", 120)}»`));
    this.deps.memoryChanged?.(agentId);
    await this.deps.agents.sendToAgent(agentId, fixMessage({ action, line, text }, ownerHeader("memory")), "andrei-memory", { payload: { memoryFixId: fix.id } });
  }

  private wake(how: string): void {
    try {
      this.deps.wake?.(how);
    } catch (error) {
      this.deps.store.addEvent("sleep-error", null, { how, error: errorText(error) });
    }
  }

  private requireAgent(agentId: string): void {
    if (!this.deps.agents.has(agentId)) throw new UserError(`unknown agent ${agentId}`, 404);
  }

  replyRef(agentId: string, raw: unknown): ReplyRef | null {
    const id = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const original = this.deps.store.message(id);
    if (!original || original.agentId !== agentId || original.kind !== "text") return null;
    if (original.role !== "andrei" && original.role !== "agent") return null;
    const text = quoteText(String(original.body?.text ?? "")) || (isAttachmentList(original.body?.attachments) ? attachmentLabel(original.body.attachments) : "");
    if (!text) return null;
    return { id, role: original.role, text, ...(original.body?.via === "voice" ? { via: "voice" as const } : {}) };
  }

  private replyLine(reply: ReplyRef | null): string {
    if (!reply) return "";
    const original = this.deps.store.message(reply.id);
    const when = original ? ` of ${this.deps.agents.stamp(new Date(original.createdAt))}` : "";
    const whose = reply.role === "agent" ? "your message" : reply.via === "voice" ? "his own voice message" : "his own message";
    return `(he replies to ${whose}${when}: «${reply.text}»)`;
  }

  private agentText(header: string, reply: ReplyRef | null, files: AttachedFile[], text: string): string {
    const lines = [this.replyLine(reply), this.fileLines(files), text].filter(Boolean);
    return `${header}\n${lines.join("\n")}`;
  }

  private fileLines(files: AttachedFile[]): string {
    return files
      .flatMap((file) => [attachmentLines([file]).trimEnd(), transcriptLine(file, this.deps.files.dir), videoLine(file)].filter((line): line is string => !!line))
      .join("\n");
  }

  private prepareFiles(files: AttachedFile[]): { files: AttachedFile[]; pending: string[] } {
    return this.deps.transcripts ? this.deps.transcripts.prepare(files) : { files, pending: [] };
  }

  private postWithFiles(agentId: string, body: Record<string, unknown>, files: AttachedFile[]): Message {
    const attachments = files.map(publicAttachment);
    const message = this.deps.chat.post(agentId, "andrei", "text", attachments.length > 0 ? { ...body, attachments } : body);
    this.deps.files.attach(files, message.id);
    return message;
  }

  private held(pending: string[]): Record<string, unknown> {
    return pending.length > 0 ? { transcribing: pending } : {};
  }

  private payloadFor(message: Message, files: AttachedFile[], extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { messageId: message.id, ...extra, ...(files.length > 0 ? { attachments: files } : {}) };
  }

  async andreiText(agentId: string, text: string, clientId: string | null = null, replyTo: ReplyRef | null = null, files: AttachedFile[] = []): Promise<{ message: Message; result: SendResult }> {
    this.requireAgent(agentId);
    const clean = (text ?? "").trim();
    if (!clean && files.length === 0) throw new UserError("empty message");
    this.wake("text");
    const prepared = this.prepareFiles(files);
    const message = this.postWithFiles(agentId, { text: clean, via: "text", ...(clientId ? { clientId } : {}), ...(replyTo ? { replyTo } : {}) }, prepared.files);
    this.markRead(agentId);
    this.deps.agents.noteAndrei(agentId);
    const sending = this.deps.agents.sendToAgent(agentId, this.agentText(ownerHeader("text"), replyTo, prepared.files, clean), "andrei-text", { payload: this.payloadFor(message, prepared.files, this.held(prepared.pending)) });
    this.deps.transcripts?.start(prepared.pending);
    const result = await sending;
    return { message, result };
  }

  async andreiVoice(agentId: string, audio: Buffer, mime: string, questionId: string | null = null, clientId: string | null = null, replyTo: ReplyRef | null = null, files: AttachedFile[] = []): Promise<Message | null> {
    this.requireAgent(agentId);
    this.wake("voice");
    this.deps.agents.noteAndrei(agentId);
    const tag = clientId ? { clientId } : {};
    const unheard = async (notice: string): Promise<Message | null> => {
      if (files.length === 0) {
        this.deps.chat.post(agentId, "system", "notice", { text: notice, ...tag });
        return null;
      }
      this.deps.chat.post(agentId, "system", "notice", { text: notice });
      const { message } = await this.andreiText(agentId, "", clientId, replyTo, files);
      return message;
    };
    let heard: { text: string; language: string | null };
    try {
      heard = await this.deps.voice().transcribe(audio, mime);
    } catch (error) {
      this.deps.store.addEvent("transcribe-failed", agentId, { error: errorText(error) });
      return unheard(TEXT.voiceNotRecognized);
    }
    const text = heard.text.trim();
    if (!text) return unheard(TEXT.voiceSilent);
    if (questionId && this.deps.store.findQuestion(agentId, questionId)?.body.status === "open") {
      const answered = await this.answer(agentId, questionId, text, "voice", clientId);
      if (answered) return answered;
    }
    const body: Record<string, unknown> = { text, via: "voice", ...tag };
    if (heard.language) body.language = heard.language;
    if (replyTo) body.replyTo = replyTo;
    const prepared = this.prepareFiles(files);
    const message = this.postWithFiles(agentId, body, prepared.files);
    this.markRead(agentId);
    const sending = this.deps.agents.sendToAgent(agentId, this.agentText(ownerHeader("voice message"), replyTo, prepared.files, text), "andrei-voice", { payload: this.payloadFor(message, prepared.files, { language: heard.language, ...this.held(prepared.pending) }) });
    this.deps.transcripts?.start(prepared.pending);
    await sending;
    return message;
  }

  async answer(agentId: string, questionId: string, value: string, via: "text" | "voice" = "text", clientId: string | null = null): Promise<Message | null> {
    this.requireAgent(agentId);
    const question = this.deps.store.findQuestion(agentId, questionId);
    if (!question) throw new UserError(`no question ${questionId}`, 404);
    const raw = (value ?? "").trim();
    if (!raw) throw new UserError("empty answer");
    const body = question.body;
    if (body.status === "answered") {
      this.deps.store.addEvent("answer-ignored", agentId, { questionId, reason: "already answered" });
      return question;
    }
    this.wake("answer");
    const answer = raw.toLowerCase() === "yes" ? `Да — принимаю рекомендацию: ${body.recommendation}` : raw;
    const updated = this.deps.chat.update(question.id, { ...body, status: "answered", answer, answeredAt: this.deps.clock().toISOString(), closedBy: "card", ...(clientId ? { clientId } : {}) });
    this.markRead(agentId);
    this.deps.agents.noteAndrei(agentId);
    const header = ownerHeader(`answer · question ${body.questionId} · task «${body.task}»`);
    await this.deps.agents.sendToAgent(agentId, `${header}\n${answer}`, "answer", { payload: { questionId: body.questionId, via } });
    return updated;
  }

  closeQuestion(agentId: string, questionId: string, answer: string): Message {
    this.requireAgent(agentId);
    const text = (answer ?? "").trim();
    if (!text) throw new UserError("--answer <text> is required");
    const question = this.deps.store.findQuestion(agentId, questionId);
    if (!question) throw new UserError(`no question ${questionId}`, 404);
    if (question.body.status === "answered") throw new UserError(`${questionId} is already answered`, 409);
    const updated = this.deps.chat.update(question.id, { ...question.body, status: "answered", answer: text, answeredAt: this.deps.clock().toISOString(), closedBy: "chat" })!;
    this.deps.store.addEvent("question-closed", agentId, { questionId });
    return updated;
  }

  ask(agentId: string, input: Partial<QuestionInput>): Message {
    this.requireAgent(agentId);
    const missing = (["task", "question", "recommendation"] as const).filter((key) => typeof input[key] !== "string" || !String(input[key]).trim());
    if (missing.length > 0) throw new UserError(`missing fields: ${missing.join(", ")}`);
    const options = Array.isArray(input.options) ? input.options.map((o) => String(o).trim()).filter(Boolean) : [];
    const body = {
      questionId: "",
      task: String(input.task).trim(),
      context: String(input.context ?? "").trim(),
      question: String(input.question).trim(),
      options,
      recommendation: String(input.recommendation).trim(),
      ifNoAnswer: String(input.ifNoAnswer ?? "").trim(),
      urgent: input.urgent === true,
      status: "open" as const,
    };
    const store = this.deps.store;
    const message = store.tx(() => {
      const created = store.addMessage(agentId, "agent", "question", body);
      return store.updateMessage(created.id, { ...body, questionId: `q${created.id}` })!;
    });
    store.addEvent("question", agentId, { questionId: message.body.questionId, task: body.task });
    this.deps.agents.noteCliMessage(agentId, message.id);
    this.deps.broadcast({ t: "message", message });
    this.deps.onChange(agentId);
    return message;
  }

  say(agentId: string, text: string): Message {
    this.requireAgent(agentId);
    const clean = stripControl(text ?? "").text;
    if (!clean) throw new UserError("empty message");
    const message = this.deps.chat.post(agentId, "agent", "text", { text: clean, via: "text" });
    this.deps.agents.noteCliMessage(agentId, message.id);
    return message;
  }

  ring(agentId: string, reason: string): CallView {
    this.requireAgent(agentId);
    const clean = (reason ?? "").trim();
    if (!clean) throw new UserError("--reason is required");
    const call = this.deps.calls().ring(agentId, clean);
    this.deps.store.addEvent("ring", agentId, { callId: call.id, reason: clean });
    return call;
  }

  transferCall(callId: string, agentId: string, note: string | null = null): Promise<CallView> {
    this.requireAgent(agentId);
    const calls = this.deps.calls();
    if (!calls.transfer) throw new UserError("calls cannot be transferred here", 503);
    return calls.transfer(callId, { agentId, note });
  }

  markRead(agentId: string): void {
    this.requireAgent(agentId);
    const last = this.deps.store.lastMessageId(agentId);
    const row = this.deps.store.agent(agentId);
    if (row && row.read_message_id < last) {
      this.deps.store.updateAgent(agentId, { read_message_id: last });
      this.deps.onChange(agentId);
    }
  }

  private callBody(call: CallView): Record<string, unknown> {
    return {
      callId: call.id,
      direction: call.direction,
      status: call.status,
      reason: call.reason,
      startedAt: call.startedAt,
      firstAt: call.firstAt,
      endedAt: call.endedAt,
      transcript: call.floor ? call.transcript.filter((line) => !line.speaker || (!line.speaker.environment && line.speaker.agentId === call.agentId)) : call.transcript,
      ...(call.floor ? { floor: call.floor } : {}),
      ...(call.from ? { from: call.from } : {}),
      ...(call.to ? { to: call.to } : {}),
      ...(call.room ? { room: call.room } : {}),
      ...(call.notice ? { notice: true } : {}),
    };
  }

  private postCall(call: CallView, body: Record<string, unknown>): void {
    const known = this.callMessages.get(call.id) ?? this.deps.store.findCall(call.id)?.id;
    if (known) {
      this.deps.chat.update(known, body);
    } else {
      const message = this.deps.chat.post(call.agentId, call.direction === "in" ? "andrei" : "agent", "call", body);
      this.callMessages.set(call.id, message.id);
    }
  }

  savePart(call: CallView): void {
    const { floor: _floor, ...body } = this.callBody(call);
    this.postCall(call, { ...body, status: "ended", endedAt: call.endedAt ?? this.deps.clock().toISOString() });
    this.deps.onChange(call.agentId);
  }

  saveCall(call: CallView): void {
    this.postCall(call, this.callBody(call));
    if (call.direction === "in" && call.status === "active") this.deps.agents.noteAndrei(call.agentId, false);
    this.deps.broadcast({ t: "call", call });
    this.deps.onChange(call.agentId);
  }

  postMissedReason(agentId: string, reason: string): void {
    const text = TEXT.missedCall(reason.trim());
    this.deps.chat.post(agentId, "agent", "text", { text, via: "event", urgent: true });
  }

  staleCallFrames(): object[] {
    const since = this.deps.clock().getTime() - STALE_CALL_NOTICE_MS;
    const frames: object[] = [];
    for (const item of this.staleCalls) {
      if (item.at < since) continue;
      const message = this.deps.store.message(item.messageId);
      if (!message) continue;
      const body = message.body;
      const call: CallView = {
        id: String(body.callId),
        agentId: message.agentId,
        direction: body.direction === "out" ? "out" : "in",
        status: body.status,
        reason: body.reason ?? null,
        startedAt: String(body.startedAt ?? message.createdAt),
        firstAt: String(body.firstAt ?? body.startedAt ?? message.createdAt),
        endedAt: body.endedAt ?? null,
        transcript: Array.isArray(body.transcript) ? body.transcript : [],
        ...(body.from && typeof body.from === "object" ? { from: body.from } : {}),
        ...(body.to && typeof body.to === "object" ? { to: body.to } : {}),
        ...(body.floor ? { floor: body.floor } : {}),
        ...(Array.isArray(body.room) ? { room: body.room } : {}),
      };
      frames.push({ t: "message", message }, { t: "call", call });
    }
    return frames;
  }

  closeStaleCalls(): number {
    let closed = 0;
    const now = this.deps.clock().toISOString();
    for (const agentId of this.deps.agents.list.map((agent) => agent.id)) {
      const stale = this.deps.store.callsWithStatus(agentId, ["ringing", "active"]);
      for (const message of stale) {
        const body = message.body;
        const callId = String(body.callId ?? `c${message.id}`);
        if (body.notice) {
          this.deps.chat.update(message.id, { ...body, status: body.status === "ringing" ? "missed" : "ended", endedAt: body.endedAt ?? now });
          const heard = (Array.isArray(body.transcript) ? body.transcript : []).filter((line: { who?: string }) => line.who === "andrei").map((line: { text?: string }) => String(line.text ?? ""));
          if (heard.length > 0) this.deps.agents.queue(agentId, noticeCallText(heard, body.direction === "out"), "call-control", { callId });
        } else if (body.status === "ringing") {
          const reason = String(body.reason ?? "");
          this.deps.chat.update(message.id, { ...body, status: "missed", endedAt: body.endedAt ?? now });
          this.postMissedReason(agentId, reason);
          this.deps.agents.queue(agentId, `${ownerHeader("missed the call")}\nCall reason: ${reason || "(none)"}\nThe reason was posted to him as an urgent message.`, "call-control", { callId });
        } else {
          this.deps.chat.update(message.id, { ...body, status: "ended", endedAt: body.endedAt ?? now });
          this.deps.agents.queue(agentId, `${ownerHeader("call ended")}\nThe call is over (Crew restarted during it). ${CREW_MESSAGES.afterCall}`, "call-control", { callId });
        }
        this.deps.store.addEvent("stale-call-closed", agentId, { callId, status: body.status });
        this.staleCalls.push({ at: this.deps.clock().getTime(), messageId: message.id });
        closed += 1;
      }
      if (stale.length > 0) void this.deps.agents.kick(agentId).catch(() => {});
    }
    return closed + this.closeLostTransfers();
  }

  private closeLostTransfers(): number {
    const store = this.deps.store;
    const since = new Date(this.deps.clock().getTime() - LOST_TRANSFER_MS).toISOString();
    const seen = new Set<string>();
    let closed = 0;
    for (const turn of store.transferTurns(since, TRANSFERRED)) {
      const key = `${turn.agentId} ${turn.callId}`;
      if (seen.has(key) || !this.deps.agents.has(turn.agentId) || store.findCall(turn.callId)) continue;
      seen.add(key);
      if (store.eventsOfKinds(["call-transfer-abandoned", "stale-call-closed"], 1, { agentId: turn.agentId, callId: turn.callId }).length > 0) continue;
      closed += 1;
      if (this.deps.agents.withdrawTurn(turn.agentId, turn.callId)) {
        store.addEvent("stale-call-closed", turn.agentId, { callId: turn.callId, status: "pre-opened", withdrawn: true });
        continue;
      }
      const from = /^\((.+?)(?: on [^()]+)? transferred this live call to you/m.exec(turn.text)?.[1] ?? "another agent";
      this.deps.agents.queue(turn.agentId, `${ownerHeader("call ended")}\nThe call ${from} transferred to you never reached you: Crew restarted. Reply (silent).`, "call-control", { callId: turn.callId });
      store.addEvent("stale-call-closed", turn.agentId, { callId: turn.callId, status: "pre-opened" });
      void this.deps.agents.kick(turn.agentId).catch(() => {});
    }
    return closed;
  }
}
