import { randomBytes } from "node:crypto";
import { loadavg } from "node:os";
import { cachedSpeech } from "./cache.ts";
import { normalizeLanguage } from "./language.ts";
import { CREW_MESSAGES, isSilent, ownerHeader, stripControl } from "../protocol.ts";
import { TEXT } from "../texts.ts";
import { MP3_MIME, splitSentences, type SpeechChunk, type VoiceProvider, waitPhrase } from "./provider.ts";
import { Prefetch, single } from "./stream.ts";
import { WAV_MIME, wavMs } from "./wav.ts";
import type { LiveTranscription } from "./live.ts";
import { isNoise, type PhraseSound } from "./stray.ts";

export type CallView = { id: string; agentId: string; direction: "in" | "out"; status: "ringing" | "active" | "ended" | "missed" | "declined"; reason: string | null; startedAt: string; endedAt: string | null; transcript: { who: "andrei" | "agent"; text: string; at: string }[]; notice?: boolean };

export type Announcement = { text: string; language: "ru" | "en" };

export type CallDeps = {
  voice: VoiceProvider;
  home: string;
  sendToAgent(agentId: string, text: string, source: "call-control" | "andrei-call", callId: string): Promise<void | { merged?: boolean; runId?: string | null; into?: string | null; busy?: boolean; queued?: boolean }>;
  agentBusy?(agentId: string): boolean;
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
  holdMaxMs?: number;
  voiceFor?(agentId: string): string | null;
  prepareCall?(agentId: string, callId: string): Promise<unknown>;
  noticeFor?(agentId: string): Announcement | null;
  overtaken?(callId: string, runId: string, key: string): boolean;
  online?(callId: string): Promise<boolean>;
  speechRate?(): number;
  log?(kind: string, agentId: string, detail: object): void;
};

export type RunTimes = { runId: string; requestedAt: string; completedAt: string | null };

type Phase = "listening" | "thinking" | "speaking";
type Kind = "greeting" | "reason" | "reply" | "filler" | "apology" | "notice";
type Outcome = "done" | "cut" | "failed";
type Part = { text: string; fixed: boolean };
type Item = { id: number; kind: Kind; text: string; parts: Part[]; spoken: string[]; starts: number[]; line: number | null; cut: boolean; ends: number; key: string | null; request: Request };
type Said = { line: number | null; language: string | null };
type Turn = { at: number; heardAt: number; stt: "live" | "batch" | "typed"; sttMs: number; sendMs: number | null; run: RunTimes | null; replyAt: number | null; logged: boolean; spoke: boolean; runId: string | null; over: Turn | null; answered: "spoke" | "silent" | null; busy: boolean; queued: boolean; told: boolean };
type Source = Kind | "early" | "event";
type Request = { kind: Kind; text: string; language: string | null; fixed: boolean; turn?: Turn; runId?: string | null; hangup?: boolean; key?: string | null; source?: Source; handedAt?: number; held?: boolean; returned?: boolean; rest?: Rest };
type Rest = { of: Item; parts: Part[]; tries: number };
type PartTimes = { chars: number; mime: string | null; requestedAt: number; firstAt: number | null; doneAt: number | null; audioMs: number; chunks: number };
type Say = { started: number; firstSent: number | null; lastSent: number | null; audioMs: number; clientEnd: number | null; stalls: number; lateMs: number; buffered: number; rate: number; parts: PartTimes[] };
type Heard = { heard: { text: string; language: string | null; turnProbability?: number } | null; error: Error | null; via?: "live" | "batch" };
type Piece = { text: string; heardAt: number; heardTextAt: number; via: "live" | "batch" | "typed"; started: number; typed?: "all" | "end" };
type Stream = { stt: LiveTranscription; timer: ReturnType<typeof setTimeout> };

type Live = {
  view: CallView;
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
  aside: boolean;
  told: Set<string>;
  late: { runId: string; key: string; text: string } | null;
  unsaid: string[];
  saying: Request[];
  cutItem: Item | null;
  cutOff: Set<string>;
  stopped: boolean;
  short: Map<string, Promise<boolean>>;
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
const HOLD_MAX_MS = 10_000;
const DRAFT_MAX_MS = 30_000;
const LATE_FRAMES_MS = 300;
const HEARD_CHARS = 80;
const TRAILING = new Set(["и", "а", "но", "или", "что", "чтобы", "чтоб", "по", "в", "во", "на", "с", "со", "к", "ко", "у", "о", "об", "для", "про", "за", "от", "до", "из", "ну", "вот", "это", "типа", "короче", "значит", "если", "когда", "потому", "как", "the", "and", "but", "or", "to", "of", "so", "because", "that", "with"]);
const FILLER = /^(э+|э-э(-э)*|м+|мм+|эм+|ну+|вот+|вооот|uh+|um+|erm|hmm+)$/u;
const MAX_STREAMS = 4;
const STREAM_MAX_MS = 70_000;
const LIVE_COMMIT_MS = 2_000;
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
const MP3_KBPS = 128;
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
const TYPED = "(he typed this in the call instead of saying it)";
const TYPED_END = "(he said the first part and typed the rest in the call)";
const CUT_MARK = TEXT.callCut;
const WAIT_LINES = new Set((["ru", "en"] as const).flatMap((language) => [waitPhrase(language, true), waitPhrase(language, false)]));
const GREETING: Record<string, string> = { ru: "Да, слушаю.", en: "Yes, I'm listening." };
const APOLOGY: Record<string, string> = { ru: "Не расслышал, повтори, пожалуйста.", en: "Sorry, I didn't catch that. Please say it again." };
const CYRILLIC_LANGUAGES = new Set(["ru", "uk", "be", "bg", "sr", "mk", "kk", "ky", "tg", "mn"]);

export function noticeCallText(heard: string[], rang: boolean): string {
  const what = `The Claude login was lost, so you could not answer in this call${rang ? ", which Crew made in your name to tell him so" : ""}: Crew played him that news. The call is over.`;
  const said = heard.length > 0 ? `What he said in it has no answer yet: ${heard.map((text) => `«${text}»`).join(" ")}. Answer it in the chat, and record what he decided.` : CREW_MESSAGES.afterCall;
  return `${ownerHeader("call ended")}\n${what} ${said}`;
}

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

export function callsOut(text: string): boolean {
  return CALLS_OUT.test(words(text).join(" "));
}

function cleanReply(text: string): { said: string; hangup: boolean } {
  const { text: said, hangup } = stripControl(text);
  return { said, hangup };
}

function copy(view: CallView): CallView {
  return { ...view, transcript: view.transcript.map((line) => ({ ...line })) };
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

export class CallManager {
  private readonly deps: CallDeps;
  private readonly calls = new Map<string, Live>();
  private readonly banners = new Set<string>();
  private readonly ringTimeoutMs: number;
  private readonly fillerDelayMs: number;
  private readonly orphanTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly pendingTimeoutMs: number;
  private readonly holdMaxMs: number;

  constructor(deps: CallDeps) {
    this.deps = deps;
    this.ringTimeoutMs = deps.ringTimeoutMs ?? 60_000;
    this.fillerDelayMs = deps.fillerDelayMs ?? WAIT_LINE_MS;
    this.orphanTimeoutMs = deps.orphanTimeoutMs ?? 45_000;
    this.idleTimeoutMs = deps.idleTimeoutMs ?? 15 * 60_000;
    this.pendingTimeoutMs = deps.pendingTimeoutMs ?? 3 * 60_000;
    this.holdMaxMs = deps.holdMaxMs ?? HOLD_MAX_MS;
  }

  start(agentId: string): CallView {
    const existing = this.liveFor(agentId);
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
    if (existing?.view.status === "active") {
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
    const active = lives.find((live) => live.view.status === "active" && live.bound);
    if (active?.notice || lives.some((live) => live.view.status === "ringing")) return null;
    if (active) {
      if (this.noticeFor(active.view.agentId)) {
        const lines = active.view.transcript;
        const answered = lines.findLastIndex((line) => line.who === "agent" && !WAIT_LINES.has(line.text));
        active.heard = lines.slice(answered + 1).filter((line) => line.who === "andrei").map((line) => line.text);
        active.talked = true;
        this.takeNotice(active, notice);
        this.save(active);
        this.playNotice(active);
      } else {
        active.aside = true;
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
    if (!notice || live.view.status !== "active" || live.noticeBusy || live.hearing) return;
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
    const live = this.calls.get(callId);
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
    const live = this.calls.get(callId);
    if (!live) return;
    if (live.view.status === "ringing") {
      this.decline(callId);
      return;
    }
    if (live.view.status !== "active") return;
    const draft = this.takeDraft(live)?.text ?? null;
    if (draft) live.view.transcript.push({ who: "andrei", text: draft, at: this.stamp() });
    const unheard = !byAgent && (live.wait !== null || live.held.some((request) => request.kind === "reply" && request.turn && !request.rest));
    this.finish(live, "ended");
    this.deps.broadcast({ t: "call.stopAudio", callId });
    this.save(live);
    if (live.notice) {
      if (draft) live.heard.push(draft);
      if (live.talked || live.heard.length > 0) this.tell(live, noticeCallText(live.heard, live.view.direction === "out" && !live.talked));
    } else this.tell(live, `${ownerHeader("call ended")}\n${draft ? `His last words before the call ended, unanswered: «${draft}»\n` : ""}${unheard ? "He hung up before any answer to his last words was said aloud. " : ""}${byAgent ? "You ended the call after your goodbye. " : ""}The call is over. ${CREW_MESSAGES.afterCall}`);
    this.prune();
  }

  hearing(callId: string): void {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active") return;
    if (live.phase === "speaking") {
      this.bargeIn(callId, "hearing");
      return;
    }
    this.noteSpeech(live, "hearing");
    this.touch(live);
    live.speechEpoch += 1;
    live.hearing = true;
    this.clearTimer(live, "hangup");
    this.clearTimer(live, "draft");
    this.clearTimer(live, "gone");
    this.setTimer(live, "hearing", HEARING_MAX_MS, () => this.release(live));
    if (live.phase === "thinking") this.setPhase(live, "listening");
  }

  quiet(agentId: string): boolean {
    const live = this.liveFor(agentId);
    if (!live || live.view.status !== "active" || !live.bound) return false;
    const now = Date.now();
    return !live.hearing && live.draft === null && live.phase === "listening" && this.pendingCount(live) === 0 && live.held.length === 0 && live.playbackEnd + QUIET_MS <= now && live.quietSince + QUIET_MS <= now;
  }

  agentInterim(callId: string, text: string, runId: string | null = null, key: string | null = null): void {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active") return;
    const { said, hangup } = cleanReply(text);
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
    if (!live || live.view.status !== "active") return;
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

  private deliver(live: Live, request: Request): void {
    request.handedAt ??= Date.now();
    if (request.kind === "reply") {
      live.wait = null;
      this.clearTimer(live, "filler");
      if (live.called) live.called.answered = true;
    }
    if (live.hearing || (live.draft && request.kind === "reply")) {
      request.held = true;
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

  agentTook(callId: string, runId: string, resentFrom: string | null, busy: boolean): void {
    const live = this.calls.get(callId);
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
    this.clearTimer(live, "hearing");
    this.clearTimer(live, "gone");
    live.hearing = false;
    live.quietSince = Date.now();
    if (live.draft) {
      if (live.phase === "listening" && this.pendingCount(live) > 0) this.setPhase(live, "thinking");
      this.flushDraft(live);
      return;
    }
    const held = live.held.splice(0);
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
    this.noteSpeech(live, "cut-short");
    clearTimeout(stream.timer);
    live.streams.delete(streamId);
    const heardAt = Date.now();
    const transcribed = stream.stt.commit(LIVE_COMMIT_MS).then(
      (heard): Heard => ({ heard, error: null, via: "live" }),
      (error: Error): Heard => {
        console.error(`call ${live.view.id}: the end of a cut-short phrase was not transcribed: ${error.message}`);
        return { heard: null, error, via: "live" };
      },
    );
    live.short.set(streamId, transcribed.then(({ heard }) => heard !== null && meaningful(heard.text)));
    const step = live.inbound.then(() => this.receive(live, transcribed, heardAt, epoch, true));
    live.inbound = step.catch((error: Error) => this.fail(live, "handle a cut-short phrase", error));
  }

  muted(callId: string): void {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active") return;
    const epoch = live.speechEpoch;
    const step = live.inbound.then(() => {
      if (live.view.status !== "active" || live.speechEpoch !== epoch) return;
      if (live.hearing) this.release(live);
      else this.flushDraft(live);
    });
    live.inbound = step.catch((error: Error) => this.fail(live, "end his phrase", error));
  }

  streamAudio(callId: string, streamId: string, pcm: Buffer): void {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active" || !streamId) return;
    if (!live.hearing && live.goneStream === streamId) this.hearing(callId);
    const before = live.stream !== null && live.stream !== streamId ? live.streams.get(live.stream) : undefined;
    if (before) this.finishStream(live, live.stream!, before, live.speechEpoch - 1);
    live.stream = streamId;
    if (live.hearing) this.setTimer(live, "gone", SPEECH_GONE_MS, () => this.speechGone(live));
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

  utterance(callId: string, audio: Buffer, mime: string, streamId: string | null = null, sound: PhraseSound | null = null): Promise<void> {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active") return Promise.resolve();
    this.touch(live);
    this.clearTimer(live, "gone");
    live.stream = null;
    live.goneStream = null;
    if (live.phase === "listening" && this.pendingCount(live) > 0) this.setPhase(live, "thinking");
    const transcribed = this.hear(live, audio, mime, streamId);
    const heardAt = Date.now();
    const epoch = live.speechEpoch;
    const step = live.inbound.then(() => this.receive(live, transcribed, heardAt, epoch, false, sound));
    live.inbound = step.catch((error: Error) => this.fail(live, "handle an utterance", error));
    return step;
  }

  typed(callId: string, text: string): Promise<void> {
    const live = this.calls.get(callId);
    const clean = (text ?? "").trim();
    if (!live || live.view.status !== "active" || !clean) return Promise.resolve();
    this.touch(live);
    const heardAt = Date.now();
    const step = live.inbound.then(() => this.receiveTyped(live, clean, heardAt));
    live.inbound = step.catch((error: Error) => this.fail(live, "send his typed words", error));
    return step;
  }

  private async receiveTyped(live: Live, text: string, heardAt: number): Promise<void> {
    if (live.view.status !== "active") return;
    this.clearTimer(live, "hearing");
    this.clearTimer(live, "hangup");
    live.hearing = false;
    live.quietSince = Date.now();
    const draft = this.takeDraft(live);
    const piece: Piece = draft
      ? { text: joinPieces(draft.text, text), heardAt: draft.heardAt, heardTextAt: Date.now(), via: draft.via, started: draft.started, typed: "end" }
      : { text, heardAt, heardTextAt: Date.now(), via: "typed", started: Date.now(), typed: "all" };
    await this.deliverWords(live, piece);
  }

  bargeIn(callId: string, via: "bargein" | "hearing" = "bargein"): void {
    const live = this.calls.get(callId);
    if (!live || live.view.status !== "active") return;
    this.noteSpeech(live, via === "hearing" ? "hearing-while-speaking" : "bargein");
    this.touch(live);
    live.speechEpoch += 1;
    live.hearing = true;
    this.clearTimer(live, "hangup");
    this.clearTimer(live, "draft");
    this.clearTimer(live, "gone");
    this.setTimer(live, "hearing", HEARING_MAX_MS, () => this.release(live));
    const now = Date.now();
    const unheard = this.unheardItems(live, now);
    const heardOut = via === "hearing" ? unheard.filter((item) => item.ends <= now) : [];
    live.generation += 1;
    live.abort?.abort();
    live.playbackEnd = now;
    for (const item of live.items) item.ends = Math.min(item.ends, now);
    let changed = false;
    const rests: Request[] = [];
    const back = live.saying.filter((request) => isAnswer(request) && !request.returned && !live.items.some((item) => item.request === request && item.spoken.length > 0));
    for (const item of unheard) {
      if (!isAnswer(item) || item.cut) continue;
      const played = item.starts.filter((start) => start <= now).length;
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
      const rest = heardOut.includes(item) ? null : this.restFrom(item, played - 1);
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
    this.deps.broadcast({ t: "call.stopAudio", callId });
    this.setPhase(live, "listening");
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
    if (!live || live.view.status !== "active") return;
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
    const step = live.inbound.then(() => this.sendWords(live, { text: called.texts.join(" "), heardAt: now, heardTextAt: now, via: "batch", started: now }));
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

  clientBound(callId: string, moved = false): void {
    const live = this.calls.get(callId);
    if (!live) return;
    if (moved) live.stream = null;
    live.bound = true;
    this.clearTimer(live, "orphan");
    if (live.view.status === "active") this.touch(live);
  }

  clientGone(callId: string): void {
    const live = this.calls.get(callId);
    if (!live) return;
    live.bound = false;
    live.stream = null;
    if (live.view.status !== "active") return;
    this.setTimer(live, "orphan", this.orphanTimeoutMs, () => {
      if (!live.bound) this.end(callId);
    });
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

  private async receive(live: Live, transcribed: Promise<Heard>, heardAt: number, epoch: number, whole = false, sound: PhraseSound | null = null): Promise<void> {
    const outcome = await transcribed;
    const heardTextAt = Date.now();
    if (live.view.status !== "active") return;
    const again = live.hearing && live.speechEpoch !== epoch;
    if (!outcome.heard) {
      live.held = live.held.filter((request) => !request.rest);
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
      if (live.hearing && !again) this.release(live);
      return;
    }
    if (!again) {
      this.clearTimer(live, "hearing");
      this.clearTimer(live, "hangup");
      live.hearing = false;
      live.quietSince = Date.now();
    }
    if (outcome.heard.language) live.language = outcome.heard.language;
    const draft = this.takeDraft(live);
    const piece: Piece = { text: draft ? joinPieces(draft.text, text) : text, heardAt: draft?.heardAt ?? heardAt, heardTextAt, via: draft?.via ?? outcome.via ?? "batch", started: draft?.started ?? Date.now() };
    const cut = !again && !whole && unfinished(piece.text, outcome.heard.turnProbability);
    const left = Math.min(heardTextAt + this.holdMaxMs, piece.started + DRAFT_MAX_MS) - Date.now();
    if ((again || cut) && left > 0) {
      live.draft = piece;
      this.setTimer(live, "hold", left, () => this.flushDraft(live));
      if (!again && live.phase === "listening" && this.pendingCount(live) > 0) this.setPhase(live, "thinking");
      if (cut) this.setTimer(live, "draft", DRAFT_HOLD_MS, () => this.flushDraft(live));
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

  private flushDraft(live: Live): void {
    const draft = live.draft;
    if (!draft) return;
    const step = live.inbound.then(() => (live.draft === draft ? this.deliverWords(live, this.takeDraft(live)!) : undefined));
    live.inbound = step.catch((error: Error) => this.fail(live, "send his words", error));
  }

  private async deliverWords(live: Live, piece: Piece): Promise<void> {
    if (live.view.status !== "active") return;
    const { text } = piece;
    live.view.transcript.push({ who: "andrei", text, at: this.stamp() });
    this.save(live);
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
    if (live.aside) lines.push(ASIDE);
    live.aside = false;
    if (piece.typed) lines.push(piece.typed === "all" ? TYPED : TYPED_END);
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
    try {
      const sent = await this.deps.sendToAgent(live.view.agentId, lines.join("\n"), "andrei-call", live.view.id);
      turn.sendMs = Date.now() - heardTextAt;
      if (sent?.runId) turn.runId = sent.runId;
      turn.busy = sent?.busy === true;
      turn.queued = sent?.queued === true;
      if (sent?.merged) this.joinTurn(live, turn, sent.into ?? null);
      this.armWait(live);
    } catch (error) {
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
    }
  }

  private spokenInCall(live: Live): string[] {
    const lines = live.view.transcript;
    return lines.some((line) => line.who === "andrei") ? [...lines.map((line) => line.text), this.lastAgentText(live.view.agentId) ?? ""] : [];
  }

  private isEcho(live: Live, text: string): boolean {
    const now = Date.now();
    const recent = live.items.filter((item) => item.spoken.length > 0 && item.ends + ECHO_SLACK_MS > now);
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
    const live: Live = {
      view: { id, agentId, direction, status, reason, startedAt: this.stamp(), endedAt: null, transcript: [] },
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
      aside: false,
      told: new Set(),
      late: null,
      unsaid: [],
      saying: [],
      cutItem: null,
      cutOff: new Set(),
      stopped: false,
      short: new Map(),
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
    try {
      this.deps.postMissedReason(live.view.agentId, reason);
    } catch (error) {
      this.fail(live, "post the missed reason", error as Error);
    }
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
      outcome = await this.speakParts(live, item, parts, language, generation, request.kind === "notice" ? null : this.voiceFor(live.view.agentId), say, request.turn);
    } finally {
      if (request.turn && !request.returned) this.logTurn(live, request.turn, null, outcome);
      if (parts.length > 0) this.logSay(live, item, request, say, parts.length, outcome);
      if (!request.returned) this.afterSpeech(live, item, outcome);
      if (request.hangup && outcome === "done") this.scheduleHangup(live);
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
        live.view.transcript.push({ who: "agent", text: cut ? `${item.text}${CUT_MARK}` : item.text, at: this.stamp() });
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
    void live.speech.then(() => {
      if (!live.hearing) this.scheduleHangup(live);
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
    if (!wait || wait.said || this.fillerDelayMs <= 0 || live.phase !== "thinking" || !live.pending.some((turn) => turn.busy)) return;
    this.setTimer(live, "filler", Math.max(0, wait.at + this.fillerDelayMs - Date.now()), () => {
      if (live.wait === wait && !wait.said && live.phase === "thinking" && !live.hearing && !live.draft && live.view.status === "active") this.sayWait(live);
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
    this.deps.broadcast({ t: "call.phase", callId: live.view.id, phase });
    if (phase === "thinking") this.armWait(live);
    else this.clearTimer(live, "filler");
  }

  private save(live: Live): void {
    this.deps.saveCall(copy(live.view));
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
