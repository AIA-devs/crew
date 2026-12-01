import { EnergyDetector } from "./energy.ts";
import type { EchoGuard } from "./playback.ts";
import { Segmenter, type SegmentEvent, type SegmenterOptions, SAMPLE_RATE } from "./segmenter.ts";

export type Detector = "energy" | "silero";
export type SpeechStream = { process(frame: Float32Array): Promise<number> };
export type PipelineHooks = {
  onSpeechStart(): void;
  onUtterance(audio: Float32Array): void;
  diag(event: string, detail: string): void;
  now(): number;
};

const SHARED = { redemptionMs: 1100, preSpeechPadMs: 400, maxSpeechMs: 60_000 };
export const NORMAL: SegmenterOptions = { positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35, minSpeechMs: 250, ...SHARED };
export const WHILE_PLAYING: SegmenterOptions = { positiveSpeechThreshold: 0.8, negativeSpeechThreshold: 0.35, minSpeechMs: 500, ...SHARED };
export const PACE_WINDOW = 32;
export const SLOW_FRAME_MS = 24;
const MAX_BACKLOG = 600;

function errorDetail(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

export class FramePace {
  private readonly costs: number[] = [];

  add(cost: number): boolean {
    this.costs.push(cost);
    if (this.costs.length > PACE_WINDOW) this.costs.shift();
    return this.costs.length === PACE_WINDOW && this.median > SLOW_FRAME_MS;
  }

  get median(): number {
    if (this.costs.length === 0) return 0;
    const sorted = [...this.costs].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
  }
}

export class SpeechPipeline {
  detector: Detector = "energy";
  readonly energy = new EnergyDetector();
  speechStarts = 0;
  utterances = 0;
  misfires = 0;
  maxSpeech = 0;
  private readonly hooks: PipelineHooks;
  private readonly segmenter = new Segmenter(NORMAL);
  private guarded = false;
  private silero: SpeechStream | null = null;
  private offered: SpeechStream | null = null;
  private pace = new FramePace();
  private inSpeech = false;
  private generation = 0;

  constructor(hooks: PipelineHooks) {
    this.hooks = hooks;
  }

  get sileroMs(): number {
    return this.pace.median;
  }

  get offerPending(): boolean {
    return this.offered !== null;
  }

  useSilero(stream: SpeechStream): void {
    this.offered = null;
    this.silero = stream;
    this.detector = "silero";
    this.pace = new FramePace();
    this.reset();
  }

  offerSilero(stream: SpeechStream): void {
    this.offered = stream;
  }

  adoptOffer(): boolean {
    const stream = this.offered;
    if (!stream) return false;
    this.useSilero(stream);
    return true;
  }

  reset(): void {
    this.generation += 1;
    this.segmenter.reset();
    this.inSpeech = false;
  }

  async push(frame: Float32Array, guard: EchoGuard, backlog = 0): Promise<void> {
    const generation = this.generation;
    const energy = this.energy.process(frame, guard.any);
    if (this.offered) await this.swap(guard, generation);
    if (generation !== this.generation) return;
    this.applyGuard(guard);
    let probability = energy;
    const stream = this.silero;
    if (stream) {
      if (backlog > MAX_BACKLOG) this.fallback(`backlog=${backlog}`);
      else {
        try {
          const began = this.hooks.now();
          const value = await stream.process(frame);
          if (this.silero === stream) {
            probability = value;
            if (this.pace.add(this.hooks.now() - began)) this.fallback(`slow median=${this.pace.median.toFixed(1)}ms/frame`);
          }
        } catch (error) {
          this.fallback(errorDetail(error));
        }
      }
    }
    if (generation !== this.generation) return;
    if (probability > this.maxSpeech) this.maxSpeech = probability;
    this.handle(this.segmenter.push(frame, probability));
  }

  private applyGuard(guard: EchoGuard): void {
    const on = this.detector === "energy" ? guard.any : guard.loud;
    if (on === this.guarded) return;
    this.guarded = on;
    this.segmenter.setOptions(on ? WHILE_PLAYING : NORMAL);
  }

  private async swap(guard: EchoGuard, generation: number): Promise<void> {
    const stream = this.offered;
    if (!stream) return;
    this.offered = null;
    const wasSpeaking = this.segmenter.speaking;
    const held = this.segmenter.drain();
    this.silero = stream;
    this.detector = "silero";
    this.pace = new FramePace();
    this.applyGuard(guard);
    let replayed = 0;
    for (const entry of held) {
      let probability = entry.probability;
      if (this.silero === stream) {
        try {
          probability = await stream.process(entry.frame);
          replayed += 1;
        } catch (error) {
          this.fallback(`${errorDetail(error)} during replay`);
          this.applyGuard(guard);
        }
      }
      if (generation !== this.generation) return;
      this.handle(this.segmenter.push(entry.frame, probability));
    }
    if (!this.segmenter.speaking) this.inSpeech = false;
    if (this.silero === stream) this.hooks.diag("detector", `silero replayed=${replayed}/${held.length} wasSpeaking=${wasSpeaking} speaking=${this.segmenter.speaking}`);
  }

  private fallback(reason: string): void {
    if (!this.silero) return;
    this.silero = null;
    this.detector = "energy";
    this.hooks.diag("detector", `energy reason=silero-error ${reason}`);
  }

  private handle(events: SegmentEvent[]): void {
    for (const event of events) {
      if (event.type === "real-start") {
        if (this.inSpeech) continue;
        this.inSpeech = true;
        this.speechStarts += 1;
        if (this.speechStarts <= 3) this.hooks.diag("speech-start", `n=${this.speechStarts} detector=${this.detector} guarded=${this.guarded}`);
        this.hooks.onSpeechStart();
      } else if (event.type === "end") {
        this.inSpeech = false;
        this.utterances += 1;
        if (this.utterances <= 3) this.hooks.diag("utterance", `n=${this.utterances} seconds=${(event.audio.length / SAMPLE_RATE).toFixed(1)} detector=${this.detector} guarded=${this.guarded}`);
        this.hooks.onUtterance(event.audio);
      } else if (event.type === "misfire") {
        this.inSpeech = false;
        this.misfires += 1;
        if (this.misfires <= 3) this.hooks.diag("misfire", `n=${this.misfires} detector=${this.detector}`);
      }
    }
  }
}
