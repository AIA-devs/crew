import { createPlayer, prewarmCallAudio, startRingback, startCallAudio, startRingtone, startVoiceMessage, unlockAudio } from "../../../../web/src/audio/index.ts";
import { echoGuard, playbackActive } from "../../../../web/src/audio/playback.ts";

type Started = { duration: number; when: number; at: number; hz: number };

const streams: MediaStream[] = [];
const realGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
const constraints: unknown[] = [];
navigator.mediaDevices.getUserMedia = async (wanted?: MediaStreamConstraints) => {
  constraints.push(wanted);
  const stream = await realGetUserMedia(wanted);
  streams.push(stream);
  return stream;
};

function crossingHz(buffer: AudioBuffer | null): number {
  if (!buffer || buffer.length < 2) return 0;
  const data = buffer.getChannelData(0);
  let crossings = 0;
  for (let index = 1; index < data.length; index += 1) if (data[index - 1]! < 0 && data[index]! >= 0) crossings += 1;
  return crossings / buffer.duration;
}

const started: Started[] = [];
const realStart = AudioBufferSourceNode.prototype.start;
AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, when?: number, offset?: number, duration?: number) {
  started.push({ duration: this.buffer?.duration ?? 0, when: when ?? 0, at: this.context.currentTime, hz: crossingHz(this.buffer) });
  return realStart.call(this, when, offset, duration);
};

let oscillators = 0;
const realOscillator = AudioContext.prototype.createOscillator;
AudioContext.prototype.createOscillator = function (this: AudioContext) {
  oscillators += 1;
  return realOscillator.call(this);
};

function toBase64(buffer: ArrayBuffer): string {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

function fromBase64(text: string): ArrayBuffer {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const state = {
  utterances: [] as { at: number; wav: string; duringPlayback: boolean }[],
  speechStarts: [] as number[],
  diag: [] as { at: number; event: string; detail: string }[],
  stalls: [] as string[],
  maxLevel: 0,
  callStartedAt: 0,
  callReadyAt: 0,
  call: null as null | { stop(): void; setMuted(muted: boolean): void },
};

const crew = {
  state,
  constraints,
  async startCall() {
    unlockAudio();
    state.callStartedAt = performance.now();
    state.call = await startCallAudio({
      onUtterance: (wav) => state.utterances.push({ at: performance.now(), wav: toBase64(wav), duringPlayback: playbackActive() }),
      onSpeechStart: () => state.speechStarts.push(performance.now()),
      onLevel: (level) => {
        state.maxLevel = Math.max(state.maxLevel, level);
      },
      onDiag: (event, detail) => state.diag.push({ at: performance.now(), event, detail }),
      onStall: (reason) => state.stalls.push(reason),
    });
    state.callReadyAt = performance.now();
  },
  async failedStartWith(kind: "no-track") {
    const real = navigator.mediaDevices.getUserMedia;
    if (kind === "no-track") navigator.mediaDevices.getUserMedia = async () => new MediaStream();
    try {
      return await crew.failedStart();
    } finally {
      navigator.mediaDevices.getUserMedia = real;
    }
  },
  async prewarm() {
    const longTasks: number[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push(Math.round(entry.duration));
    });
    observer.observe({ type: "longtask" });
    const began = performance.now();
    await prewarmCallAudio();
    const ms = Math.round(performance.now() - began);
    await sleep(300);
    observer.disconnect();
    const mainThread = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => name.includes("/vad/") || name.includes("ort.wasm"));
    return { ms, longTasks, mainThread };
  },
  mute(muted: boolean) {
    state.call?.setMuted(muted);
  },
  stopCall() {
    state.call?.stop();
    state.call = null;
  },
  async failedStart() {
    try {
      await crew.startCall();
      return { error: null, liveTracks: crew.liveTracks() };
    } catch (error) {
      return { error: String(error), liveTracks: crew.liveTracks() };
    }
  },
  backgroundPlayer: null as null | ReturnType<typeof createPlayer>,
  playInBackground(clip: string, greeting = false) {
    unlockAudio();
    crew.backgroundPlayer ??= createPlayer();
    crew.backgroundPlayer.enqueue(fromBase64(clip), { greeting });
  },
  stopBackground() {
    crew.backgroundPlayer?.stopAll();
  },
  async playbackSignal(longClip: string, shortClip: string) {
    unlockAudio();
    const player = createPlayer();
    const before = playbackActive();
    player.enqueue(fromBase64(longClip));
    const rightAway = playbackActive();
    await sleep(300);
    const whilePlaying = playbackActive();
    player.stopAll();
    const afterStop = playbackActive();
    player.enqueue(fromBase64(shortClip));
    await new Promise<void>((resolve) => player.onIdle(resolve));
    return { before, rightAway, whilePlaying, afterStop, afterIdle: playbackActive() };
  },
  liveTracks() {
    return streams.flatMap((stream) => stream.getTracks()).filter((track) => track.readyState === "live").length;
  },
  async player(clips: string[], stopAfterMs: number | null, rate?: number) {
    unlockAudio();
    started.length = 0;
    const player = createPlayer(rate === undefined ? {} : { rate: () => rate });
    let idle = 0;
    const idleAt: number[] = [];
    player.onIdle(() => {
      idle += 1;
      idleAt.push(performance.now());
    });
    const t0 = performance.now();
    for (const clip of clips) player.enqueue(fromBase64(clip));
    const playingRightAway = player.isPlaying();
    if (stopAfterMs !== null) {
      await sleep(stopAfterMs);
      player.stopAll();
      const playingAfterStop = player.isPlaying();
      await sleep(300);
      return { playingRightAway, playingAfterStop, idle, idleAfterMs: idleAt.map((at) => at - t0), started: [...started], playingAtEnd: player.isPlaying() };
    }
    while (player.isPlaying() && performance.now() - t0 < 15000) await sleep(20);
    const doneAfterMs = performance.now() - t0;
    player.enqueue(fromBase64(clips[0]!));
    while (player.isPlaying() && performance.now() - t0 < 15000) await sleep(20);
    return { playingRightAway, idle, idleAfterMs: idleAt.map((at) => at - t0), doneAfterMs, started: [...started], playingAtEnd: player.isPlaying() };
  },
  async intro(clip: string, pickUpAfterMs: number) {
    unlockAudio();
    started.length = 0;
    const before = oscillators;
    const player = createPlayer();
    const ringback = startRingback();
    player.holdFor(3600);
    const soundingRightAway = echoGuard(0).any;
    await sleep(pickUpAfterMs);
    const tones = oscillators - before;
    const wait = ringback.pickUp();
    player.resumeIn(wait);
    player.enqueue(fromBase64(clip), { greeting: true });
    const t0 = performance.now();
    while (!started.some((entry) => entry.duration > 0.2) && performance.now() - t0 < 5000) await sleep(20);
    const greeting = started.find((entry) => entry.duration > 0.2) ?? null;
    await sleep(1500);
    return { wait, tones, tonesAfter: oscillators - before - tones, soundingRightAway, greetingDelay: greeting ? greeting.when - greeting.at : null, clicks: started.filter((entry) => entry.duration < 0.2).map((entry) => entry.when - entry.at) };
  },
  async ringtone(ringMs: number) {
    unlockAudio();
    const before = oscillators;
    const ring = startRingtone();
    await sleep(ringMs);
    const during = oscillators - before;
    ring.stop();
    const atStop = oscillators;
    await sleep(1500);
    return { during, afterStop: oscillators - atStop };
  },
  async voiceMessage(recordMs: number) {
    const recording = await startVoiceMessage();
    await sleep(recordMs);
    const { data, mime } = await recording.stop();
    const head = Array.from(new Uint8Array(data.slice(0, 4)));
    return { size: data.byteLength, mime, head, data: toBase64(data), liveTracks: crew.liveTracks() };
  },
  async cancelledVoiceMessage() {
    const recording = await startVoiceMessage();
    await sleep(300);
    recording.cancel();
    await sleep(100);
    return { liveTracks: crew.liveTracks() };
  },
};

(window as unknown as { crew: typeof crew }).crew = crew;
document.body.dataset.ready = "1";
