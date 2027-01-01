import { FRAME_MS } from "./segmenter.ts";

const WINDOW_FRAMES = Math.round(1500 / FRAME_MS);
const RISE_DB_PER_FRAME = 0.25;
const QUIET_FLOOR_DB = -60;
const PLAYING_FLOOR_DB = -50;
const OFFSET_DB = 2;
const SPAN_DB = 20;
const SMOOTH_FRAMES = 5;
const DIGITAL_SILENCE_DB = -90;

export function frameDb(frame: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < frame.length; index += 1) {
    const sample = frame[index] ?? 0;
    sum += sample * sample;
  }
  return 10 * Math.log10(sum / Math.max(1, frame.length) + 1e-12);
}

export class EnergyDetector {
  private history = new Float64Array(WINDOW_FRAMES);
  private filled = 0;
  private next = 0;
  private floor = Number.NaN;
  private scores = new Float64Array(SMOOTH_FRAMES);
  private scored = 0;

  resetScores(): void {
    this.scores.fill(0);
    this.scored = 0;
  }

  get floorDb(): number {
    return Number.isNaN(this.floor) ? QUIET_FLOOR_DB : this.floor;
  }

  private track(db: number): void {
    this.history[this.next] = db;
    this.next = (this.next + 1) % WINDOW_FRAMES;
    if (this.filled < WINDOW_FRAMES) this.filled += 1;
    let lowest = Number.POSITIVE_INFINITY;
    for (let index = 0; index < this.filled; index += 1) lowest = Math.min(lowest, this.history[index] ?? 0);
    if (Number.isNaN(this.floor) || lowest < this.floor) this.floor = lowest;
    else this.floor = Math.min(lowest, this.floor + RISE_DB_PER_FRAME);
    this.floor = Math.max(this.floor, QUIET_FLOOR_DB);
  }

  process(frame: Float32Array, playing: boolean): number {
    const db = frameDb(frame);
    if (db > DIGITAL_SILENCE_DB) this.track(db);
    const floor = playing ? Math.max(this.floorDb, PLAYING_FLOOR_DB) : this.floorDb;
    this.scores[this.scored % SMOOTH_FRAMES] = Math.min(1, Math.max(0, (db - floor - OFFSET_DB) / SPAN_DB));
    this.scored += 1;
    let sum = 0;
    for (const score of this.scores) sum += score;
    return sum / SMOOTH_FRAMES;
  }
}
