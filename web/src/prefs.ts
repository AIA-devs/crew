import { useEffect, useState, useSyncExternalStore } from "react";

export type LeftPanel = "open" | "rail" | "hidden";
export type RightPanel = "open" | "hidden";
export type Theme = "system" | "light" | "dark";
export type Prefs = { left: LeftPanel; right: RightPanel; theme: Theme };

const KEY = "crew.ui";
const DEFAULTS: Prefs = { left: "open", right: "open", theme: "system" };

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Prefs> | null;
    if (!raw || typeof raw !== "object") return DEFAULTS;
    return {
      left: raw.left === "rail" || raw.left === "hidden" ? raw.left : "open",
      right: raw.right === "hidden" ? "hidden" : "open",
      theme: raw.theme === "light" || raw.theme === "dark" ? raw.theme : "system"
    };
  } catch {
    return DEFAULTS;
  }
}

let prefs = load();
const listeners = new Set<() => void>();

export function setPrefs(patch: Partial<Prefs>): void {
  const next = { ...prefs, ...patch };
  if (next.left === prefs.left && next.right === prefs.right && next.theme === prefs.theme) return;
  const themeChanged = next.theme !== prefs.theme;
  prefs = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    void 0;
  }
  if (themeChanged) applyTheme(true);
  for (const fn of listeners) fn();
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => prefs
  );
}

const darkQuery = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

export function resolvedTheme(): "light" | "dark" {
  if (prefs.theme !== "system") return prefs.theme;
  return darkQuery?.matches ? "dark" : "light";
}

let fadeTimer: ReturnType<typeof setTimeout> | null = null;

export function applyTheme(animate: boolean): void {
  const root = document.documentElement;
  const theme = resolvedTheme();
  if (root.dataset.theme === theme) return;
  if (animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    root.classList.add("theme-fade");
    if (fadeTimer) clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => root.classList.remove("theme-fade"), 320);
  }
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
