import { useLayoutEffect, useRef, type RefObject } from "react";
import { client } from "../client.ts";
import type { Demo, Presentation } from "../presentation.ts";
import { ChevronLeftIcon, ChevronRightIcon } from "./icons.tsx";

function post(frame: HTMLIFrameElement, message: object) {
  frame.contentWindow?.postMessage({ crewDemo: 1, ...message }, "*");
}

type Viewer = { meta: Presentation; viewer: RefObject<HTMLIFrameElement | null> };

export function LocalDemo({ meta, displayed, active, viewer }: Viewer & { displayed: boolean; active: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const frozen = useRef(false);

  useLayoutEffect(() => {
    const target = frame.current!;
    if (active) viewer.current = target;
    const receive = (event: MessageEvent) => {
      if (!target.contentWindow || event.source !== target.contentWindow || event.origin !== "null" || event.data?.crewDemo !== 1) return;
      const data = event.data.data;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      if (active) client.localDemo(meta, data);
      else if (data.op === "ready") post(target, { freeze: true });
    };
    window.addEventListener("message", receive);
    const off = active && client.on("demo", packet => {
      if (packet.id === meta.id && packet.callId === meta.callId && packet.floorVersion === meta.floorVersion && packet.agentId === meta.agentId) {
        post(target, { data: packet.data });
      }
    });
    if (active && frozen.current) post(target, { resume: true });
    if (!active && !frozen.current) {
      if (document.activeElement === target) target.blur();
      post(target, { freeze: true });
    }
    frozen.current = !active;
    return () => {
      if (viewer.current === target) viewer.current = null;
      window.removeEventListener("message", receive);
      if (off) off();
    };
  }, [meta, active, viewer]);

  return <iframe ref={frame} className="presentation-local" title={`Live test app · ${meta.title}`}
    sandbox="allow-scripts" referrerPolicy="no-referrer" src="/demo.html"
    hidden={!displayed} inert={!active} tabIndex={active ? 0 : -1} />;
}

export function LocalDemoControls({ meta, demo, viewer }: Viewer & { demo: Demo }) {
  const taking = useRef(false);
  const send = (op: "back" | "forward" | "take" | "release") => {
    const target = viewer.current;
    if (!target || target.inert || target.hidden || demo.epoch === undefined || client.localDemoEpoch(meta) !== demo.epoch) return;
    if (op === "take") post(target, { take: true });
    else if (op === "release") post(target, { release: true });
    else client.localDemo(meta, { op });
  };
  if (meta.frozen || demo.paused) return <span className="demo-status" role="status">{meta.frozen ? "Frozen" : "Paused"}</span>;
  return (
    <>
      <span className="demo-status" role="status">{demo.action}</span>
      <button type="button" className="demo-nav" aria-label="Back" title="Back" onClick={() => send("back")}><ChevronLeftIcon /></button>
      <button type="button" className="demo-nav" aria-label="Forward" title="Forward" onClick={() => send("forward")}><ChevronRightIcon /></button>
      <button type="button" className="demo-hand" onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        taking.current = !demo.caller;
        if (taking.current) send("take");
      }} onClick={(event) => {
        if (!event.detail || !taking.current) send(demo.caller ? "release" : "take");
        taking.current = false;
      }}>
        {demo.caller ? "Give back" : "Take control"}
      </button>
    </>
  );
}
