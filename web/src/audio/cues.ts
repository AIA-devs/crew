import { sharedContext } from "./context.ts";
import { setSounding } from "./playback.ts";

export const CUE_ACCEPT_WINDOW_MS = 8000;
export const CUE_TICK_AFTER_MS = 3000;
export const CUE_TICK_EVERY_MS = 2000;

export type Cue = "accept" | "tick";
type Note = { hz: number; at: number; seconds: number; level: number };

export const CUE_NOTES: Record<Cue, Note[]> = {
  accept: [
    { hz: 659.25, at: 0, seconds: 0.09, level: 0.06 },
    { hz: 987.77, at: 0.085, seconds: 0.14, level: 0.05 },
  ],
  tick: [{ hz: 587.33, at: 0, seconds: 0.07, level: 0.035 }],
};

export class ThinkingCues {
  private phase: string | null = null;
  private sentAt: number | null = null;
  private nextTick: number | null = null;

  utteranceSent(now: number): void {
    this.sentAt = now;
  }

  phaseChanged(phase: string | null, now: number): Cue[] {
    const was = this.phase;
    this.phase = phase;
    if (phase !== "thinking") {
      this.nextTick = null;
      return [];
    }
    if (was === "thinking") return [];
    this.nextTick = now + CUE_TICK_AFTER_MS;
    const sent = this.sentAt;
    this.sentAt = null;
    return sent !== null && now - sent <= CUE_ACCEPT_WINDOW_MS ? ["accept"] : [];
  }

  quiet(now: number): void {
    if (this.nextTick !== null) this.nextTick = now + CUE_TICK_AFTER_MS;
  }

  poll(now: number, busy: boolean): Cue[] {
    if (this.nextTick === null) return [];
    if (busy) {
      this.quiet(now);
      return [];
    }
    if (now < this.nextTick) return [];
    this.nextTick = now + CUE_TICK_EVERY_MS;
    return ["tick"];
  }

  reset(): void {
    this.phase = null;
    this.sentAt = null;
    this.nextTick = null;
  }
}

export function playCue(cue: Cue): void {
  const context = sharedContext();
  const owner = {};
  const start = context.currentTime + 0.01;
  let end = start;
  for (const note of CUE_NOTES[cue]) {
    const at = start + note.at;
    const node = context.createOscillator();
    node.type = "sine";
    node.frequency.value = note.hz;
    const level = context.createGain();
    level.gain.setValueAtTime(0.0001, at);
    level.gain.exponentialRampToValueAtTime(note.level, at + 0.008);
    level.gain.exponentialRampToValueAtTime(0.0001, at + note.seconds);
    node.connect(level);
    level.connect(context.destination);
    node.start(at);
    node.stop(at + note.seconds + 0.02);
    node.onended = () => {
      node.disconnect();
      level.disconnect();
    };
    end = Math.max(end, at + note.seconds);
  }
  setSounding(owner, true);
  setTimeout(() => setSounding(owner, false), Math.ceil((end - context.currentTime) * 1000) + 30);
}
