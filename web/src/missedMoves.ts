import { useSyncExternalStore } from "react";

const KEY = "crew.missedMoves";
const KEEP = 50;
const listeners = new Set<() => void>();
let missed: ReadonlySet<string> = read();

function read(): ReadonlySet<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function markMissedMove(callId: string): void {
  if (missed.has(callId)) return;
  const kept = [...missed, callId].slice(-KEEP);
  missed = new Set(kept);
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch (err) {
    console.warn("crew: could not remember a missed move", err);
  }
  for (const fn of listeners) fn();
}

export function useMissedMoves(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => missed);
}
