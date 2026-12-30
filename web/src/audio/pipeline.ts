import { EnergyDetector } from "./energy.ts";
import type { EchoGuard } from "./playback.ts";
import { Segmenter, type SegmentEvent, type SegmenterOptions, SAMPLE_RATE } from "./segmenter.ts";

export type Detector = "energy" | "silero";
export type SpeechScore = { probability: number; ms: number };
export type SpeechStream = { process(frame: Float32Array): Promise<SpeechScore> };
export type PipelineHooks = {
  onSpeechStart(): void;
  onSpeechMaybe?(): void;
  onSpeechGone?(): void;
  onSpeechFrames?(frames: Float32Array[], first: boolean): void;
  onUtterance(audio: Float32Array): void;
  diag(event: string, detail: string): void;
};

const SHARED = { redemptionMs: 600, preSpeechPadMs: 400, maxSpeechMs: 60_000 };
export const NORMAL: SegmenterOptions = { positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35, minSpeechMs: 250, ...SHARED };
export const WHILE_PLAYING: SegmenterOptions = { positiveSpeechThreshold: 0.8, negativeSpeechThreshold: 0.35, minSpeechMs: 250, ...SHARED };
export const PACE_WINDOW = 32;
export const SLOW_FRAME_MS = 24;
export const MAX_BACKLOG = 600;

type Entry = { frame: Float32Array; guard: EchoGuard; stream: SpeechStream | null; score: Promise<SpeechScore> | null };

function errorDetail(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function send(stream: SpeechStream, frame: Float32Array): Promise<SpeechScore> {
  const score = stream.process(frame);
  score.catch(() => undefined);
  return score;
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
  private speaking = false;
  private streamed = 0;
  private generation = 0;
  private queue: Entry[] = [];
  private running: Promise<void> | null = null;

  constructor(hooks: PipelineHooks) {
    this.hooks = hooks;
  }

  get sileroMs(): number {
    return this.pace.median;
  }

  get offerPending(): boolean {
    return this.offered !== null;
  }

  get backlog(): number {
    return this.queue.length;
  }

  get inSpeech(): boolean {
    return this.speaking;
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
    if (this.speaking) this.hooks.onSpeechGone?.();
    this.generation += 1;
    this.queue = [];
    this.segmenter.reset();
    this.energy.resetScores();
    this.speaking = false;
    this.streamed = 0;
  }

  finish(): void {
    if (this.segmenter.speaking) this.handle([this.segmenter.finish()]);
    this.reset();
  }

  feed(frame: Float32Array, guard: EchoGuard): void {
    const stream = this.offered ? null : this.silero;
    this.queue.push({ frame, guard, stream, score: stream ? send(stream, frame) : null });
    this.running ??= this.drain();
  }

  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async drain(): Promise<void> {
    try {
      for (let entry = this.queue.shift(); entry; entry = this.queue.shift()) {
        try {
          await this.step(entry);
        } catch (error) {
          this.hooks.diag("detect-error", errorDetail(error));
        }
      }
    } finally {
      this.running = null;
    }
  }

  private async step(entry: Entry): Promise<void> {
    const generation = this.generation;
    const energy = this.energy.process(entry.frame, entry.guard.any);
    if (this.offered) await this.swap(entry, generation);
    if (generation !== this.generation) return;
    this.applyGuard(entry.guard);
    let probability = energy;
    const stream = this.silero;
    if (stream) {
      if (this.queue.length > MAX_BACKLOG) this.fallback(`backlog=${this.queue.length}`);
      else {
        try {
          const score = await (entry.stream === stream && entry.score ? entry.score : send(stream, entry.frame));
          if (this.silero === stream) {
            probability = score.probability;
            if (this.pace.add(score.ms)) this.fallback(`slow median=${this.pace.median.toFixed(1)}ms/frame`);
          }
        } catch (error) {
          this.fallback(errorDetail(error));
        }
      }
    }
    if (generation !== this.generation) return;
    if (probability > this.maxSpeech) this.maxSpeech = probability;
    this.segmentStep(entry.frame, probability);
  }

  private applyGuard(guard: EchoGuard): void {
    const on = this.detector === "energy" ? guard.any : guard.loud;
    if (on === this.guarded) return;
    this.guarded = on;
    this.segmenter.setOptions(on ? WHILE_PLAYING : NORMAL);
  }

  private async swap(current: Entry, generation: number): Promise<void> {
    const stream = this.offered;
    if (!stream) return;
    this.offered = null;
    const wasSpeaking = this.segmenter.speaking;
    const held = this.segmenter.drain();
    const scores = held.map((entry) => send(stream, entry.frame));
    for (const entry of [current, ...this.queue]) {
      entry.stream = stream;
      entry.score = send(stream, entry.frame);
    }
    this.silero = stream;
    this.detector = "silero";
    this.pace = new FramePace();
    this.applyGuard(current.guard);
    let replayed = 0;
    for (const [index, entry] of held.entries()) {
      let probability = entry.probability;
      if (this.silero === stream) {
        try {
          probability = (await scores[index]!).probability;
          replayed += 1;
        } catch (error) {
          this.fallback(`${errorDetail(error)} during replay`);
          this.applyGuard(current.guard);
        }
      }
      if (generation !== this.generation) return;
      this.segmentStep(entry.frame, probability);
    }
    if (!this.segmenter.speaking) {
      if (this.speaking) this.hooks.onSpeechGone?.();
      this.speaking = false;
      this.streamed = 0;
    }
    if (this.silero === stream) this.hooks.diag("detector", `silero replayed=${replayed}/${held.length} wasSpeaking=${wasSpeaking} speaking=${this.segmenter.speaking}`);
  }

  private fallback(reason: string): void {
    if (!this.silero) return;
    this.silero = null;
    this.detector = "energy";
    this.hooks.diag("detector", `energy reason=silero-error ${reason}`);
  }

  private segmentStep(frame: Float32Array, probability: number): void {
    this.handle(this.segmenter.push(frame, probability));
    if (!this.speaking || !this.hooks.onSpeechFrames) return;
    const frames = this.segmenter.segment();
    if (frames.length <= this.streamed) return;
    const first = this.streamed === 0;
    const fresh = frames.slice(this.streamed);
    this.streamed = frames.length;
    this.hooks.onSpeechFrames(fresh, first);
  }

  private handle(events: SegmentEvent[]): void {
    for (const event of events) {
      if (event.type === "start") {
        this.hooks.onSpeechMaybe?.();
      } else if (event.type === "real-start") {
        if (this.speaking) continue;
        this.speaking = true;
        this.speechStarts += 1;
        if (this.speechStarts <= 3) this.hooks.diag("speech-start", `n=${this.speechStarts} detector=${this.detector} guarded=${this.guarded}`);
        this.hooks.onSpeechStart();
      } else if (event.type === "end") {
        this.speaking = false;
        this.streamed = 0;
        this.utterances += 1;
        if (this.utterances <= 3) this.hooks.diag("utterance", `n=${this.utterances} seconds=${(event.audio.length / SAMPLE_RATE).toFixed(1)} detector=${this.detector} guarded=${this.guarded}`);
        this.hooks.onUtterance(event.audio);
      } else if (event.type === "misfire") {
        this.speaking = false;
        this.streamed = 0;
        this.misfires += 1;
        this.hooks.onSpeechGone?.();
        if (this.misfires <= 3) this.hooks.diag("misfire", `n=${this.misfires} detector=${this.detector}`);
      }
    }
  }
}
