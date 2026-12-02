import * as audio from "./audio/index.ts";
import { client, newClientId } from "./client.ts";
import { endTone } from "./notify.ts";
import { toast } from "./toast.ts";
import type { CallView } from "./types.ts";
import { keepScreenOn } from "./wakeLock.ts";
import { joinWavs } from "./wavJoin.ts";

type Player = { enqueue(mp3: ArrayBuffer, opts?: { greeting?: boolean }): void; stopAll(): void; duck(on: boolean): void; holdFor(seconds: number): void; resumeIn(seconds: number): void; isPlaying(): boolean; onIdle(cb: () => void): void };
type Capture = { stop(): void; setMuted(muted: boolean): void; inSpeech(): boolean };

export type Session = {
  agentId: string;
  callId: string | null;
  muted: boolean;
  mic: "starting" | "on" | "error";
  micError: string | null;
  micNote: string | null;
  since: number;
  queued: number;
  unspoken: number[];
  speaking?: boolean;
  ringing?: boolean;
};

const MAX_QUEUED = 6;
const CONNECT_TIMEOUT = 15000;
const RECONNECT_GRACE = 15000;

const silentPlayer: Player = {
  enqueue() {},
  stopAll() {},
  duck() {},
  holdFor() {},
  resumeIn() {},
  isPlaying() {
    return false;
  },
  onIdle() {}
};

const PREWARM_DELAY = 1500;
const RINGBACK_HOLD_SECONDS = 3600;
const RINGBACK_MAX_MS = 150_000;
const STREAM_CHUNK_SAMPLES = 1600;
const CUE_POLL_MS = 200;

const STALL_NOTES: Record<Exclude<audio.Stall, "no-audio">, string> = {
  permission: "Waiting for microphone permission: answer the browser’s prompt.",
  opening: "The microphone is taking longer than usual…",
  suspended: "The browser paused audio: click anywhere in the window.",
  silent: "No sound from the microphone yet, trying another way…"
};

function stallNote(reason: audio.Stall, leftMs: number | null): string {
  if (reason !== "no-audio") return STALL_NOTES[reason];
  const seconds = Math.max(1, Math.ceil((leftMs ?? 0) / 1000));
  return `No sound from the microphone. Check it isn’t muted in the system. Waiting ${seconds} s more.`;
}

function whenIdle(task: () => void): void {
  if ("requestIdleCallback" in window) window.requestIdleCallback(task, { timeout: 5000 });
  else setTimeout(task, 0);
}

function micErrorText(err: unknown): string {
  const name = (err as { name?: string } | null)?.name;
  if (!window.isSecureContext) return "The microphone needs HTTPS.";
  if (name === "NotAllowedError" || name === "SecurityError") return "No access to the microphone. Allow it for Crew in your browser settings.";
  if (name === "NotFoundError") return "Microphone not found.";
  if (name === "NoAudioError") return "The microphone gives no sound.";
  return "The microphone is unavailable.";
}

class CallSessions {
  private session: Session | null = null;
  private listeners = new Set<() => void>();
  private levelListeners = new Set<(level: number) => void>();
  private capture: Capture | null = null;
  private captureToken = 0;
  private captureAbort: AbortController | null = null;
  private player: Player | null = null;
  private buffered: ArrayBuffer[] = [];
  private streams = new WeakMap<ArrayBuffer, string>();
  private streamId: string | null = null;
  private streamFrames: Float32Array[] = [];
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private startClientId: string | null = null;
  private abandoned: { agentId: string; at: number } | null = null;
  private abandonedStarts = new Set<string>();
  private pendingEnds = new Set<string>();
  private endsSent = new Set<string>();
  private greetingOpen = false;
  private ringback: audio.Ringback | null = null;
  private ringbackTimer: ReturnType<typeof setTimeout> | null = null;
  private greetingPlayed = false;
  private reconnectedAt = 0;
  private dropped = false;
  private seenLines = 0;
  private spokenAudio = 0;
  private bargedIn = false;
  private cues = new audio.ThinkingCues();
  private cuePhase: string | null = null;
  private cueTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    client.on("call", (c) => this.onCall(c));
    client.on("ack", (clientId, callId, error) => this.onAck(clientId, callId, error));
    client.on("moved", (callId) => {
      if (this.session?.callId !== callId) return;
      this.release();
      toast("The call continues on another device");
    });
    client.on("audio", (h, data) => {
      if (this.session?.callId !== h.callId) return;
      this.pickUp();
      this.cues.quiet(performance.now());
      if (this.talkingOver(h.callId)) return;
      if (h.kind ? h.kind !== "filler" : client.phase(h.callId) === "speaking") this.spokenAudio++;
      const greeting = h.kind ? h.kind === "greeting" : this.greetingOpen;
      if (greeting) this.greetingPlayed = true;
      this.ensurePlayer().enqueue(data, { greeting });
      if (h.kind !== "filler" && !this.session.speaking) this.patch({ speaking: true });
    });
    client.on("stopAudio", (callId) => {
      if (this.session?.callId === callId) {
        this.player?.stopAll();
        if (this.session.speaking) this.patch({ speaking: false });
      }
    });
    client.on("snapshot", () => this.onSnapshot());
    client.subscribe(() => {
      const s = this.session;
      if (this.ringback && s?.callId && (client.phase(s.callId) === "speaking" || client.getState().calls[s.callId]?.direction === "out")) this.pickUp();
      if (!s) return;
      const state = client.getState();
      if (state.conn !== "open") this.dropped = true;
      const c = s.callId ? state.calls[s.callId] : undefined;
      if (c && c.transcript.length !== this.seenLines) this.trackTranscript(c);
      const phase = s.callId ? (client.phase(s.callId) ?? null) : null;
      if (phase !== this.cuePhase) {
        this.cuePhase = phase;
        for (const cue of this.cues.phaseChanged(phase, performance.now())) this.cue(cue);
      }
    });
    setTimeout(() => whenIdle(() => void audio.prewarmCallAudio()), PREWARM_DELAY);
    window.addEventListener("pagehide", () => {
      const id = this.session?.callId;
      if (id) client.callFrame({ t: "call.end", callId: id });
    });
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getState = (): Session | null => this.session;

  subscribeLevel(fn: (level: number) => void): () => void {
    this.levelListeners.add(fn);
    return () => {
      this.levelListeners.delete(fn);
    };
  }

  private set(s: Session | null): void {
    const was = this.session !== null;
    this.session = s;
    if (was !== (s !== null)) client.setCallActive(s !== null);
    for (const fn of this.listeners) fn();
  }

  private trackTranscript(c: CallView): void {
    const s = this.session;
    if (!s) return;
    const lines = c.transcript;
    if (this.seenLines > lines.length) this.seenLines = lines.length;
    const silent: number[] = [];
    for (let i = this.seenLines; i < lines.length; i++) {
      if (lines[i].who !== "agent") continue;
      if (this.spokenAudio === 0) silent.push(i);
      this.spokenAudio = 0;
    }
    this.seenLines = lines.length;
    if (silent.length) this.patch({ unspoken: [...s.unspoken, ...silent] });
  }

  private patch(p: Partial<Session>): void {
    if (this.session) this.set({ ...this.session, ...p });
  }

  private ensurePlayer(): Player {
    if (this.player) return this.player;
    try {
      this.player = audio.createPlayer({ rate: () => client.getState().speechRate });
      this.player.onIdle(() => {
        if (this.greetingPlayed) this.greetingOpen = false;
        if (this.session?.speaking) this.patch({ speaking: false });
      });
    } catch (err) {
      console.error(err);
      this.player = silentPlayer;
    }
    return this.player;
  }

  private unlock(): void {
    try {
      audio.unlockAudio();
    } catch (err) {
      console.error(err);
    }
  }

  private begin(agentId: string, callId: string | null): void {
    void keepScreenOn(true);
    this.dropped = false;
    this.greetingOpen = callId === null;
    this.greetingPlayed = false;
    this.seenLines = callId ? (client.getState().calls[callId]?.transcript.length ?? 0) : 0;
    this.spokenAudio = 0;
    this.set({ agentId, callId, muted: false, mic: "starting", micError: null, micNote: null, since: Date.now(), queued: 0, unspoken: [] });
    this.cues.reset();
    this.cuePhase = null;
    if (this.cueTimer) clearInterval(this.cueTimer);
    this.cueTimer = setInterval(() => this.pollCues(), CUE_POLL_MS);
    this.openMic();
  }

  start(agentId: string): void {
    if (this.session) return;
    this.unlock();
    const player = this.ensurePlayer();
    const clientId = newClientId();
    if (!client.callFrame({ t: "call.start", agentId, clientId })) {
      toast("No connection to the server, the call didn’t start");
      return;
    }
    try {
      this.ringback = audio.startRingback();
      player.holdFor(RINGBACK_HOLD_SECONDS);
      this.ringbackTimer = setTimeout(() => this.pickUp(), RINGBACK_MAX_MS);
    } catch (err) {
      console.error(err);
    }
    this.startClientId = clientId;
    this.begin(agentId, null);
    if (this.ringback) this.patch({ ringing: true });
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (this.session && !this.session.callId) {
        toast("Couldn’t start the call");
        this.abandon();
        this.teardown();
      }
    }, CONNECT_TIMEOUT);
  }

  accept(call: CallView): void {
    if (this.session) return;
    this.unlock();
    this.ensurePlayer();
    if (!client.callFrame({ t: "call.accept", callId: call.id })) {
      toast("No connection to the server");
      return;
    }
    this.begin(call.agentId, call.id);
  }

  rejoin(call: CallView): void {
    if (this.session) return;
    this.unlock();
    this.ensurePlayer();
    client.callFrame({ t: "call.accept", callId: call.id });
    this.begin(call.agentId, call.id);
  }

  decline(call: CallView): void {
    client.callFrame({ t: "call.decline", callId: call.id });
  }

  endRemote(call: CallView): void {
    this.sendEnd(call.id);
  }

  hangUp(): void {
    const s = this.session;
    if (!s) return;
    const phrases = this.buffered.slice();
    if (s.callId) this.sendEnd(s.callId);
    else this.abandon();
    this.teardown();
    const joined = phrases.length > 0 ? joinWavs(phrases) : null;
    if (joined) {
      client.sendVoice(s.agentId, "audio/wav", joined);
      toast("What you said offline will be sent as a message", 6000);
    }
  }

  release(callId?: string): void {
    const s = this.session;
    if (!s || (callId !== undefined && s.callId !== callId)) return;
    if (s.callId) this.pendingEnds.delete(s.callId);
    this.teardown();
  }

  toggleMute(): void {
    const s = this.session;
    if (!s) return;
    const muted = !s.muted;
    try {
      this.capture?.setMuted(muted);
    } catch (err) {
      console.error(err);
    }
    this.patch({ muted });
  }

  private sendEnd(callId: string): void {
    if (this.endsSent.has(callId)) return;
    this.endsSent.add(callId);
    if (!client.callFrame({ t: "call.end", callId })) this.pendingEnds.add(callId);
  }

  private abandon(): void {
    const s = this.session;
    if (!s) return;
    this.abandoned = { agentId: s.agentId, at: Date.now() };
    if (this.startClientId) this.abandonedStarts.add(this.startClientId);
  }

  private link(callId: string): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
    this.startClientId = null;
    if (this.session && this.session.callId !== callId) this.patch({ callId });
    const c = client.getState().calls[callId];
    if (c) this.trackTranscript(c);
    this.flushUtterances();
  }

  private onAck(clientId: string, callId: string | null, error: string | null): void {
    if (this.abandonedStarts.delete(clientId)) {
      if (callId && !error) this.sendEnd(callId);
      return;
    }
    if (clientId !== this.startClientId) return;
    const s = this.session;
    if (!s) return;
    if (error || !callId) {
      this.startClientId = null;
      if (s.callId) return;
      toast(error ? `Couldn’t start the call: ${error}` : "Couldn’t start the call");
      this.teardown();
      return;
    }
    this.link(callId);
  }

  private openMic(): void {
    const token = ++this.captureToken;
    this.captureAbort?.abort();
    const abort = new AbortController();
    this.captureAbort = abort;
    let p: Promise<Capture>;
    try {
      this.diag("browser", navigator.userAgent);
      p = audio.startCallAudio({
        onUtterance: (wav) => this.onUtterance(wav),
        onSpeechStart: () => this.onSpeechStart(),
        onSpeechMaybe: () => this.onSpeechMaybe(),
        onSpeechGone: () => {
          this.bargedIn = false;
          this.player?.duck(false);
        },
        onSpeechFrames: (frames, first) => this.onSpeechFrames(frames, first),
        onLevel: (level) => this.onLevel(level),
        onDiag: (event, detail) => this.diag(event, detail),
        onStall: (reason, leftMs) => {
          if (token === this.captureToken && this.session?.mic === "starting") this.patch({ micNote: stallNote(reason, leftMs) });
        },
        signal: abort.signal
      });
    } catch (err) {
      p = Promise.reject(err);
    }
    p.then(
      (cap) => {
        if (token !== this.captureToken || !this.session) {
          try {
            cap.stop();
          } catch {
            void 0;
          }
          return;
        }
        this.capture = cap;
        if (this.captureAbort === abort) this.captureAbort = null;
        if (this.session.muted) cap.setMuted(true);
        this.patch({ mic: "on", micError: null, micNote: null });
      },
      (err) => {
        if (token !== this.captureToken) return;
        if (this.captureAbort === abort) this.captureAbort = null;
        console.error(err);
        this.patch({ mic: "error", micError: micErrorText(err), micNote: null });
      }
    );
  }

  private diag(event: string, detail: string): void {
    const s = this.session;
    if (!s) return;
    client.callFrame({ t: "call.diag", agentId: s.agentId, callId: s.callId ?? "", event, detail });
  }

  retryMic(): void {
    const s = this.session;
    if (!s || s.mic !== "error") return;
    this.patch({ mic: "starting", micError: null, micNote: null });
    this.openMic();
  }

  private onSpeechFrames(frames: Float32Array[], first: boolean): void {
    const s = this.session;
    if (first) {
      this.streamId = s?.callId && !s.muted && client.connected ? newClientId() : null;
      this.streamFrames = [];
    }
    if (!this.streamId) return;
    this.streamFrames.push(...frames);
    if (this.streamFrames.reduce((sum, frame) => sum + frame.length, 0) >= STREAM_CHUNK_SAMPLES) this.flushStream();
  }

  private flushStream(): void {
    const callId = this.session?.callId;
    const frames = this.streamFrames;
    this.streamFrames = [];
    if (!this.streamId || !callId || frames.length === 0) return;
    const samples = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0));
    let at = 0;
    for (const frame of frames) {
      samples.set(frame, at);
      at += frame.length;
    }
    if (!client.callFrame({ t: "call.stream", callId, stream: this.streamId }, audio.encodePcm16(samples))) this.streamId = null;
  }

  private talkingOver(callId: string): boolean {
    const s = this.session;
    if (!s || s.muted || !this.capture?.inSpeech()) return false;
    this.player?.stopAll();
    if (s.speaking) this.patch({ speaking: false });
    if (!this.bargedIn) {
      this.bargedIn = true;
      client.callFrame({ t: "call.bargein", callId });
    }
    return true;
  }

  private onUtterance(wav: ArrayBuffer): void {
    const s = this.session;
    this.bargedIn = false;
    this.flushStream();
    const stream = this.streamId;
    this.streamId = null;
    if (!s || s.muted) return;
    this.greetingOpen = false;
    if (stream) this.streams.set(wav, stream);
    this.buffered.push(wav);
    if (this.buffered.length > MAX_QUEUED) this.buffered.shift();
    this.flushUtterances();
  }

  private flushUtterances(): void {
    const callId = this.session?.callId;
    if (callId) {
      while (this.buffered.length > 0) {
        const wav = this.buffered[0]!;
        const stream = this.streams.get(wav);
        if (!client.callFrame({ t: "call.utterance", callId, mime: "audio/wav", ...(stream ? { stream } : {}) }, wav)) break;
        this.buffered.shift();
        this.cues.utteranceSent(performance.now());
      }
    }
    if (this.session && this.session.queued !== this.buffered.length) this.patch({ queued: this.buffered.length });
  }

  private pickUp(): void {
    const ringback = this.ringback;
    if (!ringback) return;
    this.ringback = null;
    if (this.ringbackTimer) clearTimeout(this.ringbackTimer);
    this.ringbackTimer = null;
    this.player?.resumeIn(ringback.pickUp());
    if (this.session?.ringing) this.patch({ ringing: false });
  }

  private pollCues(): void {
    const s = this.session;
    if (!s?.callId) return;
    const busy = this.ringback !== null || (this.player?.isPlaying() ?? false) || (this.capture?.inSpeech() ?? false);
    for (const cue of this.cues.poll(performance.now(), busy)) this.cue(cue);
  }

  private cue(cue: audio.Cue): void {
    if (!this.session?.callId || this.ringback) return;
    try {
      audio.playCue(cue);
    } catch (err) {
      console.error(err);
    }
  }

  private onSpeechMaybe(): void {
    this.cues.quiet(performance.now());
    const s = this.session;
    if (!s?.callId || s.muted) return;
    if (this.player?.isPlaying()) this.player.duck(true);
  }

  private onSpeechStart(): void {
    this.cues.quiet(performance.now());
    const s = this.session;
    if (!s?.callId || s.muted) return;
    const playing = this.player?.isPlaying() ?? false;
    this.greetingOpen = false;
    if (playing || client.phase(s.callId) === "speaking") {
      this.player?.stopAll();
      if (s.speaking) this.patch({ speaking: false });
      this.bargedIn = true;
      client.callFrame({ t: "call.bargein", callId: s.callId });
    } else {
      this.player?.duck(false);
      this.bargedIn = false;
      client.callFrame({ t: "call.hearing", callId: s.callId });
    }
  }

  private onLevel(level: number): void {
    for (const fn of this.levelListeners) fn(level);
  }

  private onCall(c: CallView): void {
    const s = this.session;
    if (s && !s.callId && c.agentId === s.agentId && c.direction === "in" && c.status === "active") {
      this.link(c.id);
      return;
    }
    if (s?.callId === c.id) {
      if (c.status !== "active" && c.status !== "ringing") this.finishRemote(this.dropped || Date.now() - this.reconnectedAt < RECONNECT_GRACE);
      return;
    }
    const a = this.abandoned;
    if (a && a.agentId === c.agentId && c.direction === "in" && c.status === "active" && Date.now() - a.at < 30000) {
      this.abandoned = null;
      this.sendEnd(c.id);
    }
  }

  private onSnapshot(): void {
    for (const callId of [...this.pendingEnds]) {
      if (client.callFrame({ t: "call.end", callId })) this.pendingEnds.delete(callId);
    }
    const s = this.session;
    if (!s?.callId) return;
    const c = client.getState().calls[s.callId];
    if (!c || (c.status !== "active" && c.status !== "ringing")) {
      this.finishRemote(true);
      return;
    }
    this.reconnectedAt = Date.now();
    this.dropped = false;
    client.callFrame({ t: "call.accept", callId: s.callId });
    this.flushUtterances();
  }

  private finishRemote(lost: boolean): void {
    const s = this.session;
    if (!s) return;
    const phrases = this.buffered.slice();
    if (s.callId) this.pendingEnds.delete(s.callId);
    this.teardown();
    try {
      endTone();
    } catch (err) {
      console.error(err);
    }
    const joined = phrases.length > 0 ? joinWavs(phrases) : null;
    if (joined) {
      client.sendVoice(s.agentId, "audio/wav", joined);
      toast(lost ? "The call dropped. What you said was sent as a message." : "Call ended. What you said was sent as a message.", 7000);
      return;
    }
    toast(lost ? "The call dropped" : "Call ended", 5000);
  }

  private teardown(): void {
    void keepScreenOn(false);
    this.captureToken++;
    this.captureAbort?.abort();
    this.captureAbort = null;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
    this.startClientId = null;
    try {
      this.capture?.stop();
    } catch (err) {
      console.error(err);
    }
    this.capture = null;
    this.ringback?.stop();
    this.ringback = null;
    if (this.ringbackTimer) clearTimeout(this.ringbackTimer);
    this.ringbackTimer = null;
    try {
      this.player?.stopAll();
    } catch (err) {
      console.error(err);
    }
    this.buffered = [];
    this.greetingOpen = false;
    this.greetingPlayed = false;
    if (this.cueTimer) clearInterval(this.cueTimer);
    this.cueTimer = null;
    this.cues.reset();
    this.cuePhase = null;
    this.set(null);
  }
}

export const calls = new CallSessions();
