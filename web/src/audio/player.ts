import { sharedContext } from "./context.ts";
import { tapPlayback } from "./level.ts";
import { setPlaying, setSounding } from "./playback.ts";
import { stretchBuffer } from "./stretch.ts";

export type EnqueueOptions = { greeting?: boolean; audible?(at: number): void; scheduled?(at: number): void };
export type Player = { enqueue(mp3: ArrayBuffer, opts?: EnqueueOptions): void; stopAll(): void; duck(on: boolean): void; holdFor(seconds: number): void; resumeIn(seconds: number): void; isPlaying(): boolean; onIdle(cb: () => void): void };

export const DUCKED_GAIN = 0.15;
export type PlayerOptions = { rate?: () => number };

function faster(context: AudioContext, buffer: AudioBuffer, rate: number): AudioBuffer {
  try {
    return stretchBuffer(context, buffer, rate);
  } catch (error) {
    console.error("could not speed up audio", error);
    return buffer;
  }
}

export function createPlayer(options: PlayerOptions = {}): Player {
  const self = {};
  const idleListeners: (() => void)[] = [];
  const sources = new Set<AudioBufferSourceNode>();
  const quiet = new Set<AudioBufferSourceNode>();
  let generation = 0;
  let decoding: Promise<void> = Promise.resolve();
  let pending = 0;
  let pendingQuiet = 0;
  let nextStart = 0;
  let output: GainNode | null = null;
  let ducked = false;

  const setGain = (on: boolean) => {
    ducked = on;
    if (!output) return;
    const now = output.context.currentTime;
    output.gain.cancelScheduledValues(now);
    output.gain.setTargetAtTime(on ? DUCKED_GAIN : 1, now, 0.015);
  };

  const destination = (context: AudioContext): GainNode => {
    if (!output || output.context !== context) {
      output = context.createGain();
      output.gain.value = ducked ? DUCKED_GAIN : 1;
      output.connect(context.destination);
      tapPlayback(context, output);
    }
    return output;
  };

  const busy = () => pending > 0 || sources.size > 0;
  const loud = () => pending - pendingQuiet > 0 || sources.size - quiet.size > 0;

  const signal = () => {
    setPlaying(self, loud());
    setSounding(self, busy());
  };

  const settle = () => {
    signal();
    if (busy()) return;
    for (const listener of idleListeners) {
      try {
        listener();
      } catch (error) {
        console.error(error);
      }
    }
  };

  const play = (context: AudioContext, buffer: AudioBuffer, greeting: boolean, { audible, scheduled }: EnqueueOptions = {}) => {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(destination(context));
    const startAt = Math.max(context.currentTime + 0.02, nextStart);
    nextStart = startAt + buffer.duration;
    sources.add(source);
    if (greeting) quiet.add(source);
    source.onended = () => {
      sources.delete(source);
      quiet.delete(source);
      source.disconnect();
      settle();
    };
    source.start(startAt);
    if (scheduled && context.state === "running") scheduled(performance.now() + (startAt - context.currentTime + (context.outputLatency || 0)) * 1000);
    if (audible && context.state === "running") {
      const first = buffer.getChannelData(0).findIndex((value) => Math.abs(value) > 0.008);
      if (first < 0) return;
      const stamp = context.getOutputTimestamp?.();
      const onset = startAt + first / buffer.sampleRate;
      const at = stamp?.performanceTime && stamp.contextTime ? stamp.performanceTime + (onset - stamp.contextTime) * 1000 : performance.now() + (onset - context.currentTime + (context.outputLatency || 0)) * 1000;
      setTimeout(() => { if (sources.has(source) && context.state === "running") audible(at); }, Math.max(0, at - performance.now()));
    }
  };

  return {
    enqueue(mp3: ArrayBuffer, opts?: EnqueueOptions) {
      const mine = generation;
      const greeting = !!opts?.greeting;
      pending += 1;
      if (greeting) pendingQuiet += 1;
      signal();
      let context: AudioContext;
      let decoded: Promise<AudioBuffer | null>;
      try {
        context = sharedContext();
        decoded = context.decodeAudioData(mp3.slice(0)).catch((error: unknown) => {
          console.error("could not decode audio", error);
          return null;
        });
      } catch (error) {
        console.error("could not decode audio", error);
        pending -= 1;
        if (greeting) pendingQuiet -= 1;
        settle();
        return;
      }
      decoding = decoding
        .then(async () => {
          const buffer = await decoded;
          if (mine !== generation) return;
          pending -= 1;
          if (greeting) pendingQuiet -= 1;
          if (buffer) play(context, faster(context, buffer, options.rate?.() ?? 1), greeting, opts);
          else settle();
        })
        .catch((error: unknown) => {
          console.error("could not play audio", error);
          settle();
        });
    },
    duck(on: boolean) {
      setGain(on);
    },
    resumeIn(seconds: number) {
      try {
        nextStart = sharedContext().currentTime + seconds;
      } catch {
        return;
      }
    },
    holdFor(seconds: number) {
      try {
        nextStart = Math.max(nextStart, sharedContext().currentTime + seconds);
      } catch {
        return;
      }
    },
    stopAll() {
      if (ducked) setGain(false);
      const hadAudio = busy();
      generation += 1;
      decoding = Promise.resolve();
      pending = pendingQuiet = 0;
      nextStart = 0;
      for (const source of [...sources]) {
        source.onended = null;
        try {
          source.stop();
        } catch {}
        source.disconnect();
      }
      sources.clear();
      quiet.clear();
      if (hadAudio) settle();
      else signal();
    },
    isPlaying() {
      return busy();
    },
    onIdle(cb: () => void) {
      idleListeners.push(cb);
    },
  };
}
