import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { client } from "../client.ts";
import { useResolvedTheme } from "../prefs.ts";
import type { Presentation, Slide } from "../presentation.ts";
import { MonitorIcon } from "./icons.tsx";
import { LocalDemo, LocalDemoControls } from "./LocalDemo.tsx";
import { DemoControls, DemoSurface } from "./PresentationDemo.tsx";
import "../presentation.css";

const book = client.presentations;
const themes = {
  dark: { scheme: "dark", ink: "#ededed", muted: "#b2b2b6", surface: "#141414", accent: "#9b91ff", ok: "#71d7b6", warn: "#ffbf69", danger: "#ff8e9b" },
  light: { scheme: "light", ink: "#171717", muted: "#5f5f62", surface: "#ffffff", accent: "#3926ec", ok: "#08795b", warn: "#945000", danger: "#b72139" },
};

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
    const sync = () => client.callFrame({ t: "call.present", action: "sync", callId, floorVersion: version, localDemo: 1 });
    sync();
    return client.on("snapshot", sync);
  }, [callId, agentId, version]);
  return view && view.callId === callId ? view : null;
}

function Drawing({ slide, mini }: { slide: Slide; mini: boolean }) {
  const scheme = useResolvedTheme();
  const theme = useRef(themes[scheme]);
  const host = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
  const sent = useRef<Slide | null>(null);
  const latest = useRef(slide);
  latest.current = slide;
  const post = (value: object) => frame.current?.contentWindow?.postMessage({ crewSheet: 1, ...value }, "*");
  const init = (s: Slide) => {
    const frozen = mini || s.meta.frozen;
    post({ type: "init", sheet: s.sheet, rev: s.rev, selection: !frozen && book.selection(s), theme: theme.current, frozen, animate: !frozen && s.rev === 1 });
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
      if (event.source !== el.contentWindow || event.origin !== "null" || event.data?.crewSheet !== 1) return;
      if (event.data.type === "select" && !mini && sent.current) {
        const action = book.select(sent.current, event.data);
        if (action) client.callFrame(action);
        return;
      }
      if (event.data.type !== "ready") return;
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
    if (theme.current === themes[scheme]) return;
    theme.current = themes[scheme];
    if (ready.current) post({ type: "theme", theme: theme.current });
  }, [scheme]);
  useLayoutEffect(() => {
    if (frame.current) {
      frame.current.title = slide.meta.title;
      frame.current.tabIndex = mini || slide.meta.frozen ? -1 : 0;
    }
    if (!ready.current) return;
    if (sent.current === slide) return;
    if (slide.meta.frozen || mini || !slide.op || sent.current?.rev !== slide.rev - 1) init(slide);
    else {
      post({ type: "op", op: slide.op, rev: slide.rev, selection: book.selection(slide) ?? null });
      sent.current = slide;
    }
  }, [slide, mini]);
  return <div ref={host} className="presentation-drawing" style={{ background: themes[scheme].surface }} inert={mini || slide.meta.frozen} />;
}

function Surface({ slide, mini = false, zoom = false }: { slide: Slide; mini?: boolean; zoom?: boolean }) {
  const { demo, meta } = slide;
  if (slide.sheet) return <Drawing key={meta.id} slide={slide} mini={mini} />;
  if (demo?.local) return mini ? <MonitorIcon /> : null;
  if (!demo?.jpeg) return <span role="status">Connecting…</span>;
  return <DemoSurface key={meta.id} meta={meta} demo={demo} mini={mini} zoom={zoom} />;
}

export function PresentationPane({ presentation, visible }: { presentation: Presentation; visible: boolean }) {
  const main = useSyncExternalStore(book.subscribe, book.main);
  const other = useSyncExternalStore(book.subscribe, book.other);
  const viewer = useRef<HTMLIFrameElement>(null);
  const [zoomed, setZoomed] = useState<string | null>(null);
  const switching = useSyncExternalStore(client.subscribe, () => {
    const floor = client.getState().calls[presentation.callId]?.floor;
    return !!floor?.pendingSpeaker || floor?.pendingVersion != null;
  });
  if (!main || main.meta.callId !== presentation.callId) return null;
  const { callId, floorVersion, id } = main.meta;
  const live = main.meta.frozen ? other : main;
  const controls = live?.demo && !live.meta.frozen && (!live.demo.local || live === main);
  const zoom = zoomed === id && !main.meta.frozen && !!main.demo && !main.demo.paused;
  const control = (action: "pause" | "resume" | "stop") => {
    if (switching || !visible || !live || !controls) return;
    client.callFrame({ t: "call.present", action, callId, floorVersion: live.meta.floorVersion, id: live.meta.id,
      interactive: action === "resume" ? true : undefined });
  };
  return (
    <div className="presentation" inert={switching || (!!main.demo?.local && !visible)} data-presentation={id} data-rev={main.rev} data-floor={floorVersion}
      data-demo={main.demo ? true : undefined} data-local={main.demo?.local}>
      <div className="presentation-body" data-zoom={zoom || undefined}>
        {book.localDemos().map(slide => <LocalDemo key={slide.meta.id} meta={slide.meta} viewer={viewer} displayed={slide === main}
          active={visible && !switching && slide === main && !slide.meta.frozen && !slide.demo?.paused} />)}
        <Surface slide={main} zoom={zoom} />
      </div>
      {(other || controls || main.demo?.local) && (
        <div className="presentation-foot">
          {main.demo?.local ? <LocalDemoControls key={id + ":" + main.demo.epoch} meta={main.meta} demo={main.demo} viewer={viewer} /> : main.demo &&
            <DemoControls key={id} meta={main.meta} demo={main.demo} zoom={zoom} toggleZoom={() => setZoomed(zoom ? null : id)} />}
          {other && <button className="presentation-thumbnail" onClick={book.swap} aria-label={`View ${other.meta.presenter.name} · ${other.meta.title}`}>
            <span className="presentation-body" aria-hidden="true" inert><Surface slide={other} mini /></span>
            <span>{other.meta.presenter.name}</span>
          </button>}
          {controls && live?.demo && <>
            <button type="button" onClick={() => control(live.demo!.paused ? "resume" : "pause")} className="demo-command" title={live.demo.paused ? "Resume" : "Pause"}>
              <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><path d={live.demo.paused ? "M4 2L16 9L4 16Z" : "M3 2H7V16H3ZM11 2H15V16H11Z"} /></svg>
              <span>{live.demo.paused ? "Resume" : "Pause"}</span>
            </button>
            <button type="button" onClick={() => control("stop")} className="demo-command" title="Stop demo">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="12" height="12" rx="2" /></svg>
              <span>Stop demo</span>
            </button>
          </>}
        </div>
      )}
    </div>
  );
}
