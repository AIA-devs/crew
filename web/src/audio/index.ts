import { prewarmCallAudio as prewarm, startCallAudio as startCapture, type CallAudio, type CallAudioOptions } from "./capture.ts";
import { playClip as clip, type Clip } from "./clip.ts";
import { audioRunning as running, unlockAudio as unlock } from "./context.ts";
import { playbackLevel as level } from "./level.ts";
import { createPlayer as player } from "./player.ts";
import { startVoiceMessage as record } from "./recorder.ts";
import { type Ringback, startRingback as ringback, startRingtone as ring } from "./ringtone.ts";

export type { CallAudio, CallAudioOptions, Stall } from "./capture.ts";
export type { Ringback } from "./ringtone.ts";

export function startCallAudio(opts: CallAudioOptions): Promise<CallAudio> {
  return startCapture(opts);
}

export function prewarmCallAudio(): Promise<void> {
  return prewarm();
}

export function createPlayer(opts: { rate?: () => number } = {}): { enqueue(mp3: ArrayBuffer, opts?: { greeting?: boolean }): void; stopAll(): void; duck(on: boolean): void; holdFor(seconds: number): void; resumeIn(seconds: number): void; isPlaying(): boolean; onIdle(cb: () => void): void } {
  return player(opts);
}

export function playClip(data: ArrayBuffer, rate: number, onEnded: () => void): Promise<Clip> {
  return clip(data, rate, onEnded);
}

export function startVoiceMessage(opts: { onLevel?: (level: number) => void } = {}): Promise<{ stop(): Promise<{ data: ArrayBuffer; mime: string }>; cancel(): void }> {
  return record(opts);
}

export function playbackLevel(): number {
  return level();
}

export function startRingtone(): { stop(): void } {
  return ring();
}

export function startRingback(): Ringback {
  return ringback();
}

export { encodePcm16 } from "./wav.ts";
export { playCue, ThinkingCues, type Cue } from "./cues.ts";

export function unlockAudio(): void {
  unlock();
}

export function audioRunning(waitMs: number): Promise<boolean> {
  return running(waitMs);
}
