import { pcmToWav } from "./wav.ts";

const FRAME_BYTES = 104;
const FRAMES = 12;

export function silentMp3(): Buffer {
  const audio = Buffer.alloc(FRAME_BYTES * FRAMES);
  for (let frame = 0; frame < FRAMES; frame += 1) {
    const at = frame * FRAME_BYTES;
    audio[at] = 0xff;
    audio[at + 1] = 0xfb;
    audio[at + 2] = 0x10;
    audio[at + 3] = 0xc4;
  }
  return audio;
}

export function silentWav(ms: number, sampleRate: number): Buffer {
  return pcmToWav(Buffer.alloc(Math.round((sampleRate * ms) / 1000) * 2), sampleRate);
}
