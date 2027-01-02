import { randomUUID } from "node:crypto";
import type { Config } from "../config.ts";
import { UserError } from "../errors.ts";
import type { CallView } from "../voice/call.ts";
import type { Catalog } from "./catalog.ts";
import { demoNames, demoTarget, LiveDemo } from "./demo.ts";
import { Board, type DrawOp, type Layer } from "./drawing.ts";
import { pick, selectionLine, validDrawingMark, validSelection, type DrawingMark, type Picked } from "./selection.ts";
import { LocalDemo } from "./localDemo.ts";
import { validDemoInput, validLocalData } from "./protocol.ts";

type Body = Record<string, unknown>;
type Deps = {
  config: Config;
  catalog: Catalog;
  active(agentId: string): CallView | null;
  current(agentId: string, threadId: string): boolean;
  canPresent(callId: string): boolean;
  localDemo?(callId: string): boolean;
  send(callId: string, frame: Body): boolean;
  speak(callId: string, text: string): void;
  narrate(callId: string, text: string): Promise<number | null>;
  point(agentId: string, threadId: string, callId: string, floorVersion: number, line: string): Promise<void>;
};
type Live = {
  agentId: string;
  threadId: string;
  callId: string;
  floorVersion: number;
  id: string;
  rev: number;
  board?: Board;
  selected?: Picked;
  marks?: Map<string, Picked>;
  pickedAt?: number;
  pointing?: boolean;
  demo?: LiveDemo | LocalDemo;
  title: string;
  expiry?: NodeJS.Timeout;
};
const denied = () => new UserError("Only the bird speaking in an active call may present.", 409);

export class PresentationService {
  private readonly deps: Deps;
  private readonly live = new Map<string, Live>();
  private readonly closing = new Set<Promise<void>>();
  private readonly disconnected = new Set<string>();
  private readonly introduced = new WeakMap<Layer, number>();

  constructor(deps: Deps) {
    this.deps = deps;
  }

  private owner(agentId: string, threadId: string) {
    const call = this.deps.active(agentId);
    if (!call || call.status !== "active" || call.agentId !== agentId || !this.deps.current(agentId, threadId) || !this.deps.canPresent(call.id)) return null;
    const speaker = call.floor?.activeSpeaker;
    if (speaker && (speaker.agentId !== agentId || speaker.environment)) return null;
    return { callId: call.id, agentId, threadId, floorVersion: call.floor?.floorVersion ?? 0 };
  }

  private valid(show: Live) {
    if (this.live.get(show.callId) !== show) return false;
    const owner = this.owner(show.agentId, show.threadId);
    return owner?.callId === show.callId && owner.floorVersion === show.floorVersion;
  }

  private publish(show: Live, event: "start" | "update" | "snapshot" | "end", op?: DrawOp, item?: number | null) {
    if (!this.valid(show)) {
      if (this.live.get(show.callId) === show) this.leave(show.callId);
      return;
    }
    const { callId, agentId, id, floorVersion, demo, board } = show;
    if (event !== "snapshot") show.rev++;
    const data = event === "end" ? {} : demo ? { demo: demo.state } : op ? { op } : { sheet: board?.sheet };
    this.deps.send(callId, {
      t: "call.presentation", callId, agentId, floorVersion, id, rev: show.rev, event,
      title: board?.sheet.title ?? show.title, kind: demo ? "demo" : "drawing", item: item ?? undefined, ...data,
    });
  }

  private touch(show: Live) {
    clearTimeout(show.expiry);
    show.expiry = setTimeout(() => this.leave(show.callId, true), 15 * 60_000);
    show.expiry.unref();
  }

  leave(callId: string, announce = false) {
    this.disconnected.delete(callId);
    const show = this.live.get(callId);
    if (!show) return;
    if (announce && this.valid(show)) this.publish(show, "end");
    this.live.delete(callId);
    clearTimeout(show.expiry);
    if (show.demo) {
      const job = show.demo.close().finally(() => this.closing.delete(job));
      this.closing.add(job);
    }
  }

  async close() {
    for (const id of this.live.keys()) this.leave(id);
    await Promise.allSettled(this.closing);
  }

  drawingContext(callId: string, agentId: string, mark: DrawingMark): string {
    const show = this.live.get(callId);
    if (!show?.board || show.floorVersion !== mark.floorVersion || show.agentId !== agentId ||
        this.disconnected.has(callId) || !this.valid(show)) return "";
    const selected = show.marks?.get(mark.key);
    show.marks?.delete(mark.key);
    if (!selected || !show.board.sheet.layers.includes(selected.layer)) return "";
    return selectionLine(show.board.sheet, selected);
  }

  private async point(show: Live) {
    if (show.pointing || !show.board) return;
    show.pointing = true;
    try {
      while (show.selected && this.valid(show)) {
        const selected = show.selected;
        await this.deps.point(show.agentId, show.threadId, show.callId, show.floorVersion, selectionLine(show.board.sheet, selected, true));
        if (selected === show.selected) break;
      }
    } finally {
      show.pointing = false;
    }
  }

  demoContext(callId: string, agentId: string): string | undefined {
    const show = this.live.get(callId);
    if (show?.agentId !== agentId || !show.demo || !this.valid(show) || this.disconnected.has(callId)) return;
    return `[Crew · live demo ${show.title} · crew demo --on ${show.id} inspect] ${show.demo.context()}`;
  }

  control(callId: string, frame: Body): true | void {
    const show = this.live.get(callId);
    if (frame.action === "disconnect") {
      this.disconnected.add(callId);
      if (show) {
        show.selected = undefined;
        show.marks?.clear();
        show.pickedAt = show.rev;
      }
      show?.demo?.pause(true, true);
      return;
    }
    if (frame.action === "sync") this.disconnected.delete(callId);
    if (!show && frame.action === "sync" && this.deps.canPresent(callId)) {
      this.deps.send(callId, { t: "call.presentation", callId, floorVersion: frame.floorVersion, agentId: "", id: "", rev: 0, event: "end", kind: "drawing", title: "" });
      return;
    }
    if (!show || !this.valid(show) || (frame.floorVersion !== undefined && frame.floorVersion !== show.floorVersion)) return;
    if (frame.action === "sync") {
      if (show.demo instanceof LocalDemo && !this.deps.localDemo?.(callId)) {
        this.leave(callId, true);
        return;
      }
      return this.publish(show, "snapshot");
    }
    if (frame.action === "markDrawing") {
      if (show.selected && validDrawingMark(frame) && show.floorVersion === frame.floorVersion && !this.disconnected.has(callId)) {
        const marks = show.marks ??= new Map<string, Picked>();
        marks.set(frame.key, show.selected);
        if (marks.size > 64) marks.delete(marks.keys().next().value!);
      }
      return;
    }
    if (frame.id !== show.id) return;
    if (frame.action === "local") {
      if (frame.floorVersion === show.floorVersion && !this.disconnected.has(callId) && show.demo instanceof LocalDemo &&
          validLocalData(frame.data) && show.demo.control(frame.data)) {
        if (["take", "release", "back", "forward", "active"].includes(String(frame.data.op))) this.touch(show);
        return true;
      }
      return;
    }
    if (frame.action === "demo" && show.demo instanceof LiveDemo) {
      if (frame.floorVersion === show.floorVersion && !this.disconnected.has(callId) && validDemoInput(frame.input) &&
          show.demo?.input(frame.input, () => this.valid(show) && !this.disconnected.has(callId))) {
        this.touch(show);
        return true;
      }
      return;
    }
    if (frame.action === "stop") {
      this.leave(callId, true);
      return true;
    }
    if (show.demo && (frame.action === "pause" || frame.action === "resume")) {
      if (show.demo.state.paused === (frame.action === "pause")) return;
      this.touch(show);
      show.demo.pause(frame.action === "pause", true, frame.interactive === true);
      return true;
    }
    if (show.board && validSelection(frame) && frame.floorVersion === show.floorVersion &&
        frame.rev <= show.rev && frame.rev >= (show.pickedAt ?? 1) && !this.disconnected.has(callId)) {
      if (frame.layer === null) {
        show.selected = undefined;
        show.pickedAt = frame.rev;
        this.touch(show);
        return true;
      }
      const layer = show.board.sheet.layers.find(layer => layer.id === frame.layer);
      if (!layer || frame.rev < (this.introduced.get(layer) ?? show.rev)) {
        if (frame.rev < show.rev) show.selected = undefined;
        return;
      }
      if (layer === show.selected?.layer && show.selected.object === frame.object) return;
      const selected = pick(layer, frame.object);
      if (!selected) return;
      show.selected = selected;
      show.pickedAt = frame.rev;
      this.touch(show);
      void this.point(show).catch(() => {});
      return true;
    }
  }

  async run(agentId: string, threadId: string, command: "draw" | "demo", body: Body) {
    const { config, catalog } = this.deps;
    if (command === "demo" && body.op === "list") return { text: demoNames(config.demoApps, agentId, config.port).join("\n") || "No registered test apps." };
    if (command === "draw") {
      if (body.op === "list") {
        const query = typeof body.query === "string" ? body.query.trim() : "";
        const layouts = ["strip", "grid", "table"].filter(key => key.includes(query.toLowerCase()));
        return { text: [catalog.local.list(query), ...layouts].filter(Boolean).join("\n") || "No matching visuals." };
      }
      if (body.op === "save") return { text: catalog.local.save(body.definition) };
      if (body.op === "pull") return { text: await catalog.pull(body.server) };
      if (body.op === "use" && typeof body.key === "string") body = { ...body, op: "add", svg: catalog.local.render(body.key, body.params) };
    }
    const owner = this.owner(agentId, threadId);
    if (!owner) throw denied();
    const { callId } = owner;
    if (this.disconnected.has(callId)) throw new UserError("Wait for the caller to reconnect.", 409);
    let current = this.live.get(callId);
    if (current && !this.valid(current)) {
      this.leave(callId);
      current = undefined;
    }
    const opening = command === "demo" ? body.op === "start" : body.op === "add" && (body.new || !current);
    if ((!opening || body.presentationId !== undefined) && (!current || body.presentationId !== current.id)) {
      throw new UserError("Use --on with the ID from the current presentation.", 409);
    }
    if (current?.demo?.state.caller && !(command === "demo" && body.op === "inspect")) {
      throw new UserError("Caller in control. You may inspect. Wait for handback.", 409);
    }
    const speech = body.say;
    if (speech !== undefined && (typeof speech !== "string" || !speech.trim() || speech.length > 360 || speech.includes("[["))) throw new UserError("Speak one short sentence.");
    const cue = () => { if (typeof speech === "string") this.deps.speak(callId, speech.trim()); };
    if (body.op === "close" || body.op === "stop") {
      if (!current || (command === "demo") !== !!current.demo) throw new UserError("No matching presentation.");
      this.leave(callId, true);
      return { text: "Presentation ended." };
    }
    if (command === "draw") {
      if ((body.new || !current?.board) && body.op !== "add") throw new UserError("Start a drawing with a layer.");
      const updating = !body.new && current?.board;
      const board = updating ? updating.copy() : new Board(body.title);
      const op = board.draw(body);
      const show: Live = updating && current ? current : { ...owner, id: randomUUID(), rev: 0, board, title: board.sheet.title };
      const at = current?.rev;
      const item = typeof speech === "string" ? await this.deps.narrate(callId, speech.trim()) : null;
      if (current !== this.live.get(callId) || current?.rev !== at || this.owner(agentId, threadId)?.floorVersion !== owner.floorVersion ||
          this.deps.active(agentId)?.id !== callId) throw denied();
      show.board = board;
      if ("layer" in op) this.introduced.set(op.layer, show.rev + 1);
      if (show.selected && !board.sheet.layers.includes(show.selected.layer)) show.selected = undefined;
      if (show.marks) for (const [key, picked] of show.marks) {
        if (!board.sheet.layers.includes(picked.layer)) show.marks.delete(key);
      }
      if (current !== show) {
        this.leave(callId);
        this.live.set(callId, show);
        this.publish(show, "start", undefined, item);
      } else this.publish(show, "update", op, item);
      this.touch(show);
      const result = "layer" in op ? `Drawn: ${op.layer.id}` : "Updated.";
      return { text: `${result} · --on ${show.id}`, id: show.id, rev: show.rev };
    }
    if (body.op === "start") {
      const origin = demoTarget(config.demoApps, agentId, body.target, config.port);
      if (current?.demo) throw new UserError("Stop the current demo before starting another.", 409);
      const show: Live = { ...owner, id: randomUUID(), rev: 0, title: String(body.target) };
      const publish = () => this.publish(show, "update");
      const demo = this.deps.localDemo?.(callId)
        ? new LocalDemo(origin, publish, data => this.deps.send(callId, {
            t: "call.demo", callId, agentId, floorVersion: owner.floorVersion, id: show.id, data,
          }), () => this.valid(show) && !this.disconnected.has(callId))
        : new LiveDemo(origin, publish, () => {
            if (this.live.get(callId) === show) this.leave(callId, true);
          });
      show.demo = demo;
      this.leave(callId);
      this.live.set(callId, show);
      this.touch(show);
      this.publish(show, "start");
      try {
        await demo.open();
        if (!this.valid(show)) throw denied();
        cue();
        return { text: `Live demo ready. Use --on ${show.id}`, id: show.id, rev: show.rev };
      } catch (error) {
        if (this.live.get(callId) === show) this.leave(callId, true);
        throw error;
      }
    }
    if (!current?.demo) throw new UserError("Start a live demo first.", 409);
    this.touch(current);
    const show = current;
    if (body.op === "pause" || body.op === "resume") {
      current.demo.pause(body.op === "pause");
      return { text: current.demo.state.action };
    }
    const text = await current.demo.act(body, () => this.valid(show), cue);
    return { text, id: show.id, rev: show.rev };
  }
}
