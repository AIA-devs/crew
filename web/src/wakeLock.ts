let wanted = false;
let sentinel: WakeLockSentinel | null = null;
let asking: Promise<void> | null = null;
let listening = false;

function supported(): boolean {
  return typeof navigator !== "undefined" && "wakeLock" in navigator && typeof navigator.wakeLock?.request === "function";
}

function acquire(): Promise<void> {
  if (!wanted || sentinel || asking || !supported() || document.visibilityState !== "visible") return asking ?? Promise.resolve();
  asking = navigator.wakeLock
    .request("screen")
    .then((lock) => {
      if (!wanted) {
        void lock.release().catch(() => {});
        return;
      }
      sentinel = lock;
      lock.addEventListener("release", () => {
        if (sentinel === lock) sentinel = null;
      });
    })
    .catch((error: unknown) => {
      console.warn("screen wake lock refused", error);
    })
    .finally(() => {
      asking = null;
    });
  return asking;
}

function release(): void {
  const lock = sentinel;
  sentinel = null;
  if (lock) void lock.release().catch(() => {});
}

export function keepScreenOn(on: boolean): Promise<void> {
  wanted = on;
  if (!listening && typeof document !== "undefined") {
    listening = true;
    document.addEventListener("visibilitychange", () => {
      if (wanted && document.visibilityState === "visible") void acquire();
    });
  }
  if (on) return acquire();
  release();
  return Promise.resolve();
}
