import type { Store } from "./store.ts";

export type SleepState = { since: string; by: string | null } | null;

export type SleepDeps = {
  store: Store;
  clock: () => Date;
  broadcast(msg: object): void;
};

export function validSleep(value: unknown): SleepState {
  if (!value || typeof value !== "object") return null;
  const raw = value as { since?: unknown; by?: unknown };
  if (typeof raw.since !== "string" || !Number.isFinite(Date.parse(raw.since))) return null;
  return { since: raw.since, by: typeof raw.by === "string" && raw.by ? raw.by : null };
}

export class Sleep {
  private readonly deps: SleepDeps;

  constructor(deps: SleepDeps) {
    this.deps = deps;
  }

  state(): SleepState {
    return validSleep(this.deps.store.setting("sleep"));
  }

  asleep(): boolean {
    return this.state() !== null;
  }

  set(on: boolean, by: string | null, how: string, announce: "always" | "changed" = "changed"): { sleep: SleepState; changed: boolean } {
    const before = this.state();
    let changed = false;
    if (on && !before) {
      this.deps.store.setSetting("sleep", { since: this.deps.clock().toISOString(), by });
      changed = true;
    } else if (!on && before) {
      this.deps.store.setSetting("sleep", null);
      changed = true;
    }
    const sleep = this.state();
    if (changed) this.deps.store.addEvent(on ? "sleep-on" : "sleep-off", by, { how, by, since: (sleep ?? before)?.since ?? null });
    if (changed || announce === "always") this.deps.broadcast({ t: "sleep", sleep });
    return { sleep, changed };
  }

  wake(how: string, at: string | null = null): boolean {
    const sleep = this.state();
    if (!sleep) return false;
    const when = Date.parse(at ?? this.deps.clock().toISOString());
    if (Number.isFinite(when) && when <= Date.parse(sleep.since)) return false;
    return this.set(false, null, how).changed;
  }
}
