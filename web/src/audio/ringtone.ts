import { sharedContext } from "./context.ts";
import { setSounding } from "./playback.ts";

const NOTES = [
  { hz: 659.25, at: 0 },
  { hz: 830.61, at: 0.2 },
  { hz: 659.25, at: 0.55 },
  { hz: 830.61, at: 0.75 },
];
const NOTE_SECONDS = 0.32;
const CYCLE_SECONDS = 2.6;
const VOLUME = 0.18;

export function startRingtone(): { stop(): void } {
  const context = sharedContext();
  const master = context.createGain();
  master.gain.value = 1;
  master.connect(context.destination);
  const voices = new Set<OscillatorNode>();
  let nextCycle = context.currentTime + 0.05;
  let stopped = false;

  const note = (hz: number, at: number) => {
    const oscillator = context.createOscillator();
    const overtone = context.createOscillator();
    const envelope = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = hz;
    overtone.type = "sine";
    overtone.frequency.value = hz * 2;
    const overtoneLevel = context.createGain();
    overtoneLevel.gain.value = 0.25;
    envelope.gain.setValueAtTime(0.0001, at);
    envelope.gain.exponentialRampToValueAtTime(VOLUME, at + 0.02);
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + NOTE_SECONDS);
    oscillator.connect(envelope);
    overtone.connect(overtoneLevel);
    overtoneLevel.connect(envelope);
    envelope.connect(master);
    for (const node of [oscillator, overtone]) {
      voices.add(node);
      node.onended = () => {
        voices.delete(node);
        node.disconnect();
      };
      node.start(at);
      node.stop(at + NOTE_SECONDS + 0.05);
    }
  };

  const schedule = () => {
    if (stopped) return;
    while (nextCycle < context.currentTime + CYCLE_SECONDS) {
      for (const { hz, at } of NOTES) note(hz, nextCycle + at);
      nextCycle += CYCLE_SECONDS;
    }
  };

  schedule();
  const timer = setInterval(schedule, 500);

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      const now = context.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(master.gain.value, now);
      master.gain.linearRampToValueAtTime(0, now + 0.05);
      for (const voice of voices) {
        try {
          voice.stop(now + 0.06);
        } catch {}
      }
      setTimeout(() => master.disconnect(), 200);
    },
  };
}

export const RINGBACK_SECONDS = 1.0;
export const RINGBACK_PAUSE = 2.0;
export const PICKUP_GAP = 0.15;
export const CLICK_SECONDS = 0.06;
const RINGBACK_HZ = 425;
const RINGBACK_VOLUME = 0.12;

export type Ringback = { pickUp(): number; stop(): void };

export function startRingback(): Ringback {
  const context = sharedContext();
  const owner = {};
  const master = context.createGain();
  master.gain.value = 1;
  master.connect(context.destination);
  const start = context.currentTime + 0.03;
  const tones: { node: OscillatorNode; level: GainNode; at: number }[] = [];
  let nextTone = start;
  let state: "ringing" | "picked" | "stopped" = "ringing";

  const tone = (at: number) => {
    const node = context.createOscillator();
    node.type = "sine";
    node.frequency.value = RINGBACK_HZ;
    const level = context.createGain();
    level.gain.setValueAtTime(0.0001, at);
    level.gain.exponentialRampToValueAtTime(RINGBACK_VOLUME, at + 0.03);
    level.gain.setValueAtTime(RINGBACK_VOLUME, at + RINGBACK_SECONDS - 0.04);
    level.gain.exponentialRampToValueAtTime(0.0001, at + RINGBACK_SECONDS);
    node.connect(level);
    level.connect(master);
    node.start(at);
    node.stop(at + RINGBACK_SECONDS + 0.02);
    const entry = { node, level, at };
    tones.push(entry);
    node.onended = () => {
      node.disconnect();
      level.disconnect();
      const index = tones.indexOf(entry);
      if (index >= 0) tones.splice(index, 1);
    };
  };

  const schedule = () => {
    if (state !== "ringing") return;
    while (nextTone < context.currentTime + RINGBACK_SECONDS + RINGBACK_PAUSE) {
      tone(nextTone);
      nextTone += RINGBACK_SECONDS + RINGBACK_PAUSE;
    }
  };

  const release = () => {
    setSounding(owner, false);
    setTimeout(() => master.disconnect(), 200);
  };

  setSounding(owner, true);
  schedule();
  const timer = setInterval(schedule, 400);

  const silenceFrom = (at: number) => {
    for (const entry of tones) {
      if (entry.at >= at) {
        try {
          entry.node.stop(at);
        } catch {}
        continue;
      }
      const end = entry.at + RINGBACK_SECONDS;
      if (end <= at) continue;
      entry.level.gain.cancelScheduledValues(at);
      entry.level.gain.setValueAtTime(RINGBACK_VOLUME, at);
      entry.level.gain.exponentialRampToValueAtTime(0.0001, at + 0.04);
      try {
        entry.node.stop(at + 0.05);
      } catch {}
    }
  };

  return {
    pickUp() {
      if (state !== "ringing") return 0;
      state = "picked";
      clearInterval(timer);
      const now = context.currentTime;
      const firstEnd = start + RINGBACK_SECONDS;
      const inTone = tones.find((entry) => entry.at <= now && now < entry.at + RINGBACK_SECONDS);
      const toneEnd = now < firstEnd ? firstEnd : inTone ? now + 0.05 : now;
      silenceFrom(toneEnd);
      const clickAt = toneEnd + PICKUP_GAP;
      const length = Math.round(context.sampleRate * CLICK_SECONDS);
      const buffer = context.createBuffer(1, length, context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let index = 0; index < length; index += 1) {
        const t = index / context.sampleRate;
        const decay = Math.exp(-t * 90);
        data[index] = (Math.random() * 2 - 1) * 0.35 * decay + Math.sin(2 * Math.PI * 1400 * t) * 0.15 * decay;
      }
      const click = context.createBufferSource();
      click.buffer = buffer;
      click.connect(master);
      click.onended = release;
      click.start(clickAt);
      return clickAt + CLICK_SECONDS + 0.1 - now;
    },
    stop() {
      if (state === "stopped") return;
      const wasRinging = state === "ringing";
      state = "stopped";
      clearInterval(timer);
      silenceFrom(context.currentTime);
      if (wasRinging) release();
    },
  };
}
