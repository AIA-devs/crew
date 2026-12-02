export type ChirpNote = {
  at: number;
  seconds: number;
  level: number;
  from?: number;
  to?: number;
  bend?: number;
  path?: number[];
  vibrato?: { hz: number; depth: number };
  trillHz?: number;
  harmonics?: [number, number];
};

export const CHIRP_FILE = "chirp.wav";
export const CHIRP_SAMPLE_RATE = 44100;
export const CHIRP_PEAK = 0.8;

export const CHIRP_NOTES: ChirpNote[] = [
  { at: 0, seconds: 0.05, from: 3000, to: 4500, level: 0.8, bend: -0.2 },
  { at: 0.085, seconds: 0.032, from: 4700, to: 3500, level: 0.6 },
  { at: 0.13, seconds: 0.032, from: 4700, to: 3500, level: 0.65 },
  { at: 0.185, seconds: 0.11, from: 2900, to: 4100, level: 0.9, bend: 0.25, vibrato: { hz: 42, depth: 120 } },
];

const TAIL_SECONDS = 0.06;
const ATTACK_SECONDS = 0.01;
const RELEASE_SECONDS = 0.015;
const ECHOES: [number, number][] = [
  [0.021, 0.12],
  [0.043, 0.06],
];

function rise(x: number): number {
  return 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, x)));
}

function pitch(note: ChirpNote, progress: number, t: number): number {
  let hz: number;
  if (note.path && note.path.length > 1) {
    const x = progress * (note.path.length - 1);
    const k = Math.min(note.path.length - 2, Math.floor(x));
    hz = note.path[k]! + (note.path[k + 1]! - note.path[k]!) * rise(x - k);
  } else {
    const from = note.from ?? 3000;
    const to = note.to ?? from;
    hz = from + (to - from) * (progress + (note.bend ?? 0) * Math.sin(Math.PI * progress));
  }
  if (note.vibrato) hz += note.vibrato.depth * Math.sin(2 * Math.PI * note.vibrato.hz * t);
  return hz;
}

export function chirpSamples(sampleRate: number = CHIRP_SAMPLE_RATE, notes: ChirpNote[] = CHIRP_NOTES, peak: number = CHIRP_PEAK): Float32Array {
  const end = Math.max(...notes.map((note) => note.at + note.seconds)) + TAIL_SECONDS;
  const dry = new Float32Array(Math.ceil(end * sampleRate));
  for (const note of notes) {
    const start = Math.round(note.at * sampleRate);
    const count = Math.round(note.seconds * sampleRate);
    const [second, third] = note.harmonics ?? [0.1, 0.025];
    let phase = 0;
    for (let index = 0; index < count && start + index < dry.length; index += 1) {
      const progress = index / count;
      const t = index / sampleRate;
      phase += (2 * Math.PI * pitch(note, progress, t)) / sampleRate;
      const body = Math.sqrt(Math.sin(Math.PI * Math.min(1, progress * 0.85 + 0.15)));
      let envelope = rise(t / ATTACK_SECONDS) * rise((count - index) / sampleRate / RELEASE_SECONDS) * body * note.level;
      if (note.trillHz) envelope *= 0.6 + 0.4 * Math.cos(2 * Math.PI * note.trillHz * t);
      dry[start + index]! += (Math.sin(phase) + second * Math.sin(2 * phase) + third * Math.sin(3 * phase)) * envelope;
    }
  }
  const out = new Float32Array(dry);
  for (const [delay, gain] of ECHOES) {
    const shift = Math.round(delay * sampleRate);
    for (let index = shift; index < dry.length; index += 1) out[index]! += dry[index - shift]! * gain;
  }
  let max = 0;
  for (const value of out) max = Math.max(max, Math.abs(value));
  if (max > 0) for (let index = 0; index < out.length; index += 1) out[index] = (out[index]! / max) * peak;
  return out;
}
