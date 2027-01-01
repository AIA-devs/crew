import { useSyncExternalStore } from "react";

export type Toast = { id: number; text: string };

let toasts: Toast[] = [];
let seq = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function dropToast(id: number): void {
  if (!toasts.some((t) => t.id === id)) return;
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function toast(text: string, ms = 4500): number {
  const id = ++seq;
  toasts = [...toasts.filter((t) => t.text !== text), { id, text }];
  emit();
  setTimeout(() => dropToast(id), ms);
  return id;
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => toasts
  );
}
