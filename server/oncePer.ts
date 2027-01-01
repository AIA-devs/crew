export class OncePer<K extends WeakKey> {
  private readonly ms: number;
  private readonly now: () => number;
  private readonly last = new WeakMap<K, number>();

  constructor(ms: number, now: () => number) {
    this.ms = ms;
    this.now = now;
  }

  ok(key: K): boolean {
    const now = this.now();
    const last = this.last.get(key);
    if (last !== undefined && now - last < this.ms) return false;
    this.last.set(key, now);
    return true;
  }
}
