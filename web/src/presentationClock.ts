import type { PresentationFrame } from "./presentation.ts";

type Key = { callId: string; floorVersion?: number; item?: number };
type Step = { key: string; show(): void; deadline: number };

function key({ callId, floorVersion, item }: Key) {
  return JSON.stringify([callId, floorVersion, item]);
}

export class PresentationClock {
  private pending: Step[] = [];
  private scheduled = new Map<string, number>();
  private timer?: ReturnType<typeof setTimeout>;
  private route?: Key;

  reset() {
    this.pending = [];
    this.scheduled.clear();
    this.route = undefined;
    clearTimeout(this.timer);
  }

  cancel(callId: string) {
    if (this.route?.callId !== callId) return;
    const floorVersion = this.pending.length ? this.route.floorVersion : undefined;
    this.reset();
    return floorVersion;
  }

  reconcile(calls: Record<string, { floor?: { floorVersion: number }; status: string }>) {
    if (!this.route) return;
    const call = calls[this.route.callId];
    if (call?.status !== "active" || call.floor?.floorVersion !== this.route.floorVersion) this.reset();
  }

  schedule(header: Key, at: number) {
    if (!header.item || header.floorVersion == null || this.scheduled.has(key(header))) return;
    this.scheduled.set(key(header), at);
    if (this.scheduled.size > 64) this.scheduled.delete(this.scheduled.keys().next().value!);
    this.flush();
  }

  enqueue(frame: PresentationFrame, show: () => void) {
    if (frame.event === "end" || frame.event === "snapshot" || frame.kind === "demo") {
      if (this.pending.length) this.reset();
      return show();
    }
    if (!frame.item && !this.pending.length) return show();
    this.route = { callId: frame.callId, floorVersion: frame.floorVersion };
    this.pending.push({ key: key(frame), show, deadline: performance.now() + (frame.item ? 500 : 0) });
    this.flush();
  }

  private flush() {
    clearTimeout(this.timer);
    while (this.pending.length) {
      const first = this.pending[0]!;
      const scheduled = this.scheduled.get(first.key);
      const wait = (scheduled === undefined ? first.deadline : scheduled - 35) - performance.now();
      if (wait > 0 && this.pending.length <= 64) {
        this.timer = setTimeout(() => this.flush(), wait);
        return;
      }
      this.pending.shift();
      first.show();
    }
  }
}
