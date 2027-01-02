import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { client } from "../client.ts";
import type { Demo, DemoInput, Presentation } from "../presentation.ts";
import { ArrowUpIcon, ChevronLeftIcon, ChevronRightIcon } from "./icons.tsx";

type Props = { meta: Presentation; demo: Demo; zoom: boolean };
type Point = { x: number; y: number };

function activeEpoch(meta: Presentation, demo: Demo) {
  if (!meta.frozen && !demo.paused && demo.jpeg && typeof demo.caller === "boolean" &&
      demo.epoch !== undefined && Number.isSafeInteger(demo.epoch) && demo.epoch > 0) return demo.epoch;
}

function send(meta: Presentation, epoch: number, input: DemoInput) {
  const view = client.presentations.main();
  const { callId, floorVersion, id } = meta;
  const floor = client.getState().calls[callId]?.floor;
  if (!client.connected || view?.meta !== meta || !view.demo || activeEpoch(meta, view.demo) !== epoch ||
      floor?.floorVersion !== floorVersion || floor.pendingSpeaker || floor.pendingVersion != null) return false;
  if (input.op === "take" && view.demo.caller) return true;
  if (input.op === "fill" && (!view.demo.caller || view.demo.field !== input.field)) return false;
  return client.callFrame({ t: "call.present", action: "demo", callId, floorVersion, id, input: { ...input, epoch } });
}

function point(x: number, y: number): Point {
  return { x: Math.min(959, Math.max(0, Math.floor(x))), y: Math.min(599, Math.max(0, Math.floor(y))) };
}

function position(p: Point) {
  return { left: p.x / 9.6 + "%", top: p.y / 6 + "%" };
}

function gestures(el: HTMLElement, meta: Presentation, epoch: number, zoom: boolean, click: (p: Point) => void, discard: () => void) {
  const input = (value: DemoInput) => send(meta, epoch, value);
  const pane = el.parentElement!;
  let press: { id: number; origin: Point; x: number; y: number; last: number; left: number; top: number; moved: boolean } | undefined;
  let scroll: Point & { dy: number } | undefined;
  let timer: number | undefined;
  const at = (e: MouseEvent) => {
    const rect = el.getBoundingClientRect();
    return point((e.clientX - rect.left) * 960 / rect.width, (e.clientY - rect.top) * 600 / rect.height);
  };
  const flush = () => {
    window.clearTimeout(timer);
    timer = undefined;
    if (scroll) {
      const dy = Math.round(Math.max(-1200, Math.min(1200, scroll.dy)));
      if (dy) input({ op: "scroll", x: scroll.x, y: scroll.y, dy });
      scroll = undefined;
    }
  };
  const move = (target: Point, dy: number) => {
    if (!dy) return;
    if (!scroll) scroll = { ...target, dy: 0 };
    scroll.dy += dy;
    timer ??= window.setTimeout(flush, 40);
  };
  const wheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey || (zoom && e.shiftKey) || !e.deltaY) return;
    e.preventDefault();
    discard();
    if (!scroll && !input({ op: "take" })) return;
    move(at(e), e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 540 : 600 / el.clientHeight));
  };
  const down = (e: PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary || press) return;
    discard();
    flush();
    if (!input({ op: "take" })) return;
    el.focus({ preventScroll: true });
    el.setPointerCapture(e.pointerId);
    press = { id: e.pointerId, origin: at(e), x: e.clientX, y: e.clientY, last: e.clientY,
      left: pane.scrollLeft, top: pane.scrollTop, moved: false };
  };
  const drag = (e: PointerEvent) => {
    if (!press || press.id !== e.pointerId) return;
    if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6) return;
    press.moved = true;
    if (zoom) {
      pane.scrollLeft = press.left + press.x - e.clientX;
      pane.scrollTop = press.top + press.y - e.clientY;
    } else move(press.origin, (press.last - e.clientY) * 600 / el.clientHeight);
    press.last = e.clientY;
  };
  const end = (e: PointerEvent) => {
    if (!press || press.id !== e.pointerId) return;
    if (e.type === "pointerup") {
      drag(e);
      if (!press.moved) click(press.origin);
    }
    press = undefined;
    flush();
  };
  el.addEventListener("wheel", wheel, { passive: false });
  el.addEventListener("pointerdown", down);
  el.addEventListener("pointermove", drag);
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("lostpointercapture", end);
  return () => {
    discard();
    window.clearTimeout(timer);
    el.removeEventListener("wheel", wheel);
    el.removeEventListener("pointerdown", down);
    el.removeEventListener("pointermove", drag);
    el.removeEventListener("pointerup", end);
    el.removeEventListener("pointercancel", end);
    el.removeEventListener("lostpointercapture", end);
  };
}

export function DemoSurface({ meta, demo, mini, zoom }: Props & { mini: boolean }) {
  const surface = useRef<HTMLDivElement>(null);
  const [aim, setAim] = useState({ x: 480, y: 300 });
  const [displayed, setDisplayed] = useState<number>();
  const epoch = mini || displayed !== demo.epoch ? undefined : activeEpoch(meta, demo);
  const cursor = demo.cursor;
  const pending = useRef<{ target: Point; field?: number; click?: number; action?: string; text: string; timer: number } | null>(null);
  const discard = () => {
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = null;
  };
  const click = (target: Point) => {
    discard();
    const before = client.presentations.main()?.demo;
    if (epoch === undefined || !send(meta, epoch, { op: "click", ...target })) return;
    pending.current = { target, field: before?.field, click: before?.cursor?.click, action: before?.action,
      text: "", timer: window.setTimeout(discard, 5000) };
  };
  useLayoutEffect(() => {
    if (epoch !== undefined && surface.current) return gestures(surface.current, meta, epoch, zoom, click, discard);
  }, [epoch, meta, zoom]);
  useLayoutEffect(() => {
    const draft = pending.current;
    const el = surface.current;
    if (!draft || !el) return;
    if (document.activeElement !== el || epoch === undefined) return discard();
    if (demo.field === draft.field && cursor?.click === draft.click && demo.action === draft.action) return;
    if (demo.field !== undefined && demo.field !== draft.field) {
      discard();
      if (!demo.caller || !cursor || cursor.click === draft.click || cursor.x !== draft.target.x || cursor.y !== draft.target.y) return;
      const field = el.closest("[data-demo]")?.querySelector<HTMLInputElement>(".demo-editor input");
      if (!field) return;
      field.value = draft.text;
      field.focus({ preventScroll: true });
      field.setSelectionRange(draft.text.length, draft.text.length);
    } else if (demo.action === "Choose a safe test control" || demo.action === "Try again" ||
               (demo.action === "Clicked" && cursor?.click !== draft.click)) discard();
  }, [demo, epoch]);
  useLayoutEffect(() => {
    if (zoom && surface.current?.matches(":focus-visible")) {
      surface.current.querySelector(".demo-aim")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [zoom, aim]);

  const key = (e: KeyboardEvent) => {
    if (epoch === undefined || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
    const draft = pending.current;
    if (draft) {
      const printable = Array.from(e.key).length === 1;
      if (e.key === "Escape") discard();
      else if (e.key === "Backspace") draft.text = Array.from(draft.text).slice(0, -1).join("");
      else if (printable) {
        if (draft.text.length + e.key.length <= 256) draft.text += e.key;
      } else if (e.key === "Shift") return;
      else if (e.key !== "Enter") discard();
      if (e.key === "Escape" || e.key === "Backspace" || e.key === "Enter" || printable) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    const step = e.shiftKey ? 1 : 20;
    const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
    const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
    if (dx || dy) {
      send(meta, epoch, { op: "take" });
      setAim(point(aim.x + dx, aim.y + dy));
    } else if (e.key === "Enter" || e.key === " ") {
      if (!e.repeat) click(aim);
    } else if (e.key === "PageUp" || e.key === "PageDown") {
      send(meta, epoch, { op: "scroll", ...aim, dy: e.key === "PageUp" ? -480 : 480 });
    } else return;
    e.preventDefault();
  };

  return (
    <div ref={surface} className="presentation-viewport" {...(epoch !== undefined && {
      role: "application", tabIndex: 0, "aria-label": "Live test app",
      "aria-description": "Move with the arrow keys. Hold Shift for fine movement. Enter clicks. Page Up and Page Down scroll.",
      onKeyDown: key, onBlur: discard
    })}>
      <img key={demo.epoch} alt={meta.title} src={`data:image/jpeg;base64,${demo.jpeg}`} draggable={false}
        onLoad={() => setDisplayed(demo.epoch)} onError={() => setDisplayed(undefined)} />
      {cursor && !mini && (
        <span className="presentation-pointer" style={position(cursor)} role="img" aria-label={demo.action}>
          {!meta.frozen && <i key={cursor.click} />}
          <svg width="23" height="27" viewBox="0 0 23 27" aria-hidden="true"><path d="M2 2L20 16L12 16L9 24Z" stroke="#fff" strokeWidth="2" fill="#2069ed" strokeLinejoin="round" /></svg>
        </span>
      )}
      {epoch !== undefined && <span className="demo-aim" style={position(aim)} aria-hidden="true" />}
    </div>
  );
}

function TestField({ rules, apply, cancel }: { rules: Demo["fieldRules"]; apply: (value: string) => boolean; cancel: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const limit = rules?.maxLength ?? 256;
  useLayoutEffect(() => { field.current?.setCustomValidity(""); }, [limit, rules?.numeric]);
  const leave = () => {
    field.current?.closest("[data-demo]")?.querySelector<HTMLElement>(".presentation-viewport")?.focus({ preventScroll: true });
  };
  return (
    <form className="demo-editor" autoComplete="off" onSubmit={(e) => {
      e.preventDefault();
      const el = field.current;
      if (!el) return;
      const text = el.value;
      const invalid = rules?.numeric && text && (!/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) || !Number.isFinite(Number(text)));
      el.setCustomValidity(text.length > limit ? 'Use at most ' + limit + ' characters.' : invalid ? "Enter a valid number." : "");
      if (el.reportValidity() && apply(text)) leave();
    }} onKeyDownCapture={(e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (e.nativeEvent.isComposing) return;
      e.preventDefault();
      leave();
      cancel();
    }}>
      <input ref={field} type="text" onInput={e => e.currentTarget.setCustomValidity("")} maxLength={256} placeholder="Test data only" aria-label="Test data" autoComplete="off"
        autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="done" />
      <button type="submit">Apply</button>
    </form>
  );
}

export function DemoControls({ meta, demo, zoom, toggleZoom }: Props & { toggleZoom: () => void }) {
  const [cancelled, setCancelled] = useState<number>();
  const epoch = activeEpoch(meta, demo);
  const remote = "Remote viewer (legacy)";
  if (epoch === undefined) return !meta.frozen && demo.jpeg ? <span className="demo-status">{remote}</span> : null;
  const input = (value: DemoInput) => send(meta, epoch, value);
  const field = demo.field;
  const error = ["Choose a safe test control", "Tap the field again", "Try again", "No history"].includes(demo.action);
  const status = field !== undefined ? field === cancelled ? "Edit cancelled" : "Apply fills the field. Save in the app."
    : demo.action === "Test data applied" ? zoom ? "Field filled. Drag to pan, then save in the app." : "Field filled. Save in the app."
    : error ? demo.action : zoom ? "Drag to pan" : demo.caller ? demo.action : "Click to try";
  return (
    <>
      {demo.caller && field !== undefined && field !== cancelled && (
        <TestField key={epoch + ":" + field} rules={demo.fieldRules} apply={(value) => input({ op: "fill", field, value })} cancel={() => setCancelled(field)} />
      )}
      <div className="demo-info">
        <span className="demo-status" role="status" data-error={error || undefined}>
          {!error && !zoom && field === undefined && demo.action !== "Test data applied" && remote + " · "}{status}
        </span>
        {zoom && <>
          <button type="button" aria-label="Scroll up" title="Scroll up" onClick={() => input({ op: "scroll", x: 480, y: 300, dy: -360 })}><ArrowUpIcon size={16} /></button>
          <button type="button" aria-label="Scroll down" title="Scroll down" onClick={() => input({ op: "scroll", x: 480, y: 300, dy: 360 })}><ArrowUpIcon size={16} style={{ transform: "rotate(180deg)" }} /></button>
        </>}
        <button type="button" className="demo-zoom" onClick={toggleZoom}>{zoom ? "Fit demo" : "Zoom in"}</button>
      </div>
      <button type="button" className="demo-nav" aria-label="Back" title="Back" onClick={() => input({ op: "back" })}><ChevronLeftIcon /></button>
      <button type="button" className="demo-nav" aria-label="Forward" title="Forward" onClick={() => input({ op: "forward" })}><ChevronRightIcon /></button>
      <button type="button" className="demo-hand" onClick={() => input({ op: demo.caller ? "release" : "take" })}>
        {demo.caller ? "Give back" : "Take control"}
      </button>
    </>
  );
}
