import type { Stall } from "./audio/index.ts";

const STALL_NOTES: Record<Exclude<Stall, "no-audio">, string> = {
  permission: "Waiting for microphone permission: answer the browser’s prompt.",
  opening: "The microphone is taking longer than usual…",
  suspended: "The browser paused audio: click anywhere in the window.",
  silent: "No sound from the microphone yet, trying another way…"
};

export function stallNote(reason: Stall, leftMs: number | null): string {
  if (reason !== "no-audio") return STALL_NOTES[reason];
  const seconds = Math.max(1, Math.ceil((leftMs ?? 0) / 1000));
  return `No sound from the microphone. Check it isn’t muted in the system. Waiting ${seconds} s more.`;
}

export function whenIdle(task: () => void): void {
  if ("requestIdleCallback" in window) window.requestIdleCallback(task, { timeout: 5000 });
  else setTimeout(task, 0);
}

export function micErrorText(err: unknown): string {
  const name = (err as { name?: string } | null)?.name;
  if (!window.isSecureContext) return "The microphone needs HTTPS.";
  if (name === "NotAllowedError" || name === "SecurityError") return "No access to the microphone. Allow it for Crew in your browser settings.";
  if (name === "NotFoundError") return "Microphone not found.";
  if (name === "NoAudioError") return "The microphone gives no sound.";
  return "The microphone is unavailable.";
}
