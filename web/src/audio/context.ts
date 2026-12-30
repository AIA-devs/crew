type ContextConstructor = typeof AudioContext;

let shared: AudioContext | null = null;

export function audioContextClass(): ContextConstructor {
  const scope = globalThis as unknown as { AudioContext?: ContextConstructor; webkitAudioContext?: ContextConstructor };
  const found = scope.AudioContext ?? scope.webkitAudioContext;
  if (!found) throw new Error("Web Audio is not available in this browser");
  return found;
}

export function sharedContext(): AudioContext {
  if (!shared || shared.state === "closed") {
    const Context = audioContextClass();
    shared = new Context();
  }
  if (shared.state === "suspended") void shared.resume().catch(() => {});
  return shared;
}

export function audioRunning(waitMs: number): Promise<boolean> {
  let context: AudioContext;
  try {
    context = sharedContext();
  } catch {
    return Promise.resolve(true);
  }
  if (context.state === "running") return Promise.resolve(true);
  return new Promise((resolve) => {
    const settle = () => {
      clearTimeout(timer);
      resolve(context.state === "running");
    };
    const timer = setTimeout(settle, waitMs);
    context.resume().then(settle, settle);
  });
}

export function unlockAudio(): void {
  const context = sharedContext();
  const buffer = context.createBuffer(1, 1, context.sampleRate);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.start();
}
