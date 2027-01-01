import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { cachePath } from "../server/voice/cache.ts";
import { CREW_MESSAGES, setOwnerName } from "../server/protocol.ts";
import { type Announcement, CallManager, callsOut, estimateMs, type CallView, joinPieces, NOTICE_PLAYS, unfinished } from "../server/voice/call.ts";
import type { SpeechChunk, VoiceProvider } from "../server/voice/provider.ts";
import type { PhraseSound } from "../server/voice/stray.ts";
import { pcmToWav } from "../server/voice/wav.ts";
import { inMeetings } from "./meeting-mode.ts";

type Entry =
  | { kind: "agent"; agentId: string; text: string; source: string; callId: string }
  | { kind: "save"; call: CallView }
  | { kind: "missed"; agentId: string; reason: string }
  | { kind: "broadcast"; msg: Record<string, unknown> }
  | { kind: "banner"; key: string; text: string | null }
  | { kind: "audio"; callId: string; seq: number; mime: string; text: string; item: number }
  | { kind: "event"; event: string; agentId: string; detail: Record<string, unknown> };

type Options = {
  voice?: ScriptedVoice | StreamingVoice;
  ringTimeoutMs?: number;
  fillerDelayMs?: number;
  orphanTimeoutMs?: number;
  idleTimeoutMs?: number;
  pendingTimeoutMs?: number;
  failSend?: boolean;
  failAudio?: boolean;
  lastAgentText?: string | null;
  voiceFor?: (agentId: string) => string | null;
  speechRate?: number | (() => number);
  prepareCall?: (agentId: string, callId: string) => Promise<unknown>;
  merged?: (text: string) => boolean;
  into?: string;
  busy?: (text: string) => boolean;
  agentBusy?: () => boolean;
  overtaken?: (key: string) => boolean;
  online?: () => Promise<boolean>;
  holdMaxMs?: number;
  runId?: (text: string) => string | null;
  sendDelayMs?: number;
  failSendOf?: (text: string) => boolean;
  noticeFor?: (agentId: string) => Announcement | null;
};

type ScriptedVoice = VoiceProvider & { identity: string; spoken: { text: string; language: string | null }[]; voiced: { text: string; voiceId: string | null }[]; held(): string[]; releaseOne(): void; release(): void };

const NOT_PASSED = ["Не получилось передать твои слова.", "Повтори, пожалуйста."];
const FIXED = new Set([
  ...NOT_PASSED,
  "Да, слушаю.",
  "Yes, I'm listening.",
  "Секунду, я тут, доделываю одно дело.",
  "Секунду, я тут.",
  "One second, I'm here, just finishing something.",
  "One second, I'm here.",
  "Не расслышал, повтори, пожалуйста.",
  "Sorry, I didn't catch that. Please say it again.",
]);
const CALL_LINE = "(Live call. Answer in one short spoken sentence, two at most, in the language he used. Do not repeat yourself or his words. No markdown, lists, code or links. Before any tool, first one short sentence of what you do. When he says goodbye and nothing is left open, say a short goodbye and put [[hangup]] on its own last line.)";
setOwnerName("Andrei");

const homes: string[] = [];

after(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => new Promise((resolve) => setImmediate(resolve));

function scriptedVoice(options: { speakDelayMs?: number; failSpeak?: (text: string) => boolean; failTranscribe?: boolean; hold?: boolean } = {}): ScriptedVoice {
  const spoken: { text: string; language: string | null }[] = [];
  const voiced: { text: string; voiceId: string | null }[] = [];
  const waiting: { text: string; go: () => void }[] = [];
  let holding = options.hold ?? false;
  return {
    identity: "scripted",
    spoken,
    voiced,
    held: () => waiting.map((entry) => entry.text),
    releaseOne: () => waiting.shift()?.go(),
    release() {
      holding = false;
      for (const entry of waiting.splice(0)) entry.go();
    },
    async transcribe(audio) {
      if (options.failTranscribe) throw new Error("scribe is down");
      const match = /^FAKE(?:\+(\d+))?:([\s\S]*)$/.exec(audio.toString("utf8"));
      if (!match) return { text: "тестовая фраза", language: "ru" };
      if (match[1]) await pause(Number(match[1]));
      const text = match[2]!.trim();
      return { text, language: /\p{Script=Cyrillic}/u.test(text) ? "ru" : "en" };
    },
    async speak(text, language, voiceId) {
      spoken.push({ text, language });
      voiced.push({ text, voiceId: voiceId ?? null });
      if (holding && !FIXED.has(text)) await new Promise<void>((go) => waiting.push({ text, go }));
      if (options.speakDelayMs) await pause(options.speakDelayMs);
      if (options.failSpeak?.(text)) throw new Error("quota exceeded");
      return Buffer.from(`AUDIO:${text}`);
    },
  };
}

type Stream = { text: string; voiceId: string | null; signal: AbortSignal | undefined; push(count?: number): void; end(): void; fail(error: Error): void };
type StreamingVoice = ScriptedVoice & { streams: Stream[]; stream(text: string): Stream | undefined };

function streamingVoice(options: { manual?: boolean; chunkMs?: number } = {}): StreamingVoice {
  const base = scriptedVoice();
  const streams: Stream[] = [];
  return Object.assign(base, {
    identity: "streaming",
    streams,
    stream: (text: string) => streams.find((entry) => entry.text === text),
    async *speakStream(text: string, _language: string | null, voiceId?: string | null, signal?: AbortSignal): AsyncGenerator<SpeechChunk> {
      const queue: (string | Error | null)[] = [];
      let wake: (() => void) | null = null;
      let count = 0;
      const put = (entry: string | Error | null) => {
        queue.push(entry);
        wake?.();
      };
      const stream: Stream = {
        text,
        voiceId: voiceId ?? null,
        signal,
        push: (times = 1) => {
          for (let index = 0; index < times; index += 1) put(`AUDIO:${text}#${(count += 1)}`);
        },
        end: () => put(null),
        fail: (error) => put(error),
      };
      streams.push(stream);
      signal?.addEventListener("abort", () => put(new Error("aborted")), { once: true });
      if (!options.manual) {
        stream.push(2);
        stream.end();
      }
      for (;;) {
        while (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve));
        const next = queue.shift()!;
        if (next === null) return;
        if (next instanceof Error) throw next;
        yield { mime: "audio/wav", bytes: options.chunkMs ? pcmToWav(Buffer.alloc((24 * options.chunkMs) * 2), 24_000) : Buffer.from(next) };
      }
    },
  });
}

function harness(options: Options = {}) {
  const home = mkdtempSync(join(tmpdir(), "crew-voice-call-"));
  homes.push(home);
  const log: Entry[] = [];
  const voice = options.voice ?? scriptedVoice();
  let clock = Date.parse("2026-12-01T10:00:00.000Z");
  let greeting = true;
  const manager = new CallManager({
    voice,
    home,
    async sendToAgent(agentId, text, source, callId) {
      log.push({ kind: "agent", agentId, text, source, callId });
      if (options.sendDelayMs) await pause(options.sendDelayMs);
      if (options.failSend || options.failSendOf?.(text)) throw new Error("T3 is down");
      const busy = options.busy?.(text) === true;
      if (options.merged?.(text)) return { merged: true, runId: null, into: options.into ?? null, busy };
      const runId = options.runId?.(text) ?? null;
      if (runId || busy) return { merged: false, runId, busy };
    },
    saveCall(call) {
      log.push({ kind: "save", call });
    },
    postMissedReason(agentId, reason) {
      log.push({ kind: "missed", agentId, reason });
    },
    broadcast(msg) {
      log.push({ kind: "broadcast", msg: msg as Record<string, unknown> });
    },
    banner(key, _level, text) {
      log.push({ kind: "banner", key, text });
    },
    lastAgentText: () => options.lastAgentText ?? null,
    voiceFor: options.voiceFor,
    prepareCall: options.prepareCall,
    noticeFor: options.noticeFor,
    agentBusy: options.agentBusy,
    overtaken: options.overtaken === undefined ? undefined : (_callId, _runId, key) => options.overtaken!(key),
    online: options.online,
    holdMaxMs: options.holdMaxMs,
    speechRate: () => (greeting ? Infinity : typeof options.speechRate === "number" ? options.speechRate : (options.speechRate?.() ?? 1)),
    log(event, agentId, detail) {
      log.push({ kind: "event", event, agentId, detail: detail as Record<string, unknown> });
    },
    sendAudio(callId, header, bytes) {
      if (options.failAudio) throw new Error("socket closed");
      assert.equal(header.t, "call.audio");
      assert.equal(header.callId, callId);
      log.push({ kind: "audio", callId, seq: header.seq, mime: header.mime, text: bytes.toString("utf8").replace(/^AUDIO:/, ""), item: header.item });
    },
    now: () => new Date((clock += 1000)),
    ringTimeoutMs: options.ringTimeoutMs ?? 60_000,
    fillerDelayMs: options.fillerDelayMs ?? 60_000,
    orphanTimeoutMs: options.orphanTimeoutMs ?? 60_000,
    idleTimeoutMs: options.idleTimeoutMs ?? 60_000,
    pendingTimeoutMs: options.pendingTimeoutMs ?? 60_000,
  });
  const of = <K extends Entry["kind"]>(kind: K) => log.filter((entry): entry is Extract<Entry, { kind: K }> => entry.kind === kind);
  return {
    manager,
    log,
    home,
    voice,
    agent: () => of("agent"),
    calls: () => of("agent").filter((entry) => entry.source === "andrei-call"),
    saves: () => of("save").map((entry) => entry.call),
    lastSave: () => of("save").at(-1)?.call,
    audio: () => of("audio"),
    said: () => of("audio").map((frame) => frame.text),
    replies: () => of("audio").filter((frame) => !FIXED.has(frame.text)).map((frame) => frame.text),
    phases: () => of("broadcast").filter((entry) => entry.msg.t === "call.phase").map((entry) => entry.msg.phase),
    stops: () => of("broadcast").filter((entry) => entry.msg.t === "call.stopAudio"),
    banners: () => of("banner"),
    missed: () => of("missed"),
    events: (name: string) => of("event").filter((entry) => entry.event === name),
    transcript: (callId: string) => manager.get(callId)!.transcript.map((line) => [line.who, line.text]),
    async begin(agentId = "heartbit") {
      const call = manager.start(agentId);
      manager.clientBound(call.id);
      await manager.settled(call.id);
      greeting = false;
      return call;
    },
  };
}

function speech(text: string, delayMs?: number): Buffer {
  return Buffer.from(`FAKE${delayMs ? `+${delayMs}` : ""}:${text}`);
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) throw new Error("condition not reached in time");
    await pause(5);
  }
}

describe("CallManager: Andrei calls", () => {
  test("start creates an active call, greets at once and does not spend an agent turn", async () => {
    const h = harness();
    const call = h.manager.start("heartbit");
    assert.equal(call.direction, "in");
    assert.equal(call.status, "active");
    assert.equal(call.agentId, "heartbit");
    assert.equal(call.reason, null);
    assert.equal(call.endedAt, null);
    assert.match(call.id, /^c[0-9a-z]+$/);
    assert.equal(call.startedAt, "2026-12-01T10:00:01.000Z");
    await h.manager.settled(call.id);
    assert.deepEqual(h.audio().map((frame) => [frame.seq, frame.text]), [[1, "Да, слушаю."]]);
    assert.deepEqual(h.phases(), ["listening", "speaking", "listening"]);
    assert.deepEqual(h.transcript(call.id), [["agent", "Да, слушаю."]]);
    assert.deepEqual(h.agent(), []);
    assert.equal(h.manager.activeCall("heartbit")!.id, call.id);
    assert.equal(h.manager.activeCall("recapp"), null);
    assert.equal(h.manager.get("nope"), null);
    assert.ok(existsSync(cachePath(h.home, h.voice, "Да, слушаю.", "ru")));
  });

  test("the greeting follows the language of the agent's last chat message", async () => {
    const english = harness({ lastAgentText: "The build is green and the PR is ready." });
    await english.begin();
    assert.deepEqual(english.said(), ["Yes, I'm listening."]);
    const russian = harness({ lastAgentText: "Сборка зелёная." });
    await russian.begin();
    assert.deepEqual(russian.said(), ["Да, слушаю."]);
  });

  test("when Andrei calls, the greeting waits until the agent is ready, and comes even if getting ready fails", async () => {
    let ready!: () => void;
    const asked: string[] = [];
    const h = harness({
      prepareCall: (agentId, callId) => {
        asked.push(`${agentId} ${callId}`);
        return new Promise<void>((resolve) => {
          ready = resolve;
        });
      },
    });
    const call = h.manager.start("heartbit");
    h.manager.clientBound(call.id);
    await pause(100);
    assert.deepEqual(asked, [`heartbit ${call.id}`]);
    assert.deepEqual(h.said(), [], "no greeting while the fresh context loads");
    ready();
    await waitFor(() => h.said().length === 1);
    assert.deepEqual(h.said(), ["Да, слушаю."]);
    const failing = harness({ prepareCall: async () => Promise.reject(new Error("T3 is down")) });
    const second = failing.manager.start("recapp");
    failing.manager.clientBound(second.id);
    await waitFor(() => failing.said().length === 1);
  });

  test("start returns the existing active call instead of a second one", async () => {
    const h = harness();
    const first = await h.begin();
    const second = h.manager.start("heartbit");
    assert.equal(second.id, first.id);
    await h.manager.settled(first.id);
    assert.deepEqual(h.said(), ["Да, слушаю."]);
  });

  test("the first utterance tells the agent he just called; words that come before its answer say that nothing was heard yet", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что сейчас происходит?"), "audio/wav");
    await h.manager.utterance(call.id, speech("И ещё вопрос"), "audio/wav");
    const sent = h.calls();
    assert.equal(sent.length, 2);
    assert.equal(sent[0]!.text, `[Andrei · call]\n(he just called you)\nЧто сейчас происходит?\n${CALL_LINE}`);
    assert.equal(sent[1]!.text, `[Andrei · call]\n(he kept talking before you answered: nothing you wrote for his earlier words was said aloud, nor will it be, even where it stands finished above. Answer his earlier words and these together, in one reply)\nИ ещё вопрос`);
    await h.manager.agentReply(call.id, "(silent)");
    await h.manager.agentReply(call.id, "Отвечаю на оба.");
    await h.manager.utterance(call.id, speech("Понял"), "audio/wav");
    assert.equal(h.calls()[2]!.text, `[Andrei · call]\nПонял`, "after an answer the next words are an ordinary turn");
    assert.equal(h.calls().filter((entry) => entry.text.includes("(Live call.")).length, 1, "the call format line comes once, with his first words");
    assert.ok(sent.every((entry) => entry.callId === call.id && entry.agentId === "heartbit"));
    assert.deepEqual(h.transcript(call.id).slice(1, 3), [
      ["andrei", "Что сейчас происходит?"],
      ["andrei", "И ещё вопрос"],
    ]);
  });

  test("empty and one-character utterances are ignored", async () => {
    const h = harness();
    const call = await h.begin();
    for (const text of ["", "a", " . ", "(кашель)"]) await h.manager.utterance(call.id, speech(text), "audio/wav");
    assert.deepEqual(h.calls(), []);
    assert.deepEqual(h.transcript(call.id), [["agent", "Да, слушаю."]]);
  });

  test("agentReply returns at once; the reply is spoken as ordered frames, then listening", async () => {
    const voice = scriptedVoice({ hold: true });
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Как дела?"), "audio/wav");
    await h.manager.agentReply(call.id, "Всё идёт по плану. Рассылка готова на **80%**! Осталось проверить тексты?");
    await waitFor(() => voice.held().length === 2);
    assert.deepEqual(h.replies(), []);
    voice.release();
    await h.manager.settled(call.id);
    const frames = h.audio();
    assert.deepEqual(frames.map((frame) => frame.seq), [1, 2, 3, 4]);
    assert.deepEqual(h.replies(), ["Всё идёт по плану.", "Рассылка готова на 80%!", "Осталось проверить тексты?"]);
    assert.ok(frames.every((frame) => frame.mime === "audio/mpeg" && frame.callId === call.id));
    assert.deepEqual(h.phases().slice(3), ["thinking", "speaking", "listening"]);
    const lastAudio = h.log.findLastIndex((entry) => entry.kind === "audio");
    const listening = h.log.findLastIndex((entry) => entry.kind === "broadcast" && entry.msg.phase === "listening");
    assert.ok(listening > lastAudio);
    assert.deepEqual(h.transcript(call.id).slice(1), [
      ["andrei", "Как дела?"],
      ["agent", "Всё идёт по плану. Рассылка готова на 80%! Осталось проверить тексты?"],
    ]);
    assert.deepEqual(h.lastSave()!.transcript, h.manager.get(call.id)!.transcript);
    assert.ok(h.voice.spoken.filter((line) => !FIXED.has(line.text)).every((line) => line.language === "ru"));
  });

  test("every answered utterance logs a call-turn event with where its time went", async () => {
    const voice = scriptedVoice({ hold: true });
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Как дела?", 40), "audio/wav");
    const sent = Date.now();
    const run = { runId: "run-1", requestedAt: new Date(sent).toISOString(), completedAt: new Date(sent + 30).toISOString() };
    await pause(60);
    await h.manager.agentReply(call.id, "Всё идёт по плану.", run);
    assert.equal(h.events("call-turn").length, 0, "logged when the first audio goes out, not before");
    await waitFor(() => voice.held().length === 1);
    await h.manager.utterance(call.id, speech("Ок"), "audio/wav");
    await pause(20);
    voice.release();
    await waitFor(() => h.events("call-turn").length === 1);
    const first = h.events("call-turn")[0]!;
    assert.equal(first.agentId, "heartbit");
    const d = first.detail as Record<string, number | string | null>;
    assert.deepEqual([d.callId, d.runId, d.outcome], [call.id, "run-1", "spoken"]);
    assert.ok((d.sttMs as number) >= 35, `stt ${d.sttMs}`);
    assert.ok((d.sendMs as number) >= 0);
    assert.equal(d.runMs, 30);
    assert.ok((d.noticeMs as number) >= 25, `notice ${d.noticeMs}`);
    assert.ok((d.ttsMs as number) >= 15, `tts ${d.ttsMs}`);
    assert.ok((d.totalMs as number) >= (d.sttMs as number) + (d.ttsMs as number));
    await h.manager.agentReply(call.id, "(silent)", null);
    await h.manager.settled(call.id);
    const second = h.events("call-turn")[1]!.detail;
    assert.deepEqual([second.outcome, second.runId, second.ttsMs, second.runMs], ["silent", null, null, null]);
  });

  test("while he speaks nothing is said over him; a reply that came meanwhile is dropped and the agent is told", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что с рассылкой?"), "audio/wav");
    h.manager.hearing(call.id);
    await h.manager.agentReply(call.id, "Рассылка готова.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), [], "held while he talks");
    await h.manager.utterance(call.id, speech("И ещё, проверь отчёты"), "audio/wav");
    assert.equal(h.calls()[1]!.text, `[Andrei · call]\n(he kept talking before your answer was said aloud, so it was not spoken, nor will it be: «Рассылка готова.». Answer his earlier words and these together, in one reply)\nИ ещё, проверь отчёты`);
    await h.manager.agentReply(call.id, "Готова, отчёты смотрю.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Готова, отчёты смотрю."]);
  });

  test("an early text held while he talks and then dropped logs its turn as dropped, not silent, with the run id of the send", async () => {
    const h = harness({ runId: (text) => (text.includes("Что с рассылкой?") ? "run-1" : "run-2") });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что с рассылкой?"), "audio/wav");
    h.manager.hearing(call.id);
    h.manager.agentInterim(call.id, "Рассылка готова.", "run-1");
    await h.manager.agentReply(call.id, "(silent)", { runId: "run-1", requestedAt: new Date().toISOString(), completedAt: new Date().toISOString() });
    assert.deepEqual(h.events("call-turn"), [], "its text still waits for him to stop");
    await h.manager.utterance(call.id, speech("И ещё, проверь отчёты"), "audio/wav");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), []);
    assert.deepEqual(h.events("call-turn").map((entry) => [entry.detail.runId, entry.detail.outcome]), [["run-1", "dropped"]]);
    assert.deepEqual(h.events("call-say"), [h.events("call-say")[0]], "only the greeting was spoken");
    h.manager.hearing(call.id);
    h.manager.agentInterim(call.id, "Отчёты в порядке.", "run-2");
    await h.manager.agentReply(call.id, "(silent)", { runId: "run-2", requestedAt: new Date().toISOString(), completedAt: new Date().toISOString() });
    h.manager.end(call.id);
    assert.deepEqual(h.events("call-turn").map((entry) => [entry.detail.runId, entry.detail.outcome]), [["run-1", "dropped"], ["run-2", "dropped"]], "a text still held when the call ends was not said either");
  });

  test("when he speaks while the agent thinks the screen says listening, and thinking again once his words are sent", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что с рассылкой?"), "audio/wav");
    assert.equal(h.phases().at(-1), "thinking");
    h.manager.hearing(call.id);
    assert.equal(h.phases().at(-1), "listening", "he is talking, so the agent is shown listening");
    await h.manager.utterance(call.id, speech("И ещё про отчёты"), "audio/wav");
    assert.equal(h.phases().at(-1), "thinking");
    h.manager.hearing(call.id);
    await h.manager.utterance(call.id, speech("м"), "audio/wav");
    assert.equal(h.phases().at(-1), "thinking", "a blip that was not speech returns to thinking");
  });

  test("speech that turns out to be nothing releases what was held", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Как дела?"), "audio/wav");
    h.manager.hearing(call.id);
    await h.manager.agentReply(call.id, "Всё хорошо.");
    await h.manager.utterance(call.id, speech("м"), "audio/wav");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Всё хорошо."]);
  });

  test("text the agent writes before its tools is spoken at once, and quiet() tells when the agent may speak on its own", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Запусти проверку"), "audio/wav");
    h.manager.agentInterim(call.id, "[[topic: checks]]\nДа, запускаю в фоне.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Да, запускаю в фоне."]);
    assert.equal(h.events("call-turn").length, 1, "the turn's time counts to its first spoken words");
    await h.manager.utterance(call.id, speech("И ещё одно"), "audio/wav");
    assert.equal(h.calls()[1]!.text, "[Andrei · call]\n(he heard you up to «Да, запускаю в фоне.»; nothing you wrote after that was said aloud, nor will it be. Answer what is still open of his earlier words and these together, in one reply)\nИ ещё одно");
    assert.equal(h.manager.quiet("heartbit"), false, "two turns are open");
    await h.manager.agentReply(call.id, "(silent)");
    await h.manager.agentReply(call.id, "Ок.");
    await h.manager.settled(call.id);
    h.manager.agentSays(call.id, "Кстати, проверка прошла.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Да, запускаю в фоне.", "Ок.", "Кстати, проверка прошла."]);
    assert.equal(h.manager.quiet("heartbit"), false, "not right after speaking");
  });

  test("a goodbye with [[hangup]] spoken before its turn has ended still ends the call; new words from him after it keep the call", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Всё, спасибо, спокойной ночи."), "audio/wav");
    h.manager.agentInterim(call.id, "[[template: none]]\n[[topic: x]]\nСпокойной ночи, выспись хорошо!\n[[hangup]]");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Спокойной ночи, выспись хорошо!"]);
    await waitFor(() => h.manager.get(call.id)!.status === "ended", 4000);
    assert.match(h.agent().at(-1)!.text, /You ended the call after your goodbye\./);
    const second = await h.begin("recapp");
    await h.manager.utterance(second.id, speech("Пока."), "audio/wav");
    h.manager.agentInterim(second.id, "Пока!\n[[hangup]]");
    await h.manager.settled(second.id);
    await h.manager.utterance(second.id, speech("Подожди, ещё вопрос."), "audio/wav");
    await pause(1500);
    assert.equal(h.manager.get(second.id)!.status, "active", "he said something new after the goodbye");
  });

  test("a [[hangup]] that comes alone, after its goodbye was handed over, ends the call once that is played, unless he speaks", async () => {
    const h = harness();
    for (const [agent, end] of [["heartbit", "reply"], ["recapp", "says"], ["heartbit", "speaks"]] as const) {
      const call = await h.begin(agent);
      await h.manager.utterance(call.id, speech("Всё, пока."), "audio/wav");
      h.manager.agentInterim(call.id, "Пока, до завтра!");
      if (end === "says") h.manager.agentSays(call.id, "[[hangup]]");
      else await h.manager.agentReply(call.id, "[[hangup]]");
      await h.manager.settled(call.id);
      assert.equal(h.manager.get(call.id)!.status, "active", "not before the goodbye has played");
      if (end === "speaks") {
        h.manager.hearing(call.id);
        await pause(1500);
        assert.equal(h.manager.get(call.id)!.status, "active");
      } else await waitFor(() => h.manager.get(call.id)!.status === "ended", 4000);
    }
    assert.deepEqual(h.replies(), Array(3).fill("Пока, до завтра!"));
  });

  test("an agent goodbye that ends with [[hangup]] ends the call after it was played, unless he speaks", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Всё, давай, удачи, пока"), "audio/wav");
    await h.manager.agentReply(call.id, "Пока!\n[[hangup]]");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Пока!"]);
    assert.equal(h.manager.get(call.id)!.status, "active", "not before the goodbye has played");
    await waitFor(() => h.manager.get(call.id)!.status === "ended", 4000);
    assert.equal(h.agent().at(-1)!.text, `[Andrei · call ended]\nYou ended the call after your goodbye. The call is over. ${CREW_MESSAGES.afterCall}`);
    assert.match(CREW_MESSAGES.afterCall, /\(silent\), or with one line about what is ready for him or needs him/);
    const second = await h.begin("recapp");
    await h.manager.utterance(second.id, speech("Пока"), "audio/wav");
    await h.manager.agentReply(second.id, "До связи. [[hangup]]");
    h.manager.hearing(second.id);
    await h.manager.settled(second.id);
    await pause(1500);
    assert.equal(h.manager.get(second.id)!.status, "active", "he started speaking, so the call stays");
  });

  test("speech streamed while he talks is transcribed live and committed at the utterance; a failed or unknown stream falls back to the full request", async () => {
    const base = scriptedVoice();
    const opened: { pushed: Buffer[]; closed: boolean; fail: boolean }[] = [];
    let batchCalls = 0;
    const voice = {
      ...base,
      async transcribe(audio: Buffer, mime: string) {
        batchCalls += 1;
        return base.transcribe(audio, mime);
      },
      liveTranscription() {
        const state = { pushed: [] as Buffer[], closed: false, fail: opened.length === 1 };
        opened.push(state);
        return {
          push: (pcm: Buffer) => state.pushed.push(pcm),
          commit: async () => {
            state.closed = true;
            if (state.fail) throw new Error("socket closed");
            return { text: Buffer.concat(state.pushed).toString("utf8"), language: "ru" };
          },
          close: () => {
            state.closed = true;
          },
        };
      },
    } as unknown as ScriptedVoice;
    const h = harness({ voice });
    const call = await h.begin();
    h.manager.streamAudio(call.id, "s1", Buffer.from("Что с "));
    h.manager.streamAudio(call.id, "s1", Buffer.from("рассылкой?"));
    await h.manager.utterance(call.id, speech("не это"), "audio/wav", "s1");
    assert.equal(opened.length, 1, "one live session per utterance");
    assert.equal(batchCalls, 0, "no full request when the live text came");
    assert.match(h.calls()[0]!.text, /\nЧто с рассылкой\?\n/);
    h.manager.streamAudio(call.id, "s2", Buffer.from("сломается"));
    await h.manager.utterance(call.id, speech("Запасной путь"), "audio/wav", "s2");
    assert.equal(batchCalls, 1);
    assert.match(h.calls()[1]!.text, /\nЗапасной путь$/);
    await h.manager.utterance(call.id, speech("Без потока"), "audio/wav", "unknown");
    assert.equal(batchCalls, 2);
    await h.manager.agentReply(call.id, "(silent)");
    await h.manager.agentReply(call.id, "(silent)");
    await h.manager.agentReply(call.id, "Ок.");
    await h.manager.settled(call.id);
    assert.equal(h.events("call-turn")[0]!.detail.stt, "live");
    h.manager.streamAudio(call.id, "s3", Buffer.from("брошено"));
    h.manager.end(call.id);
    assert.equal(opened.at(-1)!.closed, true, "an open stream is closed when the call ends");
  });

  test("a phrase cut off on a pause is recognised as unfinished: drawn-out vowels, fillers, dashes, a trailing conjunction without a full stop, or Scribe's own turn probability", () => {
    for (const text of ["Ладно, я в целом тебя набрал вот для чего. Мыыы...", "Яяя уже скоро пойду спать, иии нужно, короче, на ночь поставить, э-э-э...", "Работу пооо--", "Вооот", "И потом мы пойдём по", "Ну значит э-э-э", "Ну и"]) assert.equal(unfinished(text), true, text);
    for (const text of ["Это первый баг, записывай.", "Как дела?", "Улучшать его.", "Окей", "Что с рассылкой", "Объясни, что это значит.", "Вот.", "Что это?"]) assert.equal(unfinished(text), false, text);
    assert.equal(unfinished("Кру.", 0.1), true, "Scribe says the turn goes on");
    assert.equal(unfinished("Работу по--", 0.9), false, "Scribe says the turn is over");
    assert.equal(joinPieces("на ночь поставить, э-э-э...", "работу по улучшению."), "на ночь поставить, э-э-э работу по улучшению.");
    assert.equal(joinPieces("Работу пооо--", "кру."), "Работу пооо кру.");
  });

  test("words that went into the running turn wait for no answer of their own: after that turn's answer the call listens again", async () => {
    const h = harness({ merged: (text) => text.includes("два раза") });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Окей, во-первых, баг."), "audio/wav");
    await h.manager.utterance(call.id, speech("Ты мне отвечаешь два раза."), "audio/wav");
    assert.equal(h.calls().length, 2);
    await h.manager.agentReply(call.id, "Записал.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Записал."]);
    assert.equal(h.phases().at(-1), "listening", "no turn is left waiting for an answer that never comes");
  });

  test("a phrase whose text comes after he started talking again waits for him and is never sent or answered over him", async () => {
    const h = harness();
    const call = await h.begin();
    const first = h.manager.utterance(call.id, speech("Короче, у меня жалобы пооо, э-э-э-", 60), "audio/wav");
    await pause(10);
    h.manager.hearing(call.id);
    await first;
    await pause(2300);
    assert.equal(h.calls().length, 0, "he is still talking, so the cut-off phrase keeps waiting past the usual 1.8 s");
    const second = h.manager.utterance(call.id, speech("а-а-а, отклику. Анимация птицы тормозит.", 60), "audio/wav");
    await pause(10);
    h.manager.hearing(call.id);
    await second;
    assert.equal(h.calls().length, 0, "a phrase that looks finished also waits while he goes on");
    await h.manager.utterance(call.id, speech("В приложении на айфоне."), "audio/wav");
    assert.equal(h.calls().length, 1);
    assert.match(h.calls()[0]!.text, /\nКороче, у меня жалобы пооо, э-э-э а-а-а, отклику\. Анимация птицы тормозит\. В приложении на айфоне\.\n/);
    assert.deepEqual(h.events("call-speech").map((entry) => entry.detail.kind), ["hearing", "held-talking", "hearing", "held-talking"]);
  });

  test("an answer that comes while a piece of his speech waits for its rest is not said before the piece reached the agent: one answer to all of it", async () => {
    for (const noise of [false, true]) {
      const h = harness({ runId: (text) => (text.includes("второе") ? "run-2" : "run-1") });
      const run = (runId: string) => ({ runId, requestedAt: new Date().toISOString(), completedAt: null });
      const call = await h.begin();
      await h.manager.utterance(call.id, speech("Первое готово?"), "audio/wav");
      await h.manager.utterance(call.id, speech("И ещё второе, э-э-э..."), "audio/wav");
      h.manager.agentInterim(call.id, "Первое готово.", "run-1", "m1");
      await h.manager.settled(call.id);
      assert.deepEqual(h.replies(), []);
      assert.equal(h.manager.quiet("heartbit"), false);
      if (noise) {
        h.manager.hearing(call.id);
        await h.manager.utterance(call.id, speech("м"), "audio/wav");
      }
      await waitFor(() => h.calls().length === 2, 4000);
      await h.manager.settled(call.id);
      assert.deepEqual(h.replies(), [], "neither when the piece goes out");
      assert.match(h.calls()[1]!.text, /was not spoken, nor will it be: «Первое готово\.»\. Answer his earlier words and these together, in one reply\)\nИ ещё второе, э-э-э\.\.\.$/);
      await h.manager.agentReply(call.id, "Первое готово, второе завтра.", run("run-2"), "m2");
      await h.manager.settled(call.id);
      assert.deepEqual(h.replies(), ["Первое готово, второе завтра."]);
    }
  });

  test("a held piece goes to the agent at a hard limit, however often something that sounds like speech starts again", async () => {
    const h = harness({ holdMaxMs: 400 });
    const call = await h.begin();
    const sounds = async (text: string) => {
      const heard = h.manager.utterance(call.id, speech(text, 60), "audio/wav");
      await pause(10);
      h.manager.hearing(call.id);
      await heard;
    };
    h.manager.hearing(call.id);
    await sounds("Проверь отчёты");
    const since = Date.now();
    while (h.calls().length === 0 && Date.now() - since < 3000) await sounds("м");
    assert.ok(Date.now() - since < 1500, `sent after ${Date.now() - since} ms`);
    assert.match(h.calls()[0]!.text, /\nПроверь отчёты\n/);
    assert.equal(h.phases().at(-1), "listening", "something still sounds");
  });

  test("a held piece whose limit ends while his next words are being transcribed goes before them, in one message", async () => {
    const h = harness({ holdMaxMs: 150 });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Проверь отчёты и"), "audio/wav");
    h.manager.hearing(call.id);
    await h.manager.utterance(call.id, speech("письма.", 400), "audio/wav");
    await h.manager.settled(call.id);
    assert.equal(h.calls().length, 1);
    assert.match(h.calls()[0]!.text, /\nПроверь отчёты и письма\.\n/);
  });

  test("an answer cut before its first sound waits like one that comes while he talks: after mere noise it is said, once, and before his words it is named as not said", async () => {
    for (const again of [1, 2]) {
      const voice = scriptedVoice({ hold: true });
      const h = harness({ voice });
      const call = await h.begin();
      await h.manager.utterance(call.id, speech("Что с тестами?"), "audio/wav");
      await h.manager.agentReply(call.id, "Тесты зелёные.");
      await waitFor(() => voice.held().length === 1);
      for (let index = 0; index < again; index += 1) h.manager.bargeIn(call.id);
      voice.release();
      await h.manager.utterance(call.id, speech("м"), "audio/wav");
      await h.manager.settled(call.id);
      assert.deepEqual(h.replies(), ["Тесты зелёные."]);
      assert.deepEqual(h.transcript(call.id).at(-1), ["agent", "Тесты зелёные."]);
    }
    const voice = scriptedVoice({ hold: true });
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что с тестами?"), "audio/wav");
    await h.manager.agentReply(call.id, "Тесты зелёные.");
    await waitFor(() => voice.held().length === 1);
    h.manager.hearing(call.id);
    voice.release();
    await h.manager.settled(call.id);
    await h.manager.utterance(call.id, speech("А релиз?"), "audio/wav");
    assert.equal(h.calls()[1]!.text, "[Andrei · call]\n(he kept talking before your answer was said aloud, so it was not spoken, nor will it be: «Тесты зелёные.». Answer his earlier words and these together, in one reply)\nА релиз?");
  });

  describe("his audio stops in the middle of a phrase", () => {
    const live = (fails: (stream: number) => boolean = () => false) => {
      const base = scriptedVoice();
      let opened = 0;
      return {
        ...base,
        liveTranscription() {
          const parts: Buffer[] = [];
          const stream = (opened += 1);
          return {
            push: (pcm: Buffer) => void parts.push(pcm),
            commit: async () => {
              if (fails(stream)) throw new Error("no text");
              return { text: Buffer.concat(parts).toString("utf8").trim(), language: "ru" };
            },
            close: () => {},
          };
        },
      } as unknown as ScriptedVoice;
    };

    test("the phrase still ends in the app, with its whole recording: nothing goes twice, and nothing is lost when Crew could not transcribe the first part", async () => {
      for (const failed of [false, true]) {
        const h = harness({ voice: live((stream) => failed && stream === 1), online: async () => true });
        const call = await h.begin();
        h.manager.hearing(call.id);
        h.manager.streamAudio(call.id, "s1", Buffer.from("Проверь отчёты"));
        if (failed) await waitFor(() => h.said().some((text) => text.startsWith("Не расслышал")), 5000);
        else await waitFor(() => h.calls().length === 1, 5000);
        h.manager.streamAudio(call.id, "s1", Buffer.from(failed ? "за ноябрь." : "  "));
        await h.manager.utterance(call.id, speech("Проверь отчёты за ноябрь."), "audio/wav", "s1");
        await h.manager.settled(call.id);
        assert.equal(h.calls().length, 1);
        assert.match(h.calls()[0]!.text, failed ? /\nПроверь отчёты за ноябрь\.\n/ : /\nПроверь отчёты\n/);
      }
    });

    test("muted by an app that says nothing of it: what he had said goes to the agent at once, also when it looks unfinished", async () => {
      const h = harness({ voice: live(), online: async () => true });
      const call = await h.begin();
      h.manager.hearing(call.id);
      h.manager.streamAudio(call.id, "s1", Buffer.from("Проверь отчёты и"));
      const since = Date.now();
      await waitFor(() => h.calls().length === 1, 5000);
      assert.ok(Date.now() - since < 3500, "without the wait for an unfinished phrase");
      assert.match(h.calls()[0]!.text, /\nПроверь отчёты и\n/);
      assert.equal(h.phases().at(-1), "thinking");
    });

    test("he speaks again before Crew noticed: both parts are one message", async () => {
      const h = harness({ voice: live(), online: async () => true });
      const call = await h.begin();
      h.manager.hearing(call.id);
      h.manager.streamAudio(call.id, "s1", Buffer.from("Проверь отчёты"));
      await pause(300);
      h.manager.hearing(call.id);
      h.manager.streamAudio(call.id, "s2", Buffer.from("за ноябрь."));
      await h.manager.utterance(call.id, speech("за ноябрь."), "audio/wav", "s2");
      assert.equal(h.calls().length, 1);
      assert.match(h.calls()[0]!.text, /\nПроверь отчёты за ноябрь\.\n/);
      await pause(2600);
      assert.equal(h.calls().length, 1);
    });

    test("the network stalls: nothing is cut, however long it takes, and the phrase arrives whole", async () => {
      const h = harness({ voice: live(), online: async () => false });
      const call = await h.begin();
      h.manager.clientBound(call.id);
      await h.manager.utterance(call.id, speech("Сначала релиз и"), "audio/wav");
      h.manager.hearing(call.id);
      h.manager.streamAudio(call.id, "s1", Buffer.from("проверь отчёты "));
      await pause(4500);
      assert.equal(h.calls().length, 0);
      assert.equal(h.phases().at(-1), "listening");
      h.manager.streamAudio(call.id, "s1", Buffer.from("за ноябрь."));
      await h.manager.utterance(call.id, speech("за ноябрь."), "audio/wav", "s1");
      assert.equal(h.calls().length, 1);
      assert.match(h.calls()[0]!.text, /\nСначала релиз и проверь отчёты за ноябрь\.\n/);
    });

    test("the call moved to another socket in the middle of a phrase: the silence there does not end it, and the app sends it whole", async () => {
      const h = harness({ voice: live(), online: async () => true });
      const call = await h.begin();
      h.manager.hearing(call.id);
      h.manager.streamAudio(call.id, "s1", Buffer.from("Проверь отчёты "));
      h.manager.clientBound(call.id, true);
      await pause(2600);
      assert.equal(h.calls().length, 0);
      await h.manager.utterance(call.id, speech("Проверь отчёты за ноябрь."), "audio/wav");
      assert.equal(h.calls().length, 1);
      assert.match(h.calls()[0]!.text, /\nПроверь отчёты за ноябрь\.\n/);
    });

    test("the rest still comes after Crew ended the phrase: it gets one answer with it", async () => {
      const h = harness({ voice: live(), online: async () => true, runId: (text) => (text.includes("Проверь") ? "run-1" : "run-2") });
      const run = (runId: string) => ({ runId, requestedAt: new Date().toISOString(), completedAt: null });
      const call = await h.begin();
      h.manager.hearing(call.id);
      h.manager.streamAudio(call.id, "s1", Buffer.from("Проверь отчёты"));
      await waitFor(() => h.calls().length === 1, 5000);
      h.manager.streamAudio(call.id, "s1", Buffer.from("за ноябрь."));
      assert.equal(h.phases().at(-1), "listening");
      await h.manager.agentReply(call.id, "Смотрю все отчёты.", run("run-1"), "m1");
      await h.manager.utterance(call.id, speech("Проверь отчёты за ноябрь."), "audio/wav", "s1");
      assert.match(h.calls()[1]!.text, /«Смотрю все отчёты\.»\. Answer his earlier words and these together, in one reply\)\nза ноябрь\.$/);
      await h.manager.agentReply(call.id, "Смотрю отчёты за ноябрь.", run("run-2"), "m2");
      await h.manager.settled(call.id);
      assert.deepEqual(h.replies(), ["Смотрю отчёты за ноябрь."]);
    });

    test("an app that says he muted: a phrase that looks unfinished goes at once, and speech that came to nothing lets the answer be said", async () => {
      const h = harness();
      const call = await h.begin();
      h.manager.hearing(call.id);
      const said = h.manager.utterance(call.id, speech("Проверь отчёты и", 60), "audio/wav");
      h.manager.muted(call.id);
      await said;
      await h.manager.settled(call.id);
      assert.match(h.calls()[0]!.text, /\nПроверь отчёты и\n/);
      h.manager.hearing(call.id);
      await h.manager.agentReply(call.id, "Проверил.");
      assert.deepEqual(h.replies(), []);
      h.manager.muted(call.id);
      await h.manager.settled(call.id);
      assert.deepEqual(h.replies(), ["Проверил."]);
      h.manager.muted(call.id);
      await h.manager.settled(call.id);
      assert.equal(h.calls().length, 1, "with nothing said it only mutes");
    });
  });

  test("an answer that comes while his next phrase is still being transcribed is not spoken over him", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что с рассылкой?"), "audio/wav");
    h.manager.hearing(call.id);
    const next = h.manager.utterance(call.id, speech("И отчёты.", 60), "audio/wav");
    await pause(10);
    h.manager.hearing(call.id);
    await next;
    await h.manager.agentReply(call.id, "Рассылка готова.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), [], "he is talking again, so the answer waits");
    await h.manager.utterance(call.id, speech("Всё."), "audio/wav");
    assert.equal(h.calls().length, 2);
    assert.match(h.calls()[1]!.text, /\nИ отчёты\. Всё\.$/);
  });

  test("speech the page reports while the agent is starting to speak stops the agent, as a barge-in", async () => {
    const voice = streamingVoice({ manual: true });
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что нового?"), "audio/wav");
    await h.manager.agentReply(call.id, "Новостей две. Первая хорошая.");
    await waitFor(() => voice.stream("Новостей две.") !== undefined);
    voice.stream("Новостей две.")!.push(1);
    await waitFor(() => h.replies().length === 1);
    h.manager.hearing(call.id);
    voice.stream("Новостей две.")!.push(1);
    voice.stream("Новостей две.")!.end();
    await pause(30);
    voice.stream("Первая хорошая.")?.push(1);
    voice.stream("Первая хорошая.")?.end();
    await h.manager.settled(call.id);
    assert.equal(h.replies().length, 1, "nothing more is sent after his speech began");
    assert.equal(h.stops().length, 1, "the page is told to stop playing");
    assert.match(h.transcript(call.id).at(-1)![1], /interrupted/);
    assert.deepEqual(h.events("call-speech").map((entry) => entry.detail.kind), ["hearing-while-speaking"]);
  });

  test("words he adds before the agent said anything replace its earlier answer: only the answer to everything is spoken", async () => {
    const h = harness({ runId: (text) => (text.includes("Потом") ? "run-a" : "run-b") });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Потом, ключ он сам даст."), "audio/wav");
    await h.manager.utterance(call.id, speech("Вот, поэтому это потом."), "audio/wav");
    assert.match(h.calls()[1]!.text, /nothing you wrote for his earlier words was said aloud/);
    await h.manager.agentReply(call.id, "Залито в GitHub, ключ Ваня даст сам.", { runId: "run-a", requestedAt: new Date().toISOString(), completedAt: null });
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), [], "the earlier answer waits for the one that covers his later words too");
    await h.manager.agentReply(call.id, "Залито в GitHub. Ключ потом, дальше дизайн?", { runId: "run-b", requestedAt: new Date().toISOString(), completedAt: null });
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Залито в GitHub.", "Ключ потом, дальше дизайн?"]);
    assert.deepEqual(h.events("call-turn").map((entry) => [entry.detail.runId, entry.detail.outcome]), [["run-a", "replaced"], ["run-b", "spoken"]]);
    assert.equal(h.phases().at(-1), "listening");
  });

  test("when his added words were folded into the earlier answer, that answer is spoken: a quiet placeholder run, words merged into the running turn, or a failed send", async () => {
    const quiet = harness({ runId: (text) => (text.includes("Первое") ? "run-a" : "run-b") });
    let call = await quiet.begin();
    await quiet.manager.utterance(call.id, speech("Первое."), "audio/wav");
    await quiet.manager.utterance(call.id, speech("И второе."), "audio/wav");
    await quiet.manager.agentReply(call.id, "Отвечаю на оба.", { runId: "run-a", requestedAt: new Date().toISOString(), completedAt: null });
    await quiet.manager.settled(call.id);
    assert.deepEqual(quiet.replies(), []);
    await quiet.manager.agentReply(call.id, "(silent)", { runId: "run-b", requestedAt: new Date().toISOString(), completedAt: null });
    await quiet.manager.settled(call.id);
    assert.deepEqual(quiet.replies(), ["Отвечаю на оба."], "the later run said nothing, so the earlier answer is the answer");
    assert.equal(quiet.phases().at(-1), "listening");

    const early = harness({ runId: (text) => (text.includes("Первое") ? "run-a" : "run-b") });
    call = await early.begin();
    await early.manager.utterance(call.id, speech("Первое."), "audio/wav");
    await early.manager.utterance(call.id, speech("И второе."), "audio/wav");
    await early.manager.agentReply(call.id, "(silent)", { runId: "run-b", requestedAt: new Date().toISOString(), completedAt: null });
    await early.manager.agentReply(call.id, "Отвечаю на оба.", { runId: "run-a", requestedAt: new Date().toISOString(), completedAt: null });
    await early.manager.settled(call.id);
    assert.deepEqual(early.replies(), ["Отвечаю на оба."], "the same when the placeholder ends first");

    const merged = harness({ merged: (text) => text.includes("второе") });
    call = await merged.begin();
    await merged.manager.utterance(call.id, speech("Первое."), "audio/wav");
    await merged.manager.utterance(call.id, speech("И второе."), "audio/wav");
    await merged.manager.agentReply(call.id, "Отвечаю на оба.");
    await merged.manager.settled(call.id);
    assert.deepEqual(merged.replies(), ["Отвечаю на оба."]);

    const failed = harness({ failSendOf: (text) => text.includes("второе"), sendDelayMs: 30 });
    call = await failed.begin();
    await failed.manager.utterance(call.id, speech("Первое."), "audio/wav");
    const second = failed.manager.utterance(call.id, speech("И второе."), "audio/wav");
    await pause(5);
    await failed.manager.agentReply(call.id, "Ответ на первое.");
    await second;
    await failed.manager.settled(call.id);
    assert.deepEqual(failed.replies(), ["Ответ на первое."], "his later words never reached the agent, so the earlier answer stands");
  });

  test("an early text of the later run is matched to it by run id and replaces the earlier answer at once", async () => {
    const h = harness({ runId: (text) => (text.includes("Первое") ? "run-a" : "run-b") });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Первое."), "audio/wav");
    await h.manager.utterance(call.id, speech("И второе."), "audio/wav");
    h.manager.agentInterim(call.id, "Понял оба, смотрю.", "run-b");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Понял оба, смотрю."]);
    await h.manager.agentReply(call.id, "Ответ на первое.", { runId: "run-a", requestedAt: new Date().toISOString(), completedAt: null });
    await h.manager.agentReply(call.id, "(silent)", { runId: "run-b", requestedAt: new Date().toISOString(), completedAt: null });
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Понял оба, смотрю."], "the stale answer to the first words is not spoken after the newer one");
  });

  test("the greeting is skipped when the agent already started answering, and waits while he talks", async () => {
    let ready!: () => void;
    const h = harness({ prepareCall: () => new Promise<void>((resolve) => (ready = resolve)) });
    const call = h.manager.start("heartbit");
    h.manager.clientBound(call.id);
    await h.manager.utterance(call.id, speech("Алло"), "audio/wav");
    h.manager.agentInterim(call.id, "Привет, есть три темы.");
    await waitFor(() => h.replies().length === 1);
    ready();
    await h.manager.settled(call.id);
    assert.deepEqual(h.said(), ["Привет, есть три темы."], "no «Да, слушаю.» after the agent's own first words");
    let go!: () => void;
    const held = harness({ prepareCall: () => new Promise<void>((resolve) => (go = resolve)) });
    const second = held.manager.start("heartbit");
    held.manager.clientBound(second.id);
    held.manager.hearing(second.id);
    await waitFor(() => typeof go === "function");
    go();
    await held.manager.settled(second.id);
    assert.deepEqual(held.said(), [], "not over his words");
    await held.manager.utterance(second.id, speech("м"), "audio/wav");
    await held.manager.settled(second.id);
    assert.deepEqual(held.said(), ["Да, слушаю."]);
  });

  test("an unfinished phrase waits for its continuation and goes to the agent once, as one message", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Нужно, короче, на ночь поставить, э-э-э..."), "audio/wav");
    assert.equal(h.calls().length, 0, "held: it looks cut off");
    h.manager.hearing(call.id);
    await pause(2200);
    assert.equal(h.calls().length, 0, "he is speaking again, so it keeps waiting");
    await h.manager.utterance(call.id, speech("Работу пооо--"), "audio/wav");
    h.manager.hearing(call.id);
    await h.manager.utterance(call.id, speech("по улучшению приложения."), "audio/wav");
    assert.equal(h.calls().length, 1);
    assert.equal(h.calls()[0]!.text, `[Andrei · call]\n(he just called you)\nНужно, короче, на ночь поставить, э-э-э Работу пооо по улучшению приложения.\n${CALL_LINE}`);
    assert.deepEqual(h.transcript(call.id).slice(1), [["andrei", "Нужно, короче, на ночь поставить, э-э-э Работу пооо по улучшению приложения."]]);
  });

  test("text he types during the call reaches the agent as his call words, marked as typed, at once even when it looks cut off, and joins a phrase held as unfinished", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.typed(call.id, "  Скинь ссылку на сборку, и ещё...  ");
    assert.equal(h.calls().length, 1, "typed text is never held as unfinished");
    assert.equal(h.calls()[0]!.text, `[Andrei · call]\n(he just called you)\n(he typed this in the call instead of saying it)\nСкинь ссылку на сборку, и ещё...\n${CALL_LINE}`);
    assert.equal(h.calls()[0]!.callId, call.id);
    await h.manager.agentReply(call.id, "Скинул.");
    await h.manager.utterance(call.id, speech("Нужно, короче, на ночь поставить, э-э-э..."), "audio/wav");
    assert.equal(h.calls().length, 1, "the spoken phrase is held: it looks cut off");
    await h.manager.typed(call.id, "сборку в TestFlight");
    assert.equal(h.calls().length, 2);
    assert.equal(h.calls()[1]!.text, `[Andrei · call]\n(he said the first part and typed the rest in the call)\nНужно, короче, на ночь поставить, э-э-э сборку в TestFlight`);
    assert.deepEqual(h.transcript(call.id).filter(([who]) => who === "andrei"), [
      ["andrei", "Скинь ссылку на сборку, и ещё..."],
      ["andrei", "Нужно, короче, на ночь поставить, э-э-э сборку в TestFlight"],
    ]);
    await h.manager.typed(call.id, "   ");
    assert.equal(h.calls().length, 2, "blank text is ignored");
    h.manager.end(call.id);
    await h.manager.typed(call.id, "после конца");
    assert.equal(h.calls().length, 2, "nothing after the call ended");
  });

  test("an unfinished phrase with no continuation goes after a short wait; one he leaves behind on hanging up reaches the agent with the call end", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Я тебя набрал вот для чего. Мыыы..."), "audio/wav");
    assert.equal(h.calls().length, 0);
    await waitFor(() => h.calls().length === 1, 4000);
    assert.match(h.calls()[0]!.text, /\nЯ тебя набрал вот для чего\. Мыыы\.\.\.\n/);
    await h.manager.agentReply(call.id, "Слушаю.");
    await h.manager.settled(call.id);
    await h.manager.utterance(call.id, speech("И ещё, короче, э-э-э..."), "audio/wav");
    h.manager.end(call.id);
    const ended = h.agent().at(-1)!;
    assert.match(ended.text, /^\[Andrei · call ended\]\nHis last words before the call ended, unanswered: «И ещё, короче, э-э-э\.\.\.»\n/);
    assert.equal(h.calls().length, 1, "the cut-off words were not sent as a call turn after the end");
  });

  test("he speaks and hangs up at once: the call ends at once, and what was still being recognised reaches the agent with the call end, in the transcript too", async () => {
    for (const recording of [true, false]) {
      const h = harness({
        voice: {
          ...scriptedVoice(),
          liveTranscription() {
            const parts: Buffer[] = [];
            return {
              push: (pcm: Buffer) => void parts.push(pcm),
              commit: async () => {
                await pause(60);
                return { text: Buffer.concat(parts).toString("utf8"), language: "ru" };
              },
              close: () => {},
            };
          },
        } as unknown as ScriptedVoice,
      });
      const call = await h.begin();
      h.manager.hearing(call.id);
      if (recording) void h.manager.utterance(call.id, speech("Поставь сборку на ночь.", 60), "audio/wav");
      else h.manager.streamAudio(call.id, "s1", Buffer.from("Поставь сборку на ночь."));
      h.manager.end(call.id);
      assert.equal(h.manager.get(call.id)!.status, "ended");
      assert.deepEqual(h.agent(), []);
      await waitFor(() => h.agent().length === 1);
      assert.match(h.agent()[0]!.text, /^\[Andrei · call ended\]\nHis last words before the call ended, unanswered: «Поставь сборку на ночь\.»\n.*The call is over\./);
      assert.ok(h.transcript(call.id).some(([who, text]) => who === "andrei" && text === "Поставь сборку на ночь."));
      await pause(120);
      assert.equal(h.agent().length, 1);
    }
  });

  test("the recognition of his last words hangs: the agent hears of the end after five seconds, and the words follow when they come", async (t) => {
    const h = harness();
    const call = await h.begin();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    void h.manager.utterance(call.id, speech("Поставь сборку на ночь.", 9000), "audio/wav");
    h.manager.end(call.id);
    await settle();
    t.mock.timers.tick(4999);
    await settle();
    assert.deepEqual(h.agent(), []);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(h.agent().length, 1);
    assert.doesNotMatch(h.agent()[0]!.text, /last words/);
    t.mock.timers.tick(4000);
    await settle();
    assert.deepEqual(h.agent().slice(1).map(({ text }) => text), ["[Andrei · call ended]\nHis last words before the call ended, unanswered: «Поставь сборку на ночь.»"]);
  });

  test("a live transcript Scribe marks as unfinished is held even without textual signs", async () => {
    const base = scriptedVoice();
    const voice = {
      ...base,
      liveTranscription() {
        const parts: Buffer[] = [];
        return {
          push: (pcm: Buffer) => parts.push(pcm),
          commit: async () => ({ text: Buffer.concat(parts).toString("utf8"), language: "ru", turnProbability: 0.05 }),
          close: () => {},
        };
      },
    } as unknown as ScriptedVoice;
    const h = harness({ voice });
    const call = await h.begin();
    h.manager.streamAudio(call.id, "s1", Buffer.from("Кру."));
    await h.manager.utterance(call.id, speech("Кру."), "audio/wav", "s1");
    assert.equal(h.calls().length, 0);
    h.manager.hearing(call.id);
    await h.manager.utterance(call.id, speech("Улучшать его."), "audio/wav");
    assert.match(h.calls()[0]!.text, /\nКру\. Улучшать его\.\n/);
  });

  test("the spoken language: English text in English, Ukrainian only with Ukrainian letters", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("What is going on?"), "audio/wav");
    await h.manager.agentReply(call.id, "The mailing is ready.");
    await h.manager.utterance(call.id, speech("А по-русски?"), "audio/wav");
    await h.manager.agentReply(call.id, "Привіт, усе готово.");
    await h.manager.agentReply(call.id, "Привет, всё готово.");
    await h.manager.settled(call.id);
    assert.deepEqual(
      h.voice.spoken.filter((line) => !FIXED.has(line.text)),
      [
        { text: "The mailing is ready.", language: "en" },
        { text: "Привіт, усе готово.", language: "uk" },
        { text: "Привет, всё готово.", language: "ru" },
      ],
    );
  });

  test("a (silent) reply speaks nothing and returns to listening", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Ок, понял"), "audio/wav");
    await h.manager.agentReply(call.id, "  (silent) ");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), []);
    await h.manager.utterance(call.id, speech("Угу"), "audio/wav");
    await h.manager.agentReply(call.id, "[[topic: general]]\nHe is just agreeing.\n\n( Silent )");
    h.manager.agentSays(call.id, "Nothing new for him.\n(silent)");
    h.manager.agentInterim(call.id, "(silent)\nStill thinking.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), [], "a thought written before or after (silent) is not spoken");
    assert.equal(h.phases().at(-1), "listening");
    assert.deepEqual(h.transcript(call.id).map(([who]) => who), ["agent", "andrei", "andrei"]);
  });

  test("when his words land in a turn busy with something else or wait behind one, Crew says once that the agent is there, in the language of the call; an ordinary slow turn gets no line", async () => {
    const RU = "Секунду, я тут, доделываю одно дело.";
    const h = harness({ fillerDelayMs: 60, busy: (text) => !text.includes("тесты"), merged: (text) => !text.includes("тесты"), into: "report" });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что там по статусу?"), "audio/wav");
    await pause(20);
    assert.deepEqual(h.said(), ["Да, слушаю."], "not at once");
    await waitFor(() => h.said().includes(RU));
    assert.ok(existsSync(cachePath(h.home, h.voice, RU, "ru")));
    assert.deepEqual(h.transcript(call.id).at(-1), ["agent", RU], "spoken is shown");
    await h.manager.settled(call.id);
    assert.equal(h.phases().at(-1), "thinking", "the answer is still owed");
    await h.manager.utterance(call.id, speech("Wait. Es."), "audio/wav");
    await pause(150);
    assert.equal(h.said().filter((text) => text === RU).length, 1, "once, however long it takes");
    h.manager.agentInterim(call.id, "Статус зелёный.", "report");
    await h.manager.settled(call.id);
    await h.manager.utterance(call.id, speech("А что с релизом?"), "audio/wav");
    await waitFor(() => h.said().filter((text) => text === RU).length === 2);
    await h.manager.agentReply(call.id, "Готов.", { runId: "report", requestedAt: new Date().toISOString(), completedAt: null });
    await h.manager.settled(call.id);
    await h.manager.utterance(call.id, speech("Ладно, а тесты?"), "audio/wav");
    await pause(150);
    assert.deepEqual(h.said(), ["Да, слушаю.", RU, "Статус зелёный.", RU, "Готов."], "a slow turn of his own words stays without a line");

    const english = harness({ fillerDelayMs: 30, busy: () => true });
    const second = await english.begin();
    await english.manager.utterance(second.id, speech("What is the status?"), "audio/wav");
    await waitFor(() => english.said().includes("One second, I'm here, just finishing something."));
  });

  test("no line when the answer comes before the delay, after a (silent) reply, or over his words", async () => {
    const h = harness({ fillerDelayMs: 60, busy: () => true });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Как дела?"), "audio/wav");
    await h.manager.agentReply(call.id, "Хорошо.");
    await h.manager.utterance(call.id, speech("Понял, спасибо"), "audio/wav");
    await h.manager.agentReply(call.id, "(silent)");
    await pause(120);
    assert.deepEqual(h.said(), ["Да, слушаю.", "Хорошо."]);
    await h.manager.utterance(call.id, speech("А тесты как?"), "audio/wav");
    h.manager.hearing(call.id);
    await pause(120);
    assert.equal(h.said().length, 2, "he is talking");
    await h.manager.utterance(call.id, speech("м"), "audio/wav");
    await waitFor(() => h.said().length === 3);
    assert.equal(h.said()[2], "Секунду, я тут, доделываю одно дело.", "it comes once he has stopped");

    const noisy = harness({ fillerDelayMs: 100, busy: () => true });
    const other = await noisy.begin();
    await noisy.manager.utterance(other.id, speech("А тесты как?"), "audio/wav");
    await pause(40);
    noisy.manager.hearing(other.id);
    await noisy.manager.utterance(other.id, Buffer.from("FAKE+150:м"), "audio/wav");
    await waitFor(() => noisy.said().includes("Секунду, я тут, доделываю одно дело."));
  });

  test("a bare «алё» while an answer is owed does not disturb the agent: a finished answer that waited is said, otherwise Crew says it is there; the agent hears of it with his next words", async () => {
    for (const text of ["Алё!", "Алло, алло?", "Ты тут?", "Алё, ты меня слышишь?", "Alo.", "Hello?", "Can you hear me?"]) assert.equal(callsOut(text), true, text);
    for (const text of ["Алё, что по статусу?", "Да", "Ты тут главный?", "Hello, any news?", "Слушай", "Алё, хватит", ""]) assert.equal(callsOut(text), false, text);
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Алё!"), "audio/wav");
    assert.match(h.calls()[0]!.text, /\nАлё!\n/, "nothing is owed yet, so it is an ordinary first word");
    h.manager.hearing(call.id);
    await h.manager.agentReply(call.id, "Слушаю, всё зелёное.");
    await h.manager.utterance(call.id, speech("Ты тут?"), "audio/wav");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said(), ["Да, слушаю.", "Слушаю, всё зелёное."], "the answer that waited is said, not dropped");
    assert.equal(h.calls().length, 1);

    await h.manager.utterance(call.id, speech("Что с отчётами?"), "audio/wav");
    assert.equal(h.calls()[1]!.text, "[Andrei · call]\n(while he waited he called out «Ты тут?»; Crew did not pass it on at once)\nЧто с отчётами?");
    await h.manager.utterance(call.id, speech("Алло?"), "audio/wav");
    await h.manager.utterance(call.id, speech("Алло, ты тут?"), "audio/wav");
    await h.manager.settled(call.id);
    assert.equal(h.calls().length, 2, "the agent is not cut off by it");
    assert.deepEqual(h.said().slice(2), ["Секунду, я тут."], "at once, but not again within seconds");
    assert.equal(h.phases().at(-1), "thinking");
    await h.manager.utterance(call.id, speech("Алло, хватит молчать"), "audio/wav");
    assert.match(h.calls()[2]!.text, /he called out «Алло\? Алло, ты тут\?»; Crew did not pass it on at once\)\nАлло, хватит молчать$/, "anything more in it goes to the agent at once");

    await h.manager.utterance(call.id, speech("Алё"), "audio/wav");
    await h.manager.agentReply(call.id, "(silent)");
    await h.manager.agentReply(call.id, "(silent)");
    await waitFor(() => h.calls().length === 4);
    assert.match(h.calls()[3]!.text, /\nАлё$/, "when the owed answer never comes, the agent gets it after all");
  });

  test("while an answer is owed and he is silent the call stays in thinking: after a held piece, noise, speech that came to nothing without a word from the page, and past the time limit while the agent works", async () => {
    let working = true;
    const h = harness({ pendingTimeoutMs: 80, agentBusy: () => working, runId: () => "own", merged: (text) => text.includes("И ещё"), into: "own" });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что с рассылкой?"), "audio/wav");
    const phase = () => h.phases().at(-1);
    h.manager.hearing(call.id);
    assert.equal(phase(), "listening", "he speaks");
    await h.manager.utterance(call.id, speech("И ещё, э-э-э..."), "audio/wav");
    assert.equal(h.calls().length, 1, "held: it looks cut off");
    assert.equal(phase(), "thinking", "while the piece waits for its rest");
    h.manager.hearing(call.id);
    await h.manager.utterance(call.id, speech("м"), "audio/wav");
    assert.equal(phase(), "thinking", "after noise");
    await waitFor(() => h.calls().length === 2, 4000);

    h.manager.hearing(call.id);
    h.manager.streamAudio(call.id, "s1", Buffer.from("x"));
    assert.equal(phase(), "listening");
    await waitFor(() => phase() === "thinking", 4000);
    assert.equal(h.events("call-speech").at(-1)!.detail.kind, "gone", "his audio stopped and no phrase came, long past the time limit");
    h.manager.streamAudio(call.id, "s1", Buffer.from("x"));
    assert.equal(phase(), "listening", "the same speech goes on after a gap in the network");
    await h.manager.utterance(call.id, speech("м"), "audio/wav", "s1");
    assert.equal(phase(), "thinking");

    h.manager.hearing(call.id);
    h.manager.streamAudio(call.id, "s2", Buffer.from("x"));
    await h.manager.agentReply(call.id, "Готова.", { runId: "own", requestedAt: new Date().toISOString(), completedAt: null });
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), [], "he seems to be talking");
    await waitFor(() => h.replies().length === 1, 4000);

    await h.manager.settled(call.id);
    await h.manager.utterance(call.id, speech("А тесты?"), "audio/wav");
    await pause(200);
    assert.equal(phase(), "thinking");
    working = false;
    await waitFor(() => phase() === "listening");
  });

  test("first words that land in a running turn are owed an answer until that turn ends, also when T3 first gives them a run of their own", async () => {
    const run = (runId: string) => ({ runId, requestedAt: new Date().toISOString(), completedAt: null });
    for (const placeholder of [false, true]) {
      const h = harness(placeholder ? { runId: () => "own", busy: () => true } : { merged: () => true, into: "report", busy: () => true });
      const call = await h.begin();
      await h.manager.utterance(call.id, speech("Что по статусу?"), "audio/wav");
      if (placeholder) await h.manager.agentMerged(call.id, run("own"), "report");
      assert.equal(h.phases().at(-1), "thinking", `placeholder: ${placeholder}`);
      assert.equal(h.manager.quiet("heartbit"), false);
      await h.manager.utterance(call.id, speech("И по тестам."), "audio/wav");
      if (placeholder) await h.manager.agentMerged(call.id, run("own"), "report");
      assert.match(h.calls()[1]!.text, /nothing you wrote for his earlier words was said aloud/);
      h.manager.agentInterim(call.id, "Всё зелёное.", "report", "m1");
      await h.manager.settled(call.id);
      assert.deepEqual(h.replies(), ["Всё зелёное."]);
      await h.manager.agentReply(call.id, "(silent)", run("report"));
      assert.equal(h.phases().at(-1), "listening", "nothing is owed any more");
      h.manager.end(call.id);
      assert.doesNotMatch(h.agent().at(-1)!.text, /before any answer/);
    }
    const h = harness({ merged: () => true, into: "report" });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что по статусу?"), "audio/wav");
    h.manager.end(call.id);
    assert.match(h.agent().at(-1)!.text, /^\[Andrei · call ended\]\nHe hung up before any answer to his last words was said aloud\. The call is over\. /);
  });

  test("a long reply is spoken whole, the call transcript shows exactly the spoken words, and nothing is added", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Расскажи подробно"), "audio/wav");
    await h.manager.agentReply(call.id, "Раз. Два. Три. Четыре. Пять. Шесть.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said().slice(1), ["Раз.", "Два.", "Три.", "Четыре.", "Пять.", "Шесть."]);
    assert.equal(h.transcript(call.id).at(-1)![1], "Раз. Два. Три. Четыре. Пять. Шесть.");
    assert.ok(!h.voice.spoken.some((line) => line.text === "Подробности в чате."), "no pointer to the chat is synthesised either");
    const en = harness();
    const second = await en.begin();
    await en.manager.utterance(second.id, speech("Tell me everything"), "audio/wav");
    const sentence = `${"word ".repeat(130).trim()}.`;
    await en.manager.agentReply(second.id, `${sentence} Second sentence.`);
    await en.manager.settled(second.id);
    assert.deepEqual(en.said().slice(1), [sentence, "Second sentence."], "a sentence over 500 characters is not clipped");
    assert.equal(en.transcript(second.id).at(-1)![1], `${sentence} Second sentence.`);
    const parts = harness();
    const third = await parts.begin();
    await parts.manager.utterance(third.id, speech("Расскажи подробно"), "audio/wav");
    parts.manager.agentInterim(third.id, "[[topic: x]]\nРаз. Два.", null, "m1");
    parts.manager.agentInterim(third.id, " Три. Четыре. Пять.", null, "m1");
    await parts.manager.agentReply(third.id, " Шесть.", null, "m1");
    await parts.manager.settled(third.id);
    assert.deepEqual(parts.said().slice(1), ["Раз.", "Два.", "Три.", "Четыре.", "Пять.", "Шесть."], "pieces of one message written while it streams are all spoken");
    assert.deepEqual(parts.transcript(third.id).filter(([who]) => who === "agent").slice(1), [["agent", "Раз. Два. Три. Четыре. Пять. Шесть."]], "in one line of the transcript");
    const mixed = harness();
    const fourth = await mixed.begin();
    await mixed.manager.utterance(fourth.id, speech("Что с пул-реквестом?"), "audio/wav");
    mixed.manager.agentInterim(fourth.id, "Раз. Два. Три.", null, "m2");
    await mixed.manager.agentReply(fourth.id, " Pull request merged. Done.", null, "m2");
    await mixed.manager.settled(fourth.id);
    assert.deepEqual(mixed.said().slice(1), ["Раз.", "Два.", "Три.", "Pull request merged.", "Done."]);
    assert.deepEqual(mixed.voice.spoken.filter((line) => !FIXED.has(line.text)).map((line) => line.language), ["ru", "ru", "ru", "ru", "ru"], "a piece without Cyrillic keeps the language of the message");
    const marked = harness();
    const fifth = await marked.begin();
    await marked.manager.utterance(fifth.id, speech("Где отчёт?"), "audio/wav");
    await marked.manager.agentReply(fifth.id, "Отчёт готов, вот [ссылка](https://example.com/r) и `код`.\n\n```ts\nconst x = 1;\n```\nПодробности в чате.");
    await marked.manager.settled(fifth.id);
    assert.deepEqual(marked.said().slice(1), ["Отчёт готов, вот ссылка и код.", "Подробности в чате."], "the agent's own pointer to the chat is spoken like any sentence");
    assert.equal(marked.transcript(fifth.id).at(-1)![1], marked.said().slice(1).join(" "), "the line shows what was said, without links, code or markup");
  });

  test("barge-in drops the audio not yet sent, marks the line as cut off and tells the agent next time", async () => {
    const voice = scriptedVoice({ hold: true });
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Расскажи всё"), "audio/wav");
    await h.manager.agentReply(call.id, "Первое. Второе. Третье. Четвёртое.");
    await waitFor(() => voice.held().length === 2);
    voice.releaseOne();
    await waitFor(() => h.replies().length === 1);
    h.manager.bargeIn(call.id);
    voice.release();
    await h.manager.settled(call.id);
    const sentBefore = h.replies();
    assert.deepEqual(sentBefore, ["Первое."]);
    assert.deepEqual(h.stops().map((entry) => entry.msg), [{ t: "call.stopAudio", callId: call.id }]);
    assert.equal(h.phases().at(-1), "listening");
    assert.equal(h.transcript(call.id).at(-1)![1], "Первое. Второе. Третье. Четвёртое. … (interrupted)");
    await h.manager.utterance(call.id, speech("Стоп, другое"), "audio/wav");
    assert.equal(h.calls().at(-1)!.text, `[Andrei · call]\n(he interrupted your previous answer at about «Первое.»; nothing you wrote after that was said aloud)\nСтоп, другое`);
    await h.manager.agentReply(call.id, "Слушаю внимательно.");
    await h.manager.settled(call.id);
    const last = h.audio().at(-1)!;
    assert.equal(last.text, "Слушаю внимательно.");
    assert.equal(last.seq, sentBefore.length + 2);
  });

  test("an answer the agent wrote before it had read his added words is not said, also when it comes while they are on their way; the agent is told so, and what it writes after them is said at once", async () => {
    const h = harness({ overtaken: (key) => key === "m1", sendDelayMs: 30, runId: () => "r1", merged: (text) => text.includes("второе"), into: "r1" });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Первое."), "audio/wav");
    const added = h.manager.utterance(call.id, speech("И второе."), "audio/wav");
    await waitFor(() => h.calls().length === 2);
    h.manager.agentInterim(call.id, "Начало ответа.", "r1", "m1");
    await added;
    h.manager.agentInterim(call.id, " Конец ответа.", "r1", "m1");
    h.manager.agentInterim(call.id, "Сейчас проверю.", "r1", "m2");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said().slice(1), ["Сейчас проверю."]);
    await h.manager.agentReply(call.id, "Первое и второе готовы.", { runId: "r1", requestedAt: "2026-12-01T10:00:00.000Z", completedAt: null }, "m3");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said().slice(1), ["Сейчас проверю.", "Первое и второе готовы."]);
    assert.match(h.calls()[1]!.text, /nothing you wrote for his earlier words was said aloud, nor will it be, even where it stands finished above\. Answer his earlier words and these together, in one reply/);
    assert.deepEqual(h.events("call-speech").filter((entry) => entry.detail.kind === "overtaken").length, 2);
  });

  test("the joint answer that comes before Crew knows that his words are in the turn is said, not lost", async () => {
    const h = harness({ overtaken: (key) => key === "m1", sendDelayMs: 30, runId: () => "r1", merged: (text) => text.includes("второе"), into: "r1" });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Первое."), "audio/wav");
    const added = h.manager.utterance(call.id, speech("И второе."), "audio/wav");
    await waitFor(() => h.calls().length === 2);
    h.manager.agentInterim(call.id, "Первое готово.", "r1", "m1");
    h.manager.agentInterim(call.id, "Первое и второе готовы.", "r1", "m2");
    await added;
    await h.manager.settled(call.id);
    assert.deepEqual(h.said().slice(1), ["Первое и второе готовы."]);
  });

  for (const end of ["Первое готово.", "(silent)"]) test(`his added words went into another turn of the agent, the first one ends ${end}: the other owes the one answer`, async () => {
    const run = (runId: string) => ({ runId, requestedAt: "2026-12-01T10:00:00.000Z", completedAt: null });
    const h = harness({ overtaken: (key) => key === "m1", runId: () => "r1", merged: (text) => text.includes("второе"), into: "r1" });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Первое."), "audio/wav");
    await h.manager.utterance(call.id, speech("И второе."), "audio/wav");
    await h.manager.agentReply(call.id, end, run("r1"), "m1");
    assert.equal(h.phases().at(-1), "thinking", "the turn T3 gives his added words owes the answer to both");
    await h.manager.agentReply(call.id, "Первое и второе готовы.", run("r2"), "m2");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said().slice(1), ["Первое и второе готовы."]);
    assert.equal(h.phases().at(-1), "listening");
  });

  test("what was sent to his app but had not played yet when he spoke is not called heard: behind the waiting line, and in the line above his next words too", async () => {
    const h = harness({ overtaken: (key) => key === "m1", runId: () => "r1", merged: (text) => !text.includes("\nПервое."), into: "r1", busy: () => true, fillerDelayMs: 20 });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Первое."), "audio/wav");
    await waitFor(() => h.said().length === 2);
    h.manager.agentInterim(call.id, "Первое готово.", "r1", "m1");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies().at(-1), "Первое готово.");
    h.manager.bargeIn(call.id);
    assert.equal(h.transcript(call.id).some(([, text]) => text.startsWith("Первое готово")), false);
    await h.manager.utterance(call.id, speech("И второе."), "audio/wav");
    assert.match(h.calls()[1]!.text, /\]\n\(he kept talking before your answer was said aloud, so it was not spoken, nor will it be: «Первое готово\.»/);

    await h.manager.settled(call.id);
    h.manager.agentInterim(call.id, "Второе в работе, это надолго. Третье тоже.", "r1", "m2");
    await h.manager.settled(call.id);
    h.manager.bargeIn(call.id);
    await h.manager.utterance(call.id, speech("Почему?"), "audio/wav");
    assert.match(h.calls()[2]!.text, /he interrupted your previous answer at about «Второе в работе, это надолго\.»/);
    await h.manager.utterance(call.id, speech("И как долго?"), "audio/wav");
    assert.match(h.calls()[3]!.text, /he heard you up to «Второе в работе, это надолго\.»/);
  });

  describe("an answer cut off in the middle", () => {
    const [first, second, third] = ["Раз.", `Второе ${"очень ".repeat(40)}длинное.`, "И третье."];
    const whole = [first, second, third].join(" ");
    const answered = async (options: Options = {}, text = whole) => {
      const h = harness({ speechRate: 10, ...options });
      const call = await h.begin();
      await h.manager.utterance(call.id, speech("Расскажи."), "audio/wav");
      await h.manager.agentReply(call.id, text, null, "m1");
      await h.manager.settled(call.id);
      await pause(150);
      h.manager.bargeIn(call.id);
      return { h, call };
    };
    const noise = async (h: ReturnType<typeof harness>, callId: string) => {
      await h.manager.utterance(callId, speech("м"), "audio/wav");
      await h.manager.settled(callId);
    };

    test("by mere noise, it goes on from the sentence where it stopped, stands once and unmarked in the call, and the agent hears nothing of it", async () => {
      const { h, call } = await answered();
      assert.match(h.transcript(call.id).at(-1)![1]!, /interrupted/);
      await noise(h, call.id);
      assert.deepEqual(h.replies(), [first, second, third, second, third]);
      assert.deepEqual(h.transcript(call.id).slice(-2), [["andrei", "Расскажи."], ["agent", whole]]);
      assert.deepEqual(h.lastSave()!.transcript.at(-1)!.text, whole);
      assert.equal(h.events("call-speech").filter((entry) => entry.detail.kind === "goes-on").length, 1);
      assert.deepEqual(h.events("call-say").slice(-2).map((entry) => entry.detail.rest), [false, true]);
      await pause(1800);
      await h.manager.utterance(call.id, speech("А дальше?"), "audio/wav");
      assert.equal(h.calls().at(-1)!.text, "[Andrei · call]\nА дальше?");
    });

    for (const word of ["Стоп.", "Нет.", "Да."]) test(`by his «${word}» it stays stopped, and the agent is told where`, async () => {
      const { h, call } = await answered();
      await h.manager.utterance(call.id, speech(word), "audio/wav");
      await h.manager.settled(call.id);
      assert.deepEqual(h.replies(), [first, second, third]);
      assert.match(h.calls().at(-1)!.text, new RegExp(`^\\[Andrei · call\\]\\n\\(he interrupted your previous answer at about «…[^»]*длинное\\.»; nothing you wrote after that was said aloud\\)\\n${word}$`));
      await h.manager.agentReply(call.id, "(silent)");
      await noise(h, call.id);
      assert.deepEqual(h.replies(), [first, second, third], "noise after his word does not bring it back");
    });

    test("by noise and then, before it has gone on or while it goes on, by his words: it stops there, and the agent is told where; by noise once more it still goes on", async () => {
      for (const goesOn of [false, true]) for (const words of [true, false]) {
        const slow = { speakDelayMs: 0 };
        const { h, call } = await answered({ voice: scriptedVoice(slow) });
        if (goesOn) await noise(h, call.id);
        else {
          slow.speakDelayMs = 300;
          await h.manager.utterance(call.id, speech("м"), "audio/wav");
          await pause(20);
        }
        const before = h.replies();
        assert.deepEqual(before, goesOn ? [first, second, third, second, third] : [first, second, third]);
        h.manager.bargeIn(call.id);
        if (!words) {
          await noise(h, call.id);
          assert.deepEqual(h.replies(), [...before, second, third]);
          assert.deepEqual(h.transcript(call.id).at(-1), ["agent", whole]);
          continue;
        }
        await h.manager.utterance(call.id, speech("Хватит, спасибо."), "audio/wav");
        await h.manager.settled(call.id);
        assert.deepEqual(h.replies(), before);
        assert.match(h.calls().at(-1)!.text, /^\[Andrei · call\]\n\(he interrupted your previous answer at about «…[^»]*длинное\.»; nothing you wrote after that was said aloud\)\nХватит, спасибо\.$/);
        assert.match(h.transcript(call.id).at(-2)![1]!, /interrupted/);
      }
    });

    test("that he had heard to its end when a sound came, before the next answer: only the next one is said", async () => {
      const slow = { speakDelayMs: 0 };
      const h = harness({ voice: scriptedVoice(slow), speechRate: 100 });
      const call = await h.begin();
      h.manager.agentSays(call.id, `${first} ${third}`);
      await h.manager.settled(call.id);
      await pause(50);
      slow.speakDelayMs = 200;
      h.manager.agentSays(call.id, "Кстати, второе тоже.");
      await pause(20);
      h.manager.hearing(call.id);
      await noise(h, call.id);
      assert.equal(h.events("call-speech").at(0)!.detail.kind, "hearing-while-speaking");
      assert.deepEqual(h.replies(), [first, third, "Кстати, второе тоже."]);
    });

    test("again and again in the same sentence: it is started anew three times, then it is left, and the agent is told", async () => {
      const { h, call } = await answered();
      for (let time = 0; time < 4; time += 1) {
        await noise(h, call.id);
        h.manager.bargeIn(call.id);
      }
      await noise(h, call.id);
      assert.equal(h.replies().filter((text) => text === second).length, 4);
      await h.manager.utterance(call.id, speech("Что там?"), "audio/wav");
      assert.match(h.calls().at(-1)!.text, /he interrupted your previous answer at about «…/);
    });

    test("its later pieces come after the rest, in one line of the call; a goodbye still ends the call", async () => {
      const h = harness({ speechRate: 10 });
      const call = await h.begin();
      await h.manager.utterance(call.id, speech("Расскажи."), "audio/wav");
      h.manager.agentInterim(call.id, `${first} ${second}`, "r1", "m1");
      h.manager.agentInterim(call.id, third, "r1", "m1");
      await h.manager.settled(call.id);
      await pause(150);
      h.manager.bargeIn(call.id);
      assert.match(h.transcript(call.id).at(-1)![1]!, /^Раз\. Второе .*длинное\. … \(interrupted\)$/);
      h.manager.agentInterim(call.id, "Пока! [[hangup]]", "r1", "m1");
      await noise(h, call.id);
      assert.deepEqual(h.replies(), [first, second, third, second, third, "Пока!"]);
      assert.deepEqual(h.transcript(call.id).at(-1), ["agent", `${whole} Пока!`]);
      await waitFor(() => h.manager.get(call.id)!.status === "ended", 5000);
    });

    test("by something that could not be transcribed, it does not go on over his words; a later answer he hears is not called unheard", async () => {
      const failing = { failTranscribe: false };
      const { h, call } = await answered({ voice: scriptedVoice(failing) });
      failing.failTranscribe = true;
      await h.manager.utterance(call.id, speech("Стоп."), "audio/wav");
      failing.failTranscribe = false;
      await h.manager.settled(call.id);
      assert.deepEqual(h.replies(), [first, second, third]);
      h.manager.agentSays(call.id, "Кстати, второе тоже.");
      await h.manager.settled(call.id);
      await h.manager.utterance(call.id, speech("А третье?"), "audio/wav");
      assert.match(h.calls().at(-1)!.text, /^\[Andrei · call\]\n\(an answer of yours was cut off at about «…[^»]*длинное\.»; what you said after it he heard\)\nА третье\?$/);
    });

    test("by a sound without a voice that came out as text in a script nobody uses here: it goes on, and the log says what was dropped and why; whatever may be his words goes to the agent", async () => {
      const far = { level: -41, usual: -18, background: -40, voices: 0.6, voiced: true };
      const noiseSound = { ...far, level: null, voiced: false };
      const { h, call } = await answered();
      await h.manager.utterance(call.id, speech("Να στε καλά."), "audio/wav", null, noiseSound);
      await h.manager.settled(call.id);
      assert.equal(h.calls().length, 1);
      assert.deepEqual(h.replies(), [first, second, third, second, third]);
      const dropped = h.events("call-speech").find((entry) => entry.detail.kind === "dropped")!.detail;
      assert.deepEqual({ ...dropped, callId: 0, phase: 0, held: 0, draft: 0, pending: 0 }, { callId: 0, kind: "dropped", phase: 0, held: 0, draft: 0, pending: 0, reason: "noise", text: "Να στε καλά.", ...noiseSound });

      const kept: [string, PhraseSound | null][] = [["Да", noiseSound], ["нет", far], ["стоп", noiseSound], ["Тихо, все спят", noiseSound], ["Я отошёл от телефона", far], ["Να στε καλά.", far], ["Να στε καλά.", null], ["Να στε καλά, да", noiseSound]];
      for (const [text, sound] of kept) {
        const before = h.calls().length;
        await h.manager.utterance(call.id, speech(text), "audio/wav", null, sound);
        assert.equal(h.calls().length, before + 1, text);
      }
      await h.manager.utterance(call.id, speech("Να στε καλά."), "audio/wav", null, noiseSound);
      assert.equal(h.calls().length, kept.length + 2, "once the script was used in the call, it counts");
      const fresh = harness();
      const other = await fresh.begin();
      await fresh.manager.utterance(other.id, speech("Να στε καλά."), "audio/wav", null, noiseSound);
      assert.equal(fresh.calls().length, 1, "his first words are never dropped");
    });
  });

  test("an answer he stopped does not go on when the agent has nothing to add, but one dropped only because he added words is said then", async () => {
    const run = { runId: "r1", requestedAt: "2026-12-01T10:00:00.000Z", completedAt: null };
    for (const stops of [true, false]) {
      const h = harness({ overtaken: (key) => key === "m1", runId: () => "r1", merged: (text) => text.includes("ватит"), into: "r1" });
      const call = await h.begin();
      await h.manager.utterance(call.id, speech("Расскажи всё"), "audio/wav");
      if (stops) {
        h.manager.agentInterim(call.id, "Первое.", "r1", "m1");
        await h.manager.settled(call.id);
        h.manager.bargeIn(call.id);
      } else {
        h.manager.hearing(call.id);
        h.manager.agentInterim(call.id, "Первое.", "r1", "m1");
      }
      await h.manager.utterance(call.id, speech("Этого хватит"), "audio/wav");
      h.manager.agentInterim(call.id, "Второе.", "r1", "m1");
      await h.manager.agentReply(call.id, "(silent)", run, "m2");
      await h.manager.settled(call.id);
      assert.deepEqual(h.replies(), stops ? ["Первое."] : ["Первое.", "Второе."]);
      assert.equal(h.phases().at(-1), "listening");
    }
  });

  test("the rest of an answer he interrupted is not said, and the agent is told how far he heard it", async () => {
    const h = harness({ overtaken: (key) => key === "m1", runId: () => "r1", merged: (text) => text.includes("другое"), into: "r1" });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Расскажи всё"), "audio/wav");
    h.manager.agentInterim(call.id, "Первое предложение. Второе предложение.", "r1", "m1");
    await h.manager.settled(call.id);
    h.manager.bargeIn(call.id);
    await h.manager.utterance(call.id, speech("Стоп, другое"), "audio/wav");
    h.manager.agentInterim(call.id, " Третье предложение.", "r1", "m1");
    await h.manager.agentReply(call.id, "Хорошо, другое.", { runId: "r1", requestedAt: "2026-12-01T10:00:00.000Z", completedAt: null }, "m2");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said().slice(1), ["Первое предложение.", "Второе предложение.", "Хорошо, другое."]);
    assert.equal(h.calls()[1]!.text, "[Andrei · call]\n(he interrupted your previous answer at about «Первое предложение.»; nothing you wrote after that was said aloud)\nСтоп, другое");
  });

  test("barge-in after every frame was sent, while the client still plays, marks the finished line", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что нового?"), "audio/wav");
    await h.manager.agentReply(call.id, "Новостей пока нет, сборка ещё идёт.");
    await h.manager.settled(call.id);
    h.manager.bargeIn(call.id);
    assert.equal(h.transcript(call.id).at(-1)![1], "Новостей пока нет, сборка ещё идёт. … (interrupted)");
    assert.equal(h.lastSave()!.transcript.at(-1)!.text, "Новостей пока нет, сборка ещё идёт. … (interrupted)");
  });

  test("speech estimates shrink by the speech rate", () => {
    const text = "Новостей пока нет, сборка ещё идёт.";
    assert.equal(estimateMs(text), 2625);
    assert.equal(estimateMs(text, 1.5), 1750);
    assert.equal(estimateMs(text, 2), 1312.5);
    assert.equal(estimateMs("Да.", 1.5), 400);
  });

  for (const [rate, cut] of [[1, true], [1.5, false]] as const) {
    test(`at speech rate ${rate} a barge-in 4 s after the reply went out ${cut ? "cuts" : "leaves"} the line, as the client played it ${rate}x`, async (t) => {
      t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T10:00:00.000Z") });
      const h = harness({ speechRate: rate });
      const call = await h.begin();
      await h.manager.utterance(call.id, speech("Что нового?"), "audio/wav");
      await h.manager.agentReply(call.id, "Новостей пока нет, сборка ещё идёт.");
      await h.manager.settled(call.id);
      t.mock.timers.tick(4000);
      h.manager.bargeIn(call.id);
      assert.equal(h.transcript(call.id).at(-1)![1], cut ? "Новостей пока нет, сборка ещё идёт. … (interrupted)" : "Новостей пока нет, сборка ещё идёт.");
    });
  }

  test("a speech rate change during a call is used from the next sentence on", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T10:00:00.000Z") });
    let rate = 1.5;
    const h = harness({ speechRate: () => rate });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что нового?"), "audio/wav");
    await h.manager.agentReply(call.id, "Новостей пока нет, сборка ещё идёт.");
    await h.manager.settled(call.id);
    t.mock.timers.tick(4000);
    h.manager.bargeIn(call.id);
    assert.equal(h.transcript(call.id).at(-1)![1], "Новостей пока нет, сборка ещё идёт.");
    t.mock.timers.tick(10_000);
    rate = 1;
    await h.manager.utterance(call.id, speech("А тесты?"), "audio/wav");
    await h.manager.agentReply(call.id, "Новостей пока нет, сборка ещё идёт.");
    await h.manager.settled(call.id);
    t.mock.timers.tick(4000);
    h.manager.bargeIn(call.id);
    assert.equal(h.transcript(call.id).at(-1)![1], "Новостей пока нет, сборка ещё идёт. … (interrupted)");
  });

  test("barge-in also drops a reply queued behind the one being spoken", async () => {
    const voice = scriptedVoice({ hold: true });
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Первый вопрос"), "audio/wav");
    await h.manager.agentReply(call.id, "Ответ один. Ещё одно. И третье.");
    await h.manager.utterance(call.id, speech("Второй вопрос"), "audio/wav");
    await h.manager.agentReply(call.id, "Ответ два.");
    await waitFor(() => voice.held().length === 2);
    voice.releaseOne();
    await waitFor(() => h.replies().length === 1);
    h.manager.bargeIn(call.id);
    voice.release();
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Ответ один."]);
    assert.deepEqual(h.transcript(call.id).slice(-2).map(([, text]) => text), ["Второй вопрос", "Ответ один. Ещё одно. И третье. … (interrupted)"]);
    assert.equal(h.phases().at(-1), "listening");
    await h.manager.utterance(call.id, speech("Третий вопрос"), "audio/wav");
    assert.match(h.calls().at(-1)!.text, /at about «Ответ один\.».*\n\(he kept talking before your answer was said aloud, so it was not spoken, nor will it be: «Ответ два\.»/);
  });

  test("two replies in a row are spoken in order without interleaving", async () => {
    const h = harness({ voice: scriptedVoice({ speakDelayMs: 5 }) });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Первый вопрос"), "audio/wav");
    await h.manager.agentReply(call.id, "Один. Два.");
    await h.manager.utterance(call.id, speech("Второй вопрос"), "audio/wav");
    await h.manager.agentReply(call.id, "Три.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.audio().map((frame) => [frame.seq, frame.text]), [
      [1, "Да, слушаю."],
      [2, "Один."],
      [3, "Два."],
      [4, "Три."],
    ]);
    assert.equal(h.phases().at(-1), "listening");
  });

  test("an utterance while the agent speaks is recorded and sent; thinking follows the speech", async () => {
    const voice = scriptedVoice({ hold: true });
    const h = harness({ voice, fillerDelayMs: 40, busy: () => true });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Как дела с релизом?"), "audio/wav");
    await h.manager.agentReply(call.id, "Релиз собран. Тесты зелёные. Жду проверку.");
    await waitFor(() => voice.held().length === 2);
    assert.equal(h.phases().at(-1), "speaking");
    await h.manager.utterance(call.id, speech("А что с документацией?"), "audio/wav");
    assert.equal(h.phases().at(-1), "speaking");
    assert.equal(h.calls().at(-1)!.text, `[Andrei · call]\nА что с документацией?`);
    voice.release();
    await h.manager.settled(call.id);
    assert.deepEqual(h.phases().slice(-2), ["speaking", "thinking"]);
    assert.deepEqual(h.transcript(call.id).slice(1).map(([who]) => who), ["andrei", "andrei", "agent"]);
    await waitFor(() => h.said().includes("Секунду, я тут, доделываю одно дело."));
  });

  test("an utterance that repeats what the agent is saying is treated as echo and dropped", async () => {
    const h = harness({ voice: scriptedVoice({ speakDelayMs: 20 }) });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что по задаче?"), "audio/wav");
    await h.manager.agentReply(call.id, "Сборка прошла успешно, осталось обновить документацию.");
    await h.manager.settled(call.id);
    const before = h.calls().length;
    await h.manager.utterance(call.id, speech("сборка прошла успешно осталось обновить"), "audio/wav");
    await h.manager.utterance(call.id, speech("Да, слушаю"), "audio/wav");
    assert.equal(h.calls().length, before);
    assert.equal(h.transcript(call.id).filter(([who]) => who === "andrei").length, 1);
    await h.manager.utterance(call.id, speech("Хорошо, а когда релиз?"), "audio/wav");
    assert.equal(h.calls().length, before + 1);
  });

  test("transcripts and agent messages keep the order the utterances arrived in", async () => {
    const h = harness();
    const call = await h.begin();
    const first = h.manager.utterance(call.id, speech("Первая фраза медленная", 80), "audio/wav");
    const second = h.manager.utterance(call.id, speech("Вторая фраза быстрая", 5), "audio/wav");
    const third = h.manager.utterance(call.id, speech("Третья фраза", 30), "audio/wav");
    await Promise.all([first, second, third]);
    assert.deepEqual(h.transcript(call.id).slice(1).map(([, text]) => text), ["Первая фраза медленная", "Вторая фраза быстрая", "Третья фраза"]);
    assert.deepEqual(h.calls().map((entry) => entry.text.split("\n").filter((line) => !line.startsWith("(")).at(-1)), ["Первая фраза медленная", "Вторая фраза быстрая", "Третья фраза"]);
  });

  test("end during synthesis sends nothing more and saves nothing after the end", async () => {
    const voice = scriptedVoice({ hold: true });
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Расскажи"), "audio/wav");
    await h.manager.agentReply(call.id, "Первое. Второе. Третье. Четвёртое.");
    await waitFor(() => voice.held().length === 2);
    voice.releaseOne();
    await waitFor(() => h.replies().length === 1);
    h.manager.end(call.id);
    const endIndex = h.log.length;
    voice.release();
    await h.manager.settled(call.id);
    await pause(30);
    assert.deepEqual(h.replies(), ["Первое."]);
    const afterEnd = h.log.slice(endIndex).filter((entry) => entry.kind !== "agent");
    assert.deepEqual(afterEnd.map((entry) => (entry.kind === "event" ? [entry.event, entry.detail.outcome] : entry.kind)), [["call-say", "cut"]], "only the log line of the reply the end cut");
    assert.equal(h.lastSave()!.status, "ended");
    assert.match(h.agent().at(-1)!.text, /^\[Andrei · call ended\]/);
  });

  test("end stops audio, saves the ended call and tells the agent", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Всё, пока"), "audio/wav");
    h.manager.end(call.id);
    const ended = h.lastSave()!;
    assert.equal(ended.status, "ended");
    assert.ok(ended.endedAt);
    assert.deepEqual(ended.transcript.map((line) => line.text), ["Да, слушаю.", "Всё, пока"]);
    assert.equal(h.stops().length, 1);
    const told = h.agent().at(-1)!;
    assert.equal(told.source, "call-control");
    assert.match(told.text, /^\[Andrei · call ended\]/);
    assert.match(told.text, /\(silent\)/);
    assert.equal(h.manager.activeCall("heartbit"), null);
    assert.equal(h.manager.get(call.id)!.status, "ended");
    const before = h.log.length;
    await h.manager.utterance(call.id, speech("Ещё кое-что"), "audio/wav");
    await h.manager.agentReply(call.id, "Поздно.");
    h.manager.end(call.id);
    h.manager.bargeIn(call.id);
    await h.manager.settled(call.id);
    assert.equal(h.log.length, before);
  });

  test("TTS failing mid-reply stops the reply, shows a banner and posts nothing extra", async () => {
    let broken = true;
    const h = harness({ voice: scriptedVoice({ failSpeak: (text) => broken && text === "Второе." }) });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что там?"), "audio/wav");
    const agentBefore = h.agent().length;
    await h.manager.agentReply(call.id, "Первое. Второе. Третье.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Первое."]);
    assert.deepEqual(h.banners().map((entry) => [entry.key, entry.text]), [["voice-tts", "The agent’s voice is unavailable right now."]]);
    assert.equal(h.transcript(call.id).at(-1)![1], "Первое. Второе. Третье.");
    assert.equal(h.phases().at(-1), "listening");
    assert.equal(h.agent().length, agentBefore);
    assert.deepEqual(h.missed(), []);
    broken = false;
    await h.manager.utterance(call.id, speech("Ещё раз"), "audio/wav");
    await h.manager.agentReply(call.id, "Второе.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.banners().at(-1), { kind: "banner", key: "voice-tts", text: null });
  });

  test("a failed transcription shows a banner and asks him to repeat, in his language", async () => {
    const voice = scriptedVoice();
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Hello there, what is new?"), "audio/wav");
    voice.transcribe = async () => {
      throw new Error("network down");
    };
    await h.manager.utterance(call.id, Buffer.from("RIFF"), "audio/wav");
    await h.manager.settled(call.id);
    assert.deepEqual(h.banners().map((entry) => [entry.key, entry.text]), [["voice-stt", "Speech isn’t being recognized in this call."]]);
    assert.equal(h.said().at(-1), "Sorry, I didn't catch that. Please say it again.");
    assert.equal(h.calls().length, 1);
    assert.equal(h.manager.get(call.id)!.status, "active");
    voice.transcribe = async () => ({ text: "Всё, теперь слышно?", language: "ru" });
    await h.manager.utterance(call.id, Buffer.from("RIFF"), "audio/wav");
    assert.deepEqual(h.banners().at(-1), { kind: "banner", key: "voice-stt", text: null });
    const russian = harness({ voice: scriptedVoice({ failTranscribe: true }) });
    const second = await russian.begin();
    await russian.manager.utterance(second.id, Buffer.from("RIFF"), "audio/wav");
    await russian.manager.settled(second.id);
    assert.equal(russian.said().at(-1), "Не расслышал, повтори, пожалуйста.");
  });

  test("a failed send to the agent returns the call to listening", async () => {
    const h = harness({ failSend: true, fillerDelayMs: 30 });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Алло?"), "audio/wav");
    assert.equal(h.phases().at(-1), inMeetings() ? "speaking" : "listening");
    await pause(70);
    assert.deepEqual(h.said(), ["Да, слушаю.", ...(inMeetings() ? NOT_PASSED : [])]);
  });

  test("a reply that never comes expires, so the call does not stay in thinking", async () => {
    const h = harness({ pendingTimeoutMs: 50 });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Есть кто?"), "audio/wav");
    assert.equal(h.phases().at(-1), "thinking");
    await waitFor(() => h.phases().at(-1) === "listening", 3000);
  });

  test("an orphaned call ends after the grace period; re-binding within it keeps the call", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = harness({ orphanTimeoutMs: 45_000, idleTimeoutMs: 15 * 60_000 });
    const kept = await h.begin("heartbit");
    h.manager.clientGone(kept.id);
    t.mock.timers.tick(30_000);
    h.manager.clientBound(kept.id);
    t.mock.timers.tick(30_000);
    assert.equal(h.manager.get(kept.id)!.status, "active");
    h.manager.clientGone(kept.id);
    t.mock.timers.tick(44_000);
    assert.equal(h.manager.get(kept.id)!.status, "active");
    t.mock.timers.tick(1_001);
    assert.equal(h.manager.get(kept.id)!.status, "ended");
    const told = h.agent().at(-1)!;
    assert.equal(told.callId, kept.id);
    assert.match(told.text, /^\[Andrei · call ended\]/);
    assert.equal(h.manager.activeCall("heartbit"), null);
  });

  test("a call without any activity for the idle timeout ends; activity postpones it", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = harness({ idleTimeoutMs: 15 * 60_000 });
    const call = await h.begin();
    t.mock.timers.tick(10 * 60_000);
    await h.manager.utterance(call.id, speech("Я тут"), "audio/wav");
    t.mock.timers.tick(10 * 60_000);
    assert.equal(h.manager.get(call.id)!.status, "active");
    t.mock.timers.tick(5 * 60_000 + 1);
    assert.equal(h.manager.get(call.id)!.status, "ended");
    assert.match(h.agent().at(-1)!.text, /^\[Andrei · call ended\]/);
  });

  test("only interaction with the current presentation postpones a silent meeting's idle timeout", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const h = harness({ idleTimeoutMs: 15 * 60_000 });
    const call = await h.begin();
    const seat = { agentId: call.agentId, name: "Bird", look: null, environment: null, task: null, state: "here" as const, leftAt: null };
    h.manager.updateFloor(call.id, { roomId: call.id, activeSpeaker: seat, pendingSpeaker: null, participants: [seat], floorVersion: 2, revision: 2 });
    t.mock.timers.tick(10 * 60_000);
    h.manager.presentationActivity(call.id, 2);
    t.mock.timers.tick(10 * 60_000);
    assert.equal(h.manager.get(call.id)!.status, "active");
    h.manager.presentationActivity(call.id, 1);
    t.mock.timers.tick(5 * 60_000 + 1);
    assert.equal(h.manager.get(call.id)!.status, "ended");
  });

  test("finished calls are pruned from memory, keeping the latest few", async () => {
    const h = harness();
    const ids: string[] = [];
    for (let index = 0; index < 30; index += 1) {
      const call = h.manager.start(`agent-${index}`);
      ids.push(call.id);
      h.manager.end(call.id);
    }
    assert.equal(h.manager.get(ids[0]!), null);
    assert.equal(h.manager.get(ids.at(-1)!)!.status, "ended");
    assert.equal(ids.filter((id) => h.manager.get(id)).length, 20);
  });
});

describe("CallManager: the agent calls", () => {
  test("ring creates a ringing outgoing call; no answer in time makes it missed", async () => {
    const h = harness({ ringTimeoutMs: 40 });
    const call = h.manager.ring("recapp", "Нужно решение по оплате, работа стоит");
    assert.equal(call.direction, "out");
    assert.equal(call.status, "ringing");
    assert.equal(call.reason, "Нужно решение по оплате, работа стоит");
    assert.equal(h.lastSave()!.status, "ringing");
    assert.deepEqual(h.manager.activeCall("recapp"), call);
    assert.equal(h.agent().length, 0);
    await waitFor(() => h.manager.get(call.id)!.status === "missed");
    const missed = h.lastSave()!;
    assert.equal(missed.status, "missed");
    assert.ok(missed.endedAt);
    assert.deepEqual(h.missed().map((entry) => [entry.agentId, entry.reason]), [["recapp", "Нужно решение по оплате, работа стоит"]]);
    const told = h.agent();
    assert.equal(told.length, 1);
    assert.equal(told[0]!.source, "call-control");
    assert.match(told[0]!.text, /^\[Andrei · missed the call\]/);
    assert.match(told[0]!.text, /Нужно решение по оплате/);
    assert.equal(h.manager.activeCall("recapp"), null);
  });

  test("accept makes the call active and speaks the reason at once, without a greeting", async () => {
    const h = harness({ ringTimeoutMs: 40 });
    const call = h.manager.ring("recapp", "Тесты упали на проде. Нужен твой ответ.");
    await h.manager.accept(call.id);
    assert.deepEqual(h.saves().map((saved) => saved.status).slice(0, 2), ["ringing", "active"]);
    assert.deepEqual(h.audio().map((frame) => [frame.seq, frame.text]), [
      [1, "Тесты упали на проде."],
      [2, "Нужен твой ответ."],
    ]);
    assert.deepEqual(h.phases(), ["listening", "speaking", "listening"]);
    assert.deepEqual(h.transcript(call.id), [["agent", "Тесты упали на проде. Нужен твой ответ."]]);
    await pause(80);
    assert.equal(h.manager.get(call.id)!.status, "active");
    assert.equal(h.missed().length, 0);
    await h.manager.utterance(call.id, speech("Откатывай"), "audio/wav");
    assert.equal(h.calls().at(-1)!.text, `[Andrei · call]\nОткатывай`);
  });

  test("decline makes the call declined and tells the agent", async () => {
    const h = harness({ ringTimeoutMs: 40 });
    const call = h.manager.ring("recapp", "Срочный вопрос");
    h.manager.decline(call.id);
    assert.equal(h.lastSave()!.status, "declined");
    assert.ok(h.lastSave()!.endedAt);
    const told = h.agent();
    assert.equal(told.length, 1);
    assert.match(told[0]!.text, /^\[Andrei · declined the call\]/);
    assert.equal(told[0]!.source, "call-control");
    await pause(80);
    assert.equal(h.manager.get(call.id)!.status, "declined");
    assert.equal(h.missed().length, 0);
    await h.manager.accept(call.id);
    assert.equal(h.manager.get(call.id)!.status, "declined");
  });

  test("hanging up a ringing call declines it", () => {
    const h = harness();
    const call = h.manager.ring("recapp", "Вопрос");
    h.manager.end(call.id);
    assert.equal(h.manager.get(call.id)!.status, "declined");
  });

  test("Andrei pressing call while the agent rings answers that call", async () => {
    const h = harness();
    const ringing = h.manager.ring("recapp", "Вопрос по релизу.");
    const started = h.manager.start("recapp");
    assert.equal(started.id, ringing.id);
    await waitFor(() => h.audio().length === 1);
    assert.equal(h.manager.get(ringing.id)!.status, "active");
    assert.deepEqual(h.said(), ["Вопрос по релизу."]);
  });

  test("a second ring while ringing reuses the ringing call", () => {
    const h = harness();
    const first = h.manager.ring("recapp", "Первый");
    const second = h.manager.ring("recapp", "Второй");
    assert.equal(second.id, first.id);
    assert.equal(h.saves().length, 1);
  });

  test("a ring during an active call with a live client speaks the reason in that call", async () => {
    const h = harness();
    const call = await h.begin("recapp");
    const rung = h.manager.ring("recapp", "Кстати, есть срочный вопрос.");
    assert.equal(rung.id, call.id);
    await h.manager.settled(call.id);
    assert.deepEqual(h.said(), ["Да, слушаю.", "Кстати, есть срочный вопрос."]);
    assert.equal(h.manager.get(call.id)!.status, "active");
  });

  test("a ring during an orphaned call ends that call and rings normally", async () => {
    const h = harness();
    const orphan = await h.begin("recapp");
    h.manager.clientGone(orphan.id);
    const rung = h.manager.ring("recapp", "Нужен доступ к серверу");
    assert.notEqual(rung.id, orphan.id);
    assert.equal(rung.status, "ringing");
    assert.equal(rung.direction, "out");
    assert.equal(h.manager.get(orphan.id)!.status, "ended");
    assert.equal(h.manager.activeCall("recapp")!.id, rung.id);
    assert.match(h.agent().at(-1)!.text, /^\[Andrei · call ended\]/);
    assert.equal(h.lastSave()!.status, "ringing");
  });

  test("a ring during a call that never had a client bound also rings normally", async () => {
    const h = harness();
    const call = h.manager.start("recapp");
    await h.manager.settled(call.id);
    const rung = h.manager.ring("recapp", "Срочно");
    assert.equal(rung.status, "ringing");
    assert.equal(h.manager.get(call.id)!.status, "ended");
  });

  test("a failing audio socket during an automatic answer or filler does not crash the server", async () => {
    const h = harness({ failAudio: true, fillerDelayMs: 20 });
    const ringing = h.manager.ring("recapp", "Вопрос по релизу.");
    h.manager.start("recapp");
    await pause(60);
    assert.equal(h.manager.get(ringing.id)!.status, "active");
    await h.manager.utterance(ringing.id, speech("Что там?"), "audio/wav");
    await h.manager.agentReply(ringing.id, "Всё хорошо.");
    await pause(80);
    assert.equal(h.manager.get(ringing.id)!.status, "active");
  });

  test("every state change goes through saveCall", async () => {
    const h = harness({ ringTimeoutMs: 1000 });
    const call = h.manager.ring("recapp", "Причина.");
    await h.manager.accept(call.id);
    await h.manager.utterance(call.id, speech("Говори"), "audio/wav");
    await h.manager.agentReply(call.id, "Готово.");
    await h.manager.settled(call.id);
    h.manager.end(call.id);
    assert.deepEqual(h.saves().map((saved) => [saved.status, saved.transcript.length]), [
      ["ringing", 0],
      ["active", 0],
      ...(inMeetings() ? [["active", 0]] : []),
      ["active", 1],
      ["active", 2],
      ["active", 3],
      ["ended", 3],
    ]);
  });

  test("saved views are copies that later changes do not mutate", async () => {
    const h = harness();
    const call = h.manager.start("heartbit");
    const firstSave = h.saves()[0]!;
    await h.manager.settled(call.id);
    await h.manager.utterance(call.id, speech("Привет"), "audio/wav");
    assert.deepEqual(firstSave.transcript, []);
    assert.deepEqual(call.transcript, []);
  });
});

describe("CallManager: a prepared notice", () => {
  const NOTICE: Announcement = { text: "Вход в Клод потерян.", language: "ru" };
  const prepared = (h: ReturnType<typeof harness>) => {
    const path = cachePath(h.home, h.voice, NOTICE.text, NOTICE.language);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `AUDIO:${NOTICE.text}`);
  };
  const silent = () => scriptedVoice({ failSpeak: () => true, failTranscribe: true });

  test("it rings, plays the audio made in advance with the voice service down, hangs up by itself, and no agent gets a turn", async () => {
    const h = harness({ voice: silent(), speechRate: 20 });
    prepared(h);
    const call = h.manager.announce("recapp", NOTICE)!;
    assert.deepEqual([call.status, call.direction, call.reason, call.notice], ["ringing", "out", NOTICE.text, true]);
    await h.manager.accept(call.id);
    await waitFor(() => h.manager.get(call.id)!.status === "ended", 4000);
    assert.deepEqual(h.said(), [NOTICE.text]);
    assert.deepEqual(h.transcript(call.id), [["agent", NOTICE.text]]);
    assert.equal(h.lastSave()!.notice, true);
    assert.deepEqual([h.agent(), h.missed(), h.banners()], [[], [], []]);
  });

  test("without the prepared audio it is made on the spot in the default voice, and tried again when that fails", async () => {
    let fails = 1;
    const h = harness({ voice: scriptedVoice({ failSpeak: () => fails-- > 0 }), voiceFor: () => "agent-voice", speechRate: 20 });
    const call = h.manager.announce("recapp", NOTICE)!;
    await h.manager.accept(call.id);
    await waitFor(() => h.said().length === 1, 6000);
    assert.deepEqual(h.voice.voiced, [{ text: NOTICE.text, voiceId: null }, { text: NOTICE.text, voiceId: null }]);
  });

  test("missed, declined or withdrawn, it tells no agent and posts nothing; while anything rings there is no second ring", async () => {
    const h = harness({ ringTimeoutMs: 40 });
    const missed = h.manager.announce("recapp", NOTICE)!;
    assert.equal(h.manager.announce("heartbit", NOTICE), null);
    await waitFor(() => h.manager.get(missed.id)!.status === "missed");
    const declined = h.manager.announce("recapp", NOTICE)!;
    h.manager.decline(declined.id);
    const withdrawn = h.manager.announce("recapp", NOTICE)!;
    h.manager.withdraw(withdrawn.id);
    assert.deepEqual([missed, declined, withdrawn].map((call) => h.manager.get(call.id)!.status), ["missed", "declined", "ended"]);
    h.manager.withdraw(missed.id);
    assert.equal(h.manager.get(missed.id)!.status, "missed");
    assert.deepEqual([h.agent(), h.missed(), h.audio()], [[], [], []]);
  });

  test("when he talks over it, it is said again, a few times at most, and his words reach the agent after the call", async () => {
    const h = harness();
    prepared(h);
    const call = h.manager.announce("recapp", NOTICE)!;
    await h.manager.accept(call.id);
    for (let turn = 1; turn <= NOTICE_PLAYS; turn += 1) {
      await waitFor(() => h.said().length === turn);
      h.manager.bargeIn(call.id);
      await h.manager.utterance(call.id, speech(`Что случилось, раз ${turn}?`), "audio/wav");
    }
    await waitFor(() => h.manager.get(call.id)!.status === "ended", 4000);
    assert.deepEqual(h.said(), Array(NOTICE_PLAYS).fill(NOTICE.text));
    assert.deepEqual(h.calls(), [], "no turn during the call");
    const told = h.agent();
    assert.equal(told.length, 1);
    assert.match(told[0]!.text, /^\[Andrei · call ended\]\nThe Claude login was lost, so you could not answer in this call, which Crew made in your name to tell him so/);
    assert.match(told[0]!.text, /has no answer yet: «Что случилось, раз 1\?»/);
  });

  test("a call he makes to an agent whose login is lost gets the notice at once, without a greeting or a fresh context; an agent whose login works answers as ever", async () => {
    const asked: string[] = [];
    const h = harness({
      speechRate: 20,
      noticeFor: (agentId) => (agentId === "recapp" ? NOTICE : null),
      prepareCall: async (agentId) => {
        asked.push(agentId);
      },
    });
    prepared(h);
    const held = await h.begin("recapp");
    assert.equal(held.notice, true);
    await waitFor(() => h.manager.get(held.id)!.status === "ended", 4000);
    assert.deepEqual([h.said(), asked, h.agent()], [[NOTICE.text], [], []]);
    await h.begin("heartbit");
    assert.deepEqual([h.said().at(-1), asked], ["Да, слушаю.", ["heartbit"]]);
  });

  test("in a call with an agent that can still answer, it is said into that call, which goes on; the agent reads of it with his next words", async () => {
    const h = harness({ speechRate: 20 });
    prepared(h);
    const call = await h.begin("heartbit");
    assert.equal(h.manager.announce("recapp", NOTICE)!.id, call.id);
    await h.manager.settled(call.id);
    assert.deepEqual(h.said(), ["Да, слушаю.", NOTICE.text]);
    await pause(900);
    assert.equal(h.manager.get(call.id)!.status, "active");
    await h.manager.utterance(call.id, speech("Понял, что с релизом?"), "audio/wav");
    assert.match(h.calls().at(-1)!.text, /another Claude login is lost and he has to log in again/);
    await h.manager.agentReply(call.id, "Собираю.");
    await h.manager.utterance(call.id, speech("Хорошо"), "audio/wav");
    assert.doesNotMatch(h.calls().at(-1)!.text, /another Claude login/);
  });

  test("in a call with an agent that lost its login, the call ends after the notice, and what he said without an answer reaches the agent", async () => {
    let lost = false;
    const h = harness({ speechRate: 20, noticeFor: () => (lost ? NOTICE : null) });
    prepared(h);
    const call = await h.begin("recapp");
    await h.manager.utterance(call.id, speech("Выкатывай релиз"), "audio/wav");
    lost = true;
    assert.equal(h.manager.announce("recapp", NOTICE)!.id, call.id);
    await waitFor(() => h.manager.get(call.id)!.status === "ended", 4000);
    assert.deepEqual(h.said(), ["Да, слушаю.", NOTICE.text]);
    assert.match(h.agent().at(-1)!.text, /you could not answer in this call: Crew played him that news\. The call is over\. What he said in it has no answer yet: «Выкатывай релиз»/);
  });
});

describe("CallManager: voices", () => {
  test("each agent speaks with its own voice and its greeting is cached per voice", async () => {
    const voices: Record<string, string> = { heartbit: "voice-a", recapp: "voice-b" };
    const voice = scriptedVoice();
    const h = harness({ voice, voiceFor: (agentId) => voices[agentId] ?? null });
    const first = await h.begin("heartbit");
    await h.manager.utterance(first.id, speech("Как дела?"), "audio/wav");
    await h.manager.agentReply(first.id, "Всё хорошо.");
    await h.manager.settled(first.id);
    h.manager.end(first.id);
    const second = await h.begin("recapp");
    await h.manager.settled(second.id);
    h.manager.end(second.id);
    const greetings = voice.voiced.filter((entry) => entry.text === "Да, слушаю.").map((entry) => entry.voiceId);
    assert.deepEqual(greetings.sort(), ["voice-a", "voice-b"]);
    assert.deepEqual(voice.voiced.filter((entry) => entry.text === "Всё хорошо."), [{ text: "Всё хорошо.", voiceId: "voice-a" }]);
    const pathA = cachePath(h.home, voice, "Да, слушаю.", "ru", "voice-a");
    const pathB = cachePath(h.home, voice, "Да, слушаю.", "ru", "voice-b");
    assert.notEqual(pathA, pathB);
    assert.ok(existsSync(pathA) && existsSync(pathB));
    assert.ok(!existsSync(cachePath(h.home, voice, "Да, слушаю.", "ru")));
    const again = await h.begin("heartbit");
    await h.manager.settled(again.id);
    assert.equal(voice.voiced.filter((entry) => entry.text === "Да, слушаю.").length, 2);
    assert.deepEqual(h.said().filter((text) => text === "Да, слушаю.").length, 3);
  });

  test("a changed voice is used from the next phrase on, with its own greeting and waiting line", async () => {
    const voices: Record<string, string> = { heartbit: "voice-a" };
    const voice = scriptedVoice();
    const h = harness({ voice, voiceFor: (agentId) => voices[agentId] ?? null, fillerDelayMs: 30, busy: () => true });
    const first = await h.begin();
    h.manager.end(first.id);
    voices.heartbit = "voice-c";
    const second = await h.begin();
    await h.manager.utterance(second.id, speech("Что там?"), "audio/wav");
    await waitFor(() => h.said().includes("Секунду, я тут, доделываю одно дело."));
    await h.manager.agentReply(second.id, "Готово.");
    await h.manager.settled(second.id);
    assert.deepEqual(voice.voiced.filter((entry) => entry.text === "Да, слушаю.").map((entry) => entry.voiceId).sort(), ["voice-a", "voice-c"]);
    assert.ok(existsSync(cachePath(h.home, voice, "Секунду, я тут, доделываю одно дело.", "ru", "voice-c")));
    assert.deepEqual(voice.voiced.filter((entry) => entry.text === "Готово."), [{ text: "Готово.", voiceId: "voice-c" }]);
  });

  test("the waiting lines are not synthesised in advance while they are switched off", async () => {
    const voice = scriptedVoice();
    const h = harness({ voice, fillerDelayMs: 0 });
    const call = await h.begin();
    await pause(20);
    await h.manager.settled(call.id);
    assert.ok(!voice.spoken.some((entry) => entry.text.startsWith("Секунду") || entry.text.startsWith("One second")));
    assert.ok(voice.spoken.some((entry) => entry.text === "Не расслышал, повтори, пожалуйста."));
  });
});

describe("CallManager: streamed speech", () => {
  test("chunks go out as soon as they arrive, sentence by sentence, in order", async () => {
    const voice = streamingVoice({ manual: true });
    const h = harness({ voice, voiceFor: () => "voice-a" });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что нового?"), "audio/wav");
    await h.manager.agentReply(call.id, "Один. Два.");
    await waitFor(() => voice.streams.length === 2);
    assert.deepEqual(voice.streams.map((stream) => [stream.text, stream.voiceId]), [
      ["Один.", "voice-a"],
      ["Два.", "voice-a"],
    ]);
    voice.stream("Два.")!.push(2);
    voice.stream("Два.")!.end();
    await pause(20);
    assert.deepEqual(h.replies(), []);
    voice.stream("Один.")!.push();
    await waitFor(() => h.replies().length === 1);
    assert.deepEqual(h.replies(), ["Один.#1"]);
    assert.equal(h.phases().at(-1), "speaking");
    voice.stream("Один.")!.push();
    await waitFor(() => h.replies().length === 2);
    voice.stream("Один.")!.end();
    await h.manager.settled(call.id);
    const frames = h.audio();
    assert.deepEqual(frames.map((frame) => [frame.seq, frame.mime, frame.text]), [
      [1, "audio/mpeg", "Да, слушаю."],
      [2, "audio/wav", "Один.#1"],
      [3, "audio/wav", "Один.#2"],
      [4, "audio/wav", "Два.#1"],
      [5, "audio/wav", "Два.#2"],
    ]);
    assert.deepEqual(h.transcript(call.id).at(-1), ["agent", "Один. Два."]);
    assert.equal(h.phases().at(-1), "listening");
  });

  test("a long streamed reply is streamed whole, in order, with nothing added", async () => {
    const voice = streamingVoice();
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Расскажи всё"), "audio/wav");
    await h.manager.agentReply(call.id, "Раз. Два. Три. Четыре. Пять. Шесть.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said().slice(1), ["Раз.#1", "Раз.#2", "Два.#1", "Два.#2", "Три.#1", "Три.#2", "Четыре.#1", "Четыре.#2", "Пять.#1", "Пять.#2", "Шесть.#1", "Шесть.#2"]);
    assert.deepEqual(h.audio().map((frame) => frame.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    assert.deepEqual(voice.streams.map((stream) => stream.text), ["Раз.", "Два.", "Три.", "Четыре.", "Пять.", "Шесть."]);
    assert.equal(h.transcript(call.id).at(-1)![1], "Раз. Два. Три. Четыре. Пять. Шесть.");
  });

  test("barge-in mid-stream stops the chunks, aborts the open streams and marks the line", async () => {
    const voice = streamingVoice({ manual: true });
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Расскажи"), "audio/wav");
    await h.manager.agentReply(call.id, "Первое. Второе.");
    await waitFor(() => voice.streams.length === 2);
    voice.stream("Первое.")!.push();
    await waitFor(() => h.replies().length === 1);
    h.manager.bargeIn(call.id);
    voice.stream("Первое.")!.push(2);
    voice.stream("Второе.")!.push(2);
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Первое.#1"]);
    assert.ok(voice.streams.every((stream) => stream.signal?.aborted));
    assert.deepEqual(h.stops().map((entry) => entry.msg), [{ t: "call.stopAudio", callId: call.id }]);
    assert.equal(h.transcript(call.id).at(-1)![1], "Первое. Второе. … (interrupted)");
    assert.equal(h.phases().at(-1), "listening");
    await h.manager.utterance(call.id, speech("Другое"), "audio/wav");
    assert.match(h.calls().at(-1)!.text, /\(he interrupted your previous answer at about «Первое\.»; nothing you wrote after that was said aloud\)/);
    await h.manager.agentReply(call.id, "Слушаю.");
    await waitFor(() => voice.streams.length === 3);
    voice.stream("Слушаю.")!.push();
    voice.stream("Слушаю.")!.end();
    await h.manager.settled(call.id);
    assert.deepEqual(h.audio().slice(-1).map((frame) => [frame.seq, frame.text]), [[3, "Слушаю.#1"]]);
  });

  test("ending the call during a stream sends nothing more and aborts it", async () => {
    const voice = streamingVoice({ manual: true });
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Говори"), "audio/wav");
    await h.manager.agentReply(call.id, "Первое.");
    await waitFor(() => voice.streams.length === 1);
    voice.stream("Первое.")!.push();
    await waitFor(() => h.replies().length === 1);
    h.manager.end(call.id);
    voice.stream("Первое.")!.push();
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Первое.#1"]);
    assert.ok(voice.streams[0]!.signal?.aborted);
  });

  test("every spoken item logs a call-say event: its item id in the audio header, when its text came, the TTS times of each sentence and how the sending kept up with playback", async () => {
    const voice = streamingVoice({ manual: true, chunkMs: 200 });
    const h = harness({ voice, speechRate: 1, runId: () => "run-1" });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что нового?"), "audio/wav");
    await pause(40);
    await h.manager.agentReply(call.id, "Один. Два.", { runId: "run-1", requestedAt: new Date().toISOString(), completedAt: new Date().toISOString() });
    await waitFor(() => voice.streams.length === 2);
    voice.stream("Один.")!.push();
    await waitFor(() => h.replies().length === 1);
    await pause(500);
    voice.stream("Один.")!.push();
    voice.stream("Один.")!.end();
    voice.stream("Два.")!.push();
    voice.stream("Два.")!.end();
    await h.manager.settled(call.id);
    assert.deepEqual([...new Set(h.audio().map((frame) => frame.item))], [1, 2], "the greeting is item 1, every chunk of the reply item 2");
    const [greeting, reply] = h.events("call-say").map((entry) => entry.detail);
    assert.deepEqual([greeting!.item, greeting!.source, greeting!.outcome, (greeting!.tts as { mime: string }[])[0]!.mime], [1, "greeting", "done", "audio/mpeg"]);
    assert.equal(h.events("call-say")[1]!.agentId, "heartbit");
    assert.deepEqual([reply!.callId, reply!.item, reply!.source, reply!.outcome, reply!.chars, reply!.sentences, reply!.held, reply!.rate], [call.id, 2, "reply", "done", 10, 2, false, 1]);
    assert.ok((reply!.textMs as number) >= 30, `text came 40 ms after his words were sent: ${reply!.textMs}`);
    assert.equal(reply!.audioMs, 600);
    assert.equal(reply!.stalls, 1, "the second chunk came 0.3 s after the first had played out");
    assert.ok((reply!.lateMs as number) >= 200, `late ${reply!.lateMs}`);
    assert.ok((reply!.sendMs as number) >= 500);
    assert.equal(typeof reply!.load, "number");
    const tts = reply!.tts as { chars: number; firstMs: number; doneMs: number; audioMs: number; chunks: number; mime: string }[];
    assert.deepEqual(tts.map((part) => [part.chars, part.chunks, part.audioMs, part.mime]), [
      [5, 2, 400, "audio/wav"],
      [4, 1, 200, "audio/wav"],
    ]);
    assert.ok(tts[0]!.doneMs >= 500 && tts[0]!.firstMs <= tts[0]!.doneMs);
  });

  test("a reply held while he talks logs how long it waited", async () => {
    const voice = streamingVoice({ chunkMs: 100 });
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Как дела?"), "audio/wav");
    h.manager.hearing(call.id);
    await h.manager.agentReply(call.id, "Всё хорошо.");
    await pause(120);
    await h.manager.utterance(call.id, speech("м"), "audio/wav");
    await h.manager.settled(call.id);
    const reply = h.events("call-say").at(-1)!.detail;
    assert.deepEqual([reply.source, reply.held, reply.outcome], ["reply", true, "done"]);
    assert.ok((reply.waitMs as number) >= 100, `waited ${reply.waitMs}`);
  });

  test("a stream that breaks after its first chunk stops the reply with the voice banner", async () => {
    const voice = streamingVoice({ manual: true });
    const h = harness({ voice });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Что там?"), "audio/wav");
    await h.manager.agentReply(call.id, "Первое. Второе.");
    await waitFor(() => voice.streams.length === 2);
    voice.stream("Первое.")!.push();
    voice.stream("Первое.")!.fail(new Error("connection reset"));
    await h.manager.settled(call.id);
    assert.deepEqual(h.replies(), ["Первое.#1"]);
    assert.deepEqual(h.banners().map((entry) => [entry.key, entry.text]), [["voice-tts", "The agent’s voice is unavailable right now."]]);
    assert.equal(h.transcript(call.id).at(-1)![1], "Первое. Второе.");
    assert.equal(h.phases().at(-1), "listening");
    assert.ok(voice.stream("Второе.")!.signal?.aborted);
  });
});
