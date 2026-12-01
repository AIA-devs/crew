import { FRAME_SAMPLES, SAMPLE_RATE } from "./segmenter.ts";

export class Downsampler {
  private readonly ratio: number;
  private position = 0;
  private sum = 0;
  private count = 0;
  private last = 0;
  private frame = new Float32Array(FRAME_SAMPLES);
  private filled = 0;

  constructor(inputRate: number) {
    this.ratio = inputRate / SAMPLE_RATE;
  }

  push(input: Float32Array, emit: (frame: Float32Array) => void): void {
    for (let index = 0; index < input.length; index += 1) {
      this.sum += input[index] ?? 0;
      this.count += 1;
      this.position += 1;
      while (this.position >= this.ratio) {
        if (this.count > 0) {
          this.last = this.sum / this.count;
          this.sum = 0;
          this.count = 0;
        }
        this.position -= this.ratio;
        this.frame[this.filled] = this.last;
        this.filled += 1;
        if (this.filled === FRAME_SAMPLES) {
          emit(this.frame);
          this.frame = new Float32Array(FRAME_SAMPLES);
          this.filled = 0;
        }
      }
    }
  }
}
