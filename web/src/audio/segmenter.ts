export const SAMPLE_RATE = 16000;
export const FRAME_SAMPLES = 512;
export const FRAME_MS = (FRAME_SAMPLES / SAMPLE_RATE) * 1000;

export type SegmenterOptions = {
  positiveSpeechThreshold: number;
  negativeSpeechThreshold: number;
  minSpeechMs: number;
  redemptionMs: number;
  preSpeechPadMs: number;
  maxSpeechMs: number;
};

export type SegmentEvent = { type: "start" } | { type: "real-start" } | { type: "end"; audio: Float32Array } | { type: "misfire" };

export type Held = { frame: Float32Array; probability: number };
type Buffered = Held & { speech: boolean };

function frames(ms: number): number {
  return Math.floor(ms / FRAME_MS);
}

function concat(parts: Float32Array[]): Float32Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Float32Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export class Segmenter {
  private options: SegmenterOptions;
  private buffer: Buffered[] = [];
  private speechFrames = 0;
  private redemption = 0;
  private realStarted = false;
  speaking = false;

  constructor(options: SegmenterOptions) {
    this.options = { ...options };
  }

  setOptions(next: Partial<SegmenterOptions>): void {
    this.options = { ...this.options, ...next };
  }

  push(frame: Float32Array, probability: number): SegmentEvent[] {
    const options = this.options;
    const events: SegmentEvent[] = [];
    const speech = probability >= options.positiveSpeechThreshold;
    this.buffer.push({ frame, probability, speech });
    if (speech) {
      this.speechFrames += 1;
      this.redemption = 0;
    }
    if (speech && !this.speaking) {
      this.speaking = true;
      events.push({ type: "start" });
    }
    if (this.speaking && !this.realStarted && this.speechFrames >= frames(options.minSpeechMs)) {
      this.realStarted = true;
      events.push({ type: "real-start" });
    }
    if (this.speaking && probability < options.negativeSpeechThreshold && ++this.redemption >= frames(options.redemptionMs)) events.push(this.finish());
    else if (this.speaking && this.buffer.length >= frames(options.maxSpeechMs)) events.push(this.finish());
    if (!this.speaking) {
      const pad = frames(options.preSpeechPadMs);
      if (this.buffer.length > pad) this.buffer.splice(0, this.buffer.length - pad);
      this.speechFrames = 0;
    }
    return events;
  }

  segment(): Float32Array[] {
    return this.buffer.map((entry) => entry.frame);
  }

  drain(): Held[] {
    const held = this.buffer.map(({ frame, probability }) => ({ frame, probability }));
    this.reset();
    return held;
  }

  reset(): void {
    this.buffer = [];
    this.speaking = false;
    this.realStarted = false;
    this.redemption = 0;
    this.speechFrames = 0;
  }

  private finish(): SegmentEvent {
    const buffer = this.buffer;
    let speechFrames = 0;
    for (const entry of buffer) if (entry.speech) speechFrames += 1;
    this.reset();
    if (speechFrames < frames(this.options.minSpeechMs)) return { type: "misfire" };
    return { type: "end", audio: concat(buffer.map((entry) => entry.frame)) };
  }
}
