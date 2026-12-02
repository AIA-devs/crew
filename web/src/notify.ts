import { unlockAudio } from "./audio/index.ts";

let ctx: AudioContext | null = null;
let primed = false;

function audioContext(): AudioContext | null {
  if (ctx) return ctx;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    ctx = null;
  }
  return ctx;
}

export function primeOnFirstGesture(): void {
  if (primed) return;
  primed = true;
  const handler = () => {
    window.removeEventListener("pointerdown", handler, true);
    window.removeEventListener("keydown", handler, true);
    try {
      unlockAudio();
    } catch {
      void 0;
    }
    const c = audioContext();
    if (c && c.state === "suspended") void c.resume().catch(() => undefined);
    if ("Notification" in window && Notification.permission === "default") {
      try {
        void Notification.requestPermission().catch(() => undefined);
      } catch {
        void 0;
      }
    }
  };
  window.addEventListener("pointerdown", handler, true);
  window.addEventListener("keydown", handler, true);
}

let lastChime = 0;
const shown = new Map<string, Notification>();

export function chime(): void {
  const c = audioContext();
  if (!c || c.state !== "running") return;
  if (Date.now() - lastChime < 5000) return;
  lastChime = Date.now();
  const t0 = c.currentTime + 0.01;
  const tones: [number, number][] = [
    [880, 0],
    [1318.5, 0.11]
  ];
  for (const [freq, offset] of tones) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t0 + offset);
    gain.gain.linearRampToValueAtTime(0.12, t0 + offset + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + 0.35);
    osc.connect(gain).connect(c.destination);
    osc.start(t0 + offset);
    osc.stop(t0 + offset + 0.4);
  }
}

export function notify(opts: { title: string; body: string; tag: string; onClick?: () => void; requireInteraction?: boolean; silent?: boolean }): void {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const n = new Notification(opts.title, { body: opts.body, tag: opts.tag, requireInteraction: opts.requireInteraction, silent: opts.silent });
    shown.set(opts.tag, n);
    n.onclick = () => {
      window.focus();
      opts.onClick?.();
      n.close();
    };
    n.onclose = () => {
      if (shown.get(opts.tag) === n) shown.delete(opts.tag);
    };
  } catch {
    void 0;
  }
}

export function closeNotification(tag: string): void {
  const n = shown.get(tag);
  shown.delete(tag);
  try {
    n?.close();
  } catch {
    void 0;
  }
}

export function endTone(): void {
  const c = audioContext();
  if (!c) return;
  if (c.state === "suspended") void c.resume().catch(() => undefined);
  const t0 = c.currentTime + 0.02;
  const tones: [number, number][] = [
    [660, 0],
    [440, 0.2],
    [330, 0.4]
  ];
  for (const [freq, offset] of tones) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t0 + offset);
    gain.gain.linearRampToValueAtTime(0.14, t0 + offset + 0.02);
    gain.gain.setValueAtTime(0.14, t0 + offset + 0.14);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + 0.19);
    osc.connect(gain).connect(c.destination);
    osc.start(t0 + offset);
    osc.stop(t0 + offset + 0.2);
  }
}
