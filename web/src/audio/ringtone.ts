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
export const PICKUP_AT = 1.15;
export const INTRO_SECONDS = 1.35;
const RINGBACK_HZ = 425;
const RINGBACK_VOLUME = 0.12;

export function playCallIntro(): { seconds: number; stop(): void } {
  const context = sharedContext();
  const owner = {};
  const master = context.createGain();
  master.gain.value = 1;
  master.connect(context.destination);
  const start = context.currentTime + 0.03;
  const nodes: AudioScheduledSourceNode[] = [];

  const tone = context.createOscillator();
  tone.type = "sine";
  tone.frequency.value = RINGBACK_HZ;
  const toneLevel = context.createGain();
  toneLevel.gain.setValueAtTime(0.0001, start);
  toneLevel.gain.exponentialRampToValueAtTime(RINGBACK_VOLUME, start + 0.03);
  toneLevel.gain.setValueAtTime(RINGBACK_VOLUME, start + RINGBACK_SECONDS - 0.04);
  toneLevel.gain.exponentialRampToValueAtTime(0.0001, start + RINGBACK_SECONDS);
  tone.connect(toneLevel);
  toneLevel.connect(master);
  tone.start(start);
  tone.stop(start + RINGBACK_SECONDS + 0.02);
  nodes.push(tone);

  const clickAt = start + PICKUP_AT;
  const length = Math.round(context.sampleRate * 0.06);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    const t = i / context.sampleRate;
    const decay = Math.exp(-t * 90);
    data[i] = (Math.random() * 2 - 1) * 0.35 * decay + Math.sin(2 * Math.PI * 1400 * t) * 0.15 * decay;
  }
  const click = context.createBufferSource();
  click.buffer = buffer;
  click.connect(master);
  click.start(clickAt);
  nodes.push(click);

  setSounding(owner, true);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    setSounding(owner, false);
    setTimeout(() => master.disconnect(), 100);
  };
  click.onended = finish;

  return {
    seconds: INTRO_SECONDS,
    stop() {
      if (done) return;
      const now = context.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(master.gain.value, now);
      master.gain.linearRampToValueAtTime(0, now + 0.03);
      for (const node of nodes) {
        try {
          node.stop(now + 0.04);
        } catch {}
      }
      finish();
    },
  };
}
