import { useLayoutEffect, useRef, type RefObject } from "react";
import { prefersReducedMotion } from "./util.ts";

type Rects = Map<string, DOMRect>;
type Snapshot = { who: string; figures: Rects; tiles: Rects };
type Timing = { duration: number; easing: string };

const FALLBACK: Timing = { duration: 400, easing: "cubic-bezier(0.2, 0, 0, 1)" };

function rectsOf(root: HTMLElement, attr: string): Rects {
  const rects: Rects = new Map();
  for (const el of root.querySelectorAll<HTMLElement>(`[${attr}]`)) {
    const key = el.getAttribute(attr);
    if (key) rects.set(key, el.getBoundingClientRect());
  }
  return rects;
}

function timingOf(root: HTMLElement): Timing {
  const style = getComputedStyle(root);
  const duration = parseFloat(style.getPropertyValue("--d-stage"));
  const easing = style.getPropertyValue("--ease-standard").trim();
  return { duration: Number.isFinite(duration) && duration > 0 ? duration : FALLBACK.duration, easing: easing || FALLBACK.easing };
}

function centre(rect: DOMRect): { x: number; y: number } {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function fly(el: HTMLElement, from: DOMRect, timing: Timing): void {
  const to = el.getBoundingClientRect();
  if (to.width === 0 || from.width === 0) return;
  const a = centre(from);
  const b = centre(to);
  const scale = from.width / to.width;
  el.animate([{ transform: `translate(${a.x - b.x}px, ${a.y - b.y}px) scale(${scale})` }, { transform: "none" }], timing);
}

function appear(el: Element, timing: Timing, reduce: boolean, lift = 8): void {
  const start = reduce ? { opacity: 0 } : { opacity: 0, transform: `translateY(${lift}px)` };
  const end = reduce ? { opacity: 1 } : { opacity: 1, transform: "none" };
  el.animate([start, end], timing);
}

function slide(el: HTMLElement, from: DOMRect, timing: Timing): void {
  const to = el.getBoundingClientRect();
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
  el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], timing);
}

function moveFigures(root: HTMLElement, before: Snapshot, who: string, timing: Timing, reduce: boolean): Set<string> {
  const flown = new Set<string>();
  for (const el of root.querySelectorAll<HTMLElement>("[data-who]")) {
    const id = el.dataset.who ?? "";
    if ((id === before.who) === (id === who)) continue;
    const from = before.figures.get(id);
    if (from && !reduce) fly(el, from, timing);
    else appear(el, timing, reduce, 0);
    flown.add(id);
  }
  return flown;
}

function moveTiles(root: HTMLElement, before: Snapshot, flown: Set<string>, timing: Timing, reduce: boolean): void {
  for (const el of root.querySelectorAll<HTMLElement>("[data-tile]")) {
    const from = before.tiles.get(el.dataset.tile ?? "");
    const who = el.querySelector<HTMLElement>("[data-who]")?.dataset.who;
    if (who && flown.has(who)) {
      const text = el.querySelector(".room-text");
      if (text) appear(text, timing, reduce, 4);
    } else if (!from) appear(el, timing, reduce);
    else if (!reduce) slide(el, from, timing);
  }
}

function animateMove(root: HTMLElement, before: Snapshot, who: string): void {
  if (typeof root.animate !== "function") return;
  const timing = timingOf(root);
  const reduce = prefersReducedMotion();
  const flown = moveFigures(root, before, who, timing, reduce);
  moveTiles(root, before, flown, timing, reduce);
  const id = root.querySelector(".room-id");
  if (id) appear(id, timing, reduce, 6);
}

export function useRoomMotion(root: RefObject<HTMLElement | null>, who: string | null): void {
  const before = useRef<Snapshot | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || who === null) {
      before.current = null;
      return;
    }
    const last = before.current;
    before.current = { who, figures: rectsOf(el, "data-who"), tiles: rectsOf(el, "data-tile") };
    if (last && last.who !== who) animateMove(el, last, who);
  });
}
