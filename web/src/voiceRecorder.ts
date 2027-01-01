import { useSyncExternalStore } from "react";
import { startVoiceMessage } from "./audio/index.ts";
import { browsingOnly } from "./environments.ts";
import { calls } from "./callSession.ts";
import { toast } from "./toast.ts";

type Handle = Awaited<ReturnType<typeof startVoiceMessage>>;

export type RecState = { owner: string; since: number | null } | null;

const MAX_MS = 10 * 60 * 1000;

function micError(err: unknown): string {
  const name = (err as { name?: string } | null)?.name;
  if (!window.isSecureContext) return "The microphone needs HTTPS";
  if (name === "NotAllowedError" || name === "SecurityError") return "No access to the microphone";
  if (name === "NotFoundError") return "Microphone not found";
  return "Couldn’t turn on the microphone";
}

class VoiceRecorder {
  private state: RecState = null;
  private handle: Handle | null = null;
  private token = 0;
  private limit: ReturnType<typeof setTimeout> | null = null;
  private onLimit: (() => void) | null = null;
  private listeners = new Set<() => void>();
  private levelListeners = new Set<(level: number) => void>();

  constructor() {
    calls.subscribe(() => {
      if (calls.getState() && this.state) {
        this.cancel();
        toast("Voice message cancelled: a call started");
      }
    });
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getState = (): RecState => this.state;

  subscribeLevel(fn: (level: number) => void): () => void {
    this.levelListeners.add(fn);
    return () => {
      this.levelListeners.delete(fn);
    };
  }

  private level(value: number, token: number): void {
    if (token !== this.token) return;
    for (const fn of this.levelListeners) fn(value);
  }

  private set(s: RecState): void {
    this.state = s;
    for (const fn of this.listeners) fn();
  }

  async start(owner: string, onLimit: () => void): Promise<void> {
    if (browsingOnly || calls.getState()) return;
    if (this.state) this.cancel();
    const token = ++this.token;
    this.set({ owner, since: null });
    try {
      const handle = await startVoiceMessage({ onLevel: (value) => this.level(value, token) });
      if (token !== this.token) {
        handle.cancel();
        return;
      }
      this.handle = handle;
      this.onLimit = onLimit;
      this.limit = setTimeout(() => this.onLimit?.(), MAX_MS);
      this.set({ owner, since: Date.now() });
    } catch (err) {
      if (token !== this.token) return;
      console.error(err);
      toast(micError(err));
      this.set(null);
    }
  }

  async stop(owner: string): Promise<{ data: ArrayBuffer; mime: string } | null> {
    if (this.state?.owner !== owner || !this.handle) return null;
    const handle = this.handle;
    this.reset();
    try {
      const out = await handle.stop();
      if (!out.data || out.data.byteLength === 0) {
        toast("The recording is empty, nothing was sent");
        return null;
      }
      return out;
    } catch (err) {
      console.error(err);
      toast("Couldn’t record the voice message");
      return null;
    }
  }

  cancel(owner?: string): void {
    if (owner !== undefined && this.state?.owner !== owner) return;
    const handle = this.handle;
    this.reset();
    try {
      handle?.cancel();
    } catch {
      void 0;
    }
  }

  private reset(): void {
    this.token++;
    if (this.limit) clearTimeout(this.limit);
    this.limit = null;
    this.onLimit = null;
    this.handle = null;
    this.set(null);
  }
}

export const recorder = new VoiceRecorder();

export function useRecorder(): RecState {
  return useSyncExternalStore(recorder.subscribe, recorder.getState);
}
