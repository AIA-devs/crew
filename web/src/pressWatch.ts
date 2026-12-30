export const PRESS_ACK_MS = 30_000;
export const PRESS_LEG_MS = 5_000;

export type Timers = { set(fn: () => void, ms: number): unknown; clear(id: unknown): void };

export type PressWatch = { acked(): void; stop(): void };

export const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>)
};

export function watchPress(timers: Timers, lost: () => void): PressWatch {
  let id: unknown = null;
  let over = false;
  const fire = (): void => {
    id = null;
    over = true;
    lost();
  };
  const stop = (): void => {
    if (id !== null) timers.clear(id);
    id = null;
  };
  id = timers.set(fire, PRESS_ACK_MS);
  return {
    acked() {
      if (over || id === null) return;
      stop();
      id = timers.set(fire, PRESS_LEG_MS);
    },
    stop() {
      over = true;
      stop();
    }
  };
}
