import type { CallView, RoomSeat } from "./types.ts";

type Layer = { id: string; svg: string; at: number };
type Sheet = { kind: "drawing"; title: string; layers: Layer[]; focus: string | null };
type Op =
  | { kind: "add" | "replace"; layer: Layer }
  | { kind: "title"; title: string }
  | { kind: "focus"; id: string | null }
  | { kind: "erase"; ids: string[] }
  | { kind: "clear" };
export type Demo = {
  local?: true;
  jpeg: string;
  action: string;
  paused: boolean;
  cursor?: { x: number; y: number; click: number };
  epoch?: number;
  caller?: boolean;
  field?: number;
  fieldRules?: { maxLength: number; numeric: boolean };
};
export type DemoInput =
  | { op: "take" | "release" | "back" | "forward" }
  | { op: "click"; x: number; y: number }
  | { op: "scroll"; x: number; y: number; dy: number }
  | { op: "fill"; field: number; value: string };
type Identity = { callId: string; agentId: string; floorVersion: number; id: string; kind: "drawing" | "demo"; title: string };
type LocalRoute = Pick<Identity, "callId" | "agentId" | "floorVersion" | "id">;
export type LocalDemoFrame = LocalRoute & { t: "call.demo"; data: Record<string, unknown> };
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
type DrawingTarget = { layer: string; object: number };
type Selection = { t: "call.present"; action: "select"; callId: string; floorVersion: number; id: string; rev: number } &
  (DrawingTarget | { layer: null; object: null });
export type PresentationControl = Selection | { t: "call.present"; callId: string; floorVersion: number } & (
  | { action: "sync"; localDemo: 1 }
  | { id?: string; action: "pause" | "resume" | "stop"; interactive?: true }
  | { id: string; action: "local"; data: Record<string, unknown> & { epoch: number } }
  | { id: string; action: "demo"; input: DemoInput & { epoch: number } }
);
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

function sameSpeaker(a: RoomSeat, b?: RoomSeat) {
  return a.agentId === b?.agentId && a.environment?.name === b.environment?.name;
}

export class Presentations {
  private latest: Slide | null = null;
  private previous: Slide | null = null;
  private reversed = false;
  private listening = new Set<() => void>();
  private readonly retired = new Set<string>();
  private requested = false;
  private picked?: DrawingTarget;

  localDemos(): Slide[] {
    return [this.previous, this.latest].filter((s): s is Slide => s?.demo?.local === true);
  }

  localEpoch(route: LocalRoute, call: CallView | undefined): number | undefined {
    const live = this.latest;
    const floor = call?.floor;
    if (this.reversed || this.requested || !live?.demo?.local || live.meta.frozen || live.demo.paused ||
        !floor || floor.pendingSpeaker || floor.pendingVersion != null || call.status !== "active" ||
        route.callId !== call.id || route.callId !== live.meta.callId || route.id !== live.meta.id ||
        route.agentId !== live.meta.agentId || !sameSpeaker(live.meta.presenter, floor.activeSpeaker) ||
        route.floorVersion !== floor.floorVersion || route.floorVersion !== live.meta.floorVersion) return;
    return live.demo.epoch;
  }

  selection(slide: Slide) {
    return slide === this.latest && !slide.meta.frozen ? this.picked : undefined;
  }

  select(slide: Slide, report: unknown): Selection | null {
    if (!report || typeof report !== "object" || this.reversed || this.requested ||
        slide !== this.latest || slide.meta.frozen || !slide.sheet) return null;
    const { rev, layer, object } = report as Record<string, unknown>;
    if (rev !== slide.rev) return null;
    const { callId, floorVersion, id } = slide.meta;
    const base = { t: "call.present", action: "select", callId, floorVersion, id, rev } as const;
    if (layer === null && object === null) {
      this.picked = undefined;
      return { ...base, layer, object };
    }
    if (typeof layer !== "string" || !slide.sheet.layers.some(item => item.id === layer) ||
        typeof object !== "number" || !Number.isInteger(object) || object < 0 || object >= 400) return null;
    this.picked = { layer, object };
    return { ...base, layer, object };
  }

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
    this.picked = undefined;
    this.notify();
  }

  reconcile(calls: Record<string, CallView>, disconnected = false) {
    const current = this.latest;
    if (!current) return;
    const call = calls[current.meta.callId];
    if (!call || call.status !== "active") return this.clear();
    if (disconnected || (call.floor?.floorVersion ?? 0) !== current.meta.floorVersion ||
        (current.demo?.local && !sameSpeaker(current.meta.presenter, call.floor?.activeSpeaker))) {
      this.latest = freeze(current);
      this.picked = undefined;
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
        this.picked = undefined;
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
      this.picked = undefined;
      this.latest = this.previous;
      this.previous = null;
      this.reversed = this.requested = false;
      this.notify();
      return;
    }
    if (event === "update" && (!same || (kind === "drawing" && old.rev + 1 !== rev))) {
      if (!this.requested) {
        this.requested = true;
        send({ t: "call.present", action: "sync", callId, floorVersion, localDemo: 1 });
      }
      return;
    }
    const sheet = frame.sheet ?? (same && old.sheet && frame.op ? advance(old.sheet, frame.op) : undefined);
    if (kind === "drawing" ? !sheet : kind !== "demo" || !frame.demo) return;
    if (same && (old.meta.kind !== kind || !!old.demo?.local !== !!frame.demo?.local)) return;
    if (frame.demo?.local !== undefined && (frame.demo.local !== true || kind !== "demo" || sheet || frame.op ||
        !seat || (same && !sameSpeaker(old.meta.presenter, seat)) || frame.demo.jpeg !== "" ||
        typeof frame.demo.epoch !== "number" || !Number.isSafeInteger(frame.demo.epoch) || frame.demo.epoch < 1 || typeof frame.demo.caller !== "boolean" ||
        typeof frame.demo.paused !== "boolean" || typeof frame.demo.action !== "string")) return;
    this.requested = false;
    if (!same) {
      if (old && old.meta.callId === callId) {
        this.retired.add(old.meta.id);
        this.previous = freeze(old);
      } else this.previous = null;
      this.reversed = false;
    }
    const presenter: RoomSeat = seat ?? { agentId, name: agentId, state: "here", environment: null, task: null, look: null, leftAt: null };
    if (this.picked) {
      const { layer } = this.picked;
      const before = same && old.sheet?.layers.find(item => item.id === layer);
      const after = sheet?.layers.find(item => item.id === layer);
      if (!before || !after || before.at !== after.at || before.svg !== after.svg ||
          (frame.op?.kind === "replace" && frame.op.layer.id === after.id)) this.picked = undefined;
    }
    const meta = same && old.meta.title === title && !old.meta.frozen ? old.meta : { callId, agentId, floorVersion, id, title, kind, presenter, frozen: false };
    this.latest = { meta, rev, sheet, demo: frame.demo, op: frame.op };
    this.notify();
  }
}
