import { sharedContext } from "./context.ts";

let playback: AnalyserNode | null = null;
let playbackData: Float32Array<ArrayBuffer> | null = null;

function rms(analyser: AnalyserNode, data: Float32Array<ArrayBuffer>): number {
  analyser.getFloatTimeDomainData(data);
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
  return Math.sqrt(sum / data.length);
}

export function toLevel(value: number): number {
  const db = 20 * Math.log10(value + 1e-9);
  return Math.max(0, Math.min(1, (db + 55) / 40));
}

export function tapPlayback(context: AudioContext, node: AudioNode): void {
  if (!playback || playback.context !== context) {
    playback = context.createAnalyser();
    playback.fftSize = 1024;
    playbackData = new Float32Array(playback.fftSize);
  }
  node.connect(playback);
}

export function playbackLevel(): number {
  if (!playback || !playbackData) return 0;
  return toLevel(rms(playback, playbackData));
}

export function meterStream(stream: MediaStream, onLevel: (level: number) => void, everyMs = 90): () => void {
  let context: AudioContext;
  try {
    context = sharedContext();
  } catch {
    return () => {};
  }
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  const mute = context.createGain();
  mute.gain.value = 0;
  source.connect(analyser);
  analyser.connect(mute);
  mute.connect(context.destination);
  const data = new Float32Array(analyser.fftSize);
  const timer = setInterval(() => {
    try {
      onLevel(toLevel(rms(analyser, data)));
    } catch {
      void 0;
    }
  }, everyMs);
  return () => {
    clearInterval(timer);
    try {
      source.disconnect();
      analyser.disconnect();
      mute.disconnect();
    } catch {
      void 0;
    }
  };
}
