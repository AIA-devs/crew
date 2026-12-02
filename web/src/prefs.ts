import { useEffect, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

export type LeftPanel = "open" | "rail";
export type RightPanel = "open" | "hidden";
export type Theme = "system" | "light" | "dark";
export type Prefs = { left: LeftPanel; right: RightPanel; theme: Theme; leftWidth: number; rightWidth: number };

export const PANEL_DEFAULT = 320;
export const RAIL_WIDTH = 76;
export const LEFT_MIN = 240;
export const LEFT_MAX = 480;
export const LEFT_SNAP = 180;
export const RIGHT_MIN = 280;
export const RIGHT_MAX = 560;
export const CHAT_MIN = 400;

const KEY = "crew.ui";
const DEFAULTS: Prefs = { left: "open", right: "open", theme: "system", leftWidth: PANEL_DEFAULT, rightWidth: PANEL_DEFAULT };

export function clampWidth(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return PANEL_DEFAULT;
  return Math.round(Math.min(max, Math.max(min, value)));
}

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Prefs> | null;
    if (!raw || typeof raw !== "object") return DEFAULTS;
    return {
      left: raw.left === "rail" ? "rail" : "open",
      right: raw.right === "hidden" ? "hidden" : "open",
      theme: raw.theme === "light" || raw.theme === "dark" ? raw.theme : "system",
      leftWidth: typeof raw.leftWidth === "number" ? clampWidth(raw.leftWidth, LEFT_MIN, LEFT_MAX) : PANEL_DEFAULT,
      rightWidth: typeof raw.rightWidth === "number" ? clampWidth(raw.rightWidth, RIGHT_MIN, RIGHT_MAX) : PANEL_DEFAULT
    };
  } catch {
    return DEFAULTS;
  }
}

let prefs = load();
const listeners = new Set<() => void>();

export function setPrefs(patch: Partial<Prefs>): void {
  const next = { ...prefs, ...patch };
  if ((Object.keys(next) as (keyof Prefs)[]).every((k) => next[k] === prefs[k])) return;
  const themeChanged = next.theme !== prefs.theme;
  prefs = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    void 0;
  }
  const notify = () => {
    for (const fn of listeners) fn();
  };
  if (themeChanged) applyTheme(true, notify);
  else notify();
}

export function getPrefs(): Prefs {
  return prefs;
}

export function usePref<K extends keyof Prefs>(key: K): Prefs[K] {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => prefs[key]
  );
}

const darkQuery = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

export function resolvedTheme(): "light" | "dark" {
  if (prefs.theme !== "system") return prefs.theme;
  return darkQuery?.matches ? "dark" : "light";
}

type ViewTransitionDocument = Document & { startViewTransition?: (update: () => void) => unknown };

export function applyTheme(animate: boolean, also?: () => void): void {
  const root = document.documentElement;
  const theme = resolvedTheme();
  if (root.dataset.theme === theme) {
    also?.();
    return;
  }
  const run = () =>
    flushSync(() => {
      setTheme(theme);
      also?.();
    });
  const doc = document as ViewTransitionDocument;
  if (animate && doc.startViewTransition && document.visibilityState === "visible" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    try {
      doc.startViewTransition(run);
      return;
    } catch {
      void 0;
    }
  }
  run();
}

function setTheme(theme: "light" | "dark"): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#0E0E10" : "#F2F2EF");
  for (const fn of themeListeners) fn();
}

const themeListeners = new Set<() => void>();

darkQuery?.addEventListener("change", () => applyTheme(true));

export function useResolvedTheme(): "light" | "dark" {
  const [theme, setTheme] = useState(resolvedTheme);
  useEffect(() => {
    const fn = () => setTheme(resolvedTheme());
    themeListeners.add(fn);
    fn();
    return () => {
      themeListeners.delete(fn);
    };
  }, []);
  return theme;
}
