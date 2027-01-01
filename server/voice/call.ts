import { randomBytes } from "node:crypto";
import { loadavg } from "node:os";
import { cachedSpeech } from "./cache.ts";
import { errorText, UserError } from "../errors.ts";
import type { DrawingMark } from "../presentation/selection.ts";
import { CREW_MESSAGES, isSilent, ownerHeader } from "../protocol.ts";
import { TEXT, TRANSFER_TEXT } from "../texts.ts";
import { MP3_MIME, type SpeechChunk, type VoiceProvider, waitPhrase } from "./provider.ts";
import { Prefetch, single } from "./stream.ts";
import type { LiveTranscription } from "./live.ts";
import { isNoise, type PhraseSound } from "./stray.ts";
import { addressPrefix, startsCommand, type FloorLine, type GuestRequest, type Output } from "./floor.ts";
import type { Meetings } from "./meeting.ts";
import { copySeat, type MeetingFloor, leftNow, type RoomSeat, type SeatPlace, type SeatTask, seatRoom, sentRoom } from "./room.ts";
import { floorNotice } from "./notices.ts";
import { chunkMs, cleanReply, commonLength, estimateMs, joinPieces, meaningful, type Part, type PartTimes, pause, phraseLanguage, plan, rounded, speechLanguage, textLanguage, timed, unfinished, words } from "./spoken.ts";

export type { RoomSeat } from "./room.ts";
export { estimateMs, joinPieces, unfinished } from "./spoken.ts";

export type CallPeer = { agentId: string; name: string; callId?: string; environment?: { name: string; url: string }; ticket?: string; look?: string | null };
export type CallOrigin = CallPeer & { note: string | null };
export type CallView = { id: string; agentId: string; direction: "in" | "out"; status: "ringing" | "active" | "ended" | "missed" | "declined"; reason: string | null; startedAt: string; firstAt: string; endedAt: string | null; transcript: FloorLine[]; floor?: MeetingFloor; from?: CallOrigin; to?: CallPeer; room?: RoomSeat[]; notice?: boolean };
export type Arrival = { from: CallPeer; note: string | null; lastWords: string | null; language: string | null; intro?: string[]; room?: RoomSeat[]; firstAt?: string | null };
export type SwitchTarget = { agentId: string } | { environment: string; agentId?: string } | { threadId: string };
export type Announcement = { text: string; language: "ru" | "en" };

export type CallDeps = {
  voice: VoiceProvider;
  home: string;
  drawingContext?(callId: string, agentId: string, mark: DrawingMark): string;
  sendToAgent(agentId: string, text: string, source: "call-control" | "andrei-call", callId: string, opts?: { steer?: boolean }): Promise<void | { merged?: boolean; runId?: string | null; into?: string | null; busy?: boolean; queued?: boolean }>;
  agentBusy?(agentId: string): boolean;
  saveCall(call: CallView): void;
  savePart?(call: CallView): void;
  postMissedReason(agentId: string, reason: string): void;
  broadcast(msg: object): void;
  sendAudio(callId: string, header: { t: "call.audio"; callId: string; seq: number; mime: string; item: number; kind?: string; speaker?: RoomSeat; floorVersion?: number }, bytes: Buffer): number | void;
  now?(): Date;
  ringTimeoutMs?: number;
  fillerDelayMs?: number;
  banner?(key: string, level: "info" | "error", text: string | null): void;
  lastAgentText?(agentId: string): string | null;
  orphanTimeoutMs?: number;
  idleTimeoutMs?: number;
  pendingTimeoutMs?: number;
  holdMaxMs?: number;
  voiceFor?(agentId: string): string | null;
  prepareCall?(agentId: string, callId: string): Promise<unknown>;
  noticeFor?(agentId: string): Announcement | null;
  overtaken?(callId: string, runId: string, key: string): boolean;
  online?(callId: string): Promise<boolean>;
  speechRate?(): number;
  log?(kind: string, agentId: string, detail: object): void;
  agentName?(agentId: string): string;
  moveClient?(fromCallId: string, toCallId: string): void;
  flushEarly?(agentId: string): void;
  notice?(agentId: string, text: string): void;
  turnSent?(agentId: string, callId: string): boolean;
  withdrawTurn?(agentId: string, callId: string): boolean;
  handoverMaxMs?: number;
  followTimeoutMs?: number;
  claimTimeoutMs?: number;
  openWaitMs?: number;
  draftHoldMs?: number;
  seatOf?(agentId: string): { look: string | null; task: SeatTask | null };
  environment?: SeatPlace | null;
  switchCall?(callId: string, to: SwitchTarget, note: string, ready: () => void): Promise<unknown>;
};

export type RunTimes = { runId: string; requestedAt: string; completedAt: string | null };

type Phase = "listening" | "thinking" | "speaking";
type Kind = "greeting" | "reason" | "reply" | "filler" | "apology" | "notice";
type Outcome = "done" | "cut" | "failed";
type Item = { id: number; kind: Kind; text: string; parts: Part[]; spoken: string[]; starts: number[]; line: number | null; cut: boolean; ends: number; key: string | null; request: Request };
type Said = { line: number | null; language: string | null };
type Turn = { at: number; heardAt: number; stt: "live" | "batch" | "typed" | "transfer"; sttMs: number; sendMs: number | null; run: RunTimes | null; replyAt: number | null; logged: boolean; spoke: boolean; runId: string | null; over: Turn | null; answered: "spoke" | "silent" | null; busy: boolean; queued: boolean; told: boolean };
type Source = Kind | "early" | "event";
type Request = { kind: Kind; text: string; language: string | null; fixed: boolean; turn?: Turn; runId?: string | null; hangup?: boolean; key?: string | null; source?: Source; handedAt?: number; held?: boolean; returned?: boolean; rest?: Rest; onFirstAudio?(item: number): void };
type Rest = { of: Item; parts: Part[]; tries: number };
type Say = { started: number; firstSent: number | null; lastSent: number | null; audioMs: number; clientEnd: number | null; stalls: number; lateMs: number; buffered: number; rate: number; parts: PartTimes[] };
type Heard = { heard: { text: string; language: string | null; turnProbability?: number } | null; error: Error | null; via?: "live" | "batch"; drawing?: DrawingMark };
type Piece = { source?: symbol; text: string; heardAt: number; heardTextAt: number; via: "live" | "batch" | "typed"; started: number; typed?: "all" | "end"; logged?: boolean; routed?: boolean; intro?: string[]; utteranceId?: string; first?: boolean; report?: boolean; version?: number; refused?: string; drawing?: DrawingMark };
type Stream = { source?: symbol; stt: LiveTranscription; version?: number; timer: ReturnType<typeof setTimeout> };
type SpokenMove = { source?: symbol; to: number };
type Recording = { source?: symbol; withheld?: boolean };
type Recognition = Recording & { epoch: number; stream?: string | null };
type CapturedWords = { text: string; version?: number; source?: symbol; typed?: string };
type Moving = { next: Live | null; away: boolean; handedOver: boolean; note: string | null; cut: (() => void) | null };

type Live = {
  view: CallView;
  guest?: (output: Output) => void;
  parked?: boolean;
  staleRuns?: Set<string>;
  received?: Set<string>;
  hearingStream?: string;
  holder?: symbol;
  hearingSource?: symbol;
  streamSources?: Map<string, Recording>;
  announced?: Set<string>;
  drawings?: Map<string, DrawingMark | undefined>;
  phase: Phase;
  seq: number;
  itemSeq: number;
  generation: number;
  pending: Turn[];
  language: string | null;
  tongue: "ru" | "en";
  bound: boolean;
  justCalled: boolean;
  interrupted: boolean;
  wait: { at: number; said: boolean } | null;
  waitSaidAt: number;
  called: { texts: string[]; answered: boolean } | null;
  stream: string | null;
  goneStream: string | null;
  ended: Set<string>;
  items: Item[];
  playbackEnd: number;
  timers: Map<string, ReturnType<typeof setTimeout>>;
  inbound: Promise<void>;
  speech: Promise<void>;
  abort: AbortController | null;
  hearing: boolean;
  held: Request[];
  streams: Map<string, Stream>;
  draft: Piece | null;
  preparing: Promise<void>;
  quietSince: number;
  speechEpoch: number;
  stale: Request[];
  said: Map<string, Said>;
  notice: Announcement | null;
  noticeBusy: boolean;
  plays: number;
  heard: string[];
  talked: boolean;
  noticeAside: boolean;
  told: Set<string>;
  late: { runId: string; key: string; text: string } | null;
  unsaid: string[];
  saying: Request[];
  cutItem: Item | null;
  cutOff: Set<string>;
  stopped: boolean;
  short: Map<string, Promise<boolean>>;
  hidden: boolean;
  moving: Moving | null;
  carried: number | null;
  ending: AbortController;
  switching: number | null;
  aside: number | null;
  relayed: { spoken: string[]; ends: number }[];
  recognising: Set<Recognition>;
  withheldEpochs?: Map<symbol | undefined, number>;
  spokenMoves?: Map<number, SpokenMove>;
  sourceOrder?: Map<symbol, number>;
  parting: { late: string[]; tell(): void } | null;
};

const LOOKAHEAD = 2;
const KEEP_FINISHED = 20;
const KEEP_ITEMS = 12;
const KEEP_SAID = 20;
const ECHO_SLACK_MS = 4000;
const PLAYING_SLACK_MS = 1500;
const HEARING_MAX_MS = 65_000;
const DRAFT_HOLD_MS = 1_800;
const HOLD_MAX_MS = 10_000;
const DRAFT_MAX_MS = 30_000;
const LATE_FRAMES_MS = 300;
const HEARD_CHARS = 80;
const MAX_STREAMS = 4;
const STREAM_MAX_MS = 70_000;
const LIVE_COMMIT_MS = 2_000;
const LAST_WORDS_MS = 5_000;
const QUIET_MS = 1200;
const WAIT_LINE_MS = 4000;
const WAIT_AGAIN_MS = 10_000;
const SPEECH_GONE_MS = 2000;
const PENDING_RECHECK_MS = 5000;
const CALL_OUTS = ["алло", "ало", "але", "алле", "ты тут", "ты здесь", "ты меня слышишь", "ты слышишь меня", "ты слышишь", "меня слышишь", "слышишь меня", "hello", "hallo", "allo", "alo", "are you there", "you there", "can you hear me", "do you hear me"];
const CALLS_OUT = new RegExp(`^(?:${CALL_OUTS.join("|")})(?: (?:${CALL_OUTS.join("|")}))*$`, "u");
const HANGUP_SLACK_MS = 600;
const REST_TRIES = 3;
export const NOTICE_PLAYS = 3;
const NOTICE_RETRY_MS = 2000;
const STALL_MS = 30;
const TOGETHER = "Answer his earlier words and these together, in one reply";
const KEPT_TALKING = `(he kept talking before you answered: nothing you wrote for his earlier words was said aloud, nor will it be, even where it stands finished above. ${TOGETHER})`;
const NOT_SAID = (texts: string[]) => `(he kept talking before your answer was said aloud, so it was not spoken, nor will it be: «${texts.join(" ")}». ${TOGETHER})`;
const HEARD_TO = (last: string) => `(he heard you up to «${last}»; nothing you wrote after that was said aloud, nor will it be. Answer what is still open of his earlier words and these together, in one reply)`;
const CALLED_OUT = (texts: string[]) => `(while he waited he called out «${texts.join(" ")}»; Crew did not pass it on at once)`;
export const CALL_LINE = "(Live call. Answer in one short spoken sentence, two at most, in the language he used. Do not repeat yourself or his words. No markdown, lists, code or links. Before any tool, first one short sentence of what you do. When he says goodbye and nothing is left open, say a short goodbye and put [[hangup]] on its own last line.)";
const JUST_CALLED = "(he just called you)";
const ASIDE = "(Crew has just told him in this call that another Claude login is lost and he has to log in again)";
const INTERRUPTED = (last: string | null) => `(he interrupted your previous answer${last === null ? "" : ` at about «${last}»; nothing you wrote after that was said aloud`})`;
const WAS_CUT = (last: string) => `(an answer of yours was cut off at about «${last}»; what you said after it he heard)`;
const NOT_MOVED = (why: string) => `(he asked to move the call, and Crew could not: ${why} He is still with you)`;
const TYPED = "(he typed this in the call instead of saying it)";
const TYPED_END = "(he said the first part and typed the rest in the call)";
const CUT_MARK = TEXT.callCut;
const WAIT_LINES = new Set((["ru", "en"] as const).flatMap((language) => [waitPhrase(language, true), waitPhrase(language, false)]));
const GREETING: Record<string, string> = { ru: "Да, слушаю.", en: "Yes, I'm listening." };
const APOLOGY: Record<string, string> = { ru: "Не расслышал, повтори, пожалуйста.", en: "Sorry, I didn't catch that. Please say it again." };

export function noticeCallText(heard: string[], rang: boolean): string {
  const what = `The Claude login was lost, so you could not answer in this call${rang ? ", which Crew made in your name to tell him so" : ""}: Crew played him that news. The call is over.`;
  const said = heard.length > 0 ? `What he said in it has no answer yet: ${heard.map((text) => `«${text}»`).join(" ")}. Answer it in the chat, and record what he decided.` : CREW_MESSAGES.afterCall;
  return `${ownerHeader("call ended")}\n${what} ${said}`;
}

export function callsOut(text: string): boolean {
  return CALLS_OUT.test(words(text).join(" "));
}

const NOTHING_MORE: Heard = { heard: { text: "", language: null }, error: null, via: "live" };

function isAnswer(said: { kind: Kind }): boolean {
  return said.kind === "reply" || said.kind === "reason";
}

function withoutMark(text: string): string {
  return text.endsWith(CUT_MARK) ? text.slice(0, -CUT_MARK.length) : text;
}

function lastWords(text: string): string {
  return text.length <= HEARD_CHARS ? text : `…${text.slice(-HEARD_CHARS).replace(/^\S*\s+/u, "")}`;
}

export const TRANSFERRED = "transferred this live call to you: he hears you now, not them.";
const SPEAK_FIRST = "Speak first: one short sentence that you are with him, then answer what he asked or ask the one thing you need.";
const HAND_ON = "(To hand the call on or back: crew transfer <agent> | crew transfer back.)";
const TURN_POLL_MS = 250;
const NOT_IN_CALL = "You are not in a live call: crew transfer moves a live call.";
const CONNECTING = "The call is still being connected to you: run crew transfer again in a few seconds.";
const ALREADY_MOVING = "This call is already being transferred.";
const HOLDS_CALL = "You already hold this call.";
const IN_A_CALL = (name: string) => `${name} is already in a call.`;
const TAKING = (name: string) => `${name} is taking a transferred call: try again in a moment.`;
const NOT_TAKEN = (name: string) => `Could not reach ${name}: it did not take the call in time.`;
const NEVER_REACHED = (from: string) => `The call ${from} transferred to you never reached you: his app did not follow. Reply (silent).`;
const ENDED_DURING = (from: string) => `He ended the call while ${from} was transferring it to you. Reply (silent).`;
const NOT_FOLLOWED = (from: string) => `His app did not follow the transfer from ${from}, so the call ended. `;
const UNCLAIMED_NOTICE = (from: string) => `${from} transferred a call here, but the app did not follow it.`;
const UNFOLLOWED_NOTICE = (from: string, name: string) => `${from} transferred a call here, but the app did not follow it: call ${name} to go on.`;
export const SWITCHED_NOTE = "He switched to you himself.";
const HE_SWITCHED = (to: string, said: string | null = null) => [`[Crew · he switched to ${to}]`, `He moved the call to ${to} himself: he no longer hears you, and nothing more you write in this call is spoken.`, ...(said ? [said] : []), "Write what matters from this call into memory, then reply (silent)."].join("\n");
const NO_SWITCH = "calls cannot be transferred here";
const LAST_WORDS = (text: string) => `His last words before the call ended, unanswered: «${text}»`;
const SAID_BEFORE = (next: string) => `(He said this to you just before the call moved on to ${next}. He no longer hears you: if it needs an answer, write it in your chat.)`;

function copy(view: CallView): CallView {
  return { ...view, ...(view.floor ? { floor: structuredClone(view.floor) } : {}), transcript: view.transcript.map((line) => ({ ...line })), ...(view.from ? { from: { ...view.from } } : {}), ...(view.to ? { to: { ...view.to } } : {}), ...(view.room ? { room: view.room.map(copySeat) } : {}) };
}

export class CallManager {
  meeting?: Meetings;
  private readonly deps: CallDeps;
  private readonly calls = new Map<string, Live>();
  private readonly banners = new Set<string>();
  private readonly ringTimeoutMs: number;
  private readonly fillerDelayMs: number;
  private readonly orphanTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly pendingTimeoutMs: number;
  private readonly holdMaxMs: number;
  private readonly handoverMaxMs: number;
  private readonly followTimeoutMs: number;
  private readonly claimTimeoutMs: number;
  private readonly openWaitMs: number;
  private readonly draftHoldMs: number;

  constructor(deps: CallDeps) {
    this.deps = deps;
    this.ringTimeoutMs = deps.ringTimeoutMs ?? 60_000;
    this.fillerDelayMs = deps.fillerDelayMs ?? WAIT_LINE_MS;
    this.orphanTimeoutMs = deps.orphanTimeoutMs ?? 45_000;
    this.idleTimeoutMs = deps.idleTimeoutMs ?? 15 * 60_000;
    this.pendingTimeoutMs = deps.pendingTimeoutMs ?? 3 * 60_000;
    this.holdMaxMs = deps.holdMaxMs ?? HOLD_MAX_MS;
    this.handoverMaxMs = deps.handoverMaxMs ?? 12_000;
    this.followTimeoutMs = deps.followTimeoutMs ?? 8_000;
    this.claimTimeoutMs = deps.claimTimeoutMs ?? 30_000;
    this.openWaitMs = deps.openWaitMs ?? 20_000;
    this.draftHoldMs = deps.draftHoldMs ?? DRAFT_HOLD_MS;
  }

  private tag(live: Live, utteranceId?: string) {
    const floor = live.view.floor;
    return floor ? { speaker: copySeat(floor.activeSpeaker), floorVersion: floor.floorVersion, ...(utteranceId ? { utteranceId } : {}) } : {};
  }

  reserve(agentId: string, version: number, output: (message: Output) => void): string {
    this.assertFree(agentId);
    const live = this.create(agentId, "in", "active", null);
    live.bound = true;
    live.guest = output;
    const seat = this.seat(agentId);
    live.view.floor = { roomId: live.view.id, activeSpeaker: seat, pendingSpeaker: null, floorVersion: version, revision: 1, participants: [seat] };
    return live.view.id;
  }

  dismiss(callId: string): void {
    const live = this.calls.get(callId);
    if (!live?.guest) return;
    this.remove(live);
    this.savePart(live);
  }

  updateFloor(callId: string, floor: MeetingFloor): void {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active") throw new UserError(NOT_IN_CALL, 409);
    const change = live.view.floor && live.view.floor.floorVersion !== floor.floorVersion;
    const candidate = { ...live.view, floor: structuredClone(floor), room: floor.participants.map(copySeat) };
    this.deps.saveCall(copy(candidate));
    live.view = candidate;
    if (change) {
      this.cutSpeech(live);
      this.clearTimer(live, "hangup");
      this.clearTimer(live, "pending");
      this.clearTimer(live, "filler");
      live.staleRuns ??= new Set();
      for (const turn of live.pending) if (turn.runId) live.staleRuns.add(turn.runId);
      for (const item of live.items) if (item.spoken.length) live.relayed.push({ spoken: item.spoken, ends: item.ends });
      live.relayed = live.relayed.slice(-KEEP_ITEMS);
      live.items = [];
      live.said.clear();
      live.wait = live.called = live.late = live.cutItem = null;
      live.unsaid = [];
      live.stopped = false;
      for (const request of live.saying) request.returned = true;
      live.speech = Promise.resolve();
      live.held = [];
      live.stale = [];
      live.pending = [];
      live.justCalled = live.interrupted = false;
      live.phase = "listening";
      live.parked = floor.activeSpeaker.agentId !== live.view.agentId || !!floor.activeSpeaker.environment;
      const draft = this.takeDraft(live);
      if (draft && !this.leftBehind(callId, draft)) this.floorError(callId, "The speaker changed during a pause. Please repeat your request.");
    }
  }

  presentationActivity(callId: string, floorVersion: number): void {
    const live = this.calls.get(callId);
    if (live?.view.status === "active" && live.view.floor?.floorVersion === floorVersion) this.touch(live);
  }

  hearingNow(id: string): boolean {
    return this.calls.get(id)?.hearing === true;
  }

  quietInput(callId: string, stream?: string): void {
    const live = this.calls.get(callId);
    if (!live) return;
    if (stream) this.dropStream(live, stream);
    if (stream && live.hearingStream && live.hearingStream !== stream) return;
    if (live.hearing || live.held.length) this.release(live);
  }

  floorError(id: string, message: string): void {
    const live = this.calls.get(id);
    if (!live || live.view.status !== "active") return;
    this.event("floor-error", live.view.agentId, { callId: id, message });
    this.deliver(live, { kind: "apology", language: live.language, text: floorNotice(message, live.language), fixed: false });
  }

  async address(id: string, input: Extract<GuestRequest, { type: "words" }>, intro?: string[]): Promise<void> {
    const live = this.calls.get(id);
    if (!live || live.parked || live.view.status !== "active") throw new UserError(NOT_IN_CALL, 409);
    const now = Date.now();
    live.language = input.language;
    this.touch(live);
    if (!input.first) {
      this.clearTimer(live, "hearing");
      live.hearing = false;
    }
    await this.deliverWords(live, { routed: true, intro, utteranceId: input.id, first: input.first, report: input.report, refused: input.refused, text: input.text, logged: !input.text, heardAt: now, heardTextAt: now, started: now, via: "batch", drawing: input.first ? undefined : input.drawing });
  }

  relay(id: string, output: Output, index: Map<number, number>): void {
    const live = this.calls.get(id);
    if (!live?.parked || live.view.status !== "active") return;
    const tag = this.tag(live);
    if (output.type === "audio") {
      if (output.words) {
        const ends = Math.max(Date.now(), live.playbackEnd) + estimateMs(output.words, this.rate());
        live.playbackEnd = ends;
        live.relayed.push({ spoken: [output.words], ends });
        if (live.relayed.length > KEEP_ITEMS) live.relayed.shift();
      }
      this.deps.sendAudio(id, { t: "call.audio", callId: id, seq: ++live.seq, mime: output.mime, item: output.item, kind: output.kind, ...tag }, Buffer.from(output.data, "base64"));
    } else if (output.type === "line") {
      const row = index.get(output.index) ?? live.view.transcript.length;
      index.set(output.index, row);
      live.view.transcript[row] = { ...output.line, ...tag };
      this.save(live);
    } else if (output.type === "phase") this.deps.broadcast({ t: "call.phase", callId: id, phase: output.phase });
    else if (output.type === "stop") this.deps.broadcast({ t: "call.stopAudio", callId: id });
    else if (output.type === "error") this.floorError(id, output.message);
  }

  start(agentId: string): CallView {
    let existing = this.liveFor(agentId);
    if (existing?.guest) throw new UserError(IN_A_CALL(this.nameOf(agentId)), 409);
    if (existing?.hidden) {
      if (!existing.view.from?.environment) throw new UserError(TAKING(this.nameOf(agentId)), 409);
      this.drop(existing, "replaced");
      existing = null;
    }
    if (existing?.view.status === "active") {
      this.touch(existing);
      return copy(existing.view);
    }
    if (existing?.view.status === "ringing") {
      this.accept(existing.view.id).catch((error: Error) => this.fail(existing, "answer", error));
      return copy(existing.view);
    }
    const live = this.create(agentId, "in", "active", null);
    const notice = this.noticeFor(agentId);
    if (notice) {
      this.takeNotice(live, notice);
      this.save(live);
      this.setPhase(live, "listening");
      this.touch(live);
      this.playNotice(live);
      return copy(live.view);
    }
    live.justCalled = true;
    this.save(live);
    this.setPhase(live, "listening");
    this.touch(live);
    this.warm(agentId);
    const language = textLanguage(this.lastAgentText(agentId));
    live.tongue = language;
    const greet = () => {
      if (live.parked || (live.view.floor?.floorVersion ?? 0) > 1 || live.view.status !== "active" || live.items.some((item) => item.kind === "reply")) return;
      this.deliver(live, { kind: "greeting", text: GREETING[language]!, language, fixed: true });
    };
    const prepare = this.deps.prepareCall;
    if (!prepare) greet();
    else {
      live.preparing = Promise.resolve()
        .then(() => prepare(agentId, live.view.id))
        .catch((error: Error) => console.error(`call ${live.view.id}: preparing the agent failed: ${error.message}`))
        .then(greet);
    }
    return copy(live.view);
  }

  ring(agentId: string, reason: string): CallView {
    const existing = this.liveFor(agentId);
    if (existing?.view.status === "ringing") return copy(existing.view);
    const onLine = existing?.view.status === "active" && existing.bound && !existing.parked && !existing.hidden;
    if (!onLine && this.meeting?.ready(agentId)) {
      if (existing) {
        this.postReason(existing, reason);
        return copy(existing.view);
      }
      const quiet = this.create(agentId, "out", "ringing", reason);
      this.postReason(quiet, reason);
      this.finish(quiet, "ended");
      this.prune();
      return copy(quiet.view);
    }
    if (existing && (existing.moving || existing.switching !== null || existing.aside !== null)) {
      this.postReason(existing, reason);
      return copy(existing.view);
    }
    if (existing?.view.status === "active") {
      if (existing.hidden) {
        this.deliver(existing, { kind: "reason", text: reason, language: existing.language, fixed: false });
        return copy(existing.view);
      }
      if (existing.bound) {
        this.say(existing, { kind: "reason", text: reason, language: existing.language, fixed: false }).catch((error: Error) => this.fail(existing, "speak the reason", error));
        return copy(existing.view);
      }
      this.end(existing.view.id);
    }
    const live = this.create(agentId, "out", "ringing", reason);
    this.setTimer(live, "ring", this.ringTimeoutMs, () => this.miss(live));
    this.save(live);
    this.warm(agentId);
    return copy(live.view);
  }

  announce(agentId: string, notice: Announcement): CallView | null {
    const lives = [...this.calls.values()];
    const active = lives.find((live) => live.view.status === "active" && live.bound && !live.parked);
    if (!active && lives.some((live) => live.view.status === "active" && live.parked)) return null;
    if (active?.notice || lives.some((live) => live.view.status === "ringing")) return null;
    if (active) {
      if (this.noticeFor(active.view.agentId)) {
        const lines = active.view.transcript.filter((line) => line.floorVersion === active.view.floor?.floorVersion);
        const answered = lines.findLastIndex((line) => line.who === "agent" && !WAIT_LINES.has(line.text));
        active.heard = lines.slice(answered + 1).filter((line) => line.who === "andrei").map((line) => line.text);
        active.talked = true;
        this.takeNotice(active, notice);
        this.save(active);
        this.playNotice(active);
      } else {
        active.noticeAside = true;
        this.deliver(active, { kind: "notice", text: notice.text, language: notice.language, fixed: true });
      }
      return copy(active.view);
    }
    const left = this.liveFor(agentId);
    if (left) this.end(left.view.id);
    const live = this.create(agentId, "out", "ringing", notice.text);
    this.takeNotice(live, notice);
    this.setTimer(live, "ring", this.ringTimeoutMs, () => this.miss(live));
    this.save(live);
    return copy(live.view);
  }

  withdraw(callId: string): void {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "ringing") return;
    this.finish(live, "ended");
    this.save(live);
    this.prune();
  }

  private noticeFor(agentId: string): Announcement | null {
    try {
      return this.deps.noticeFor?.(agentId) ?? null;
    } catch {
      return null;
    }
  }

  private takeNotice(live: Live, notice: Announcement): void {
    live.notice = notice;
    live.view.notice = true;
    live.plays = 0;
  }

  private playNotice(live: Live): void {
    const notice = live.notice;
    if (!notice || live.parked || live.view.status !== "active" || live.noticeBusy || live.hearing) return;
    if (live.plays > 0 && live.playbackEnd > Date.now()) {
      this.scheduleHangup(live);
      return;
    }
    if (live.plays >= NOTICE_PLAYS) {
      this.end(live.view.id, true);
      return;
    }
    live.plays += 1;
    live.noticeBusy = true;
    this.say(live, { kind: "notice", text: notice.text, language: notice.language, fixed: true, hangup: true }).catch((error: Error) => this.fail(live, "speak the notice", error));
  }

  private afterNotice(live: Live, outcome: Outcome): void {
    live.noticeBusy = false;
    if (live.notice && outcome === "failed" && live.view.status === "active") this.setTimer(live, "notice", NOTICE_RETRY_MS, () => this.playNotice(live));
  }

  async accept(callId: string): Promise<void> {
    const live = this.route(callId);
    if (!live) return;
    if (live.view.status === "active") {
      this.touch(live);
      return;
    }
    if (live.view.status !== "ringing") return;
    this.clearTimer(live, "ring");
    live.view.status = "active";
    this.save(live);
    this.setPhase(live, "listening");
    this.touch(live);
    if (live.notice) {
      this.playNotice(live);
      return;
    }
    const reason = live.view.reason?.trim();
    if (reason) await this.say(live, { kind: "reason", text: reason, language: null, fixed: false });
  }

  decline(callId: string): void {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "ringing") return;
    this.finish(live, "declined");
    this.save(live);
    if (!live.notice) this.tell(live, `${ownerHeader("declined the call")}\nCall reason: ${live.view.reason ?? "(none)"}`);
    this.prune();
  }

  end(callId: string, byAgent = false): void {
    const live = this.route(callId);
    if (!live) return;
    if (live.view.status === "ringing") {
      this.decline(live.view.id);
      return;
    }
    if (live.view.status !== "active" || live.hidden) return;
    this.close(live, byAgent ? "You ended the call after your goodbye. " : "", byAgent);
  }

  private close(live: Live, why: string, byAgent = false): void {
    const draft = this.leavingDraft(live)?.text ?? null;
    if (draft && live.parked) this.meeting?.leaveWords(live.view.id, draft);
    const unsent = live.parked ? null : draft;
    const lastWords = [live.moving?.next || live.moving?.away ? null : this.asideWords(live), unsent].filter(Boolean).join(" ");
    if (unsent) live.view.transcript.push({ who: "andrei", text: unsent, at: this.stamp(), ...this.tag(live) });
    if (live.guest) {
      live.guest({ type: byAgent ? "hangup" : "left" });
      this.dismiss(live.view.id);
      return;
    }
    const streamId = live.hearing ? live.stream : null;
    const stream = streamId ? live.streams.get(streamId) : undefined;
    if (streamId && stream) this.finishStream(live, streamId, stream, live.speechEpoch);
    this.meeting?.end(live.view.id, live.inbound);
    const unheard = !byAgent && (live.wait !== null || live.held.some((request) => request.kind === "reply" && request.turn && !request.rest));
    this.finish(live, "ended");
    this.deps.broadcast({ t: "call.stopAudio", callId: live.view.id });
    this.save(live);
    this.afterLastWords(live, (late) => {
      const words = [lastWords, ...late].filter(Boolean).join(" ");
      if (live.notice) {
        live.heard.push(...(draft ? [draft] : []), ...late);
        if (live.talked || live.heard.length > 0) this.tell(live, noticeCallText(live.heard, live.view.direction === "out" && !live.talked));
      } else this.tell(live, `${ownerHeader("call ended")}\n${words ? `${LAST_WORDS(words)}\n` : ""}${unheard ? "He hung up before any answer to his last words was said aloud. " : ""}${why}The call is over. ${CREW_MESSAGES.afterCall}`);
    });
    const next = live.moving?.next ?? null;
    live.moving = null;
    if (next) this.drop(next, "ended");
    this.prune();
  }

  private afterLastWords(live: Live, tell: (late: string[]) => void): void {
    if (live.recognising.size === 0) return tell([]);
    const late: string[] = [];
    const parting = {
      late,
      tell: () => {
        if (live.parting !== parting) return;
        live.parting = null;
        this.clearTimer(live, "last-words");
        tell(late);
      },
    };
    live.parting = parting;
    this.setTimer(live, "last-words", LAST_WORDS_MS, parting.tell);
    void live.inbound.then(parting.tell);
  }

  followSpeech(id: string, from: number, source?: symbol): void {
    const live = this.calls.get(id);
    const to = live?.view.floor?.floorVersion;
    if (!live || !to || to <= from) return;
    (live.spokenMoves ??= new Map()).set(from, { source, to });
    for (const phrase of live.recognising) if (phrase.source === source) phrase.withheld = false;
    live.withheldEpochs?.delete(source);
    const active = live.hearingStream && live.streamSources?.get(live.hearingStream);
    if (live.hearing && active && active.source === source) active.withheld = false;
  }

  withholdContinuation(id: string, source?: symbol): void {
    const live = this.calls.get(id);
    if (!live) return;
    for (const phrase of live.recognising) if (phrase.source === source) phrase.withheld = true;
    for (const recording of live.streamSources?.values() ?? []) {
      if (recording.source === source) recording.withheld = true;
    }
    if (live.hearing && !live.hearingStream && live.hearingSource === source) {
      (live.withheldEpochs ??= new Map()).set(source, live.speechEpoch);
    }
  }

  private recognise(live: Live, version: number | undefined, phrase: Recognition, transcribed: Promise<Heard>, heardAt: number, whole: boolean, sound: PhraseSound | null): Promise<void> {
    const { source, epoch } = phrase;
    if (live.withheldEpochs?.get(source) === epoch) {
      phrase.withheld = true;
      if (!whole) live.withheldEpochs.delete(source);
    }
    live.recognising.add(phrase);
    return live.inbound.then(() => {
      while (version !== undefined) {
        const move = live.spokenMoves?.get(version);
        if (!move) break;
        if (move.source !== source) {
          const sender = source && live.sourceOrder?.get(source);
          const mover = move.source && live.sourceOrder?.get(move.source);
          if (sender === undefined || mover === undefined || sender >= mover) {
            return this.receive(live, transcribed, heardAt, phrase, null, whole, sound);
          }
          break;
        }
        version = move.to;
      }
      return this.receive(live, transcribed, heardAt, phrase, version, whole, sound);
    }).finally(() => {
      live.recognising.delete(phrase);
    });
  }

  hearing(callId: string, stream?: string): void {
    const live = this.route(callId);
    if (!live || live.view.status !== "active") return;
    if (live.phase === "speaking") {
      this.bargeIn(live.view.id, "hearing", stream);
      return;
    }
    this.meeting?.signal(live.view.id, "hear");
    this.noteSpeech(live, "hearing");
    this.touch(live);
    this.listen(live, stream);
    if (live.phase === "thinking") this.setPhase(live, "listening");
    this.markNext(live);
  }

  private rememberDrawing(live: Live, stream: string, version?: number): void {
    if (!live.view.floor || live.drawings?.has(stream)) return;
    const marks = live.drawings ??= new Map();
    marks.set(stream, this.meeting?.markDrawing(live.view.id, version ?? live.view.floor.floorVersion));
    if (marks.size > 64) marks.delete(marks.keys().next().value!);
  }

  private listen(live: Live, stream?: string): void {
    live.hearingStream = stream;
    if (stream) this.rememberDrawing(live, stream);
    if (stream && live.view.floor && !live.streamSources?.has(stream)) (live.streamSources ??= new Map()).set(stream, { source: live.holder });
    live.hearingSource = (stream ? live.streamSources?.get(stream)?.source : undefined) ?? live.holder;
    if (stream) live.announced?.add(stream);
    live.speechEpoch += 1;
    live.hearing = true;
    this.clearTimer(live, "hangup");
    this.clearTimer(live, "draft");
    this.clearTimer(live, "gone");
    this.setTimer(live, "hearing", HEARING_MAX_MS, () => this.release(live));
  }

  quiet(agentId: string): boolean {
    const live = this.liveFor(agentId);
    if (!live || live.parked || live.view.status !== "active" || !live.bound || live.hidden || live.moving || live.switching !== null || live.aside !== null) return false;
    const now = Date.now();
    return !live.hearing && live.draft === null && live.phase === "listening" && this.pendingCount(live) === 0 && live.held.length === 0 && live.playbackEnd + QUIET_MS <= now && live.quietSince + QUIET_MS <= now;
  }

  agentInterim(callId: string, text: string, runId: string | null = null, key: string | null = null): void {
    const live = this.calls.get(callId);
    if (!live || live.parked || live.view.status !== "active" || live.moving?.handedOver) return;
    const { said, hangup } = cleanReply(text);
    if (runId && live.staleRuns?.has(runId)) return;
    if (isSilent(said)) {
      if (hangup && !said) this.hangUpAfterSpeech(live);
      return;
    }
    if (this.overtaken(live, runId, key, said)) return;
    const turn = (runId ? live.pending.find((entry) => entry.runId === runId) : undefined) ?? live.pending[0];
    this.answer(live, { kind: "reply", text: said, language: live.language, fixed: false, turn, runId, hangup, key, source: "early" });
  }

  agentSays(callId: string, text: string, key: string | null = null, runId: string | null = null): void {
    const live = this.calls.get(callId);
    if (!live || live.parked || live.view.status !== "active" || live.moving?.handedOver) return;
    if (runId && live.staleRuns?.has(runId)) return;
    const { said, hangup } = cleanReply(text);
    if (isSilent(said)) {
      if (hangup && !said) this.hangUpAfterSpeech(live);
      return;
    }
    if (this.overtaken(live, runId, key, said)) return;
    this.deliver(live, { kind: "reply", text: said, language: live.language, fixed: false, runId, hangup, key, source: "event" });
  }

  private isOvertaken(live: Live, runId: string | null | undefined, key: string | null | undefined): boolean {
    if (!runId || !key || !live.told.has(runId)) return false;
    try {
      return this.deps.overtaken?.(live.view.id, runId, key) === true;
    } catch (error) {
      this.fail(live, "tell whether an answer is overtaken", error as Error);
      return false;
    }
  }

  private overtaken(live: Live, runId: string | null | undefined, key: string | null | undefined, text: string): boolean {
    if (key && live.cutOff.has(key)) {
      this.noteSpeech(live, "cut-answer-goes-on", { chars: text.length });
      return true;
    }
    if (!runId || !key || !this.isOvertaken(live, runId, key)) {
      live.late = null;
      return false;
    }
    this.noteSpeech(live, "overtaken", { chars: text.length });
    if (!live.stopped) live.late = { runId, key, text: live.late?.key === key ? `${live.late.text} ${text}` : text };
    return true;
  }

  presentStep(callId: string, text: string): Promise<number | null> {
    const live = this.calls.get(callId);
    if (!live || live.parked || live.hearing || live.hidden || live.switching !== null || live.view.status !== "active") throw new UserError("Wait for the speaker to finish.", 409);
    const { said } = cleanReply(text);
    if (isSilent(said)) throw new UserError("Speak a short sentence.");
    live.wait = null;
    this.clearTimer(live, "filler");
    const generation = live.generation;
    return new Promise((resolve, reject) => {
      const request: Request = { kind: "reply", text: said, language: live.language, fixed: false, source: "event", onFirstAudio: resolve };
      this.say(live, request).then(() => {
        if (live.generation !== generation) reject(new UserError("Presentation interrupted.", 409));
        else resolve(null);
      }, reject);
    });
  }

  private deliver(live: Live, request: Request): void {
    request.handedAt ??= Date.now();
    if (request.kind === "reply") {
      live.wait = null;
      this.clearTimer(live, "filler");
      if (live.called) live.called.answered = true;
    }
    const hold = live.hearing || (live.draft && request.kind === "reply");
    if (hold || live.hidden || live.switching !== null) {
      if (hold) request.held = true;
      live.held.push(request);
      return;
    }
    this.say(live, request).catch((error: Error) => this.fail(live, "speak the reply", error));
  }

  private answer(live: Live, request: Request): void {
    request.handedAt ??= Date.now();
    const turn = request.turn;
    if (turn) {
      const latest = this.replacedBy(turn);
      if (latest?.answered === "spoke") {
        this.logTurn(live, turn, null, "replaced");
        if (live.phase === "thinking" && this.pendingCount(live) === 0) this.setPhase(live, "listening");
        return;
      }
      if (latest && latest.answered === null) {
        live.stale.push(request);
        return;
      }
      this.settleTurn(live, turn, "spoke");
    }
    this.deliver(live, request);
  }

  private textWaiting(live: Live, turn: Turn): boolean {
    return live.held.some((request) => request.turn === turn) || live.stale.some((request) => request.turn === turn);
  }

  private replacedBy(turn: Turn): Turn | null {
    let latest: Turn | null = null;
    for (let next = turn.over; next && next !== turn; next = next.over) latest = next;
    return latest;
  }

  private settleTurn(live: Live, turn: Turn, outcome: "spoke" | "silent"): void {
    if (turn.answered === "spoke") return;
    turn.answered = outcome;
    const waiting = live.stale.filter((request) => request.turn && this.replacedBy(request.turn) === turn);
    if (waiting.length === 0) return;
    live.stale = live.stale.filter((request) => !waiting.includes(request));
    const newest = outcome === "silent" ? Math.max(...waiting.map((request) => request.turn!.at)) : Infinity;
    for (const request of waiting) {
      if (request.turn!.at === newest) {
        this.settleTurn(live, request.turn!, "spoke");
        this.deliver(live, request);
      } else this.logTurn(live, request.turn!, null, "replaced");
    }
  }

  private joinTurn(live: Live, turn: Turn, into: string | null): void {
    if (into !== null && turn.told) live.told.add(into);
    const host = into === null ? undefined : live.pending.find((other) => other !== turn && other.runId === into);
    if (host) host.busy ||= turn.busy;
    if (into !== null && !host && !live.ended.has(into)) {
      live.staleRuns?.delete(into);
      turn.runId = into;
      this.undoReplace(live, turn, (earlier) => earlier.runId !== null);
      return;
    }
    const index = live.pending.indexOf(turn);
    if (index >= 0) live.pending.splice(index, 1);
    this.undoReplace(live, turn);
    this.schedulePending(live);
    if (this.pendingCount(live) === 0 && live.phase === "thinking") this.setPhase(live, "listening");
  }

  agentTook(callId: string, runId: string, resentFrom: string | null, busy: boolean, version?: number): void {
    const live = this.calls.get(callId);
    if (version !== undefined && version !== live?.view.floor?.floorVersion) return;
    const turn = live?.pending.find((entry) => (resentFrom === null ? entry.queued && entry.runId === null : entry.runId === resentFrom));
    if (!live || !turn) return;
    turn.queued = false;
    turn.busy ||= busy;
    this.joinTurn(live, turn, runId);
    this.armWait(live);
  }

  private undoReplace(live: Live, by: Turn, which: (earlier: Turn) => boolean = () => true): void {
    const turns = [...live.pending, ...live.stale.flatMap((request) => request.turn ?? [])].filter((earlier) => earlier.over === by && which(earlier));
    for (const earlier of turns) earlier.over = null;
    const waiting = live.stale.filter((request) => request.turn && turns.includes(request.turn) && this.replacedBy(request.turn) === null);
    if (waiting.length === 0) return;
    live.stale = live.stale.filter((request) => !waiting.includes(request));
    for (const request of waiting) {
      if (this.overtaken(live, request.runId, request.key, request.text)) continue;
      this.settleTurn(live, request.turn!, "spoke");
      this.deliver(live, request);
    }
  }

  private noteSpeech(live: Live, kind: string, extra: object = {}): void {
    try {
      this.deps.log?.("call-speech", live.view.agentId, { callId: live.view.id, kind, phase: live.phase, held: live.held.length, draft: live.draft !== null, pending: live.pending.length, ...extra });
    } catch {}
  }

  private release(live: Live): void {
    this.meeting?.signal(live.view.id, "quiet");
    this.clearTimer(live, "hearing");
    this.clearTimer(live, "gone");
    live.hearing = false;
    live.quietSince = Date.now();
    if (live.draft) {
      if (live.phase === "listening" && this.pendingCount(live) > 0) this.setPhase(live, "thinking");
      this.flushDraft(live);
      return;
    }
    const held = live.hidden || live.switching !== null ? [] : live.held.splice(0);
    if (held.length === 0 && live.phase === "listening" && this.pendingCount(live) > 0) this.setPhase(live, "thinking");
    else this.armWait(live);
    for (const request of held) this.say(live, request).catch((error: Error) => this.fail(live, "speak the reply", error));
    this.playNotice(live);
  }

  private async speechGone(live: Live): Promise<void> {
    if (!live.hearing) return;
    const streamId = live.stream;
    const epoch = live.speechEpoch;
    const online = this.deps.online;
    live.goneStream = streamId;
    if (online && streamId !== null && live.streams.has(streamId)) {
      const answered = await online(live.view.id);
      if (answered) await new Promise((resolve) => setTimeout(resolve, LATE_FRAMES_MS));
      if (live.view.status !== "active" || !live.hearing || live.speechEpoch !== epoch || live.goneStream !== streamId || live.timers.has("gone")) return;
      if (!answered && live.bound) {
        this.setTimer(live, "gone", SPEECH_GONE_MS, () => this.speechGone(live));
        return;
      }
      const stream = live.streams.get(streamId);
      if (answered && stream) {
        this.finishStream(live, streamId, stream, epoch);
        return;
      }
    }
    this.noteSpeech(live, "gone");
    this.release(live);
  }

  private finishStream(live: Live, streamId: string, stream: Stream, epoch: number): void {
    if (!this.knownSpeaker(live, stream.version)) {
      this.dropStream(live, streamId);
      if (live.speechEpoch === epoch) this.release(live);
      return;
    }
    this.noteSpeech(live, "cut-short");
    clearTimeout(stream.timer);
    live.streams.delete(streamId);
    const heardAt = Date.now();
    const drawing = live.drawings?.get(streamId);
    const transcribed = stream.stt.commit(LIVE_COMMIT_MS).then(
      (heard): Heard => ({ heard, error: null, via: "live", drawing }),
      (error: Error): Heard => {
        console.error(`call ${live.view.id}: the end of a cut-short phrase was not transcribed: ${error.message}`);
        return { heard: null, error, via: "live" };
      },
    );
    live.short.set(streamId, transcribed.then(({ heard }) => heard !== null && meaningful(heard.text)));
    const step = this.recognise(live, stream.version, { stream: streamId, epoch, source: stream.source, withheld: live.streamSources?.get(streamId)?.withheld }, transcribed, heardAt, true, null);
    live.inbound = step.catch((error: Error) => this.fail(live, "handle a cut-short phrase", error));
  }

  muted(callId: string): void {
    const live = this.route(callId, true);
    if (!live || live.view.status !== "active") return;
    const epoch = live.speechEpoch;
    const step = live.inbound.then(() => {
      if (live.view.status !== "active" || live.speechEpoch !== epoch) return;
      if (live.hearing) this.release(live);
      else this.flushDraft(live);
    });
    live.inbound = step.catch((error: Error) => this.fail(live, "end his phrase", error));
  }

  streamAudio(callId: string, streamId: string, pcm: Buffer, version?: number, source?: symbol): void {
    const live = this.route(callId, true);
    if (!live || live.view.status !== "active" || !streamId || live.received?.has(streamId)) return;
    if (version !== undefined && version !== live.view.floor?.pendingVersion && !this.knownSpeaker(live, version)) return;
    this.rememberDrawing(live, streamId, version);
    if (live.announced?.has(streamId) === false) {
      live.short.delete(streamId);
      if (!live.hearing) this.hearing(callId);
      live.stream = streamId;
      this.setTimer(live, "gone", SPEECH_GONE_MS, () => this.speechGone(live));
      return;
    }
    if (!live.hearing && live.goneStream === streamId) this.hearing(callId, streamId);
    const before = live.stream !== null && live.stream !== streamId ? live.streams.get(live.stream) : undefined;
    if (before) this.finishStream(live, live.stream!, before, live.speechEpoch - 1);
    live.stream = streamId;
    if (live.hearing) this.setTimer(live, "gone", SPEECH_GONE_MS, () => this.speechGone(live));
    if (live.view.floor && live.hearing) live.hearingStream ??= streamId;
    if (live.view.floor && !live.streamSources?.has(streamId)) (live.streamSources ??= new Map()).set(streamId, { source: source ?? live.holder });
    let stream = live.streams.get(streamId);
    if (!stream) {
      if (live.streams.size >= MAX_STREAMS) return;
      let opened: LiveTranscription | null = null;
      try {
        opened = this.deps.voice.liveTranscription?.() ?? null;
      } catch (error) {
        console.error(`call ${callId}: live transcription did not open: ${(error as Error).message}`);
      }
      if (!opened) return;
      const timer = setTimeout(() => this.dropStream(live, streamId), STREAM_MAX_MS);
      timer.unref?.();
      stream = { stt: opened, timer, version, source: live.streamSources?.get(streamId)?.source ?? source ?? live.holder };
      live.streams.set(streamId, stream);
    }
    stream.stt.push(pcm);
  }

  private dropStream(live: Live, streamId: string): void {
    const stream = live.streams.get(streamId);
    if (!stream) return;
    clearTimeout(stream.timer);
    stream.stt.close();
    live.streams.delete(streamId);
  }

  private rejoined(live: Live): void {
    live.stream = null;
    if (!live.view.floor) return;
    live.announced = new Set();
    for (const streamId of [...live.streams.keys()]) this.forgetStream(live, streamId);
    live.short.clear();
    live.drawings?.clear();
    if (live.hearing) this.setTimer(live, "gone", SPEECH_GONE_MS, () => this.speechGone(live));
  }

  private forgetStream(live: Live, streamId: string): void {
    if (!live.streams.has(streamId)) return;
    this.dropStream(live, streamId);
    live.short.delete(streamId);
  }

  private async hear(live: Live, audio: Buffer, mime: string, streamId: string | null): Promise<Heard> {
    const batch = async (): Promise<Heard> => {
      try {
        return { heard: await this.deps.voice.transcribe(audio, mime), error: null, via: "batch" };
      } catch (error) {
        return { heard: null, error: error as Error, via: "batch" };
      }
    };
    const stream = streamId ? live.streams.get(streamId) : undefined;
    const short = streamId ? live.short.get(streamId) : undefined;
    if (stream && streamId) {
      clearTimeout(stream.timer);
      live.streams.delete(streamId);
    }
    const sent = short !== undefined && (await short);
    if (short && !sent) stream?.stt.close();
    if (!stream || (short && !sent)) return sent ? NOTHING_MORE : batch();
    try {
      const heard = await stream.stt.commit(LIVE_COMMIT_MS);
      if (meaningful(heard.text)) return { heard, error: null, via: "live" };
      if (sent) return NOTHING_MORE;
    } catch (error) {
      console.error(`call ${live.view.id}: live transcription failed, using the full request: ${(error as Error).message}`);
    }
    return batch();
  }

  utterance(callId: string, audio: Buffer, mime: string, streamId: string | null = null, sound: PhraseSound | null = null, said: { version?: number; elsewhere?: boolean; source?: symbol } = {}): Promise<void> {
    const live = this.route(callId, true);
    if (!live || live.view.status !== "active") return Promise.resolve();
    this.touch(live);
    if (live.view.floor && streamId) {
      const received = live.received ??= new Set();
      if (received.has(streamId)) return Promise.resolve();
      received.add(streamId);
      if (said.elsewhere) this.forgetStream(live, streamId);
    }
    const recording = streamId ? live.streamSources?.get(streamId) : undefined;
    const recorded = recording?.source;
    if (streamId) live.streamSources?.delete(streamId);
    const source = recorded ?? said.source ?? (said.elsewhere ? Symbol() : live.holder);
    const other = live.hearing && live.hearingStream !== streamId && (said.elsewhere || live.hearingSource !== source);
    if (!other) {
      this.clearTimer(live, "gone");
      live.stream = null;
      live.goneStream = null;
    }
    if (live.phase === "listening" && this.pendingCount(live) > 0) this.setPhase(live, "thinking");
    const drawing = said.elsewhere || (recorded && recorded !== live.holder) ? undefined : streamId && (recorded || live.short.has(streamId) || live.drawings?.has(streamId))
      ? live.drawings?.get(streamId) : this.meeting?.markDrawing(live.view.id, said.version ?? live.view.floor?.floorVersion);
    if (streamId) live.drawings?.delete(streamId);
    const heard = this.hear(live, audio, mime, streamId);
    const transcribed = drawing ? heard.then(result => ({ ...result, drawing })) : heard;
    const heardAt = Date.now();
    const epoch = other ? -1 : live.speechEpoch;
    const version = said.version ?? live.view.floor?.floorVersion;
    const step = this.recognise(live, version, { stream: streamId, epoch, source, withheld: recording?.withheld }, transcribed, heardAt, false, sound);
    live.inbound = step.catch((error: Error) => this.fail(live, "handle an utterance", error));
    return step;
  }

  typed(callId: string, text: string): Promise<void> {
    const live = this.route(callId, true);
    const clean = (text ?? "").trim();
    if (!live || live.view.status !== "active" || !clean) return Promise.resolve();
    this.touch(live);
    const heardAt = Date.now();
    const version = live.view.floor?.floorVersion;
    const drawing = this.meeting?.markDrawing(live.view.id, version);
    const step = live.inbound.then(() => this.receiveTyped(live, clean, heardAt, version, drawing));
    live.inbound = step.catch((error: Error) => this.fail(live, "send his typed words", error));
    return step;
  }

  private async receiveTyped(live: Live, text: string, heardAt: number, version?: number, drawing?: DrawingMark): Promise<void> {
    const directed = await this.meeting?.addressOf(live.view.id, text) === "switch";
    if (live.view.floor?.floorVersion !== version) {
      if (!this.leftBehind(live.view.id, { version, text, typed: "all" })) this.floorError(live.view.id, "The speaker changed. Please address your message again.");
      return;
    }
    if (live.view.status !== "active") return this.lateWords(live, { text, heardAt, heardTextAt: Date.now(), via: "typed", started: heardAt, typed: "all" });
    if (!directed && live.view.floor && live.draft && addressPrefix(live.draft.text)) {
      return this.deliverWords(live, { text, heardAt, heardTextAt: Date.now(), via: "typed", started: heardAt, typed: "all", version, drawing });
    }
    this.clearTimer(live, "hearing");
    this.clearTimer(live, "hangup");
    live.hearing = false;
    live.quietSince = Date.now();
    const pending = this.takeDraft(live);
    if (directed && pending) await this.deliverWords(live, pending);
    const draft = directed ? null : pending;
    const piece: Piece = draft
      ? { text: joinPieces(draft.text, text), heardAt: draft.heardAt, heardTextAt: Date.now(), via: draft.via, started: draft.started, typed: "end", drawing: draft.drawing }
      : { text, heardAt, heardTextAt: Date.now(), via: "typed", started: Date.now(), typed: "all", drawing };
    await this.deliverWords(live, { ...piece, version });
  }

  bargeIn(callId: string, via: "bargein" | "hearing" = "bargein", stream?: string): void {
    const live = this.route(callId);
    if (!live || live.view.status !== "active") return;
    this.meeting?.signal(live.view.id, "cut");
    this.noteSpeech(live, via === "hearing" ? "hearing-while-speaking" : "bargein");
    this.touch(live);
    this.listen(live, stream);
    this.cutSpeech(live, via);
    this.setPhase(live, "listening");
    this.markNext(live);
    live.moving?.cut?.();
  }

  private cutSpeech(live: Live, via: "bargein" | "hearing" | "switch" = "switch"): void {
    const now = Date.now();
    const unheard = this.unheardItems(live, now);
    const heardOut = via === "hearing" ? unheard.filter((item) => item.ends <= now) : [];
    live.generation += 1;
    live.abort?.abort();
    live.playbackEnd = now;
    for (const item of live.items) item.ends = Math.min(item.ends, now);
    for (const item of live.relayed) item.ends = Math.min(item.ends, now);
    let changed = false;
    const rests: Request[] = [];
    const switching = via === "switch";
    const back = switching ? [] : live.saying.filter((request) => isAnswer(request) && !request.returned && !live.items.some((item) => item.request === request && item.spoken.length > 0));
    for (const item of unheard) {
      if (!isAnswer(item) || item.cut) continue;
      const played = switching ? item.starts.length : item.starts.filter((start) => start <= now).length;
      item.spoken.length = played;
      item.starts.length = played;
      if (played === 0) {
        back.push(item.request);
        const turn = item.request.turn;
        if (turn) turn.spoke = live.items.some((other) => other.request.turn === turn && other.spoken.length > 0);
        if (this.unsay(live, item)) changed = true;
        continue;
      }
      item.cut = true;
      live.cutItem = item;
      live.interrupted = true;
      const rest = switching || heardOut.includes(item) ? null : this.restFrom(item, played - 1);
      if (rest) rests.push(rest);
      if (this.markCut(live, item)) changed = true;
    }
    for (const request of back) {
      request.returned = true;
      if (!request.rest) continue;
      live.cutItem = request.rest.of;
      live.interrupted = true;
    }
    live.held.unshift(...[...rests, ...back].map((request) => ({ ...request, returned: false, held: true })).sort((a, b) => a.handedAt! - b.handedAt!));
    if (changed) this.save(live);
    if (live.guest) live.guest({ type: "stop" });
    else if (!live.hidden) this.deps.broadcast({ t: "call.stopAudio", callId: live.view.id });
  }

  private restFrom(item: Item, index: number): Request | null {
    const before = item.request.rest;
    const tries = before && index === 0 ? before.tries + 1 : 1;
    if (tries > REST_TRIES) return null;
    const parts = item.parts.slice(index);
    return { ...item.request, text: parts.map((part) => part.text).join(" "), rest: { of: item, parts, tries } };
  }

  private markCut(live: Live, item: Item): boolean {
    const line = item.line === null ? undefined : live.view.transcript[item.line];
    if (!line || line.text.endsWith(CUT_MARK)) return false;
    line.text = `${line.text}${CUT_MARK}`;
    return true;
  }

  private unsay(live: Live, item: Item): boolean {
    if (item.request.rest) return this.markCut(live, item);
    if (item.line === null || item.line !== live.view.transcript.length - 1) return false;
    const line = live.view.transcript[item.line]!;
    const whole = withoutMark(line.text);
    if (whole !== item.text && whole.endsWith(` ${item.text}`)) {
      line.text = `${whole.slice(0, -item.text.length - 1)}${line.text.slice(whole.length)}`;
      return true;
    }
    live.view.transcript.pop();
    if (item.key !== null) live.said.delete(item.key);
    return true;
  }

  async agentReply(callId: string, text: string, run: RunTimes | null = null, key: string | null = null): Promise<void> {
    const live = this.calls.get(callId);
    if (!live || live.parked || live.view.status !== "active" || live.moving?.handedOver) return;
    if (run?.runId && live.staleRuns?.has(run.runId)) return;
    if (run) live.ended.add(run.runId);
    const reply = cleanReply(text);
    const { hangup } = reply;
    const final = key && live.cutOff.has(key) ? "(silent)" : reply.said;
    const late = run && key && live.late?.runId === run.runId ? live.late : null;
    if (this.isOvertaken(live, run?.runId, key)) {
      for (const open of live.pending) if (open.runId === run?.runId) open.runId = null;
      this.noteSpeech(live, "overtaken", { chars: final.length });
      return;
    }
    live.late = null;
    const said = late && (isSilent(final) || late.key === key) ? [late.text, ...(isSilent(final) ? [] : [final])].join(" ") : final;
    const turn = this.takeTurn(live, run?.runId ?? null);
    if (turn) {
      turn.run = run;
      turn.replyAt = Date.now();
    }
    this.schedulePending(live);
    if (isSilent(said)) {
      if (turn) {
        if (!this.textWaiting(live, turn)) this.logTurn(live, turn, null, "silent");
        this.settleTurn(live, turn, "silent");
      }
      if (this.pendingCount(live) === 0 && !this.passOn(live)) {
        live.wait = null;
        if (live.phase === "thinking") this.setPhase(live, "listening");
      }
      if (hangup && !said) this.hangUpAfterSpeech(live);
      return;
    }
    this.answer(live, { kind: "reply", text: said, language: live.language, fixed: false, turn, runId: run?.runId, hangup, key, source: "reply" });
  }

  async agentMerged(callId: string, run: RunTimes, into: string): Promise<void> {
    const live = this.calls.get(callId);
    const turn = live?.pending.find((entry) => entry.runId === run.runId);
    if (!live || !turn || live.ended.has(into)) return this.agentReply(callId, "(silent)", run);
    live.ended.add(run.runId);
    if (live.told.has(run.runId)) live.told.add(into);
    this.joinTurn(live, turn, into);
  }

  private passOn(live: Live): boolean {
    const called = live.called;
    if (!called || called.answered || live.view.status !== "active") return false;
    live.called = null;
    const now = Date.now();
    const version = live.view.floor?.floorVersion;
    const step = live.inbound.then(() => {
      if (live.view.floor?.floorVersion === version) return this.sendWords(live, { text: called.texts.join(" "), heardAt: now, heardTextAt: now, via: "batch", started: now });
    });
    live.inbound = step.catch((error: Error) => this.fail(live, "send his words", error));
    return true;
  }

  private takeTurn(live: Live, runId: string | null): Turn | undefined {
    this.pendingCount(live);
    let index = runId ? live.pending.findIndex((turn) => turn.runId === runId) : -1;
    if (index < 0) index = live.pending.findIndex((turn) => turn.runId === null);
    if (index < 0) index = live.pending.length > 0 ? 0 : -1;
    if (index < 0) return undefined;
    const [turn] = live.pending.splice(index, 1);
    if (turn!.runId) live.pending = live.pending.filter((other) => other.runId !== turn!.runId);
    return turn;
  }

  activeCall(agentId: string): CallView | null {
    const live = this.liveFor(agentId);
    return live ? copy(live.view) : null;
  }

  get(callId: string): CallView | null {
    const live = this.calls.get(callId);
    return live ? copy(live.view) : null;
  }

  floorVersion(callId: string): number | undefined {
    const live = this.calls.get(callId);
    return live?.view.status === "active" ? live.view.floor?.floorVersion : undefined;
  }

  follow(callId: string): CallView | null {
    const live = this.route(callId);
    return live ? copy(live.view) : null;
  }

  assertMovable(callId: string): void {
    this.movable(callId);
  }

  endSignal(callId: string): AbortSignal | null {
    const live = this.calls.get(callId);
    return live?.view.status === "active" ? live.ending.signal : null;
  }

  handoffRoom(callId: string): RoomSeat[] {
    const room = this.calls.get(callId)?.view.room;
    return room ? sentRoom(room, this.deps.environment ?? null) : [];
  }

  waitingSince(agentId: string): number | null {
    const live = this.liveFor(agentId);
    if (!live || live.view.status !== "active" || this.pendingCount(live) === 0) return null;
    return live.pending.at(-1)!.at;
  }

  speechLanguage(callId: string): string | null {
    return this.calls.get(callId)?.language ?? null;
  }

  noteSource(callId: string, source: symbol): void {
    const live = this.calls.get(callId);
    if (!live) return;
    live.holder = source;
    const order = live.sourceOrder ??= new Map();
    if (!order.has(source)) order.set(source, order.size);
  }

  clientBound(callId: string, moved = false): void {
    const live = this.route(callId);
    if (!live) return;
    if (moved) this.rejoined(live);
    live.bound = true;
    this.clearTimer(live, "orphan");
    this.clearTimer(live, "follow");
    if (live.view.status === "active") this.touch(live);
  }

  clientGone(callId: string): void {
    const live = this.route(callId);
    if (!live) return;
    live.bound = false;
    this.rejoined(live);
    if (live.view.status !== "active" || live.hidden) return;
    this.setTimer(live, "orphan", this.orphanTimeoutMs, () => {
      if (!live.bound) this.end(live.view.id);
    });
  }

  async open(agentId: string, arrival: Arrival): Promise<CallView> {
    const name = this.nameOf(agentId);
    if (this.liveFor(agentId)) throw new UserError(IN_A_CALL(name), 409);
    const live = this.create(agentId, "in", "active", null);
    live.hidden = true;
    live.view.from = { ...arrival.from, note: arrival.note };
    live.view.firstAt = arrival.firstAt || live.view.startedAt;
    live.view.room = seatRoom(arrival.room ?? [], this.seat(agentId), arrival.from, this.clockMs(), this.deps.environment ?? null);
    live.language = arrival.language;
    live.phase = "thinking";
    const at = Date.now();
    const turn: Turn = { at, heardAt: at, stt: "transfer", sttMs: 0, sendMs: null, run: null, replyAt: null, logged: false, spoke: false, runId: null, over: null, answered: null, busy: false, queued: false, told: false };
    live.pending.push(turn);
    this.schedulePending(live);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), this.openWaitMs);
    });
    let taken: boolean;
    try {
      taken = await Promise.race([this.sendTurn(live, turn, this.arrivalText(live.view.from, arrival)), late]);
    } catch (error) {
      if (this.calls.get(live.view.id) === live) this.remove(live);
      throw new UserError(`Could not reach ${name}: ${errorText(error).replace(/\.+$/, "")}.`, 502);
    } finally {
      clearTimeout(timer);
    }
    if (this.calls.get(live.view.id) !== live || live.view.status !== "active") throw new UserError(IN_A_CALL(name), 409);
    if (!taken) {
      this.drop(live, "not taken");
      throw new UserError(NOT_TAKEN(name), 502);
    }
    if (live.view.from.environment) this.setTimer(live, "claim", Math.max(0, at + this.claimTimeoutMs + this.handoverMaxMs - Date.now()), () => this.drop(live, "unclaimed"));
    return copy(live.view);
  }

  abandon(callId: string, why: string): boolean {
    const live = this.calls.get(callId);
    if (!live?.hidden || live.view.status !== "active") return false;
    this.drop(live, why);
    return true;
  }

  private async sendTurn(live: Live, turn: Turn, text: string): Promise<boolean> {
    const { id, agentId } = live.view;
    const sent = await this.deps.sendToAgent(agentId, text, "andrei-call", id);
    if (sent?.runId) turn.runId = sent.runId;
    turn.busy = sent?.busy === true;
    turn.queued = sent?.queued === true;
    if (sent?.merged) this.joinTurn(live, turn, sent.into ?? null);
    while (sent?.queued && !this.turnSent(agentId, id)) {
      await pause(TURN_POLL_MS);
      if (this.calls.get(id) !== live || live.view.status !== "active") return false;
    }
    turn.sendMs = Date.now() - turn.at;
    return true;
  }

  private turnSent(agentId: string, callId: string): boolean {
    try {
      return this.deps.turnSent?.(agentId, callId) ?? true;
    } catch (error) {
      console.error(`call ${callId}: could not check the transfer turn: ${errorText(error)}`);
      return false;
    }
  }

  claim(callId: string): CallView | null {
    const live = this.calls.get(callId);
    if (!live || !live.hidden || live.view.status !== "active" || !live.view.from?.environment) return null;
    this.reveal(live);
    return copy(live.view);
  }

  async transfer(callId: string, to: { agentId: string; note?: string | null; intro?: string[] }): Promise<CallView> {
    if (this.meeting?.has(callId)) {
      await this.meeting.switch(callId, { agentId: to.agentId });
      return this.get(callId)!;
    }
    const live = this.movable(callId);
    if (to.agentId === live.view.agentId) throw new UserError(HOLDS_CALL, 400);
    const moving: Moving = { next: null, away: false, handedOver: false, note: live.switching !== null ? SWITCHED_NOTE : to.note?.trim() || null, cut: null };
    live.moving = moving;
    const heard = live.switching ?? live.view.transcript.length;
    live.aside ??= heard;
    let next: CallView;
    try {
      next = await this.open(to.agentId, { from: { agentId: live.view.agentId, name: this.nameOf(live.view.agentId), callId: live.view.id }, note: moving.note, lastWords: null, language: live.language, intro: to.intro, room: live.view.room, firstAt: live.view.firstAt });
    } catch (error) {
      if (live.moving === moving) {
        live.moving = null;
        this.unhold(live);
      }
      throw error;
    }
    const opened = this.calls.get(next.id) ?? null;
    if (live.moving !== moving || live.view.status !== "active" || !opened?.hidden) {
      if (opened) this.drop(opened, "ended");
      if (live.moving === moving) {
        live.moving = null;
        this.unhold(live);
      }
      throw new UserError(NOT_IN_CALL, 409);
    }
    moving.next = opened;
    if (live.hearing) this.markNext(live);
    this.meanwhile(live, opened, heard);
    live.aside = null;
    this.handover(live, moving, { agentId: next.agentId, name: this.nameOf(next.agentId), callId: next.id });
    return next;
  }

  async transferAway(callId: string, to: CallPeer): Promise<string | null> {
    const live = this.movable(callId);
    if (!to.environment && to.agentId === live.view.agentId) throw new UserError(HOLDS_CALL, 400);
    const moving: Moving = { next: null, away: true, handedOver: false, note: null, cut: null };
    live.moving = moving;
    const said = this.asideWords(live);
    this.handover(live, moving, { ...to });
    return said;
  }

  assertFree(agentId: string, holder: string | null = null): void {
    if (agentId === holder) throw new UserError(HOLDS_CALL, 400);
    if (this.liveFor(agentId)) throw new UserError(IN_A_CALL(this.nameOf(agentId)), 409);
  }

  holdWords(callId: string): void {
    const live = this.calls.get(callId);
    if (live?.view.status === "active") live.aside ??= live.view.transcript.length;
  }

  returnWords(callId: string): void {
    const live = this.calls.get(callId);
    if (live && !live.moving) this.unhold(live);
  }

  async switchTo(callId: string, to: SwitchTarget): Promise<void> {
    if (this.meeting?.has(callId)) return this.meeting.switch(callId, to);
    const live = this.movable(this.route(callId)?.view.id ?? callId);
    if (live.switching !== null || live.aside !== null) throw new UserError(ALREADY_MOVING, 409);
    if (!("environment" in to) && !("threadId" in to) && to.agentId === live.view.agentId) throw new UserError(HOLDS_CALL, 400);
    const run = this.deps.switchCall;
    if (!run) throw new UserError(NO_SWITCH, 503);
    this.event("call-switch", live.view.agentId, { callId: live.view.id, to });
    try {
      await run(live.view.id, to, SWITCHED_NOTE, () => this.cutOff(live));
    } catch (error) {
      if (!live.moving) this.unhold(live);
      this.event("call-switch-refused", live.view.agentId, { callId: live.view.id, to, error: errorText(error) });
      throw error;
    }
  }

  private cutOff(live: Live): void {
    if (live.view.status !== "active") throw new UserError(NOT_IN_CALL, 409);
    if (live.moving || live.switching !== null) throw new UserError(ALREADY_MOVING, 409);
    live.switching = live.view.transcript.length;
    live.aside ??= live.switching;
    this.clearTimer(live, "hangup");
    this.cutSpeech(live);
    this.touch(live);
  }

  private asideWords(live: Live): string | null {
    if (live.aside === null) return null;
    const said = live.view.transcript.slice(live.aside).filter((line) => line.who === "andrei").map((line) => line.text);
    return said.length > 0 ? said.join(" ") : null;
  }

  private unhold(live: Live): void {
    if (live.switching === null && live.aside === null) return;
    const said = this.asideWords(live);
    live.switching = null;
    live.aside = null;
    if (live.view.status !== "active") return;
    if (!live.hearing && !live.hidden) for (const request of live.held.splice(0)) this.say(live, request).catch((error: Error) => this.fail(live, "speak the reply", error));
    if (!said) return;
    const now = Date.now();
    void this.passWords(live, { text: said, heardAt: now, heardTextAt: now, via: "batch", started: now, logged: true });
  }

  private meanwhile(live: Live, next: Live, from: number): void {
    const said = live.view.transcript.slice(from).filter((line) => line.who === "andrei").map((line) => line.text);
    if (said.length === 0) return;
    const now = Date.now();
    void this.passWords(next, { text: said.join(" "), heardAt: now, heardTextAt: now, via: "batch", started: now });
  }

  private movable(callId: string): Live {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active") throw new UserError(NOT_IN_CALL, 409);
    if (live.hidden) throw new UserError(CONNECTING, 409);
    if (live.moving) throw new UserError(ALREADY_MOVING, 409);
    return live;
  }

  private handover(live: Live, moving: Moving, to: CallPeer): void {
    this.clearTimer(live, "hangup");
    const started = Date.now();
    const switched = live.switching !== null;
    if (!switched) {
      try {
        this.deps.flushEarly?.(live.view.agentId);
      } catch (error) {
        this.fail(live, "hand over the early text", error as Error);
      }
    }
    moving.handedOver = true;
    const cut = new Promise<void>((resolve) => (moving.cut = resolve));
    if (switched) moving.cut?.();
    const deadline = new Promise<void>((resolve) => this.setTimer(live, "handover", this.handoverMaxMs, resolve));
    Promise.race([this.drained(live), deadline, cut])
      .then(() => {
        this.clearTimer(live, "handover");
        this.clearTimer(live, "drain");
        if (live.moving !== moving || live.view.status !== "active") return;
        if (moving.next) this.switchOver(live, moving.next, to, moving.note, Date.now() - started);
        else this.leave(live, to, Date.now() - started);
      })
      .catch((error: Error) => this.fail(live, "hand the call over", error));
  }

  private async drained(live: Live): Promise<void> {
    for (;;) {
      const speech = live.speech;
      await speech;
      if (live.view.status !== "active") return;
      if (speech !== live.speech) continue;
      const left = live.playbackEnd - Date.now();
      if (left <= 0) return;
      await new Promise<void>((resolve) => this.setTimer(live, "drain", left, resolve));
    }
  }

  private switchOver(live: Live, next: Live, to: CallPeer, note: string | null, waitMs: number): void {
    live.moving = null;
    if (!next.hidden || next.view.status !== "active") {
      this.unhold(live);
      return;
    }
    try {
      this.deps.moveClient?.(live.view.id, next.view.id);
    } catch (error) {
      this.fail(live, "move the client", error as Error);
    }
    next.bound = live.bound;
    try {
      this.reveal(next);
    } catch (error) {
      this.unswitch(live, next, to, error as Error);
      return;
    }
    const draft = live.draft;
    live.draft = null;
    const look = next.view.room?.[0]?.look ?? null;
    live.view.to = { ...to, ...(look ? { look } : {}) };
    const switched = live.switching !== null;
    this.finish(live, "ended");
    this.store(live);
    if (draft) void this.passWords(next, draft);
    if (switched) this.tell(live, HE_SWITCHED(to.name));
    this.setTimer(next, "follow", this.followTimeoutMs, () => this.unfollowed(next));
    this.event("call-transfer", live.view.agentId, { fromCall: live.view.id, toCall: next.view.id, to, noteChars: note?.length ?? 0, waitMs, ...(switched ? { switched: true } : {}) });
    this.prune();
  }

  private leave(live: Live, to: CallPeer, waitMs: number): void {
    live.moving = null;
    const draft = live.draft;
    live.draft = null;
    if (draft) live.view.transcript.push({ who: "andrei", text: draft.text, at: this.stamp() });
    live.view.to = to;
    const switched = live.switching !== null;
    const said = this.asideWords(live);
    this.finish(live, "ended");
    this.store(live);
    if (switched) this.tell(live, HE_SWITCHED(to.environment ? `${to.name} on ${to.environment.name}` : to.name, said && to.environment ? TRANSFER_TEXT.movedWords(to.environment.name, said) : null));
    const { ticket: _ticket, ...peer } = to;
    this.event("call-transfer", live.view.agentId, { fromCall: live.view.id, to: peer, toEnvironment: to.environment?.name ?? null, waitMs, ...(switched ? { switched: true } : {}) });
    this.prune();
  }

  private unswitch(live: Live, next: Live, to: CallPeer, error: Error): void {
    this.fail(live, "switch the call over", error);
    try {
      this.deps.moveClient?.(next.view.id, live.view.id);
    } catch (moved) {
      this.fail(live, "move the client back", moved as Error);
    }
    const shown = !next.hidden;
    next.hidden = true;
    this.drop(next, "failed");
    if (shown) {
      next.hidden = false;
      this.store(next);
    }
    this.touch(live);
    this.unhold(live);
    this.event("call-transfer-failed", live.view.agentId, { fromCall: live.view.id, toCall: next.view.id, to, why: error.message });
  }

  private store(live: Live): void {
    try {
      this.save(live);
    } catch (error) {
      this.fail(live, "save the call", error as Error);
    }
  }

  private reveal(live: Live): void {
    const from = live.view.from;
    if (from && live.view.room) live.view.room = leftNow(live.view.room, from, this.clockMs(), this.deps.environment ?? null);
    this.deps.saveCall(copy(live.view));
    live.hidden = false;
    this.clearTimer(live, "claim");
    this.setPhase(live, live.phase);
    if (!live.hearing) for (const request of live.held.splice(0)) this.say(live, request).catch((error: Error) => this.fail(live, "speak the reply", error));
    this.touch(live);
  }

  private drop(live: Live, why: string): void {
    if (!live.hidden || live.view.status !== "active") return;
    let withdrawn = false;
    try {
      withdrawn = this.deps.withdrawTurn?.(live.view.agentId, live.view.id) ?? false;
    } catch (error) {
      console.error(`call ${live.view.id}: could not withdraw the transfer turn: ${errorText(error)}`);
    }
    const from = live.view.from ? { ...live.view.from } : null;
    const name = from?.name ?? "";
    const reasons = live.held.filter((request) => request.kind === "reason").map((request) => request.text);
    this.remove(live);
    if (!withdrawn) this.tell(live, `${ownerHeader("call ended")}\n${why === "ended" ? ENDED_DURING(name) : NEVER_REACHED(name)}`);
    if (why === "unclaimed") this.notify(live.view.agentId, UNCLAIMED_NOTICE(name));
    for (const reason of reasons) this.postReason(live, reason);
    this.event("call-transfer-abandoned", live.view.agentId, { callId: live.view.id, from, why });
  }

  private remove(live: Live): void {
    this.finish(live, "ended");
    this.calls.delete(live.view.id);
  }

  shutdown(): void {
    for (const live of this.calls.values()) {
      live.parting?.tell();
      this.remove(live);
    }
  }

  private unfollowed(live: Live): void {
    if (live.view.status !== "active") return;
    const from = live.view.from ? { ...live.view.from } : null;
    const name = from?.name ?? "";
    this.close(live, NOT_FOLLOWED(name));
    this.notify(live.view.agentId, UNFOLLOWED_NOTICE(name, this.nameOf(live.view.agentId)));
    this.event("call-transfer-abandoned", live.view.agentId, { callId: live.view.id, from, why: "not followed" });
  }

  private route(callId: string, words = false): Live | undefined {
    let live = this.calls.get(callId);
    while (live?.view.status === "ended" && live.view.to?.callId && !live.view.to.environment) live = this.calls.get(live.view.to.callId);
    const next = words ? live?.moving?.next : null;
    return next && next.view.status === "active" ? next : live;
  }

  private markNext(live: Live): void {
    const next = live.moving?.next;
    if (!next || next.view.status !== "active") return;
    this.listen(next);
    next.carried = next.speechEpoch;
    if (next.phase === "thinking") this.setPhase(next, "listening");
  }

  private passWords(live: Live, piece: Piece): Promise<void> {
    const step = live.inbound.then(() => this.deliverWords(live, piece));
    live.inbound = step.catch((error: Error) => this.fail(live, "send his words", error));
    return step;
  }

  private movedAway(live: Live, piece: Piece, kind = "moved-away"): void {
    live.view.transcript.push({ who: "andrei", text: piece.text, at: this.stamp() });
    this.save(live);
    this.noteSpeech(live, kind, { chars: piece.text.length });
  }

  private async lateWords(live: Live, piece: Piece): Promise<void> {
    const next = this.route(live.view.id, true);
    if (next && next !== live && next.view.status === "active") return this.passWords(next, piece);
    if (live.view.to?.environment) return this.movedAway(live, piece);
    const last = next ?? live;
    if (this.privateAddress(last, piece)) {
      this.event("floor-words-lost", last.view.agentId, { callId: last.view.id, chars: piece.text.length });
      this.notify(last.view.agentId, floorNotice("The call ended before the requested bird received your question. Please ask again.", last.language));
      return;
    }
    this.logWords(last, piece);
    this.noteSpeech(last, "last-words", { chars: piece.text.length });
    const speaker = last.parked ? last.view.floor?.activeSpeaker : null;
    if (speaker?.environment) return this.event("floor-words-lost", last.view.agentId, { callId: last.view.id, chars: piece.text.length });
    if (!speaker && last.parting) {
      last.parting.late.push(piece.text);
      return;
    }
    await this.deps.sendToAgent(speaker?.agentId ?? last.view.agentId, `${ownerHeader("call ended")}\n${LAST_WORDS(piece.text)}`, "call-control", last.view.id);
  }

  private quietNext(live: Live, words: boolean): void {
    const next = this.route(live.view.id, true);
    if (!next || next === live || next.view.status !== "active" || !next.hearing || next.carried !== next.speechEpoch) return;
    next.carried = null;
    if (!words) return this.release(next);
    this.clearTimer(next, "hearing");
    next.hearing = false;
    next.quietSince = Date.now();
  }

  private postReason(live: Live, reason: string): void {
    try {
      this.deps.postMissedReason(live.view.agentId, reason);
    } catch (error) {
      this.fail(live, "post the missed reason", error as Error);
    }
  }

  private arrivalText(from: CallOrigin, arrival: Arrival): string {
    const server = from.environment ? ` on ${from.environment.name}` : "";
    const intro = (arrival.intro ?? []).map((line) => line.trim()).filter(Boolean).map((line) => `(${line})`);
    const note = arrival.note?.trim();
    return [ownerHeader("call"), `(${from.name}${server} ${TRANSFERRED})`, ...intro, ...(note ? [`(their note: ${note})`] : []), SPEAK_FIRST, CALL_LINE, HAND_ON].join("\n");
  }

  private seat(agentId: string): RoomSeat {
    let about: { look: string | null; task: SeatTask | null } = { look: null, task: null };
    try {
      about = this.deps.seatOf?.(agentId) ?? about;
    } catch (error) {
      console.error(`call seat for ${agentId}: ${errorText(error)}`);
    }
    return { agentId, name: this.nameOf(agentId), look: about.look, environment: null, task: about.task ? { ...about.task } : null, state: "here", leftAt: null };
  }

  private nameOf(agentId: string): string {
    try {
      return this.deps.agentName?.(agentId) || agentId;
    } catch {
      return agentId;
    }
  }

  private notify(agentId: string, text: string): void {
    try {
      this.deps.notice?.(agentId, text);
    } catch (error) {
      console.error(`call notice for ${agentId}: ${(error as Error).message}`);
    }
  }

  private event(kind: string, agentId: string, detail: object): void {
    try {
      this.deps.log?.(kind, agentId, detail);
    } catch {}
  }

  async settled(callId: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live) return;
    await live.preparing;
    for (;;) {
      const inbound = live.inbound;
      const speech = live.speech;
      await Promise.all([inbound, speech]);
      if (inbound === live.inbound && speech === live.speech) return;
    }
  }

  private hasFloor(live: Live, version?: number): boolean {
    const floor = live.view.floor;
    return !floor || (version ?? 1) === floor.floorVersion || !!this.meeting?.sameSpeaker(live.view.id, version);
  }

  private knownSpeaker(live: Live, version?: number): boolean {
    return this.hasFloor(live, version) || !!this.meeting?.speakerAt(live.view.id, version);
  }

  private privateAddress(live: Live, piece: CapturedWords): boolean {
    const { id, floor } = live.view;
    if (!floor || !(addressPrefix(piece.text) || this.meeting?.questionForOther(id, piece.version ?? floor.floorVersion, piece.text))) return false;
    if (!piece.typed) this.withholdContinuation(id, piece.source);
    return true;
  }

  leftBehind(callId: string, piece: CapturedWords): boolean {
    const { version, text } = piece;
    const live = this.calls.get(callId);
    const speaker = this.meeting?.speakerAt(callId, version);
    const next = live?.view.floor?.activeSpeaker.name;
    if (!live || this.privateAddress(live, piece) || !speaker || speaker.environment || !next) return false;
    live.view.transcript.push({ who: "andrei", text, at: this.stamp(), speaker: copySeat(speaker), floorVersion: version ?? 1 });
    this.save(live);
    this.noteSpeech(live, "left-behind", { chars: text.length, agent: speaker.agentId });
    this.deps.sendToAgent(speaker.agentId, [ownerHeader("call"), SAID_BEFORE(next), text].join("\n"), "call-control", callId).catch((error: Error) => {
      this.fail(live, "pass on his words", error);
      this.floorError(callId, "The speaker changed. Please repeat your request.");
    });
    return true;
  }

  callOver(agentId: string, callId: string): void {
    this.deps.sendToAgent(agentId, `${ownerHeader("call ended")}\nThe call is over. ${CREW_MESSAGES.afterCall}`, "call-control", callId).catch((error: Error) => {
      console.error(`call ${callId}: could not tell ${agentId} that it is over: ${error.message}`);
    });
  }

  private async receive(live: Live, transcribed: Promise<Heard>, heardAt: number, phrase: Recognition, version: number | undefined | null, whole: boolean, sound: PhraseSound | null): Promise<void> {
    const { source, epoch } = phrase;
    const utteranceId = whole ? null : phrase.stream;
    const outcome = await transcribed;
    const heardTextAt = Date.now();
    const raw = outcome.heard?.text.trim();
    const prefix = live.view.floor && live.draft && addressPrefix(live.draft.text);
    const combined = raw && live.draft ? joinPieces(prefix ?? live.draft.text, raw) : null;
    const completion = prefix && combined && await this.meeting?.addressOf(live.view.id, combined, true);
    const restarted = prefix && raw && !completion && startsCommand(raw);
    const directed = raw && (!prefix || restarted) && !addressPrefix(raw) && await this.meeting?.addressOf(live.view.id, raw) === "switch";
    const joinedAddress = prefix ? completion : combined && !directed && await this.meeting?.addressOf(live.view.id, combined);
    const again = live.hearing && live.speechEpoch !== epoch;
    if (phrase.withheld && (!directed || version === null || !this.hasFloor(live, version) || live.view.status !== "active")) {
      if (!again) this.quietInput(live.view.id, utteranceId ?? undefined);
      return;
    }
    if (version === null || !this.hasFloor(live, version)) {
      if (!again && live.view.status === "active") this.quietInput(live.view.id, utteranceId ?? undefined);
      const said = outcome.heard?.text.trim() ?? "";
      const stray = outcome.heard !== null && (!meaningful(said) || this.isEcho(live, said) || isNoise(said, sound, this.spokenInCall(live)));
      if (!stray && (!said || version === null || !this.leftBehind(live.view.id, { version, text: said, source }))) this.floorError(live.view.id, "The speaker changed. Please repeat your request.");
      return;
    }
    version = live.view.floor?.floorVersion;
    if (live.view.status !== "active") {
      const late = outcome.heard?.text.trim() ?? "";
      const words = meaningful(late) && !this.isEcho(live, late) && !isNoise(late, sound, this.spokenInCall(live));
      if (!again) this.quietNext(live, words);
      if (words) return this.lateWords(live, { text: late, heardAt, heardTextAt, via: outcome.via ?? "batch", started: heardAt, source, version });
      return;
    }
    if (!outcome.heard) {
      live.held = live.held.filter((request) => !request.rest);
      if (!again) this.quietNext(live, false);
      if (live.hearing && !again) this.release(live);
      const message = outcome.error?.message ?? "unknown error";
      console.error(`call ${live.view.id}: transcription failed: ${message}`);
      if (live.notice) {
        this.playNotice(live);
        return;
      }
      this.setBanner("voice-stt", TEXT.speechNotRecognized);
      const language = phraseLanguage(live.language);
      this.deliver(live, { kind: "apology", text: APOLOGY[language]!, language, fixed: true });
      return;
    }
    this.setBanner("voice-stt", null);
    const text = outcome.heard.text.trim();
    const nothing = !meaningful(text) || this.isEcho(live, text);
    const noise = !nothing && isNoise(text, sound, this.spokenInCall(live));
    if (sound && !nothing) this.noteSpeech(live, noise ? "dropped" : "phrase", { ...(noise ? { reason: "noise", text: text.slice(0, 200) } : { chars: text.length }), ...sound });
    if (nothing || noise) {
      if (!again) this.quietNext(live, false);
      if (live.hearing && !again) this.release(live);
      return;
    }
    if (!again) {
      this.clearTimer(live, "hearing");
      this.clearTimer(live, "hangup");
      live.hearing = false;
      live.quietSince = Date.now();
      this.quietNext(live, true);
    }
    if (outcome.heard.language) live.language = outcome.heard.language;
    const pending = this.takeDraft(live);
    if (directed && pending && !restarted) await this.deliverWords(live, pending);
    const draft = directed || restarted ? null : pending;
    const piece: Piece = { source, text: draft && combined ? combined : text, heardAt: draft?.heardAt ?? heardAt, heardTextAt, via: draft?.via ?? outcome.via ?? "batch", started: draft?.started ?? Date.now() };
    piece.utteranceId = utteranceId ?? undefined;
    piece.drawing = draft ? draft.drawing : outcome.drawing;
    piece.version = directed ? live.view.floor?.floorVersion : (draft?.version ?? version);
    const cut = !again && !whole && (unfinished(piece.text, outcome.heard.turnProbability) || (live.view.floor && addressPrefix(piece.text)));
    const left = Math.min(heardTextAt + this.holdMaxMs, piece.started + DRAFT_MAX_MS) - Date.now();
    if (!directed && !joinedAddress && (again || cut) && left > 0) {
      live.draft = piece;
      this.setTimer(live, "hold", left, () => this.flushDraft(live));
      if (!again && live.phase === "listening" && this.pendingCount(live) > 0) this.setPhase(live, "thinking");
      if (cut) this.setTimer(live, "draft", this.draftHoldMs, () => this.flushDraft(live));
      this.noteSpeech(live, again ? "held-talking" : "held-unfinished", { chars: piece.text.length });
      return;
    }
    await this.deliverWords(live, piece);
  }

  private takeDraft(live: Live): Piece | null {
    this.clearTimer(live, "draft");
    this.clearTimer(live, "hold");
    const draft = live.draft;
    live.draft = null;
    return draft;
  }

  private leavingDraft(live: Live): Piece | null {
    const draft = this.takeDraft(live);
    if (!draft || !this.privateAddress(live, draft)) return draft;
    queueMicrotask(() => {
      if (live.view.status === "active") this.floorError(live.view.id, "The speaker changed. Please repeat your request.");
      else this.notify(live.view.agentId, floorNotice("The call ended before the requested bird received your question. Please ask again.", live.language));
    });
    return null;
  }

  passDraft(callId: string): void {
    const live = this.calls.get(callId);
    const draft = live ? this.leavingDraft(live) : null;
    if (!live || !draft) return;
    if (live.parked) return this.meeting?.leaveWords(callId, draft.text);
    this.logWords(live, draft);
    void this.sendWords(live, draft).catch((error: Error) => this.fail(live, "send his words", error));
  }

  private flushDraft(live: Live): void {
    const draft = live.draft;
    if (!draft) return;
    const step = live.inbound.then(() => (live.draft === draft ? this.deliverWords(live, this.takeDraft(live)!) : undefined));
    live.inbound = step.catch((error: Error) => this.fail(live, "send his words", error));
  }

  private async deliverWords(live: Live, piece: Piece): Promise<void> {
    if (live.view.status !== "active") return this.lateWords(live, piece);
    const next = live.moving?.next;
    if (next && next.view.status === "active") return this.passWords(next, piece);
    if (live.moving?.away || live.aside !== null) {
      this.movedAway(live, piece, live.moving?.away ? "moved-away" : "aside");
      return;
    }
    if (!piece.routed && this.meeting?.has(live.view.id)) {
      if (await this.meeting.words(live.view.id, piece, live.language)) return;
      if (live.view.status !== "active") return this.lateWords(live, piece);
      if (live.view.floor?.floorVersion !== piece.version || live.parked) return;
    }
    const { text } = piece;
    this.logWords(live, piece);
    if (words(text).length >= 3 && /[\p{Script=Cyrillic}\p{Script=Latin}]/u.test(text)) live.tongue = textLanguage(text);
    if (live.notice) {
      this.dropHeld(live);
      live.heard.push(text);
      this.playNotice(live);
      return;
    }
    const owed = this.pendingCount(live) > 0 || live.held.some((request) => request.kind === "reply");
    if (owed && !live.interrupted && callsOut(text)) {
      this.calledOut(live, text);
      return;
    }
    await this.sendWords(live, piece);
  }

  private logWords(live: Live, piece: Piece): void {
    if (piece.logged) return;
    live.view.transcript.push({ who: "andrei", text: piece.text, at: this.stamp(), ...this.tag(live, piece.utteranceId) });
    this.save(live);
  }

  private dropHeld(live: Live): Request[] {
    const dropped = live.held.splice(0).filter((request) => isAnswer(request) && !request.rest);
    for (const request of dropped) if (request.turn) this.logTurn(live, request.turn, null, "dropped");
    return dropped;
  }

  private calledOut(live: Live, text: string): void {
    const held = live.held.splice(0);
    live.called = { texts: [...(live.called?.texts ?? []), text], answered: held.some((request) => request.kind === "reply") };
    this.noteSpeech(live, "called-out", { answer: live.called.answered });
    for (const request of held) this.say(live, request).catch((error: Error) => this.fail(live, "speak the reply", error));
    if (live.called.answered) return;
    if (Date.now() - live.waitSaidAt >= WAIT_AGAIN_MS) this.sayWait(live);
    else if (live.phase === "listening") this.setPhase(live, "thinking");
  }

  private async sendWords(live: Live, piece: Piece): Promise<void> {
    if (live.view.status !== "active") return;
    const { text, heardAt, heardTextAt } = piece;
    const dropped = this.dropHeld(live);
    const unsaid = [...new Set([...live.unsaid.splice(0), ...dropped.map((request) => request.text)])];
    const busy = this.pendingCount(live) > 0;
    const heard = live.pending.some((turn) => turn.spoke) ? this.lastSaid(live) : null;
    const lines = [ownerHeader("call")];
    if (piece.first) {
      if (piece.intro) lines.push(...piece.intro.map((line) => "(" + line + ")"));
      lines.push("(You have the floor in a live meeting. Use only your own work and conversation. Ask for clarification if details are missing. Speak one brief sentence now, in " + (live.language ?? "the owner's language") + ".)", CALL_LINE);
      if (!text) lines.push(piece.report ? "(Give your completed report now.)" : "(Give a short update on your own work.)");
    }
    const justCalled = live.justCalled;
    const interrupted = live.interrupted;
    const { cutItem } = live;
    const cut = cutItem?.spoken.at(-1) ?? null;
    const goneOn = interrupted && cutItem !== null && live.items.slice(live.items.indexOf(cutItem) + 1).some((item) => item.kind === "reply" && item.spoken.length > 0);
    if (interrupted) for (const item of live.items) if (item.cut && item.key) live.cutOff.add(item.key);
    live.stopped = interrupted && !goneOn;
    const seed = live.stopped ? undefined : dropped.findLast((request) => request.runId && request.key && !live.cutOff.has(request.key));
    if (live.stopped) live.late = null;
    if (seed) live.late = { runId: seed.runId!, key: seed.key!, text: dropped.filter((request) => request.runId === seed.runId).map((request) => request.text).join(" ") };
    if (justCalled) lines.push(JUST_CALLED);
    if (interrupted) lines.push(cut !== null && goneOn ? WAS_CUT(lastWords(cut)) : INTERRUPTED(cut === null ? null : lastWords(cut)));
    if (live.noticeAside) lines.push(ASIDE);
    live.noticeAside = false;
    if (piece.typed) lines.push(piece.typed === "all" ? TYPED : TYPED_END);
    if (piece.refused) lines.push(NOT_MOVED(piece.refused));
    if (unsaid.length > 0) lines.push(NOT_SAID(unsaid));
    else if (busy && heard === null) lines.push(KEPT_TALKING);
    else if (heard !== null && (!interrupted || goneOn)) lines.push(HEARD_TO(lastWords(heard)));
    if (live.called) lines.push(CALLED_OUT(live.called.texts));
    live.called = null;
    lines.push(text);
    if (justCalled) lines.push(CALL_LINE);
    live.justCalled = false;
    live.interrupted = false;
    live.cutItem = null;
    const turn: Turn = { at: Date.now(), heardAt, stt: piece.via, sttMs: heardTextAt - heardAt, sendMs: null, run: null, replyAt: null, logged: false, spoke: false, runId: null, over: null, answered: null, busy: false, queued: false, told: busy || interrupted || unsaid.length > 0 };
    if (busy) for (const earlier of live.pending) earlier.over ??= turn;
    live.pending.push(turn);
    this.schedulePending(live);
    live.wait = { at: turn.at, said: live.wait?.said ?? false };
    if (live.phase !== "speaking") this.setPhase(live, live.hearing ? "listening" : "thinking");
    const version = live.view.floor?.floorVersion;
    try {
      if (piece.drawing && piece.drawing.floorVersion === version) {
        const context = this.deps.drawingContext?.(live.view.id, live.view.agentId, piece.drawing);
        if (context) lines.push(context);
      }
      const sent = await this.deps.sendToAgent(live.view.agentId, lines.join("\n"), "andrei-call", live.view.id, busy && dropped.length === 0 ? { steer: true } : undefined);
      if (live.view.floor?.floorVersion !== version) {
        if (sent?.runId) live.staleRuns?.add(sent.runId);
        return;
      }
      turn.sendMs = Date.now() - heardTextAt;
      if (sent?.runId) turn.runId = sent.runId;
      turn.busy = sent?.busy === true;
      turn.queued = sent?.queued === true;
      if (sent?.merged) this.joinTurn(live, turn, sent.into ?? null);
      this.armWait(live);
    } catch (error) {
      if (live.view.floor?.floorVersion !== version) return;
      if (!piece.routed && live.view.floor) this.floorError(live.view.id, "The bird could not take that request.");
      console.error(`call ${live.view.id}: could not reach the agent: ${(error as Error).message}`);
      live.justCalled ||= justCalled;
      live.interrupted ||= interrupted;
      live.cutItem ??= cutItem;
      live.unsaid.unshift(...unsaid);
      const index = live.pending.indexOf(turn);
      if (index >= 0) live.pending.splice(index, 1);
      this.undoReplace(live, turn);
      this.schedulePending(live);
      if (live.view.status === "active" && this.pendingCount(live) === 0) {
        live.wait = null;
        if (live.phase === "thinking") this.setPhase(live, "listening");
      }
      if (piece.routed) throw new UserError("The bird could not take that request.", 503);
    }
  }

  private spokenInCall(live: Live): string[] {
    const lines = live.view.transcript;
    return lines.some((line) => line.who === "andrei") ? [...lines.map((line) => line.text), this.lastAgentText(live.view.agentId) ?? ""] : [];
  }

  private isEcho(live: Live, text: string): boolean {
    const now = Date.now();
    const before = live.view.from?.callId ? this.calls.get(live.view.from.callId) : undefined;
    const recent = [...live.items, ...live.relayed, ...(before?.items ?? [])].filter((item) => item.spoken.length > 0 && item.ends + ECHO_SLACK_MS > now);
    if (recent.length === 0) return false;
    const heard = words(text);
    if (heard.length === 0) return false;
    if (heard.length <= 2) {
      return recent.some((item) => item.spoken.some((sentence) => words(sentence).join(" ") === heard.join(" ")));
    }
    const spoken = recent.flatMap((item) => words(item.spoken.join(" ")));
    return commonLength(heard, spoken) / heard.length >= 0.7;
  }

  private lastSaid(live: Live): string | null {
    return live.items.findLast((item) => item.kind === "reply" && item.spoken.length > 0)?.spoken.at(-1) ?? null;
  }

  private unheardItems(live: Live, now: number): Item[] {
    const sent = live.items.filter((item) => item.spoken.length > 0);
    const playing = sent.filter((item) => item.ends > now);
    if (playing.length > 0) return playing;
    const last = sent.at(-1);
    return last && now - last.ends < PLAYING_SLACK_MS ? [last] : [];
  }

  private create(agentId: string, direction: "in" | "out", status: "active" | "ringing", reason: string | null): Live {
    const id = `c${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
    const startedAt = this.stamp();
    const live: Live = {
      view: { id, agentId, direction, status, reason, startedAt, firstAt: startedAt, endedAt: null, transcript: [], room: [this.seat(agentId)] },
      phase: "listening",
      seq: 0,
      itemSeq: 0,
      generation: 0,
      pending: [],
      language: null,
      tongue: "ru",
      bound: false,
      justCalled: false,
      interrupted: false,
      wait: null,
      waitSaidAt: 0,
      called: null,
      stream: null,
      goneStream: null,
      ended: new Set(),
      items: [],
      playbackEnd: 0,
      timers: new Map(),
      inbound: Promise.resolve(),
      speech: Promise.resolve(),
      abort: null,
      hearing: false,
      held: [],
      streams: new Map(),
      draft: null,
      preparing: Promise.resolve(),
      quietSince: Date.now(),
      speechEpoch: 0,
      stale: [],
      said: new Map(),
      notice: null,
      noticeBusy: false,
      plays: 0,
      heard: [],
      talked: false,
      noticeAside: false,
      told: new Set(),
      late: null,
      unsaid: [],
      saying: [],
      cutItem: null,
      cutOff: new Set(),
      stopped: false,
      short: new Map(),
      hidden: false,
      moving: null,
      carried: null,
      ending: new AbortController(),
      switching: null,
      aside: null,
      relayed: [],
      recognising: new Set(),
      parting: null,
    };
    this.calls.set(id, live);
    return live;
  }

  private liveFor(agentId: string): Live | null {
    let found: Live | null = null;
    for (const live of this.calls.values()) {
      if (live.view.agentId !== agentId) continue;
      if (live.view.status !== "active" && live.view.status !== "ringing") continue;
      if (!found || live.view.startedAt >= found.view.startedAt) found = live;
    }
    return found;
  }

  private miss(live: Live): void {
    if (live.view.status !== "ringing") return;
    this.finish(live, "missed");
    this.save(live);
    if (live.notice) {
      this.prune();
      return;
    }
    const reason = live.view.reason ?? "";
    this.postReason(live, reason);
    this.tell(live, `${ownerHeader("missed the call")}\nCall reason: ${reason || "(none)"}\nThe reason was posted to him as an urgent message.`);
    this.prune();
  }

  private finish(live: Live, status: "ended" | "missed" | "declined"): void {
    for (const timer of live.timers.values()) clearTimeout(timer);
    live.timers.clear();
    live.generation += 1;
    live.abort?.abort();
    for (const request of [...live.held, ...live.stale]) if (request.turn) this.logTurn(live, request.turn, null, "dropped");
    live.pending = [];
    live.stale = [];
    for (const streamId of [...live.streams.keys()]) this.dropStream(live, streamId);
    live.view.status = status;
    live.view.endedAt = this.stamp();
    live.ending.abort();
  }

  private prune(): void {
    const finished = [...this.calls.values()].filter((live) => live.view.status !== "active" && live.view.status !== "ringing");
    for (const live of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) this.calls.delete(live.view.id);
  }

  private say(live: Live, request: Request): Promise<void> {
    request.handedAt ??= Date.now();
    const generation = live.generation;
    live.saying.push(request);
    const run = live.speech.then(() => this.speakNow(live, request, generation)).finally(() => live.saying.splice(live.saying.indexOf(request), 1));
    live.speech = run.catch(() => {});
    return run;
  }

  private async speakNow(live: Live, request: Request, generation: number): Promise<void> {
    if (live.view.status !== "active") return;
    const { rest } = request;
    const parts = rest?.parts ?? (request.fixed ? [{ text: request.text, fixed: true }] : plan(request.text));
    const item: Item = { id: (live.itemSeq += 1), kind: request.kind, text: parts.map((part) => part.text).join(" "), parts, spoken: [], starts: [], line: null, cut: false, ends: Date.now(), key: request.key ?? null, request };
    const say: Say = { started: Date.now(), firstSent: null, lastSent: null, audioMs: 0, clientEnd: null, stalls: 0, lateMs: 0, buffered: 0, rate: this.rate(), parts: [] };
    let outcome: Outcome = "done";
    try {
      if (live.generation !== generation) {
        outcome = "cut";
        return;
      }
      const said = request.fixed ? null : this.saidFor(live, item.key);
      const own = request.fixed ? phraseLanguage(request.language) : speechLanguage(request.text, request.language);
      const language = said?.language && !/\p{Script=Cyrillic}/u.test(request.text) ? said.language : own;
      if (said) said.language = language;
      if (parts.length === 0) return;
      if (rest) {
        live.interrupted = false;
        live.cutItem = null;
        this.noteSpeech(live, "goes-on", { chars: item.text.length, tries: rest.tries });
      }
      this.track(live, item);
      this.setPhase(live, "speaking");
      outcome = await this.speakParts(live, item, parts, language, generation, request.kind === "notice" ? null : this.voiceFor(live.view.agentId), say, request.turn, request.onFirstAudio);
    } finally {
      if (request.turn && !request.returned) this.logTurn(live, request.turn, null, outcome);
      if (parts.length > 0) this.logSay(live, item, request, say, parts.length, outcome);
      if (!request.returned) this.afterSpeech(live, item, outcome);
      if (!request.returned && request.hangup && outcome === "done") this.scheduleHangup(live);
      if (request.kind === "notice") this.afterNotice(live, outcome);
    }
  }

  private saidFor(live: Live, key: string | null): Said | null {
    if (key === null) return null;
    let said = live.said.get(key);
    if (!said) {
      said = { line: null, language: null };
      live.said.set(key, said);
      if (live.said.size > KEEP_SAID) live.said.delete(live.said.keys().next().value!);
    }
    return said;
  }

  private async speakParts(live: Live, item: Item, parts: Part[], language: string, generation: number, voiceId: string | null, say: Say, turn?: Turn, onFirstAudio?: (item: number) => void): Promise<Outcome> {
    const abort = new AbortController();
    live.abort = abort;
    const jobs: (Prefetch | undefined)[] = [];
    const synth = (index: number) => {
      const part = parts[index];
      if (!part || jobs[index]) return;
      const times: PartTimes = { chars: part.text.length, mime: null, requestedAt: Date.now(), firstAt: null, doneAt: null, audioMs: 0, chunks: 0 };
      say.parts[index] = times;
      jobs[index] = new Prefetch(() =>
        timed(
          part.fixed ? single(async () => ({ mime: MP3_MIME, bytes: await cachedSpeech(this.deps.voice, this.deps.home, part.text, phraseLanguage(language), voiceId) })) : this.stream(part.text, language, voiceId, abort.signal),
          times,
        ),
      );
    };
    try {
      for (let index = 0; index < Math.min(LOOKAHEAD, parts.length); index += 1) synth(index);
      for (let index = 0; index < parts.length; index += 1) {
        synth(index);
        const job = jobs[index]!;
        let first = true;
        for (;;) {
          const pulled = await job.next();
          if (live.generation !== generation || item.cut) return "cut";
          if (live.view.status !== "active") return "done";
          if (!pulled.chunk && pulled.error) {
            console.error(`call ${live.view.id}: speech failed: ${pulled.error.message}`);
            this.setBanner("voice-tts", TEXT.agentVoiceDown);
            return "failed";
          }
          if (!pulled.chunk) break;
          this.setBanner("voice-tts", null);
          this.send(live, pulled.chunk, item, first ? parts[index]!.text : null, say);
          if (onFirstAudio) {
            onFirstAudio(item.id);
            onFirstAudio = undefined;
          }
          if (turn) turn.spoke = true;
          if (turn && !turn.logged) this.logTurn(live, turn, Date.now(), "spoken");
          first = false;
        }
        synth(index + LOOKAHEAD);
      }
      return "done";
    } finally {
      abort.abort();
      if (live.abort === abort) live.abort = null;
    }
  }

  private stream(text: string, language: string, voiceId: string | null, signal: AbortSignal): AsyncIterable<SpeechChunk> {
    const voice = this.deps.voice;
    if (voice.speakStream) return voice.speakStream(text, language, voiceId, signal);
    return single(async () => ({ mime: MP3_MIME, bytes: await voice.speak(text, language, voiceId, signal) }));
  }

  private afterSpeech(live: Live, item: Item, outcome: Outcome): void {
    if (live.view.status !== "active") return;
    const told = item.kind === "notice" && live.plays <= 1 && outcome !== "failed";
    if ((item.kind === "reply" || item.kind === "reason" || item.kind === "greeting" || item.kind === "filler" || told) && item.text !== "") {
      const cut = item.kind !== "greeting" && item.kind !== "filler" && item.kind !== "notice" && (outcome === "cut" || item.cut);
      if (cut) {
        if (!item.cut) live.cutItem = item;
        live.interrupted ||= !item.cut;
        item.cut = true;
      }
      const said = item.key === null ? undefined : live.said.get(item.key);
      const last = live.view.transcript.length - 1;
      const line = said && said.line === last ? live.view.transcript[last] : undefined;
      const rest = item.request.rest;
      const goesOn = rest && rest.of.line !== null ? live.view.transcript[rest.of.line] : undefined;
      if (rest && goesOn) {
        item.line = rest.of.line;
        if (outcome === "done" && !cut) goesOn.text = withoutMark(goesOn.text);
      } else if (line) {
        const before = withoutMark(line.text);
        line.text = `${before} ${item.text}${cut || before !== line.text ? CUT_MARK : ""}`;
        item.line = last;
      } else {
        live.view.transcript.push({ who: "agent", text: cut ? `${item.text}${CUT_MARK}` : item.text, at: this.stamp(), ...this.tag(live) });
        item.line = live.view.transcript.length - 1;
        if (said) said.line = item.line;
      }
      this.save(live);
    }
    this.setPhase(live, this.pendingCount(live) > 0 && !live.hearing ? "thinking" : "listening");
  }

  private send(live: Live, chunk: SpeechChunk, item: Item, text: string | null, say: Say | null = null): void {
    if (text !== null) {
      const estimated = estimateMs(text, this.deps.speechRate?.());
      item.starts.push(Math.max(Date.now(), live.playbackEnd));
      live.playbackEnd = item.starts.at(-1)! + (item.kind === "notice" ? Math.max(estimated, chunkMs(chunk) / this.rate()) : estimated);
      item.spoken.push(text);
      item.ends = live.playbackEnd;
    }
    live.seq += 1;
    if (live.guest) {
      live.guest({ type: "audio", item: item.id, mime: chunk.mime, kind: item.kind, data: chunk.bytes.toString("base64"), ...(text ? { words: text } : {}) });
      if (say) this.noteSent(say, chunk, 0);
      return;
    }
    const buffered = this.deps.sendAudio(live.view.id, { t: "call.audio", callId: live.view.id, seq: live.seq, mime: chunk.mime, item: item.id, ...(live.view.floor ? { ...this.tag(live), kind: item.kind } : {}) }, chunk.bytes);
    if (say) this.noteSent(say, chunk, typeof buffered === "number" ? buffered : 0);
  }

  private noteSent(say: Say, chunk: SpeechChunk, buffered: number): void {
    const now = Date.now();
    const ms = chunkMs(chunk);
    say.firstSent ??= now;
    say.lastSent = now;
    say.audioMs += ms;
    say.buffered = Math.max(say.buffered, buffered);
    if (say.clientEnd !== null && now - say.clientEnd > STALL_MS) {
      say.stalls += 1;
      say.lateMs += now - say.clientEnd;
    }
    say.clientEnd = Math.max(now, say.clientEnd ?? now) + ms / say.rate;
  }

  private rate(): number {
    const rate = this.deps.speechRate?.() ?? 1;
    return Number.isFinite(rate) && rate > 0 ? rate : 1;
  }

  private logSay(live: Live, item: Item, request: Request, say: Say, sentences: number, outcome: Outcome): void {
    if (!this.deps.log) return;
    const handedAt = request.handedAt ?? say.started;
    const turn = request.turn;
    const sentAt = !turn ? NaN : turn.sendMs === null ? turn.at : turn.heardAt + turn.sttMs + turn.sendMs;
    const since = (at: number | null, from: number) => (at === null ? null : rounded(at - from));
    try {
      this.deps.log("call-say", live.view.agentId, {
        callId: live.view.id,
        item: item.id,
        source: request.source ?? request.kind,
        outcome,
        chars: item.text.length,
        sentences,
        textMs: rounded(handedAt - sentAt),
        waitMs: rounded(say.started - handedAt),
        held: request.held === true,
        rest: request.rest !== undefined,
        firstMs: since(say.firstSent, say.started),
        sendMs: since(say.lastSent, say.started),
        audioMs: rounded(say.audioMs),
        rate: say.rate,
        stalls: say.stalls,
        lateMs: rounded(say.lateMs),
        bufferedKB: Math.round(say.buffered / 1024),
        load: Math.round(loadavg()[0]! * 10) / 10,
        tts: say.parts.filter(Boolean).map((part) => ({
          chars: part.chars,
          firstMs: since(part.firstAt, part.requestedAt),
          doneMs: since(part.doneAt, part.requestedAt),
          audioMs: rounded(part.audioMs),
          chunks: part.chunks,
          mime: part.mime,
        })),
      });
    } catch {}
  }

  private hangUpAfterSpeech(live: Live): void {
    const version = live.view.floor?.floorVersion;
    void live.speech.then(() => {
      if (!live.hearing && live.view.floor?.floorVersion === version) this.scheduleHangup(live);
    });
  }

  private scheduleHangup(live: Live): void {
    if (live.view.status !== "active") return;
    const wait = Math.max(0, live.playbackEnd - Date.now()) + HANGUP_SLACK_MS;
    const before = new Set(live.pending);
    this.setTimer(live, "hangup", wait, () => {
      if (live.view.status !== "active" || live.hearing || live.draft || live.pending.some((turn) => !before.has(turn))) return;
      this.end(live.view.id, true);
    });
  }

  private logTurn(live: Live, turn: Turn, audioAt: number | null, outcome: string): void {
    if (turn.logged) return;
    turn.logged = true;
    if (!this.deps.log) return;
    const requested = turn.run ? Date.parse(turn.run.requestedAt) : NaN;
    const completed = turn.run?.completedAt ? Date.parse(turn.run.completedAt) : NaN;
    const ms = (value: number) => (Number.isFinite(value) ? Math.round(value) : null);
    const sentAt = turn.sendMs === null ? NaN : turn.heardAt + turn.sttMs + turn.sendMs;
    const end = audioAt ?? turn.replyAt ?? NaN;
    try {
      this.deps.log("call-turn", live.view.agentId, {
        callId: live.view.id,
        runId: turn.run?.runId ?? turn.runId ?? null,
        outcome,
        stt: turn.stt,
        sttMs: ms(turn.sttMs),
        sendMs: ms(turn.sendMs ?? NaN),
        runMs: ms(completed - requested),
        agentMs: ms((turn.replyAt ?? NaN) - sentAt),
        noticeMs: ms((turn.replyAt ?? NaN) - completed),
        ttsMs: ms(audioAt === null ? NaN : audioAt - (turn.replyAt ?? NaN)),
        totalMs: ms(end - turn.heardAt),
      });
    } catch {}
  }

  private armWait(live: Live): void {
    const wait = live.wait;
    if (live.hidden || live.parked || live.moving || live.switching !== null || !wait || wait.said || this.fillerDelayMs <= 0 || live.phase !== "thinking" || !live.pending.some((turn) => turn.busy)) return;
    this.setTimer(live, "filler", Math.max(0, wait.at + this.fillerDelayMs - Date.now()), () => {
      if (!live.hidden && !live.parked && !live.moving && live.switching === null && live.wait === wait && !wait.said && live.phase === "thinking" && !live.hearing && !live.draft && live.view.status === "active") this.sayWait(live);
    });
  }

  private sayWait(live: Live): void {
    if (live.wait) live.wait.said = true;
    live.waitSaidAt = Date.now();
    this.deliver(live, { kind: "filler", text: waitPhrase(live.tongue, live.pending.some((turn) => turn.busy)), language: live.tongue, fixed: true });
  }

  private track(live: Live, item: Item): void {
    live.items.push(item);
    if (live.items.length > KEEP_ITEMS) live.items.splice(0, live.items.length - KEEP_ITEMS);
  }

  private pendingCount(live: Live): number {
    const oldest = Date.now() - this.pendingTimeoutMs;
    const expired: Turn[] = [];
    while (live.pending.length > 0 && live.pending[0]!.at <= oldest && (live.pending[0]!.spoke || this.deps.agentBusy?.(live.view.agentId) !== true)) expired.push(live.pending.shift()!);
    if (expired.length > 0 && live.stale.length > 0) live.stale = live.stale.filter((request) => !request.turn || !expired.includes(this.replacedBy(request.turn)!));
    return live.pending.length;
  }

  private schedulePending(live: Live): void {
    this.clearTimer(live, "pending");
    if (this.pendingCount(live) === 0 || live.view.status !== "active") return;
    const left = live.pending[0]!.at + this.pendingTimeoutMs - Date.now();
    const wait = left > 0 ? left + 5 : Math.min(PENDING_RECHECK_MS, this.pendingTimeoutMs);
    this.setTimer(live, "pending", wait, () => {
      if (live.view.status !== "active") return;
      if (this.pendingCount(live) > 0) {
        this.schedulePending(live);
        return;
      }
      live.wait = null;
      if (live.phase === "thinking") this.setPhase(live, "listening");
    });
  }

  private touch(live: Live): void {
    if (live.hidden || live.guest) return;
    this.setTimer(live, "idle", this.idleTimeoutMs, () => this.end(live.view.id));
  }

  private setTimer(live: Live, name: string, ms: number, run: () => void | Promise<void>): void {
    this.clearTimer(live, name);
    const timer = setTimeout(() => {
      live.timers.delete(name);
      try {
        Promise.resolve(run()).catch((error: Error) => this.fail(live, `run the ${name} timer`, error));
      } catch (error) {
        this.fail(live, `run the ${name} timer`, error as Error);
      }
    }, ms);
    timer.unref?.();
    live.timers.set(name, timer);
  }

  private clearTimer(live: Live, name: string): void {
    const timer = live.timers.get(name);
    if (timer) clearTimeout(timer);
    live.timers.delete(name);
  }

  private warm(agentId: string): void {
    const voiceId = this.voiceFor(agentId);
    for (const language of ["ru", "en"] as const) {
      const phrases = [GREETING[language]!, APOLOGY[language]!];
      if (this.fillerDelayMs > 0) phrases.push(waitPhrase(language, true), waitPhrase(language, false));
      for (const text of phrases) {
        cachedSpeech(this.deps.voice, this.deps.home, text, language, voiceId).catch((error: Error) => {
          console.error(`voice cache: ${error.message}`);
        });
      }
    }
  }

  private voiceFor(agentId: string): string | null {
    try {
      return this.deps.voiceFor?.(agentId) ?? null;
    } catch {
      return null;
    }
  }

  private lastAgentText(agentId: string): string | null {
    try {
      return this.deps.lastAgentText?.(agentId) ?? null;
    } catch {
      return null;
    }
  }

  private setBanner(key: string, text: string | null): void {
    if (text === null && !this.banners.has(key)) return;
    if (text === null) this.banners.delete(key);
    else this.banners.add(key);
    try {
      if (this.deps.banner) this.deps.banner(key, "error", text);
      else this.deps.broadcast({ t: "banner", level: "error", text: text ?? "" });
    } catch (error) {
      console.error(`voice banner: ${(error as Error).message}`);
    }
  }

  private setPhase(live: Live, phase: Phase): void {
    live.phase = phase;
    if (live.guest) live.guest({ type: "phase", phase });
    else if (!live.hidden && !live.parked) this.deps.broadcast({ t: "call.phase", callId: live.view.id, phase });
    if (phase === "thinking") this.armWait(live);
    else this.clearTimer(live, "filler");
  }

  private save(live: Live): void {
    if (live.guest) {
      const line = live.view.transcript.at(-1);
      if (line) live.guest({ type: "line", line, index: live.view.transcript.length - 1 });
      this.savePart(live);
    } else if (!live.hidden) this.deps.saveCall(copy(live.view));
  }

  private savePart(live: Live): void {
    if (!live.view.transcript.length) return;
    try {
      this.deps.savePart?.(copy(live.view));
    } catch (error) {
      this.fail(live, "save this part of the call", error as Error);
    }
  }

  private tell(live: Live, text: string): void {
    this.deps.sendToAgent(live.view.agentId, text, "call-control", live.view.id).catch((error: Error) => this.fail(live, "tell the agent", error));
  }

  private fail(live: Live, what: string, error: Error): void {
    console.error(`call ${live.view.id}: could not ${what}: ${error.message}`);
  }

  private stamp(): string {
    return (this.deps.now ? this.deps.now() : new Date()).toISOString();
  }

  private clockMs(): number {
    return (this.deps.now ? this.deps.now() : new Date()).getTime();
  }
}
