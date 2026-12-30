import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { client } from "../client.ts";
import type { Presentation, Slide } from "../presentation.ts";
import "../presentation.css";

const book = client.presentations;
const theme = { scheme: "dark", ink: "#f5f7fa", muted: "#bbcadb", surface: "#14191f", accent: "#8bbfff", ok: "#6bdcb6", warn: "#ffd181", danger: "#ff9398" };

function renderer() {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.src = "/sheet.html";
  frame.tabIndex = -1;
  return frame;
}

let warm: { frame: HTMLIFrameElement; ready: boolean } | null = null;
type Movable = HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };

function prepare() {
  if (!(document.body as Movable).moveBefore || warm || book.main()) return;
  const frame = renderer();
  warm = { frame, ready: false };
  frame.hidden = true;
  const ready = (event: MessageEvent) => {
    if (warm?.frame === frame && event.source === frame.contentWindow && event.data?.crewSheet === 1 && event.data.type === "ready") warm.ready = true;
  };
  window.addEventListener("message", ready);
  document.body.append(frame);
  return () => {
    window.removeEventListener("message", ready);
    if (warm?.frame === frame) {
      warm = null;
      frame.remove();
    }
  };
}

export function usePresentation(callId: string | null, agentId: string | null): Presentation | null {
  const view = useSyncExternalStore(book.subscribe, () => book.main()?.meta ?? null);
  const version = useSyncExternalStore(client.subscribe, () => callId ? client.getState().calls[callId]?.floor?.floorVersion ?? 0 : 0);
  useLayoutEffect(() => callId ? prepare() : undefined, [callId]);
  useLayoutEffect(() => {
    if (!callId || !agentId) return;
    const sync = () => client.callFrame({ t: "call.present", action: "sync", callId, floorVersion: version });
    sync();
    return client.on("snapshot", sync);
  }, [callId, agentId, version]);
  return view && view.callId === callId ? view : null;
}

function Drawing({ slide, mini }: { slide: Slide; mini: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
  const sent = useRef<Slide | null>(null);
  const latest = useRef(slide);
  latest.current = slide;
  const post = (value: object) => frame.current?.contentWindow?.postMessage({ crewSheet: 1, ...value }, "*");
  const init = (s: Slide) => {
    const frozen = mini || s.meta.frozen;
    post({ type: "init", sheet: s.sheet, theme, frozen, animate: !frozen && s.rev === 1 });
    sent.current = s;
  };
  useLayoutEffect(() => {
    const parent = host.current! as Movable;
    const spare = warm;
    warm = null;
    const el = spare?.frame ?? renderer();
    el.hidden = false;
    el.title = latest.current.meta.title;
    frame.current = el;
    ready.current = false;
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.crewSheet !== 1 || event.data.type !== "ready") return;
      ready.current = true;
      init(latest.current);
    };
    window.addEventListener("message", receive);
    if (spare && parent.moveBefore) parent.moveBefore(el, null);
    else parent.append(el);
    if (spare?.ready) {
      ready.current = true;
      init(latest.current);
    }
    return () => {
      window.removeEventListener("message", receive);
      frame.current = null;
      el.remove();
    };
  }, []);
  useLayoutEffect(() => {
    if (frame.current) frame.current.title = slide.meta.title;
    if (!ready.current) return;
    if (sent.current === slide) return;
    if (slide.meta.frozen || mini || !slide.op || sent.current?.rev !== slide.rev - 1) init(slide);
    else {
      post({ type: "op", op: slide.op });
      sent.current = slide;
    }
  }, [slide, mini]);
  return <div ref={host} className="presentation-drawing" />;
}

function Surface({ slide, mini = false }: { slide: Slide; mini?: boolean }) {
  const { demo, meta } = slide;
  if (slide.sheet) return <Drawing key={meta.id} slide={slide} mini={mini} />;
  if (!demo?.jpeg) return <span role="status">Connecting…</span>;
  const point = demo.cursor;
  return (
    <div className="presentation-viewport">
      <img alt={meta.title} src={`data:image/jpeg;base64,${demo.jpeg}`} draggable={false} />
      {point && !mini && (
        <span className="presentation-pointer" style={{ left: point.x / 9.6 + "%", top: point.y / 6 + "%" }} role="img" aria-label={demo.action}>
          {!meta.frozen && <i key={point.click} />}
          <svg width="23" height="27" viewBox="0 0 23 27" aria-hidden="true"><path d="M2 2L20 16L12 16L9 24Z" stroke="#fff" strokeWidth="2" fill="#2069ed" strokeLinejoin="round" /></svg>
        </span>
      )}
    </div>
  );
}

export function PresentationPane({ presentation }: { presentation: Presentation }) {
  const main = useSyncExternalStore(book.subscribe, book.main);
  const other = useSyncExternalStore(book.subscribe, book.other);
  if (!main || main.meta.id !== presentation.id) return null;
  const { callId, floorVersion, id } = presentation;
  const live = main.meta.frozen ? other : main;
  const control = (action: "pause" | "resume" | "stop") => {
    if (!live || live.meta.frozen) return;
    client.callFrame({ t: "call.present", action, callId, floorVersion: live.meta.floorVersion, id: live.meta.id });
  };
  return (
    <div className="presentation" data-presentation={id} data-rev={main.rev} data-floor={floorVersion}>
      <div className="presentation-body"><Surface slide={main} /></div>
      {(other || (live?.demo && !live.meta.frozen)) && (
        <div className="presentation-foot">
          {other && <button className="presentation-thumbnail" onClick={book.swap} aria-label={`View ${other.meta.presenter.name} · ${other.meta.title}`}>
            <span className="presentation-body" aria-hidden="true" inert><Surface slide={other} mini /></span>
            <span>{other.meta.presenter.name}</span>
          </button>}
          {live?.demo && !live.meta.frozen && <>
            <button type="button" onClick={() => control(live.demo!.paused ? "resume" : "pause")}>{live.demo.paused ? "Resume" : "Pause"}</button>
            <button type="button" onClick={() => control("stop")}>Stop demo</button>
          </>}
        </div>
      )}
    </div>
  );
}
