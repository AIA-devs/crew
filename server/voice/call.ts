import { randomBytes } from "node:crypto";
import { loadavg } from "node:os";
import { cachedSpeech } from "./cache.ts";
import { normalizeLanguage } from "./language.ts";
import { errorText, UserError } from "../errors.ts";
import { isSilent, ownerHeader, stripControl } from "../protocol.ts";
import { TEXT } from "../texts.ts";
import { fillerPhrase, MP3_MIME, splitSentences, type SpeechChunk, type VoiceProvider } from "./provider.ts";
import { Prefetch, single } from "./stream.ts";
import { WAV_MIME, wavMs } from "./wav.ts";
import type { LiveTranscription } from "./live.ts";

export type CallPeer = { agentId: string; name: string; callId?: string; environment?: { name: string; url: string }; ticket?: string };
export type CallOrigin = CallPeer & { note: string | null };
export type CallView = { id: string; agentId: string; direction: "in" | "out"; status: "ringing" | "active" | "ended" | "missed" | "declined"; reason: string | null; startedAt: string; endedAt: string | null; transcript: { who: "andrei" | "agent"; text: string; at: string }[]; from?: CallOrigin; to?: CallPeer };
export type Arrival = { from: CallPeer; note: string | null; lastWords: string | null; language: string | null; intro?: string[] };

export type CallDeps = {
  voice: VoiceProvider;
  home: string;
  sendToAgent(agentId: string, text: string, source: "call-control" | "andrei-call", callId: string, opts?: { steer?: boolean }): Promise<void | { merged?: boolean; runId?: string | null; queued?: boolean }>;
  saveCall(call: CallView): void;
  postMissedReason(agentId: string, reason: string): void;
  broadcast(msg: object): void;
  sendAudio(callId: string, header: { t: "call.audio"; callId: string; seq: number; mime: string; item: number }, bytes: Buffer): number | void;
  now?(): Date;
  ringTimeoutMs?: number;
  fillerDelayMs?: number;
  banner?(key: string, level: "info" | "error", text: string | null): void;
  lastAgentText?(agentId: string): string | null;
  orphanTimeoutMs?: number;
  idleTimeoutMs?: number;
  pendingTimeoutMs?: number;
  voiceFor?(agentId: string): string | null;
  prepareCall?(agentId: string, callId: string): Promise<unknown>;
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
};

export type RunTimes = { runId: string; requestedAt: string; completedAt: string | null };

type Phase = "listening" | "thinking" | "speaking";
type Kind = "greeting" | "reason" | "reply" | "filler" | "apology";
type Outcome = "done" | "cut" | "failed";
type Part = { text: string; fixed: boolean };
type Item = { id: number; kind: Kind; text: string; spoken: string[]; line: number | null; cut: boolean; ends: number; key: string | null };
type Said = { line: number | null; language: string | null };
type Turn = { at: number; heardAt: number; stt: "live" | "batch" | "typed" | "transfer"; sttMs: number; sendMs: number | null; run: RunTimes | null; replyAt: number | null; logged: boolean; spoke: boolean; runId: string | null; over: Turn | null; answered: "spoke" | "silent" | null };
type Source = Kind | "early" | "event";
type Request = { kind: Kind; text: string; language: string | null; fixed: boolean; turn?: Turn; hangup?: boolean; key?: string | null; source?: Source; handedAt?: number; held?: boolean };
type PartTimes = { chars: number; mime: string | null; requestedAt: number; firstAt: number | null; doneAt: number | null; audioMs: number; chunks: number };
type Say = { started: number; firstSent: number | null; lastSent: number | null; audioMs: number; clientEnd: number | null; stalls: number; lateMs: number; buffered: number; rate: number; parts: PartTimes[] };
type Heard = { heard: { text: string; language: string | null; turnProbability?: number } | null; error: Error | null; via?: "live" | "batch" };
type Piece = { text: string; heardAt: number; heardTextAt: number; via: "live" | "batch" | "typed"; started: number; typed?: "all" | "end" };
type Stream = { stt: LiveTranscription; timer: ReturnType<typeof setTimeout> };
type Moving = { next: Live | null; away: boolean; handedOver: boolean; note: string | null; cut: (() => void) | null };

type Live = {
  view: CallView;
  phase: Phase;
  seq: number;
  itemSeq: number;
  generation: number;
  pending: Turn[];
  language: string | null;
  bound: boolean;
  justCalled: boolean;
  interrupted: boolean;
  fillerUsed: boolean;
  fillerToken: number;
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
  hidden: boolean;
  moving: Moving | null;
};

const LOOKAHEAD = 2;
const KEEP_FINISHED = 20;
const KEEP_ITEMS = 12;
const KEEP_SAID = 20;
const MS_PER_CHAR = 75;
const MIN_PART_MS = 600;
const ECHO_SLACK_MS = 4000;
const PLAYING_SLACK_MS = 1500;
const HEARING_MAX_MS = 65_000;
const DRAFT_HOLD_MS = 1_800;
const DRAFT_MAX_MS = 30_000;
const TRAILING = new Set(["и", "а", "но", "или", "что", "чтобы", "чтоб", "по", "в", "во", "на", "с", "со", "к", "ко", "у", "о", "об", "для", "про", "за", "от", "до", "из", "ну", "вот", "это", "типа", "короче", "значит", "если", "когда", "потому", "как", "the", "and", "but", "or", "to", "of", "so", "because", "that", "with"]);
const FILLER = /^(э+|э-э(-э)*|м+|мм+|эм+|ну+|вот+|вооот|uh+|um+|erm|hmm+)$/u;
const MAX_STREAMS = 4;
const STREAM_MAX_MS = 70_000;
const LIVE_COMMIT_MS = 2_000;
const QUIET_MS = 1200;
const HANGUP_SLACK_MS = 600;
const STALL_MS = 30;
const MP3_KBPS = 128;
const KEPT_TALKING = "(he kept talking before you answered: nothing you wrote for his earlier words was said aloud. Answer his earlier words and these together, in one reply)";
const NOT_SAID = (texts: string[]) => `(he kept talking before your answer was said aloud, so it was not spoken: «${texts.join(" ")}». Answer all of it together.)`;
export const CALL_LINE = "(Live call. Answer in one short spoken sentence, two at most, in the language he used. Do not repeat yourself or his words. No markdown, lists, code or links. Before any tool, first one short sentence of what you do. When he says goodbye and nothing is left open, say a short goodbye and put [[hangup]] on its own last line.)";
const JUST_CALLED = "(he just called you)";
const INTERRUPTED = "(he interrupted your previous answer)";
const TYPED = "(he typed this in the call instead of saying it)";
const TYPED_END = "(he said the first part and typed the rest in the call)";
const CUT_MARK = TEXT.callCut;
const GREETING: Record<string, string> = { ru: "Да, слушаю.", en: "Yes, I'm listening." };
const APOLOGY: Record<string, string> = { ru: "Не расслышал, повтори, пожалуйста.", en: "Sorry, I didn't catch that. Please say it again." };
const CYRILLIC_LANGUAGES = new Set(["ru", "uk", "be", "bg", "sr", "mk", "kk", "ky", "tg", "mn"]);
export const TRANSFERRED = "transferred this live call to you: he hears you now, not them.";
const SPEAK_FIRST = "Speak first: one short sentence that you are with him, then answer what he asked or ask the one thing you need.";
const HAND_ON = "(To hand the call on or back: crew transfer <agent> | crew transfer back.)";
const TURN_POLL_MS = 250;
const NOT_IN_CALL = "You are not in a live call: crew transfer moves a live call.";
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

export function unfinished(text: string, turnProbability?: number): boolean {
  if (typeof turnProbability === "number") {
    if (turnProbability < 0.35) return true;
    if (turnProbability >= 0.6) return false;
  }
  const trimmed = text.trim();
  if (/(--|-|—|…|\.\.\.|,)$/u.test(trimmed)) return true;
  if (/[.!?]$/u.test(trimmed)) return false;
  const last = (trimmed.toLowerCase().replace(/ё/g, "е").match(/[\p{L}-]+/gu) ?? []).at(-1) ?? "";
  if (FILLER.test(last) || TRAILING.has(last)) return true;
  return /([аеиоуыэюяaeiou])\1{2,}$/u.test(last);
}

export function joinPieces(first: string, next: string): string {
  return `${first.trim().replace(/(\s*(--|—|-|…|\.\.\.))+$/u, "")} ${next.trim()}`.trim();
}

function cleanReply(text: string): { said: string; hangup: boolean } {
  const { text: said, hangup } = stripControl(text);
  return { said, hangup };
}

function copy(view: CallView): CallView {
  return { ...view, transcript: view.transcript.map((line) => ({ ...line })), ...(view.from ? { from: { ...view.from } } : {}), ...(view.to ? { to: { ...view.to } } : {}) };
}

function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, "")
    .replace(/^\s*#+\s*/gm, "")
    .replace(/[*_`~]+/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function speechLanguage(text: string, heard: string | null): string {
  if (/\p{Script=Cyrillic}/u.test(text)) return /[іїєґІЇЄҐ]/u.test(text) ? "uk" : "ru";
  const known = normalizeLanguage(heard);
  if (known && !CYRILLIC_LANGUAGES.has(known)) return known;
  return "en";
}

function phraseLanguage(language: string | null): "ru" | "en" {
  return normalizeLanguage(language) === "en" ? "en" : "ru";
}

function textLanguage(text: string | null): "ru" | "en" {
  if (!text || /\p{Script=Cyrillic}/u.test(text)) return "ru";
  return /\p{Script=Latin}/u.test(text) ? "en" : "ru";
}

function meaningful(text: string): boolean {
  const bare = text.replace(/\([^)]*\)|\[[^\]]*\]/g, "").replace(/[^\p{L}\p{N}]/gu, "");
  return bare.length > 1;
}

function words(text: string): string[] {
  return text.toLowerCase().replace(/ё/g, "е").match(/[\p{L}\p{N}]+/gu) ?? [];
}

function commonLength(a: string[], b: string[]): number {
  let previous = new Array<number>(b.length + 1).fill(0);
  for (const left of a) {
    const current = new Array<number>(b.length + 1).fill(0);
    for (let index = 1; index <= b.length; index += 1) {
      current[index] = left === b[index - 1] ? previous[index - 1]! + 1 : Math.max(previous[index]!, current[index - 1]!);
    }
    previous = current;
  }
  return previous[b.length]!;
}

function plan(text: string): Part[] {
  return splitSentences(speakable(text)).map((sentence) => ({ text: sentence, fixed: false }));
}

export function estimateMs(text: string, rate = 1): number {
  return Math.max(MIN_PART_MS, text.length * MS_PER_CHAR) / rate;
}

function chunkMs(chunk: SpeechChunk): number {
  return chunk.mime === WAV_MIME ? wavMs(chunk.bytes) : (chunk.bytes.length * 8) / MP3_KBPS;
}

async function* timed(source: AsyncIterable<SpeechChunk>, times: PartTimes): AsyncGenerator<SpeechChunk> {
  try {
    for await (const chunk of source) {
      times.firstAt ??= Date.now();
      times.mime ??= chunk.mime;
      times.chunks += 1;
      times.audioMs += chunkMs(chunk);
      yield chunk;
    }
  } finally {
    times.doneAt = Date.now();
  }
}

function rounded(value: number): number | null {
  return Number.isFinite(value) ? Math.round(value) : null;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export class CallManager {
  private readonly deps: CallDeps;
  private readonly calls = new Map<string, Live>();
  private readonly banners = new Set<string>();
  private readonly ringTimeoutMs: number;
  private readonly fillerDelayMs: number;
  private readonly orphanTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly pendingTimeoutMs: number;
  private readonly handoverMaxMs: number;
  private readonly followTimeoutMs: number;
  private readonly claimTimeoutMs: number;
  private readonly openWaitMs: number;

  constructor(deps: CallDeps) {
    this.deps = deps;
    this.ringTimeoutMs = deps.ringTimeoutMs ?? 60_000;
    this.fillerDelayMs = deps.fillerDelayMs ?? 0;
    this.orphanTimeoutMs = deps.orphanTimeoutMs ?? 45_000;
    this.idleTimeoutMs = deps.idleTimeoutMs ?? 15 * 60_000;
    this.pendingTimeoutMs = deps.pendingTimeoutMs ?? 3 * 60_000;
    this.handoverMaxMs = deps.handoverMaxMs ?? 12_000;
    this.followTimeoutMs = deps.followTimeoutMs ?? 8_000;
    this.claimTimeoutMs = deps.claimTimeoutMs ?? 30_000;
    this.openWaitMs = deps.openWaitMs ?? 20_000;
  }

  start(agentId: string): CallView {
    let existing = this.liveFor(agentId);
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
    live.justCalled = true;
    this.save(live);
    this.setPhase(live, "listening");
    this.touch(live);
    this.warm(agentId);
    const language = textLanguage(this.lastAgentText(agentId));
    const greet = () => {
      if (live.view.status !== "active" || live.items.some((item) => item.kind === "reply")) return;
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
    if (existing?.moving) {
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
    const reason = live.view.reason?.trim();
    if (reason) await this.say(live, { kind: "reason", text: reason, language: null, fixed: false });
  }

  decline(callId: string): void {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "ringing") return;
    this.finish(live, "declined");
    this.save(live);
    this.tell(live, `${ownerHeader("declined the call")}\nCall reason: ${live.view.reason ?? "(none)"}`);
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
    this.close(live, byAgent ? "You ended the call after your goodbye. " : "");
  }

  private close(live: Live, why: string): void {
    const lastWords = live.draft?.text ?? null;
    live.draft = null;
    if (lastWords) live.view.transcript.push({ who: "andrei", text: lastWords, at: this.stamp() });
    this.finish(live, "ended");
    this.deps.broadcast({ t: "call.stopAudio", callId: live.view.id });
    this.save(live);
    this.tell(live, `${ownerHeader("call ended")}\n${lastWords ? `His last words before the call ended, unanswered: «${lastWords}»\n` : ""}${why}The call is over. Record the decisions from this call in memory, then reply (silent).`);
    const next = live.moving?.next ?? null;
    live.moving = null;
    if (next) this.drop(next, "ended");
    this.prune();
  }

  hearing(callId: string): void {
    const live = this.route(callId);
    if (!live || live.view.status !== "active") return;
    if (live.phase === "speaking") {
      this.bargeIn(live.view.id, "hearing");
      return;
    }
    this.noteSpeech(live, "hearing");
    this.touch(live);
    this.listen(live);
    if (live.phase === "thinking") this.setPhase(live, "listening");
    this.markNext(live);
  }

  private listen(live: Live): void {
    live.speechEpoch += 1;
    live.hearing = true;
    this.clearTimer(live, "hangup");
    this.clearTimer(live, "draft");
    this.setTimer(live, "hearing", HEARING_MAX_MS, () => this.release(live));
  }

  quiet(agentId: string): boolean {
    const live = this.liveFor(agentId);
    if (!live || live.view.status !== "active" || !live.bound || live.hidden || live.moving) return false;
    const now = Date.now();
    return !live.hearing && live.phase === "listening" && this.pendingCount(live) === 0 && live.held.length === 0 && live.playbackEnd + QUIET_MS <= now && live.quietSince + QUIET_MS <= now;
  }

  agentInterim(callId: string, text: string, runId: string | null = null, key: string | null = null): void {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active" || live.moving?.handedOver) return;
    const { said, hangup } = cleanReply(text);
    if (isSilent(said)) return;
    this.clearFiller(live);
    const turn = (runId ? live.pending.find((entry) => entry.runId === runId) : undefined) ?? live.pending[0];
    this.answer(live, { kind: "reply", text: said, language: live.language, fixed: false, turn, hangup, key, source: "early" });
  }

  agentSays(callId: string, text: string, key: string | null = null): void {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active" || live.moving?.handedOver) return;
    const { said, hangup } = cleanReply(text);
    if (isSilent(said)) return;
    this.deliver(live, { kind: "reply", text: said, language: live.language, fixed: false, hangup, key, source: "event" });
  }

  private deliver(live: Live, request: Request): void {
    request.handedAt ??= Date.now();
    if (live.hearing || live.hidden) {
      if (live.hearing) request.held = true;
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

  private undoReplace(live: Live, turns: Turn[], by: Turn, speak: boolean): void {
    for (const earlier of turns) if (earlier.over === by) earlier.over = null;
    const waiting = live.stale.filter((request) => request.turn && turns.includes(request.turn) && this.replacedBy(request.turn) === null);
    if (waiting.length === 0) return;
    live.stale = live.stale.filter((request) => !waiting.includes(request));
    if (!speak) return;
    for (const request of waiting) {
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
    this.clearTimer(live, "hearing");
    live.hearing = false;
    live.quietSince = Date.now();
    if (live.draft) this.flushDraft(live);
    const held = live.hidden ? [] : live.held.splice(0);
    if (held.length === 0 && live.phase === "listening" && this.pendingCount(live) > 0) this.setPhase(live, "thinking");
    for (const request of held) this.say(live, request).catch((error: Error) => this.fail(live, "speak the reply", error));
  }

  streamAudio(callId: string, streamId: string, pcm: Buffer): void {
    const live = this.route(callId, true);
    if (!live || live.view.status !== "active" || !streamId) return;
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
      stream = { stt: opened, timer };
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

  private async hear(live: Live, audio: Buffer, mime: string, streamId: string | null): Promise<Heard> {
    const batch = async (): Promise<Heard> => {
      try {
        return { heard: await this.deps.voice.transcribe(audio, mime), error: null, via: "batch" };
      } catch (error) {
        return { heard: null, error: error as Error, via: "batch" };
      }
    };
    const stream = streamId ? live.streams.get(streamId) : undefined;
    if (!stream || !streamId) return batch();
    clearTimeout(stream.timer);
    live.streams.delete(streamId);
    try {
      const heard = await stream.stt.commit(LIVE_COMMIT_MS);
      if (meaningful(heard.text)) return { heard, error: null, via: "live" };
    } catch (error) {
      console.error(`call ${live.view.id}: live transcription failed, using the full request: ${(error as Error).message}`);
    }
    return batch();
  }

  utterance(callId: string, audio: Buffer, mime: string, streamId: string | null = null): Promise<void> {
    const live = this.route(callId, true);
    if (!live || live.view.status !== "active") return Promise.resolve();
    this.touch(live);
    const transcribed = this.hear(live, audio, mime, streamId);
    const heardAt = Date.now();
    const epoch = live.speechEpoch;
    const step = live.inbound.then(() => this.receive(live, transcribed, heardAt, epoch));
    live.inbound = step.catch((error: Error) => this.fail(live, "handle an utterance", error));
    return step;
  }

  typed(callId: string, text: string): Promise<void> {
    const live = this.route(callId, true);
    const clean = (text ?? "").trim();
    if (!live || live.view.status !== "active" || !clean) return Promise.resolve();
    this.touch(live);
    const heardAt = Date.now();
    const step = live.inbound.then(() => this.receiveTyped(live, clean, heardAt));
    live.inbound = step.catch((error: Error) => this.fail(live, "send his typed words", error));
    return step;
  }

  private async receiveTyped(live: Live, text: string, heardAt: number): Promise<void> {
    if (live.view.status !== "active") return this.lateWords(live, { text, heardAt, heardTextAt: Date.now(), via: "typed", started: heardAt, typed: "all" });
    this.clearTimer(live, "hearing");
    this.clearTimer(live, "hangup");
    live.hearing = false;
    live.quietSince = Date.now();
    const draft = live.draft;
    live.draft = null;
    this.clearTimer(live, "draft");
    const piece: Piece = draft
      ? { text: joinPieces(draft.text, text), heardAt: draft.heardAt, heardTextAt: Date.now(), via: draft.via, started: draft.started, typed: "end" }
      : { text, heardAt, heardTextAt: Date.now(), via: "typed", started: Date.now(), typed: "all" };
    await this.deliverWords(live, piece);
  }

  bargeIn(callId: string, via: "bargein" | "hearing" = "bargein"): void {
    const live = this.route(callId);
    if (!live || live.view.status !== "active") return;
    this.noteSpeech(live, via === "hearing" ? "hearing-while-speaking" : "bargein");
    this.touch(live);
    this.listen(live);
    const now = Date.now();
    const unheard = this.unheardItems(live, now);
    live.generation += 1;
    live.abort?.abort();
    this.clearFiller(live);
    live.playbackEnd = now;
    for (const item of live.items) item.ends = Math.min(item.ends, now);
    let changed = false;
    for (const item of unheard) {
      if ((item.kind !== "reply" && item.kind !== "reason") || item.cut) continue;
      item.cut = true;
      live.interrupted = true;
      const line = item.line === null ? undefined : live.view.transcript[item.line];
      if (line && !line.text.endsWith(CUT_MARK)) {
        line.text = `${line.text}${CUT_MARK}`;
        changed = true;
      }
    }
    if (changed) this.save(live);
    if (!live.hidden) this.deps.broadcast({ t: "call.stopAudio", callId: live.view.id });
    this.setPhase(live, "listening");
    this.markNext(live);
    live.moving?.cut?.();
  }

  async agentReply(callId: string, text: string, run: RunTimes | null = null, key: string | null = null): Promise<void> {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active" || live.moving?.handedOver) return;
    const turn = this.takeTurn(live, run?.runId ?? null);
    if (turn) {
      turn.run = run;
      turn.replyAt = Date.now();
    }
    this.schedulePending(live);
    const { said, hangup } = cleanReply(text);
    if (isSilent(said)) {
      if (turn) {
        if (!this.textWaiting(live, turn)) this.logTurn(live, turn, null, "silent");
        this.settleTurn(live, turn, "silent");
      }
      if (this.pendingCount(live) === 0) {
        this.clearFiller(live);
        if (live.phase === "thinking") this.setPhase(live, "listening");
      }
      return;
    }
    this.clearFiller(live);
    this.answer(live, { kind: "reply", text: said, language: live.language, fixed: false, turn, hangup, key, source: "reply" });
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

  follow(callId: string): CallView | null {
    const live = this.route(callId);
    return live ? copy(live.view) : null;
  }

  assertMovable(callId: string): void {
    this.movable(callId);
  }

  speechLanguage(callId: string): string | null {
    return this.calls.get(callId)?.language ?? null;
  }

  clientBound(callId: string): void {
    const live = this.route(callId);
    if (!live) return;
    live.bound = true;
    this.clearTimer(live, "orphan");
    this.clearTimer(live, "follow");
    if (live.view.status === "active") this.touch(live);
  }

  clientGone(callId: string): void {
    const live = this.route(callId);
    if (!live) return;
    live.bound = false;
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
    live.language = arrival.language;
    live.phase = "thinking";
    const at = Date.now();
    const turn: Turn = { at, heardAt: at, stt: "transfer", sttMs: 0, sendMs: null, run: null, replyAt: null, logged: false, spoke: false, runId: null, over: null, answered: null };
    live.pending.push(turn);
    this.schedulePending(live);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), this.openWaitMs);
      timer.unref?.();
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
    if (live.view.from.environment) this.setTimer(live, "claim", this.claimTimeoutMs, () => this.drop(live, "unclaimed"));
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
    this.announce(live);
    return copy(live.view);
  }

  async transfer(callId: string, to: { agentId: string; note?: string | null; intro?: string[] }): Promise<CallView> {
    const live = this.movable(callId);
    if (to.agentId === live.view.agentId) throw new UserError(HOLDS_CALL, 400);
    const moving: Moving = { next: null, away: false, handedOver: false, note: to.note?.trim() || null, cut: null };
    live.moving = moving;
    let next: CallView;
    try {
      next = await this.open(to.agentId, { from: { agentId: live.view.agentId, name: this.nameOf(live.view.agentId), callId: live.view.id }, note: moving.note, lastWords: this.lastWords(live), language: live.language, intro: to.intro });
    } catch (error) {
      if (live.moving === moving) live.moving = null;
      throw error;
    }
    const opened = this.calls.get(next.id) ?? null;
    if (live.moving !== moving || live.view.status !== "active" || !opened?.hidden) {
      if (opened) this.drop(opened, "ended");
      if (live.moving === moving) live.moving = null;
      throw new UserError(NOT_IN_CALL, 409);
    }
    moving.next = opened;
    if (live.hearing) this.markNext(live);
    this.handover(live, moving, { agentId: next.agentId, name: this.nameOf(next.agentId), callId: next.id });
    return next;
  }

  async transferAway(callId: string, to: CallPeer): Promise<void> {
    const live = this.movable(callId);
    if (!to.environment && to.agentId === live.view.agentId) throw new UserError(HOLDS_CALL, 400);
    const moving: Moving = { next: null, away: true, handedOver: false, note: null, cut: null };
    live.moving = moving;
    this.handover(live, moving, { ...to });
  }

  private movable(callId: string): Live {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active" || live.hidden) throw new UserError(NOT_IN_CALL, 409);
    if (live.moving) throw new UserError(ALREADY_MOVING, 409);
    return live;
  }

  private handover(live: Live, moving: Moving, to: CallPeer): void {
    this.clearTimer(live, "hangup");
    const started = Date.now();
    try {
      this.deps.flushEarly?.(live.view.agentId);
    } catch (error) {
      this.fail(live, "hand over the early text", error as Error);
    }
    moving.handedOver = true;
    const cut = new Promise<void>((resolve) => (moving.cut = resolve));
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
    if (!next.hidden || next.view.status !== "active") return;
    try {
      this.deps.moveClient?.(live.view.id, next.view.id);
    } catch (error) {
      this.fail(live, "move the client", error as Error);
    }
    next.bound = live.bound;
    this.announce(next);
    const draft = live.draft;
    live.draft = null;
    live.view.to = to;
    this.finish(live, "ended");
    this.save(live);
    if (draft) void this.passWords(next, draft);
    this.setTimer(next, "follow", this.followTimeoutMs, () => this.unfollowed(next));
    this.event("call-transfer", live.view.agentId, { fromCall: live.view.id, toCall: next.view.id, to, noteChars: note?.length ?? 0, waitMs });
    this.prune();
  }

  private leave(live: Live, to: CallPeer, waitMs: number): void {
    live.moving = null;
    const draft = live.draft;
    live.draft = null;
    if (draft) live.view.transcript.push({ who: "andrei", text: draft.text, at: this.stamp() });
    live.view.to = to;
    this.finish(live, "ended");
    this.save(live);
    const { ticket: _ticket, ...peer } = to;
    this.event("call-transfer", live.view.agentId, { fromCall: live.view.id, to: peer, toEnvironment: to.environment?.name ?? null, waitMs });
    this.prune();
  }

  private announce(live: Live): void {
    live.hidden = false;
    this.clearTimer(live, "claim");
    this.save(live);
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
    if (next.phase === "thinking") this.setPhase(next, "listening");
  }

  private passWords(live: Live, piece: Piece): Promise<void> {
    const step = live.inbound.then(() => this.deliverWords(live, piece));
    live.inbound = step.catch((error: Error) => this.fail(live, "send his words", error));
    return step;
  }

  private movedAway(live: Live, piece: Piece): void {
    live.view.transcript.push({ who: "andrei", text: piece.text, at: this.stamp() });
    this.save(live);
    this.noteSpeech(live, "moved-away", { chars: piece.text.length });
  }

  private async lateWords(live: Live, piece: Piece): Promise<void> {
    const next = this.route(live.view.id, true);
    if (next && next !== live && next.view.status === "active") return this.passWords(next, piece);
    if (live.view.to?.environment) this.movedAway(live, piece);
  }

  private quietNext(live: Live): void {
    const next = this.route(live.view.id, true);
    if (!next || next === live || next.view.status !== "active" || !next.hearing) return;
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
    const lastWords = arrival.lastWords?.trim();
    return [ownerHeader("call"), `(${from.name}${server} ${TRANSFERRED})`, ...intro, ...(note ? [`(their note: ${note})`] : []), ...(lastWords ? [`(his last words to them: «${lastWords}»)`] : []), SPEAK_FIRST, CALL_LINE, HAND_ON].join("\n");
  }

  private lastWords(live: Live): string | null {
    return live.view.transcript.findLast((line) => line.who === "andrei")?.text ?? null;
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

  private async receive(live: Live, transcribed: Promise<Heard>, heardAt: number, epoch: number): Promise<void> {
    const outcome = await transcribed;
    const heardTextAt = Date.now();
    const again = live.hearing && live.speechEpoch !== epoch;
    if (live.view.status !== "active") {
      const late = outcome.heard?.text.trim() ?? "";
      if (!meaningful(late) || this.isEcho(live, late)) return;
      if (!again) this.quietNext(live);
      return this.lateWords(live, { text: late, heardAt, heardTextAt, via: outcome.via ?? "batch", started: heardAt });
    }
    if (!outcome.heard) {
      if (live.hearing && !again) this.release(live);
      const message = outcome.error?.message ?? "unknown error";
      console.error(`call ${live.view.id}: transcription failed: ${message}`);
      this.setBanner("voice-stt", TEXT.speechNotRecognized);
      const language = phraseLanguage(live.language);
      this.deliver(live, { kind: "apology", text: APOLOGY[language]!, language, fixed: true });
      return;
    }
    this.setBanner("voice-stt", null);
    const text = outcome.heard.text.trim();
    if (!meaningful(text) || this.isEcho(live, text)) {
      if (live.hearing && !again) this.release(live);
      return;
    }
    if (!again) {
      this.clearTimer(live, "hearing");
      this.clearTimer(live, "hangup");
      live.hearing = false;
      live.quietSince = Date.now();
      this.quietNext(live);
    }
    if (outcome.heard.language) live.language = outcome.heard.language;
    const draft = live.draft;
    live.draft = null;
    this.clearTimer(live, "draft");
    const piece: Piece = { text: draft ? joinPieces(draft.text, text) : text, heardAt: draft?.heardAt ?? heardAt, heardTextAt, via: draft?.via ?? outcome.via ?? "batch", started: draft?.started ?? Date.now() };
    const cut = !again && unfinished(piece.text, outcome.heard.turnProbability);
    if ((again || cut) && Date.now() - piece.started < DRAFT_MAX_MS) {
      live.draft = piece;
      if (cut) this.setTimer(live, "draft", DRAFT_HOLD_MS, () => this.flushDraft(live));
      this.noteSpeech(live, again ? "held-talking" : "held-unfinished", { chars: piece.text.length });
      return;
    }
    await this.deliverWords(live, piece);
  }

  private flushDraft(live: Live): void {
    this.clearTimer(live, "draft");
    const draft = live.draft;
    live.draft = null;
    if (!draft || live.view.status !== "active") return;
    const step = live.inbound.then(() => this.deliverWords(live, draft));
    live.inbound = step.catch((error: Error) => this.fail(live, "send his words", error));
  }

  private async deliverWords(live: Live, piece: Piece): Promise<void> {
    if (live.view.status !== "active") return this.lateWords(live, piece);
    const next = live.moving?.next;
    if (next && next.view.status === "active") return this.passWords(next, piece);
    if (live.moving?.away) {
      this.movedAway(live, piece);
      return;
    }
    const { text, heardAt, heardTextAt } = piece;
    const dropped = live.held.splice(0).filter((request) => request.kind === "reply");
    for (const request of dropped) if (request.turn) this.logTurn(live, request.turn, null, "dropped");
    const busy = this.pendingCount(live) > 0;
    const waiting = busy && live.pending.every((turn) => !turn.spoke);
    live.view.transcript.push({ who: "andrei", text, at: this.stamp() });
    this.save(live);
    const lines = [ownerHeader("call")];
    const justCalled = live.justCalled;
    const interrupted = live.interrupted;
    if (justCalled) lines.push(JUST_CALLED);
    if (interrupted) lines.push(INTERRUPTED);
    if (piece.typed) lines.push(piece.typed === "all" ? TYPED : TYPED_END);
    if (dropped.length > 0) lines.push(NOT_SAID([...new Set(dropped.map((request) => request.text))]));
    else if (waiting) lines.push(KEPT_TALKING);
    lines.push(text);
    if (justCalled) lines.push(CALL_LINE);
    live.justCalled = false;
    live.interrupted = false;
    const turn: Turn = { at: Date.now(), heardAt, stt: piece.via, sttMs: heardTextAt - heardAt, sendMs: null, run: null, replyAt: null, logged: false, spoke: false, runId: null, over: null, answered: null };
    const replaced = busy && (waiting || dropped.length > 0) ? live.pending.filter((earlier) => earlier.over === null) : [];
    for (const earlier of replaced) earlier.over = turn;
    live.pending.push(turn);
    this.schedulePending(live);
    if (live.phase !== "speaking") {
      this.setPhase(live, "thinking");
      this.armFiller(live);
    }
    try {
      const sent = await this.deps.sendToAgent(live.view.agentId, lines.join("\n"), "andrei-call", live.view.id, busy && dropped.length === 0 ? { steer: true } : undefined);
      turn.sendMs = Date.now() - heardTextAt;
      if (sent?.runId) turn.runId = sent.runId;
      if (sent && sent.merged) {
        const index = live.pending.indexOf(turn);
        if (index >= 0) live.pending.splice(index, 1);
        this.undoReplace(live, replaced, turn, false);
        this.schedulePending(live);
      }
    } catch (error) {
      console.error(`call ${live.view.id}: could not reach the agent: ${(error as Error).message}`);
      live.justCalled ||= justCalled;
      live.interrupted ||= interrupted;
      const index = live.pending.indexOf(turn);
      if (index >= 0) live.pending.splice(index, 1);
      this.undoReplace(live, replaced, turn, true);
      this.schedulePending(live);
      if (live.view.status === "active" && this.pendingCount(live) === 0) {
        this.clearFiller(live);
        if (live.phase === "thinking") this.setPhase(live, "listening");
      }
    }
  }

  private isEcho(live: Live, text: string): boolean {
    const now = Date.now();
    const before = live.view.from?.callId ? this.calls.get(live.view.from.callId) : undefined;
    const recent = [...live.items, ...(before?.items ?? [])].filter((item) => item.spoken.length > 0 && item.ends + ECHO_SLACK_MS > now);
    if (recent.length === 0) return false;
    const heard = words(text);
    if (heard.length === 0) return false;
    if (heard.length <= 2) {
      return recent.some((item) => item.spoken.some((sentence) => words(sentence).join(" ") === heard.join(" ")));
    }
    const spoken = recent.flatMap((item) => words(item.spoken.join(" ")));
    return commonLength(heard, spoken) / heard.length >= 0.7;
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
    const live: Live = {
      view: { id, agentId, direction, status, reason, startedAt: this.stamp(), endedAt: null, transcript: [] },
      phase: "listening",
      seq: 0,
      itemSeq: 0,
      generation: 0,
      pending: [],
      language: null,
      bound: false,
      justCalled: false,
      interrupted: false,
      fillerUsed: false,
      fillerToken: 0,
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
      hidden: false,
      moving: null,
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
    live.fillerToken += 1;
    for (const request of [...live.held, ...live.stale]) if (request.turn) this.logTurn(live, request.turn, null, "dropped");
    live.pending = [];
    live.stale = [];
    for (const streamId of [...live.streams.keys()]) this.dropStream(live, streamId);
    live.view.status = status;
    live.view.endedAt = this.stamp();
  }

  private prune(): void {
    const finished = [...this.calls.values()].filter((live) => live.view.status !== "active" && live.view.status !== "ringing");
    for (const live of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) this.calls.delete(live.view.id);
  }

  private say(live: Live, request: Request): Promise<void> {
    request.handedAt ??= Date.now();
    const generation = live.generation;
    const run = live.speech.then(() => this.speakNow(live, request, generation));
    live.speech = run.catch(() => {});
    return run;
  }

  private async speakNow(live: Live, request: Request, generation: number): Promise<void> {
    if (live.view.status !== "active") return;
    const parts = request.fixed ? [{ text: request.text, fixed: true }] : plan(request.text);
    const item: Item = { id: (live.itemSeq += 1), kind: request.kind, text: parts.map((part) => part.text).join(" "), spoken: [], line: null, cut: false, ends: Date.now(), key: request.key ?? null };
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
      this.track(live, item);
      this.setPhase(live, "speaking");
      outcome = await this.speakParts(live, item, parts, language, generation, this.voiceFor(live.view.agentId), say, request.turn);
    } finally {
      if (request.turn) this.logTurn(live, request.turn, null, outcome);
      if (parts.length > 0) this.logSay(live, item, request, say, parts.length, outcome);
      this.afterSpeech(live, item, outcome);
      if (request.hangup && outcome === "done") this.scheduleHangup(live);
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

  private async speakParts(live: Live, item: Item, parts: Part[], language: string, generation: number, voiceId: string | null, say: Say, turn?: Turn): Promise<Outcome> {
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
    if ((item.kind === "reply" || item.kind === "reason" || item.kind === "greeting") && item.text !== "") {
      const cut = item.kind !== "greeting" && (outcome === "cut" || item.cut);
      if (cut) {
        item.cut = true;
        live.interrupted = true;
      }
      const said = item.key === null ? undefined : live.said.get(item.key);
      const last = live.view.transcript.length - 1;
      const line = said && said.line === last ? live.view.transcript[last] : undefined;
      if (line) {
        const before = line.text.endsWith(CUT_MARK) ? line.text.slice(0, -CUT_MARK.length) : line.text;
        line.text = `${before} ${item.text}${cut || before !== line.text ? CUT_MARK : ""}`;
        item.line = last;
      } else {
        live.view.transcript.push({ who: "agent", text: cut ? `${item.text}${CUT_MARK}` : item.text, at: this.stamp() });
        item.line = live.view.transcript.length - 1;
        if (said) said.line = item.line;
      }
      this.save(live);
    }
    if (this.pendingCount(live) > 0) {
      this.setPhase(live, "thinking");
      this.armFiller(live);
    } else {
      this.setPhase(live, "listening");
    }
  }

  private send(live: Live, chunk: SpeechChunk, item: Item, text: string | null, say: Say | null = null): void {
    if (text !== null) {
      live.playbackEnd = Math.max(Date.now(), live.playbackEnd) + estimateMs(text, this.deps.speechRate?.());
      item.spoken.push(text);
      item.ends = live.playbackEnd;
    }
    live.seq += 1;
    const buffered = this.deps.sendAudio(live.view.id, { t: "call.audio", callId: live.view.id, seq: live.seq, mime: chunk.mime, item: item.id }, chunk.bytes);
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

  private armFiller(live: Live): void {
    if (this.fillerDelayMs <= 0 || live.fillerUsed || live.timers.has("filler")) return;
    const token = live.fillerToken;
    this.setTimer(live, "filler", this.fillerDelayMs, () => this.playFiller(live, token));
  }

  private async playFiller(live: Live, token: number): Promise<void> {
    if (live.fillerUsed || live.hidden || live.moving || token !== live.fillerToken || live.phase !== "thinking" || live.view.status !== "active") return;
    live.fillerUsed = true;
    const language = phraseLanguage(live.language);
    const text = fillerPhrase(language);
    let audio: Buffer;
    try {
      audio = await cachedSpeech(this.deps.voice, this.deps.home, text, language, this.voiceFor(live.view.agentId));
    } catch (error) {
      this.fail(live, "prepare the filler", error as Error);
      return;
    }
    if (live.moving || token !== live.fillerToken || live.phase !== "thinking" || live.view.status !== "active") return;
    const item: Item = { id: (live.itemSeq += 1), kind: "filler", text, spoken: [], line: null, cut: false, ends: Date.now(), key: null };
    this.track(live, item);
    this.send(live, { mime: MP3_MIME, bytes: audio }, item, text);
  }

  private track(live: Live, item: Item): void {
    live.items.push(item);
    if (live.items.length > KEEP_ITEMS) live.items.splice(0, live.items.length - KEEP_ITEMS);
  }

  private clearFiller(live: Live): void {
    live.fillerToken += 1;
    this.clearTimer(live, "filler");
  }

  private pendingCount(live: Live): number {
    const oldest = Date.now() - this.pendingTimeoutMs;
    const expired: Turn[] = [];
    while (live.pending.length > 0 && live.pending[0]!.at <= oldest) expired.push(live.pending.shift()!);
    if (expired.length > 0 && live.stale.length > 0) live.stale = live.stale.filter((request) => !request.turn || !expired.includes(this.replacedBy(request.turn)!));
    return live.pending.length;
  }

  private schedulePending(live: Live): void {
    this.clearTimer(live, "pending");
    if (this.pendingCount(live) === 0 || live.view.status !== "active") return;
    const wait = Math.max(0, live.pending[0]!.at + this.pendingTimeoutMs - Date.now()) + 5;
    this.setTimer(live, "pending", wait, () => {
      if (live.view.status !== "active") return;
      if (this.pendingCount(live) > 0) {
        this.schedulePending(live);
        return;
      }
      this.clearFiller(live);
      if (live.phase === "thinking") this.setPhase(live, "listening");
    });
  }

  private touch(live: Live): void {
    if (live.hidden) return;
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
      if (this.fillerDelayMs > 0) phrases.push(fillerPhrase(language));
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
    if (phase !== "thinking") live.fillerUsed = false;
    live.phase = phase;
    if (!live.hidden) this.deps.broadcast({ t: "call.phase", callId: live.view.id, phase });
  }

  private save(live: Live): void {
    if (!live.hidden) this.deps.saveCall(copy(live.view));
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
}
