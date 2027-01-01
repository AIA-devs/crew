import { Arrival } from "./arrival.ts";
import * as audio from "./audio/index.ts";
import { client, newClientId } from "./client.ts";
import { leaveFor } from "./departure.ts";
import { browsingOnly, environmentLinks, reloadEnvironments } from "./environments.ts";
import { currentLine, matchesFloor } from "./meeting.ts";
import { micErrorText, stallNote, whenIdle } from "./micNotes.ts";
import { markMissedMove } from "./missedMoves.ts";
import { endTone } from "./notify.ts";
import { toast } from "./toast.ts";
import { ARRIVAL_TIMEOUT_MS, callSince, lateTransfer, moveSession, ownsLeg, startsWithGreeting, transferOf, wantsServers, type LocalMove, type Outcome, type RemoteMove, type Server, type TransferNote } from "./transfer.ts";
import type { CallView, MeetingTarget, RoomSeat } from "./types.ts";
import { keepScreenOn } from "./wakeLock.ts";
import { joinWavs } from "./wavJoin.ts";

type Player = import("./audio/player.ts").Player;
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
  legs: string[];
  speaking?: boolean;
  ringing?: boolean;
  firstAt?: number;
  transfer?: TransferNote;
  leaving?: string;
  next?: { agentId: string; name: string; server: string; look: string | null };
  joining?: boolean;
  tap?: boolean;
};

const MAX_QUEUED = 6;
const CONNECT_TIMEOUT = 15000;
const JOINING_MAX_MS = 10_000;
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
  private speechVersion?: number;
  private floorVersion?: number;
  private speakers = new Map<number, RoomSeat>();
  private readonly versions = new WeakMap<ArrayBuffer, number>();
  private requestEnds = new Map<string, number>();
  private timing?: { version: number; end: number; floor: number; received?: number };
  private streamFrames: Float32Array[] | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private startClientId: string | null = null;
  private pendingGroup = false;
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
  private servers: Server[] | null = null;
  private arrival = new Arrival({
    idle: () => this.session === null,
    servers: () => this.servers,
    start: (agentId, ticket) => this.start(agentId, ticket),
    showTap: (agentId) => this.showTap(agentId),
    dropTap: () => {
      if (this.session?.tap) this.teardown();
    },
    serverKnown: (name) => {
      const s = this.session;
      if (name && this.startTicket && s?.transfer && !s.transfer.server) this.patch({ transfer: { ...s.transfer, server: name } });
    }
  });
  private startTicket: string | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private stopLeaving: (() => void) | null = null;
  private serversAskedFor: string | null = null;

  constructor() {
    client.on("call", (c) => this.onCall(c));
    client.on("ack", (clientId, callId, error) => this.onAck(clientId, callId, error));
    client.on("moved", (callId) => {
      if (!ownsLeg(this.session, callId)) return;
      this.release();
      toast("The call continues on another device");
    });
    client.on("audio", (h, data) => {
      const s = this.session;
      if (!s?.callId || !ownsLeg(s, h.callId)) return;
      const floor = client.getState().calls[h.callId]?.floor;
      const version = floor?.floorVersion;
      if (floor && !matchesFloor(floor, h.speaker, h.floorVersion)) return;
      const timing = h.kind === "reply" && this.timing?.version === version ? this.timing : undefined;
      if (timing) timing.received ??= performance.now();
      if (s.joining && h.callId === s.callId && h.kind !== "filler") this.joined();
      this.pickUp();
      this.cues.quiet(performance.now());
      if (this.talkingOver(s.callId)) return;
      if (h.callId === s.callId && (h.kind ? h.kind !== "filler" : client.phase(h.callId) === "speaking")) this.spokenAudio++;
      const greeting = h.kind ? h.kind === "greeting" : this.greetingOpen;
      if (greeting) this.greetingPlayed = true;
      const scheduled = h.item ? (at: number) => client.presentationClock.schedule(h, at) : undefined;
      this.ensurePlayer().enqueue(data, { greeting, scheduled, audible: timing ? (at) => {
        if (this.timing !== timing) return;
        this.timing = undefined;
        this.diag("floor-audible", JSON.stringify({ version, floorMs: Math.round(timing.floor - timing.end), audioMs: Math.round(timing.received! - timing.floor), outputMs: Math.round(at - timing.received!), totalMs: Math.round(at - timing.end) }));
      } : undefined });
      if (h.kind !== "filler" && this.session && !this.session.speaking) this.patch({ speaking: true });
    });
    client.on("stopAudio", (callId) => {
      if (this.session?.callId === callId) {
        this.player?.stopAll();
        if (this.session.speaking) this.patch({ speaking: false });
      }
    });
    client.on("snapshot", () => this.onSnapshot());
    client.subscribe(() => {
      this.arrival.tryNow();
      const s = this.session;
      if (this.ringback && s?.callId && (client.phase(s.callId) === "speaking" || client.getState().calls[s.callId]?.direction === "out")) this.pickUp();
      if (!s) return;
      const state = client.getState();
      if (state.conn !== "open") this.dropped = true;
      const c = s.callId ? state.calls[s.callId] : undefined;
      if (c?.floor && c.status === "active" && this.floorVersion !== c.floor.floorVersion) this.noteFloor(c);
      if (c && c.transcript.length !== this.seenLines) this.trackTranscript(c);
      const phase = s.callId ? (client.phase(s.callId) ?? null) : null;
      if (s.joining && phase === "speaking") this.joined();
      if (phase !== this.cuePhase) {
        this.cuePhase = phase;
        for (const cue of this.cues.phaseChanged(phase, performance.now())) this.cue(cue);
      }
    });
    if (!browsingOnly) setTimeout(() => whenIdle(() => void audio.prewarmCallAudio()), PREWARM_DELAY);
    void environmentLinks().then((links) => {
      this.servers = links;
      this.arrival.tryNow();
    });
    window.addEventListener("pagehide", () => {
      const s = this.session;
      if (s?.callId && !s.leaving) client.callFrame({ t: "call.end", callId: s.callId });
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
    this.boundJoining(s);
    for (const fn of this.listeners) fn();
  }

  private boundJoining(s: Session | null): void {
    if (s?.joining) {
      this.joinTimer ??= setTimeout(() => {
        this.joinTimer = null;
        if (this.session?.joining) this.patch({ joining: false });
      }, JOINING_MAX_MS);
      return;
    }
    if (this.joinTimer) clearTimeout(this.joinTimer);
    this.joinTimer = null;
  }

  private trackTranscript(c: CallView): void {
    const s = this.session;
    if (!s) return;
    const lines = c.transcript;
    if (this.seenLines > lines.length) this.seenLines = lines.length;
    const silent: number[] = [];
    for (let i = this.seenLines; i < lines.length; i++) {
      if (lines[i].who !== "agent" || (c.floor && !currentLine(c.floor, lines[i]))) continue;
      if (s.joining && c.id === s.callId) this.joined();
      if (this.spokenAudio === 0) silent.push(i);
      this.spokenAudio = 0;
    }
    this.seenLines = lines.length;
    if (silent.length) this.patch({ unspoken: [...s.unspoken, ...silent] });
  }

  private patch(p: Partial<Session>): void {
    if (this.session) this.set({ ...this.session, ...p });
  }

  private joined(): void {
    if (this.session?.joining && !this.session.leaving) this.patch({ joining: false });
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

  private begin(agentId: string, callId: string | null, since = Date.now()): void {
    void keepScreenOn(true);
    this.dropped = false;
    this.noteFloor(callId ? client.getState().calls[callId] : undefined);
    this.greetingOpen = callId === null;
    this.greetingPlayed = false;
    this.seenLines = callId ? (client.getState().calls[callId]?.transcript.length ?? 0) : 0;
    this.spokenAudio = 0;
    this.set({ agentId, callId, muted: false, mic: "starting", micError: null, micNote: null, since, queued: 0, unspoken: [], legs: [] });
    this.cues.reset();
    this.cuePhase = null;
    if (this.cueTimer) clearInterval(this.cueTimer);
    this.cueTimer = setInterval(() => this.pollCues(), CUE_POLL_MS);
    this.openMic();
  }

  start(agentId: string, ticket?: string, participants?: MeetingTarget[]): void {
    const waiting = this.session?.tap ? this.session : null;
    if (browsingOnly || (this.session && !waiting)) return;
    this.unlock();
    const player = this.ensurePlayer();
    const clientId = newClientId();
    if (!client.callFrame({ t: "call.start", agentId, clientId, ...(ticket ? { ticket } : {}), ...(participants ? { participants } : {}) })) {
      if (waiting) this.teardown();
      toast(ticket ? this.arrival.didNotReach() : "No connection to the server, the call didn’t start");
      return;
    }
    if (!ticket) {
      try {
        this.ringback = audio.startRingback();
        player.holdFor(RINGBACK_HOLD_SECONDS);
        this.ringbackTimer = setTimeout(() => this.pickUp(), RINGBACK_MAX_MS);
      } catch (err) {
        console.error(err);
      }
    }
    this.startClientId = clientId;
    this.pendingGroup = participants !== undefined;
    if (this.pendingGroup) this.abandoned = null;
    this.begin(agentId, null, waiting?.since);
    this.startTicket = ticket ?? null;
    if (this.ringback) this.patch({ ringing: true });
    if (ticket) this.patch({ joining: true });
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (this.session && !this.session.callId) {
        toast(this.startTicket ? this.arrival.didNotReach() : "Couldn’t start the call", this.startTicket ? 6000 : undefined);
        this.abandon();
        this.teardown();
      }
    }, ticket ? ARRIVAL_TIMEOUT_MS : CONNECT_TIMEOUT);
  }

  continueCall(): void {
    const s = this.session;
    const ticket = s?.tap ? this.arrival.tapped() : null;
    if (s && ticket) this.start(s.agentId, ticket);
  }

  takeCallRoute(trusted = false): void {
    if (!browsingOnly) this.arrival.take(trusted);
  }

  private showTap(agentId: string): void {
    this.set({ agentId, callId: null, muted: false, mic: "starting", micError: null, micNote: null, since: Date.now(), queued: 0, unspoken: [], legs: [], tap: true });
  }

  private nameOf(agentId: string): string {
    return client.getState().agents.find((a) => a.id === agentId)?.name ?? agentId;
  }

  accept(call: CallView): void {
    if (browsingOnly || this.session) return;
    this.unlock();
    this.ensurePlayer();
    if (!client.callFrame({ t: "call.accept", callId: call.id })) {
      toast("No connection to the server");
      return;
    }
    this.begin(call.agentId, call.id);
  }

  rejoin(call: CallView): void {
    if (browsingOnly || this.session) return;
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
    if (s.leaving) {
      this.missMove(null);
      return;
    }
    if (s.callId) this.sendEnd(s.callId);
    else if (!s.tap) this.abandon();
    const { sent, unsent } = this.pendingGroup ? { sent: false, unsent: this.buffered.length > 0 } : this.passWords(s.agentId);
    if (unsent) toast(`${sent ? "Some of what" : "What"} you said offline was not sent. Please say it again.`, 7000);
    else if (sent) toast("What you said offline will be sent as a message", 6000);
    this.teardown();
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
    if (muted && s.callId && !s.leaving) client.callFrame({ t: "call.muted", callId: s.callId });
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
    if (!this.pendingGroup) this.abandoned = { agentId: s.agentId, at: Date.now() };
    if (this.startClientId) this.abandonedStarts.add(this.startClientId);
  }

  private link(callId: string): void {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
    this.startClientId = null;
    this.pendingGroup = false;
    if (this.session && this.session.callId !== callId) this.patch({ callId });
    const c = client.getState().calls[callId];
    if (c) {
      this.noteFloor(c);
      this.trackTranscript(c);
      this.noteArrival(c);
    }
    this.flushUtterances();
  }

  private noteArrival(c: CallView): void {
    const s = this.session;
    if (!s || s.callId !== c.id) return;
    if (startsWithGreeting(c)) {
      if (this.startTicket) toast(lateTransfer(this.nameOf(c.agentId)), 6000);
      this.startTicket = null;
      return;
    }
    this.greetingOpen = false;
    if (!this.startTicket || s.transfer || !c.from?.environment) return;
    const here = this.arrival.server() ?? this.servers?.find((one) => one.current)?.name ?? null;
    this.patch({ transfer: { from: c.from.name, fromServer: c.from.environment.name, to: this.nameOf(c.agentId), server: here, at: Date.now() } });
  }

  private follow(move: LocalMove): void {
    const s = this.session;
    if (!s?.callId || s.leaving || s.legs.includes(move.callId)) return;
    const state = client.getState();
    const note: TransferNote = { from: move.from ?? this.nameOf(s.agentId), fromServer: null, to: move.to ?? this.nameOf(move.agentId), server: null, at: Date.now() };
    this.streamId = null;
    this.streamFrames = [];
    this.streams = new WeakMap();
    this.greetingOpen = false;
    this.spokenAudio = 0;
    this.seenLines = state.calls[move.callId]?.transcript.length ?? 0;
    this.set({ ...moveSession(s, move, note, callSince(s, state.calls[s.callId] ?? null)), joining: true });
    client.callFrame({ t: "call.accept", callId: move.callId });
    this.diag("transfer", `${s.callId} → ${move.callId}`);
    this.flushUtterances();
    const next = client.getState().calls[move.callId];
    if (next) this.onCall(next);
  }

  private leave(move: RemoteMove): void {
    const s = this.session;
    if (!s?.callId || s.leaving) return;
    this.pendingEnds.delete(s.callId);
    this.streamId = null;
    this.streamFrames = [];
    const here = this.servers?.find((one) => one.current)?.name ?? null;
    this.patch({ leaving: move.server, next: { agentId: move.agentId, name: move.name, server: move.server, look: move.look }, joining: true, transfer: { from: this.nameOf(s.agentId), fromServer: here, to: move.name, server: move.server, at: Date.now() } });
    this.diag("transfer-away", move.server);
    const since = s.since;
    this.stopLeaving = leaveFor(move, {
      still: () => this.session?.since === since && !!this.session.leaving,
      playing: () => this.player?.isPlaying() ?? false,
      passOn: () => this.passOn(s.agentId),
      stay: (hash) => {
        this.teardown();
        history.replaceState(history.state, "", hash);
        this.takeCallRoute(true);
      },
      miss: (server) => this.missMove(server)
    });
  }

  private noteFloor(call?: CallView): void {
    const previous = this.floorVersion;
    this.floorVersion = call?.floor?.floorVersion;
    if (!call?.floor) return;
    const { floorVersion: version, activeSpeaker, utteranceId } = call.floor;
    this.speakers.set(version, activeSpeaker);
    if (previous === undefined || version <= previous) return;
    this.player?.stopAll();
    this.greetingOpen = false;
    this.spokenAudio = 0;
    this.patch({ joining: false, speaking: false, unspoken: [] });
    const end = utteranceId ? this.requestEnds.get(utteranceId) : undefined;
    this.timing = end === undefined ? undefined : { end, version, floor: performance.now() };
    if (this.timing) this.diag("floor-change", JSON.stringify({ version, ms: Math.round(this.timing.floor - this.timing.end) }));
  }

  private passWords(agentId: string): { sent: boolean; unsent: boolean } {
    const groups: { to: string; wavs: ArrayBuffer[] }[] = [];
    let unsent = false;
    for (const wav of this.buffered) {
      const version = this.versions.get(wav);
      const seat = version === undefined ? undefined : this.speakers.get(version);
      const to = version === undefined ? agentId : seat?.environment ? undefined : seat?.agentId;
      const last = groups.at(-1);
      if (!to) unsent = true;
      else if (last?.to === to) last.wavs.push(wav);
      else groups.push({ to, wavs: [wav] });
    }
    this.buffered = [];
    let sent = false;
    for (const { to, wavs } of groups) {
      const joined = joinWavs(wavs);
      if (joined) {
        client.sendVoice(to, "audio/wav", joined);
        sent = true;
      } else unsent = true;
    }
    return { sent, unsent };
  }

  private passOn(agentId: string): string | null {
    const joined = this.buffered.length > 0 ? joinWavs(this.buffered) : null;
    this.buffered = [];
    if (this.session?.queued) this.patch({ queued: 0 });
    return joined ? client.sendVoice(agentId, "audio/wav", joined) : null;
  }

  private missMove(server: string | null): void {
    const s = this.session;
    if (!s) return;
    this.passOn(s.agentId);
    this.teardown();
    if (!server) return;
    if (s.callId) markMissedMove(s.callId);
    toast(`The call did not reach ${server}`, 6000);
  }

  private onAck(clientId: string, callId: string | null, error: string | null): void {
    if (this.abandonedStarts.delete(clientId)) {
      if (callId && !error) this.sendEnd(callId);
      return;
    }
    if (clientId !== this.startClientId) return;
    const s = this.session;
    if (!s) return;
    const known = this.pendingGroup && callId ? client.getState().calls[callId] : undefined;
    if (error || !callId || (known && (known.agentId !== s.agentId || known.status !== "active"))) {
      this.startClientId = null;
      if (s.callId) return;
      if (this.startTicket) toast(this.arrival.didNotReach(), 6000);
      else toast(error ? `Couldn’t start the call: ${error}` : "Couldn’t start the call");
      this.teardown();
      return;
    }
    if (this.pendingGroup) this.dropped = false;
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
          if (this.session?.callId && this.speechVersion !== undefined) client.callFrame({ t: "call.quiet", callId: this.session.callId, stream: this.streamId ?? undefined });
          this.speechVersion = undefined;
          this.streamId = null;
          this.streamFrames = [];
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
      this.streamFrames = s?.callId && !s.muted && !s.leaving && client.connected ? [] : null;
      if (this.streamFrames && !this.streamId) this.streamId = newClientId();
    }
    if (!this.streamId || !this.streamFrames) return;
    this.streamFrames.push(...frames);
    if (this.streamFrames.reduce((sum, frame) => sum + frame.length, 0) >= STREAM_CHUNK_SAMPLES) this.flushStream();
  }

  private flushStream(): void {
    const callId = this.session?.callId;
    const frames = this.streamFrames;
    if (!this.streamId || !callId || !frames?.length) return;
    this.streamFrames = [];
    const samples = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0));
    let at = 0;
    for (const frame of frames) {
      samples.set(frame, at);
      at += frame.length;
    }
    const floorVersion = this.speechVersion ?? this.floorVersion;
    if (!client.callFrame({ t: "call.stream", callId, stream: this.streamId, floorVersion }, audio.encodePcm16(samples))) this.streamFrames = null;
  }

  private talkingOver(callId: string): boolean {
    const s = this.session;
    if (!s || s.muted || s.leaving || !this.capture?.inSpeech()) return false;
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
    const stream = this.streamId ?? newClientId();
    this.streamId = null;
    const floor = this.speechVersion ?? this.floorVersion;
    this.speechVersion = undefined;
    if (floor !== undefined) {
      this.versions.set(wav, floor);
      const samples = new Int16Array(wav, 44);
      let tail = 0;
      while (tail < samples.length && Math.abs(samples[samples.length - tail - 1]!) < 260) tail++;
      this.requestEnds.set(stream, performance.now() - tail / 16);
      if (this.requestEnds.size > 24) this.requestEnds.delete(this.requestEnds.keys().next().value!);
    }
    if (!s || s.muted) return;
    this.greetingOpen = false;
    if (stream) this.streams.set(wav, stream);
    this.buffered.push(wav);
    if (this.buffered.length > MAX_QUEUED) this.buffered.shift();
    this.flushUtterances();
  }

  private flushUtterances(): void {
    const callId = this.session?.leaving ? null : this.session?.callId;
    if (callId) {
      while (this.buffered.length > 0) {
        const wav = this.buffered[0]!;
        const stream = this.streams.get(wav);
        if (!client.callFrame({ t: "call.utterance", callId, floorVersion: this.versions.get(wav), mime: "audio/wav", ...(stream ? { stream } : {}) }, wav)) break;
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
    if (!s?.callId || s.muted || s.leaving) return;
    this.speechVersion = client.getState().calls[s.callId]?.floor?.pendingVersion ?? this.floorVersion;
    this.streamId = newClientId();
    const playing = this.player?.isPlaying() ?? false;
    this.greetingOpen = false;
    if (playing || client.phase(s.callId) === "speaking") {
      this.player?.stopAll();
      if (s.speaking) this.patch({ speaking: false });
      this.bargedIn = true;
      client.callFrame({ t: "call.bargein", callId: s.callId, stream: this.streamId });
    } else {
      this.player?.duck(false);
      this.bargedIn = false;
      client.callFrame({ t: "call.hearing", callId: s.callId, stream: this.streamId });
    }
  }

  private onLevel(level: number): void {
    for (const fn of this.levelListeners) fn(level);
  }

  private onCall(c: CallView): void {
    if (this.pendingGroup) return;
    const s = this.session;
    if (s && !s.callId && !s.tap && c.agentId === s.agentId && c.direction === "in" && c.status === "active") {
      this.link(c.id);
      return;
    }
    if (wantsServers(s, c, this.servers) && this.serversAskedFor !== c.id) {
      this.serversAskedFor = c.id;
      void this.askServers().then(() => this.onCall(c));
      return;
    }
    const outcome = transferOf(s, c, this.servers ?? []);
    if (outcome) {
      this.settle(outcome, this.dropped || Date.now() - this.reconnectedAt < RECONNECT_GRACE);
      return;
    }
    if (s?.callId === c.id) {
      this.noteArrival(c);
      return;
    }
    const a = this.abandoned;
    if (a && !c.from && a.agentId === c.agentId && c.direction === "in" && c.status === "active" && Date.now() - a.at < 30000) {
      this.abandoned = null;
      this.sendEnd(c.id);
    }
  }

  private async askServers(): Promise<void> {
    const known = this.servers ?? (await environmentLinks());
    this.servers = known.length > 0 ? known : await reloadEnvironments();
  }

  private settle(outcome: Outcome, lost: boolean): void {
    if (outcome.kind === "local") this.follow(outcome);
    else if (outcome.kind === "remote") this.leave(outcome);
    else if (!this.session?.leaving) this.finishRemote(lost);
  }

  private onSnapshot(): void {
    for (const callId of [...this.pendingEnds]) {
      if (client.callFrame({ t: "call.end", callId })) this.pendingEnds.delete(callId);
    }
    const s = this.session;
    if (!s?.callId || s.leaving) return;
    const c = client.getState().calls[s.callId];
    if (!c) {
      this.finishRemote(true);
      return;
    }
    const outcome = transferOf(s, c, this.servers ?? []);
    if (outcome) {
      this.settle(outcome, true);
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
    const { sent, unsent } = this.passWords(s.agentId);
    if (s.callId) this.pendingEnds.delete(s.callId);
    this.teardown();
    try {
      endTone();
    } catch (err) {
      console.error(err);
    }
    const end = lost ? "The call dropped" : "Call ended";
    if (unsent) toast(`${end}. ${sent ? "Some of what" : "What"} you said was not sent. Please say it again.`, 7000);
    else if (sent) toast(`${end}. What you said was sent as a message.`, 7000);
    else toast(end, 5000);
  }

  private teardown(): void {
    void keepScreenOn(false);
    this.captureToken++;
    this.captureAbort?.abort();
    this.captureAbort = null;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
    if (this.pendingGroup && this.startClientId) client.cancelCallStart(this.startClientId);
    this.pendingGroup = false;
    this.startClientId = null;
    this.startTicket = null;
    this.stopLeaving?.();
    this.stopLeaving = null;
    this.arrival.end();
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
    this.requestEnds.clear();
    this.streamId = this.streamFrames = null;
    this.timing = undefined;
    this.speechVersion = this.floorVersion = undefined;
    this.speakers.clear();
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
