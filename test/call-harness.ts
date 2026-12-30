import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { UserError } from "../server/errors.ts";
import { CREW_MESSAGES, setOwnerName } from "../server/protocol.ts";
import { type Arrival, CallManager, type CallView, type SwitchTarget } from "../server/voice/call.ts";
import { waitPhrase, type VoiceProvider } from "../server/voice/provider.ts";

export type Entry =
  | { kind: "agent"; agentId: string; text: string; source: string; callId: string; steer: boolean }
  | { kind: "save"; call: CallView }
  | { kind: "broadcast"; msg: Record<string, unknown> }
  | { kind: "audio"; callId: string; text: string }
  | { kind: "move"; from: string; to: string }
  | { kind: "flush"; agentId: string }
  | { kind: "notice"; agentId: string; text: string }
  | { kind: "posted"; agentId: string; reason: string }
  | { kind: "event"; event: string; agentId: string; detail: Record<string, unknown> };

export type Voice = VoiceProvider & { spoken: string[]; held(): string[]; release(): void; hearLater(): void; hearNow(): void; failNext(): void };

export type Options = {
  voice?: Voice;
  failSendTo?: (agentId: string, text: string) => boolean;
  runId?: (agentId: string, text: string) => string | null;
  send?: (agentId: string, text: string) => Promise<unknown> | void;
  queued?: (agentId: string, text: string) => boolean;
  turnSent?: (agentId: string, callId: string) => boolean;
  withdrawTurn?: (agentId: string, callId: string) => boolean;
  onFlush?: (manager: CallManager, agentId: string) => void;
  onMove?: () => void;
  handoverMaxMs?: number;
  followTimeoutMs?: number;
  claimTimeoutMs?: number;
  openWaitMs?: number;
  idleTimeoutMs?: number;
  orphanTimeoutMs?: number;
  fillerDelayMs?: number;
  draftHoldMs?: number;
  speechRate?: number;
  saveFails?: (call: CallView) => boolean;
  switchCall?: (manager: CallManager, callId: string, to: SwitchTarget, note: string, ready: () => void) => Promise<unknown>;
  seatOf?: (agentId: string) => { look: string | null; task: { threadId: string; title: string } | null };
  environment?: { name: string; url: string } | null;
};

export const FIXED = new Set(["Да, слушаю.", "Yes, I'm listening.", ...["ru", "en"].flatMap((language) => [waitPhrase(language, true), waitPhrase(language, false)]), "Не расслышал, повтори, пожалуйста.", "Sorry, I didn't catch that. Please say it again."]);
export const NAMES: Record<string, string> = { alpha: "Alpha", beta: "Beta", gamma: "Gamma" };
export const ENDED_TAIL = `The call is over. ${CREW_MESSAGES.afterCall}`;
export const SPEAK_FIRST = "Speak first: one short sentence that you are with him, then answer what he asked or ask the one thing you need.";
export const HAND_ON = "(To hand the call on or back: crew transfer <agent> | crew transfer back.)";
export const MAC = { name: "Mac", url: "http://mac.example:4830" };
export const NEVER_REACHED = (from: string) => `[Andrei · call ended]\nThe call ${from} transferred to you never reached you: his app did not follow. Reply (silent).`;
export const ENDED_DURING = "[Andrei · call ended]\nHe ended the call while Alpha was transferring it to you. Reply (silent).";

setOwnerName("Andrei");

const homes: string[] = [];

after(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const ticked = () => new Promise((resolve) => setImmediate(resolve));

export async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) throw new Error("condition not reached in time");
    await pause(5);
  }
}

export function says(text: string) {
  return (manager: CallManager, agentId: string) => manager.agentInterim(manager.activeCall(agentId)!.id, text);
}

export function scripted(options: { hold?: boolean } = {}): Voice {
  const spoken: string[] = [];
  const waiting: (() => void)[] = [];
  const texts: string[] = [];
  const ears: (() => void)[] = [];
  let holding = options.hold ?? false;
  let slow = false;
  let failing = false;
  return {
    spoken,
    held: () => [...texts],
    release() {
      holding = false;
      texts.splice(0);
      for (const go of waiting.splice(0)) go();
    },
    hearLater() {
      slow = true;
    },
    hearNow() {
      slow = false;
      for (const go of ears.splice(0)) go();
    },
    failNext() {
      failing = true;
    },
    async transcribe(audio) {
      if (slow) await new Promise<void>((go) => ears.push(go));
      if (failing) {
        failing = false;
        throw new Error("speech-to-text is down");
      }
      const match = /^FAKE:([\s\S]*)$/.exec(audio.toString("utf8"));
      const text = match ? match[1]!.trim() : "тестовая фраза";
      return { text, language: "ru" };
    },
    liveTranscription() {
      const chunks: Buffer[] = [];
      return {
        push: (pcm: Buffer) => void chunks.push(pcm),
        commit: async () => ({ text: Buffer.concat(chunks).toString("utf8").replace(/^FAKE:/, ""), language: "ru" }),
        close() {},
      };
    },
    async speak(text) {
      spoken.push(text);
      if (holding && !FIXED.has(text)) {
        texts.push(text);
        await new Promise<void>((go) => waiting.push(go));
      }
      return Buffer.from(`AUDIO:${text}`);
    },
  };
}

export function harness(options: Options = {}) {
  const home = mkdtempSync(join(tmpdir(), "crew-call-transfer-"));
  homes.push(home);
  const log: Entry[] = [];
  const voice = options.voice ?? scripted();
  let clock = Date.parse("2026-12-17T10:00:00.000Z");
  const manager: CallManager = new CallManager({
    voice,
    home,
    async sendToAgent(agentId, text, source, callId, opts) {
      log.push({ kind: "agent", agentId, text, source, callId, steer: opts?.steer === true });
      await pause(1);
      await options.send?.(agentId, text);
      if (options.failSendTo?.(agentId, text)) throw new Error("T3 is down");
      const runId = options.runId?.(agentId, text) ?? null;
      const queued = options.queued?.(agentId, text) ?? false;
      if (runId || queued) return { merged: false, runId, queued };
    },
    saveCall(call) {
      if (options.saveFails?.(call)) throw new Error("disk full");
      log.push({ kind: "save", call });
    },
    postMissedReason: (agentId, reason) => log.push({ kind: "posted", agentId, reason }),
    broadcast: (msg) => log.push({ kind: "broadcast", msg: msg as Record<string, unknown> }),
    sendAudio(callId, header, bytes) {
      assert.equal(header.callId, callId);
      log.push({ kind: "audio", callId, text: bytes.toString("utf8").replace(/^AUDIO:/, "") });
    },
    log: (event, agentId, detail) => log.push({ kind: "event", event, agentId, detail: detail as Record<string, unknown> }),
    agentName: (agentId) => NAMES[agentId] ?? agentId,
    moveClient(from, to) {
      log.push({ kind: "move", from, to });
      options.onMove?.();
    },
    flushEarly(agentId) {
      log.push({ kind: "flush", agentId });
      options.onFlush?.(manager, agentId);
    },
    notice: (agentId, text) => log.push({ kind: "notice", agentId, text }),
    turnSent: options.turnSent,
    withdrawTurn: options.withdrawTurn,
    speechRate: () => options.speechRate ?? 40,
    now: () => new Date((clock += 1000)),
    fillerDelayMs: options.fillerDelayMs ?? 60_000,
    draftHoldMs: options.draftHoldMs,
    ringTimeoutMs: 60_000,
    orphanTimeoutMs: options.orphanTimeoutMs ?? 60_000,
    idleTimeoutMs: options.idleTimeoutMs ?? 60_000,
    pendingTimeoutMs: 60_000,
    handoverMaxMs: options.handoverMaxMs ?? 5_000,
    followTimeoutMs: options.followTimeoutMs ?? 60_000,
    claimTimeoutMs: options.claimTimeoutMs ?? 60_000,
    openWaitMs: options.openWaitMs ?? 20_000,
    seatOf: options.seatOf,
    environment: options.environment,
    switchCall: options.switchCall ? (callId, to, note, ready) => options.switchCall!(manager, callId, to, note, ready) : undefined,
  });
  const of = <K extends Entry["kind"]>(kind: K) => log.filter((entry): entry is Extract<Entry, { kind: K }> => entry.kind === kind);
  const index = (match: (entry: Entry) => boolean) => log.findIndex(match);
  return {
    manager,
    log,
    voice,
    of,
    index,
    to: (agentId: string) => of("agent").filter((entry) => entry.agentId === agentId),
    saves: (callId?: string) => of("save").map((entry) => entry.call).filter((call) => !callId || call.id === callId),
    said: (callId: string) => of("audio").filter((frame) => frame.callId === callId && !FIXED.has(frame.text)).map((frame) => frame.text),
    audio: (callId: string) => of("audio").filter((frame) => frame.callId === callId).map((frame) => frame.text),
    andrei: (call: CallView) => call.transcript.filter((line) => line.who === "andrei").map((line) => line.text),
    named: (callId: string) => log.filter((entry) => (entry.kind === "broadcast" && entry.msg.callId === callId) || (entry.kind === "save" && entry.call.id === callId) || (entry.kind === "audio" && entry.callId === callId)),
    stops: () => of("broadcast").filter((entry) => entry.msg.t === "call.stopAudio").map((entry) => entry.msg.callId),
    events: (name: string) => of("event").filter((entry) => entry.event === name),
    async begin(agentId = "alpha") {
      const call = manager.start(agentId);
      manager.clientBound(call.id);
      await manager.settled(call.id);
      return call;
    },
    switched: (oldId: string) => of("save").some((entry) => entry.call.id === oldId && entry.call.status === "ended"),
  };
}

export function speech(text: string): Buffer {
  return Buffer.from(`FAKE:${text}`);
}

export async function refused(promise: Promise<unknown> | (() => unknown), status: number, message: string): Promise<void> {
  await assert.rejects(async () => (typeof promise === "function" ? promise() : promise), (error: unknown) => {
    assert.ok(error instanceof UserError, String(error));
    assert.equal(error.status, status);
    assert.equal(error.message, message);
    return true;
  });
}

export function remote(overrides: Partial<Arrival> = {}): Arrival {
  return { from: { agentId: "front", name: "Front", environment: MAC }, note: null, lastWords: null, language: "ru", ...overrides };
}
