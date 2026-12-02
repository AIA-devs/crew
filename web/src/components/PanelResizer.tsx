import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { CHAT_MIN, clampWidth, getPrefs, LEFT_MAX, LEFT_MIN, LEFT_SNAP, PANEL_DEFAULT, RAIL_WIDTH, RIGHT_MAX, RIGHT_MIN, setPrefs, usePref, type LeftPanel } from "../prefs.ts";
import { cls, prefersReducedMotion } from "../util.ts";

type Side = "left" | "right";

const STEP = 16;
const BIG_STEP = 64;
const SNAP_MS = 300;

type Drag = {
  pointer: number;
  app: HTMLElement;
  startX: number;
  start: number;
  max: number;
  x: number;
  mode: LeftPanel;
  width: number;
  moved: boolean;
  raf: number;
};

function widthOf(el: Element | null): number {
  return el ? el.getBoundingClientRect().width : 0;
}

function maxWidth(app: HTMLElement, side: Side): number {
  const layout = app.querySelector(".layout") ?? app;
  const total = widthOf(layout);
  const min = side === "left" ? LEFT_MIN : RIGHT_MIN;
  const cap = side === "left" ? LEFT_MAX : RIGHT_MAX;
  const docked = app.dataset.docked === "1";
  let other = 0;
  if (side === "left") other = docked && app.dataset.right === "open" ? widthOf(app.querySelector(".right")) : 0;
  else other = widthOf(app.querySelector(".left"));
  const room = side === "right" && !docked ? total - 48 : total - other - CHAT_MIN;
  return Math.max(min, Math.min(cap, Math.floor(room)));
}

const root = () => document.documentElement;
let snapTimer: ReturnType<typeof setTimeout> | undefined;

function snap(): void {
  if (prefersReducedMotion()) return;
  root().classList.add("is-snapping");
  clearTimeout(snapTimer);
  snapTimer = setTimeout(() => root().classList.remove("is-snapping"), SNAP_MS);
}

export function PanelResizer({ side }: { side: Side }) {
  const left = usePref("left");
  const leftWidth = usePref("leftWidth");
  const rightWidth = usePref("rightWidth");
  const drag = useRef<Drag | null>(null);
  const rail = side === "left" && left === "rail";
  const value = side === "left" ? (rail ? RAIL_WIDTH : leftWidth) : rightWidth;
  const varName = side === "left" ? "--left-panel-w" : "--right-panel-w";

  const apply = (d: Drag) => {
    d.raf = 0;
    const dx = d.x - d.startX;
    if (dx !== 0) d.moved = true;
    const desired = side === "left" ? d.start + dx : d.start - dx;
    if (side === "left" && desired < LEFT_SNAP) {
      if (d.mode !== "rail") {
        d.mode = "rail";
        snap();
        setPrefs({ left: "rail" });
      }
      return;
    }
    const width = clampWidth(desired, side === "left" ? LEFT_MIN : RIGHT_MIN, d.max);
    d.width = width;
    d.app.style.setProperty(varName, `${width}px`);
    if (side === "left" && d.mode === "rail") {
      d.mode = "open";
      snap();
      setPrefs({ left: "open" });
    }
  };

  const finish = (commit: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.raf) {
      cancelAnimationFrame(d.raf);
      if (commit) apply(d);
    }
    root().classList.remove("is-resizing");
    if (!d.moved) return;
    if (side === "right") {
      setPrefs({ rightWidth: d.width });
      return;
    }
    if (d.mode === "rail") {
      d.app.style.setProperty(varName, `${getPrefs().leftWidth}px`);
      return;
    }
    setPrefs({ left: "open", leftWidth: d.width });
  };

  useEffect(() => () => finish(true), []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const app = e.currentTarget.closest<HTMLElement>(".app");
    if (!app) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      void 0;
    }
    const mode = getPrefs().left;
    const panel = app.querySelector(side === "left" ? ".left" : ".right");
    const start = side === "left" && mode === "rail" ? RAIL_WIDTH : Math.round(widthOf(panel));
    drag.current = { pointer: e.pointerId, app, startX: e.clientX, start, max: maxWidth(app, side), x: e.clientX, mode, width: start, moved: false, raf: 0 };
    root().classList.add("is-resizing");
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    d.x = e.clientX;
    if (!d.raf) d.raf = requestAnimationFrame(() => apply(d));
  };

  const onPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current && e.pointerId === drag.current.pointer) finish(e.type === "pointerup");
  };

  const onDoubleClick = () => {
    if (side === "left") setPrefs({ left: "open", leftWidth: PANEL_DEFAULT });
    else setPrefs({ rightWidth: PANEL_DEFAULT });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const app = e.currentTarget.closest<HTMLElement>(".app");
    if (!app) return;
    const step = e.shiftKey ? BIG_STEP : STEP;
    const max = maxWidth(app, side);
    if (side === "left") {
      const current = Math.min(leftWidth, max);
      let next: number | "rail" | null = null;
      if (e.key === "ArrowLeft") next = rail ? null : current - step < LEFT_MIN ? "rail" : current - step;
      else if (e.key === "ArrowRight") next = rail ? LEFT_MIN : Math.min(max, current + step);
      else if (e.key === "Home") next = "rail";
      else if (e.key === "End") next = max;
      else if (e.key === "Enter") next = rail ? Math.max(LEFT_MIN, current) : "rail";
      else return;
      e.preventDefault();
      if (next === "rail") setPrefs({ left: "rail" });
      else if (next !== null) setPrefs({ left: "open", leftWidth: clampWidth(next, LEFT_MIN, LEFT_MAX) });
      return;
    }
    const current = Math.min(rightWidth, max);
    let next: number;
    if (e.key === "ArrowLeft") next = current + step;
    else if (e.key === "ArrowRight") next = current - step;
    else if (e.key === "Home") next = RIGHT_MIN;
    else if (e.key === "End") next = max;
    else return;
    e.preventDefault();
    setPrefs({ rightWidth: clampWidth(next, RIGHT_MIN, Math.max(RIGHT_MIN, Math.min(RIGHT_MAX, max))) });
  };

  return (
    <div
      className={cls("resizer", `resizer-${side}`)}
      role="separator"
      aria-orientation="vertical"
      aria-label={side === "left" ? "Resize agents panel" : "Resize sub-agents panel"}
      aria-valuenow={value}
      aria-valuemin={side === "left" ? RAIL_WIDTH : RIGHT_MIN}
      aria-valuemax={side === "left" ? LEFT_MAX : RIGHT_MAX}
      aria-valuetext={rail ? "Avatars only" : `${value} pixels`}
      tabIndex={0}
      data-side={side}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onLostPointerCapture={onPointerEnd}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
    />
  );
}
