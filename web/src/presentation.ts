import type { CallView, RoomSeat } from "./types.ts";

type Layer = { id: string; svg: string; at: number };
type Sheet = { kind: "drawing"; title: string; layers: Layer[]; focus: string | null };
type Op =
  | { kind: "add" | "replace"; layer: Layer }
  | { kind: "title"; title: string }
  | { kind: "focus"; id: string | null }
  | { kind: "erase"; ids: string[] }
  | { kind: "clear" };
type Demo = { jpeg: string; action: string; paused: boolean; cursor?: { x: number; y: number; click: number } };
type Identity = { callId: string; agentId: string; floorVersion: number; id: string; kind: "drawing" | "demo"; title: string };
export type Presentation = Identity & { presenter: RoomSeat; frozen: boolean };
export type PresentationFrame = Identity & {
  t: "call.presentation";
  event: "start" | "snapshot" | "update" | "end";
  rev: number;
  item?: number;
  sheet?: Sheet;
  op?: Op;
  demo?: Demo;
};
export type PresentationControl = { t: "call.present"; callId: string; floorVersion: number; id?: string; action: "sync" | "pause" | "resume" | "stop" };
export type Slide = { meta: Presentation; rev: number; sheet?: Sheet; demo?: Demo; op?: Op };

function advance(sheet: Sheet, op: Op): Sheet {
  switch (op.kind) {
    case "add": return { ...sheet, layers: [...sheet.layers, op.layer], focus: null };
    case "replace": return { ...sheet, layers: sheet.layers.map((item) => item.id === op.layer.id ? op.layer : item) };
    case "title": return { ...sheet, title: op.title };
    case "focus": return { ...sheet, focus: op.id };
    case "clear": return { ...sheet, layers: [], focus: null };
    case "erase": return { ...sheet, layers: sheet.layers.filter((layer) => !op.ids.includes(layer.id)), focus: sheet.focus && op.ids.includes(sheet.focus) ? null : sheet.focus };
  }
}

function freeze(share: Slide): Slide {
  return share.meta.frozen ? share : { ...share, meta: { ...share.meta, frozen: true }, op: undefined };
}

export class Presentations {
  private latest: Slide | null = null;
  private previous: Slide | null = null;
  private reversed = false;
  private listening = new Set<() => void>();
  private readonly retired = new Set<string>();
  private requested = false;

  subscribe = (fn: () => void) => {
    this.listening.add(fn);
    return () => { this.listening.delete(fn); };
  };

  main = () => this.reversed ? this.previous : this.latest;
  other = () => this.reversed ? this.latest : this.previous;

  swap = () => {
    if (!this.previous) return;
    this.reversed = !this.reversed;
    this.notify();
  };

  private notify() {
    for (const fn of this.listening) fn();
  }

  clear() {
    this.latest = this.previous = null;
    this.reversed = this.requested = false;
    this.retired.clear();
    this.notify();
  }

  reconcile(calls: Record<string, CallView>, disconnected = false) {
    const current = this.latest;
    if (!current) return;
    const call = calls[current.meta.callId];
    if (!call || call.status !== "active") return this.clear();
    if (disconnected || (call.floor?.floorVersion ?? 0) !== current.meta.floorVersion) {
      this.latest = freeze(current);
      this.requested = false;
      this.notify();
    }
  }

  accept(frame: PresentationFrame, call: CallView | undefined, send: (frame: PresentationControl) => void) {
    if (!call || call.status !== "active" || frame.callId !== call.id || frame.floorVersion !== (call.floor?.floorVersion ?? 0)) return;
    const seat = call.floor?.activeSpeaker ?? call.room?.find((item) => item.state === "here");
    if (frame.event === "end" && frame.id === "" && frame.rev === 0) {
      const meta = this.latest?.meta;
      this.requested = false;
      if (meta?.callId === call.id && meta.floorVersion === frame.floorVersion) {
        this.retired.add(meta.id);
        this.latest = this.previous;
        this.previous = null;
        this.reversed = false;
        this.notify();
      }
      return;
    }
    if (frame.agentId !== (seat?.agentId ?? call.agentId) || !frame.id || this.retired.has(frame.id)) return;
    const { callId, agentId, floorVersion, id, title, kind, rev, event } = frame;
    const old = this.latest;
    const same = old?.meta.id === id;
    if (same && (rev < old.rev || (rev === old.rev && event !== "snapshot") || floorVersion !== old.meta.floorVersion)) return;
    if (event === "end") {
      this.retired.add(id);
      if (!same) return;
      this.latest = this.previous;
      this.previous = null;
      this.reversed = this.requested = false;
      this.notify();
      return;
    }
    if (event === "update" && (!same || (kind === "drawing" && old.rev + 1 !== rev))) {
      if (!this.requested) {
        this.requested = true;
        send({ t: "call.present", action: "sync", callId, floorVersion });
      }
      return;
    }
    const sheet = frame.sheet ?? (same && old.sheet && frame.op ? advance(old.sheet, frame.op) : undefined);
    if (kind === "drawing" ? !sheet : kind !== "demo" || !frame.demo) return;
    this.requested = false;
    if (!same) {
      if (old && old.meta.callId === callId) {
        this.retired.add(old.meta.id);
        this.previous = freeze(old);
      } else this.previous = null;
      this.reversed = false;
    }
    const presenter: RoomSeat = seat ?? { agentId, name: agentId, state: "here", environment: null, task: null, look: null, leftAt: null };
    const meta = same && old.meta.title === title && !old.meta.frozen ? old.meta : { callId, agentId, floorVersion, id, title, kind, presenter, frozen: false };
    this.latest = { meta, rev, sheet, demo: frame.demo, op: frame.op };
    this.notify();
  }
}
