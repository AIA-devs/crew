import { randomUUID } from "node:crypto";
import { AGENT_ID, type Environment } from "../config.ts";
import { parseSwitch } from "../delivery.ts";
import type { Directory, ServerEntry } from "../directory.ts";
import { UserError } from "../errors.ts";
import type { DrawingMark } from "../presentation/selection.ts";
import type { PeerChecker } from "../peerKey.ts";
import type { TransferInput, Transferred } from "../transfers.ts";
import type { CallManager, CallView, SwitchTarget } from "./call.ts";
import { asTarget, explicitlyAddressedQuestion, identity, rosterFor, voiceRoute, type GuestRequest, type HandoffReceipt, type Invitation, type Output, type Speaker } from "./floor.ts";
import { FloorWire, type Port, type Sink } from "./floorWire.ts";
import { peerScopes } from "./scopes.ts";
import { copySeat, ROOM_MAX, type MeetingFloor, type MeetingScope, type RoomSeat } from "./room.ts";

type Options = {
  calls: CallManager;
  simulated: boolean;
  directory: Directory;
  servers: readonly Environment[];
  own: string | null;
  peer: PeerChecker | null;
  seat(id: string): RoomSeat;
  available?(id: string): boolean;
  agents(): Speaker[];
  thread(caller: string, id: string, owner?: boolean): Promise<{ agentId: string; intro?: string[]; done?(): void }>;
  sameProject(a: string, b: string): boolean;
  assign(id: string, taskId: string, text: string): void;
  present(callId: string, frame: object): void;
  log(kind: string, agentId: string, detail: object): void;
};
type Words = Extract<GuestRequest, { type: "words" }>;
type Member = { port: Port; version: number; indices: Map<number, number> };
export type MeetingBird = { agentId: string; environment?: string };
type Room = {
  localDemo?: boolean;
  viewer?: { id: string; token: string };
  pendingViewers?: Set<string>;
  drawingFloor?: number;
  id: string; anchor: string; floor: MeetingFloor; members: Map<string, Member>; active?: Member;
  refreshed: number; spoke: Map<number, RoomSeat>; discovery?: Promise<void>; pending?: Promise<void>; epoch: number; hands: number; roster: Speaker[]; utterances: Set<string>; tasks: Map<string, { bird: string; id: string; text: string }>;
};
type Guest = {
  localDemo?: boolean;
  id: string;
  version: number;
  emit: Sink;
  agentId: string;
  host?: string;
  handoff?: { id: string; finish(result: HandoffReceipt | UserError): void };
  invitations: Map<string, (result: string, error?: boolean) => void>;
};
const gone = () => new UserError("This bird is no longer on the line.", 409);
const moving = () => new UserError("The call is already moving.", 409);
const unavailable = () => new UserError("Please name the bird and its server.", 404);
const notDelivered = "I couldn't connect you. Your question wasn't sent. Please name the bird and repeat your question.";
const handedOff = "The requested bird has the floor. Reply (silent).";
const same = (a: Speaker, b: Speaker) => identity(a) === identity(b);
const quiet = (seat: RoomSeat): RoomSeat => ({ ...copySeat(seat), state: "left", leftAt: null });
const callerAction = (action: unknown) => action === "select" || action === "demo" || action === "pause" || action === "resume" || action === "stop";

export class Meetings {
  readonly wire: FloorWire;
  private readonly options: Options;
  private readonly calls: CallManager;
  private readonly rooms = new Map<string, Room>();
  private readonly ending = new Map<string, Room>();
  private readonly guests = new Map<string, Guest>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly assigned = new Map<string, { who: string; done?: () => void }>();
  private closing = false;
  onPresent?: (callId: string, frame: Record<string, unknown>) => true | void;
  onSuspend?: (callId: string) => void;
  onLeave?: (callId: string) => void;

  constructor(options: Options) {
    this.options = options;
    this.calls = options.calls;
    this.wire = new FloorWire({ ...options, open: (id, emit, from, group) => {
      if (group) this.checkBird(id);
      return this.open(id, emit, from);
    } });
  }

  has(id: string): boolean { return this.rooms.has(id); }
  guest(id: string): boolean { return this.guests.has(id); }

  private checkBird(id: string): void {
    const seat = this.options.seat(id);
    if (seat.task) throw unavailable();
    if (this.options.available?.(id) === false) throw new UserError(seat.name + " is unavailable.", 409);
    this.calls.assertFree(id);
  }

  group(anchor: string, raw: unknown): MeetingBird[] {
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > ROOM_MAX) throw new UserError(`Choose 2 to ${ROOM_MAX} birds.`);
    const peers = this.options.directory.others();
    const seen = new Set<string>();
    const guests: MeetingBird[] = [];
    for (const item of raw) {
      const to = parseSwitch(item);
      if (!to || "threadId" in to || !to.agentId || to.agentId !== item.agentId) throw unavailable();
      if (Object.keys(item).some((k) => k !== "agentId" && k !== "environment")) throw unavailable();
      const server = "environment" in to ? peers.find((s) => s.name.toLowerCase() === to.environment.toLowerCase()) : undefined;
      if (item.environment !== undefined && !server) throw unavailable();
      const key = JSON.stringify([server?.name, to.agentId]);
      if (seen.has(key)) throw new UserError("Choose each bird once.");
      seen.add(key);
      if (!server) this.checkBird(to.agentId);
      if (server) guests.push({ agentId: to.agentId, environment: server.name });
      else if (to.agentId !== anchor) guests.push({ agentId: to.agentId });
    }
    if (guests.length === raw.length) throw new UserError("Choose a host from this server.");
    return guests;
  }

  async gather(id: string, guests: MeetingBird[]): Promise<string[]> {
    const room = this.rooms.get(id);
    if (!room) return [];
    const added = await Promise.allSettled(guests.map(async (to) => {
      const seat = await this.target(room, to);
      const member = await this.member(room, seat, true);
      this.admit(room, member);
    }));
    return added.flatMap((result, index) => {
      const to = guests[index]!;
      return result.status === "rejected" && this.has(id) ? [[to.environment, to.agentId].filter(Boolean).join("/")] : [];
    });
  }

  start(id: string): void {
    if (this.has(id) || this.guest(id)) return;
    const call = this.calls.get(id);
    if (!call || call.status !== "active" || call.from || call.notice) return;
    const seat = this.options.seat(call.agentId);
    const floor: MeetingFloor = { scopes: this.homeScopes(), roomId: id, activeSpeaker: seat, pendingSpeaker: null, participants: [seat], floorVersion: 1, revision: 1 };
    const room: Room = { id, anchor: call.agentId, floor, refreshed: 0, epoch: 1, hands: 0, spoke: new Map([[1, seat]]), members: new Map(), roster: [], utterances: new Set(), tasks: new Map() };
    this.calls.updateFloor(id, floor);
    this.rooms.set(id, room);
    this.discover(room);
  }

  private discover(room: Room): void {
    if (room.discovery) return;
    room.refreshed = Date.now();
    room.discovery = this.options.directory.all().then((rows) => this.listed(room, rows))
      .catch(() => {}).finally(() => { room.discovery = undefined; });
  }

  private listed(room: Room, rows: ServerEntry[]): void {
    if (!this.has(room.id)) return;
    const updated = new Set(rows.map((row) => row.name));
    const others = room.roster.filter((bird) => !updated.has(bird.environment!.name));
    room.roster = [...others, ...rows.flatMap((row) => "agents" in row ? row.agents.map((a) => ({ agentId: a.id, name: a.name, environment: { name: row.name, url: row.url } })) : [])];
    const remote = rows.flatMap((row): MeetingScope[] => "agents" in row ? (row.scopes ?? peerScopes(row.name, row.front, row.agents, [])).map((s) => ({ ...s, local: false })) :
      [{ kind: "server", name: row.name, agentId: null, agentName: null, environment: row.name, error: "Server unavailable", local: false }]);
    const keep = room.floor.scopes?.filter((s) => !s.local && s.environment && !updated.has(s.environment)) ?? [];
    const scopes = [...this.homeScopes(), ...keep, ...remote];
    if (JSON.stringify(scopes) !== JSON.stringify(room.floor.scopes)) this.publish(room, { scopes });
  }

  private homeScopes(): MeetingScope[] {
    return this.options.directory.scopes().map((s) => ({ ...s, local: true }));
  }

  private route(room: Room, text: string) {
    return voiceRoute(text, room.floor.participants, [...this.options.agents(), ...room.roster], [...this.options.servers], this.options.own, room.floor.scopes);
  }

  async addressOf(id: string, text: string, tentative = false): Promise<"switch" | "stay" | null> {
    const room = this.rooms.get(id);
    if (!room) return null;
    if (Date.now() - room.refreshed >= 20_000) this.discover(room);
    let route = this.route(room, text);
    const needed = room.discovery && rosterFor(text, route, this.options.servers);
    if (needed) {
      if (needed === "all") await room.discovery;
      else if (needed.name !== this.options.own) this.listed(room, [await this.options.directory.entry(needed)]);
      route = this.route(room, text);
    }
    if (!route) return !tentative && explicitlyAddressedQuestion(text, this.options.servers) ? "switch" : null;
    if ("error" in route) return route.question ? "switch" : "stay";
    return this.speaks(room, route.to) ? "stay" : "switch";
  }

  questionForOther(id: string, version: number | undefined, text: string): boolean {
    const room = this.roomOf(id);
    const route = room && this.route(room, text);
    if (!room || !route) return explicitlyAddressedQuestion(text, this.options.servers);
    const original = room.spoke.get(version ?? 1);
    return !!route.question && (!original || "error" in route || !this.speaks(room, route.to, original));
  }

  private speaks(room: Room, to: SwitchTarget, now = room.floor.activeSpeaker): boolean {
    if ("threadId" in to || now.handRaised) return false;
    const server = "environment" in to && to.environment !== this.options.own ? to.environment : null;
    const agentId = to.agentId ?? ("environment" in to ? this.options.directory.frontOf(to.environment)?.agentId : undefined);
    return agentId === now.agentId && (server ?? "").toLowerCase() === (now.environment?.name ?? "").toLowerCase();
  }

  leaveWords(id: string, text: string): void {
    const room = this.rooms.get(id);
    if (!room?.active) return;
    void this.dispatch(room, { type: "words", id: randomUUID(), text, first: false, language: this.calls.speechLanguage(id) }).catch(() => {
      this.options.log("floor-words-lost", room.anchor, { callId: id, chars: text.length });
    });
  }

  private publish(room: Room, patch: Partial<MeetingFloor>): void {
    if (!this.has(room.id)) throw gone();
    const next = { ...room.floor, ...patch, revision: room.floor.revision + 1 };
    this.calls.updateFloor(room.id, next);
    room.floor = next;
    room.spoke.set(next.floorVersion, next.activeSpeaker);
  }

  private open(agentId: string, emit: Sink, caller: string): Port {
    const seat = this.options.seat(agentId);
    let guest: Guest | undefined;
    const heard = new Set<string>();
    const jobs = new Set<string>();
    let addressed: string | undefined;
    const raise = () => emit(0, { type: "hand" });
    const interests = this.listeners.get(agentId) ?? new Set();
    interests.add(raise);
    this.listeners.set(agentId, interests);
    const leave = () => {
      if (!guest) return;
      guest.handoff?.finish(gone());
      for (const reply of guest.invitations.values()) reply("The speaker changed before confirmation.", true);
      this.onSuspend?.(guest.id);
      this.guests.delete(guest.id);
      this.calls.dismiss(guest.id);
      this.onLeave?.(guest.id);
      guest = undefined;
    };
    return {
      seat,
      request: async (version, input) => {
        if (input.type === "assign") {
          const key = input.taskId;
          const existing = this.assigned.get(key);
          if (existing) {
            if (existing.who !== agentId) throw new UserError("Task already assigned.", 409);
            return;
          }
          this.options.assign(agentId, key, input.text);
          this.assigned.set(key, { who: agentId, done: raise });
          jobs.add(key);
          return;
        }
        if (input.type === "reserve") {
          if (guest) throw moving();
          const id = this.calls.reserve(agentId, version, (output) => emit(version, output));
          guest = { id, agentId, version, emit, localDemo: input.localDemo === 1, invitations: new Map(), host: input.anchor ? caller + "/" + input.anchor : undefined };
          this.guests.set(id, guest);
          return;
        }
        if (!guest || guest.version !== version) throw gone();
        const id = guest.id;
        switch (input.type) {
          case "leave":
            if (input.receipt && guest.handoff?.id === input.receipt.id) guest.handoff.finish(input.receipt);
            leave();
            break;
          case "handoff-refused":
            if (guest.handoff?.id === input.id) guest.handoff.finish(new UserError(input.error, 409));
            break;
          case "invited": guest.invitations.get(input.id)?.(input.result, input.error); break;
          case "present": {
            if (input.frame.action === "sync" && input.frame.localDemo === 1) guest.localDemo = true;
            if (input.frame.action === "disconnect") guest.localDemo = false;
            const accepted = this.onPresent?.(id, { ...input.frame, callId: id, floorVersion: version });
            if (!accepted && (callerAction(input.frame.action) || input.frame.action === "local")) throw gone();
            break;
          }
          case "cut": this.calls.bargeIn(id); break;
          case "hear": this.calls.hearing(id); break;
          case "quiet": this.calls.quietInput(id); break;
          case "words":
            if (heard.has(input.id)) return;
            heard.add(input.id);
            if (input.text) addressed = id;
            await this.calls.address(id, input, input.first && guest.host ? [this.guestHelp(guest.host)] : undefined);
        }
      },
      close: () => {
        for (const id of jobs) this.assigned.delete(id);
        interests.delete(raise);
        if (!interests.size) this.listeners.delete(agentId);
        leave();
        if (addressed && !this.closing) this.calls.callOver(agentId, addressed);
        addressed = undefined;
      },
    };
  }

  private async target(room: Room, to: SwitchTarget): Promise<RoomSeat> {
    if ("threadId" in to) throw unavailable();
    const server = "environment" in to ? this.options.servers.find((e) => e.name.toLowerCase() === to.environment.toLowerCase()) : null;
    if ("environment" in to && !server) throw unavailable();
    let id = to.agentId;
    if (!id && server) {
      if (server.name === this.options.own) id = this.options.directory.frontOf(server.name)?.agentId;
      else {
        const listing = await this.options.directory.entry(server);
        if ("error" in listing) throw new UserError(server.name + " is unavailable.", 503);
        id = listing.front ?? undefined;
      }
      if (!id) throw new UserError(server.name + " needs one designated orchestrator.", 409);
    }
    if (server && server.name !== this.options.own) {
      const found = [...room.floor.participants, ...room.roster].find((p) => p.environment?.name === server.name && p.agentId === id);
      const agentId = id;
      if (!agentId || !AGENT_ID.test(agentId)) throw unavailable();
      return { agentId, name: found?.name ?? agentId, environment: server, task: null, look: null, state: "left", leftAt: null };
    }
    if (!id) throw unavailable();
    return this.options.seat(id);
  }

  private async member(room: Room, seat: RoomSeat, group = false): Promise<Member> {
    const key = identity(seat);
    const known = room.members.get(key);
    if (known) return known;
    if (room.floor.participants.length >= ROOM_MAX && !room.floor.participants.some((p) => same(p, seat))) throw new UserError("The room is full.", 409);
    const env = seat.environment;
    const emit: Sink = (version, event) => {
      if (room.members.get(key) !== member || !this.has(room.id)) return;
      if (event.type === "hand") return this.raise(room, seat);
      if (room.active !== member || version !== room.floor.floorVersion) return;
      if (event.type === "handoff") {
        void this.passFromGuest(room, member, seat, version, event);
        return;
      }
      if (event.type === "invite") {
        const to = env ? { environment: env.name, agentId: event.input.target } : { agentId: event.input.target };
        const authorized = room.floor.scopes?.some((scope) => scope.agentId === seat.agentId && (env ? scope.environment === env.name : scope.local));
        const answer = (result: string, error = false) => member.port.request(version, { type: "invited", id: event.id, result, error });
        const action = authorized ? this.add(room, event.input, version, to) : Promise.reject(new UserError("Only a designated orchestrator can invite birds.", 403));
        void action.then(({ text }) => answer(text), (err) => answer(err instanceof UserError ? err.message : "Invitation failed.", true)).catch(() => {});
        return;
      }
      if (event.type === "left") { drop(); member.port.close(); return; }
      if (event.type === "hangup") return this.calls.end(room.id);
      if (event.type === "presentation") {
        if (event.frame?.t === "call.demo") {
          const data = event.frame.data as Record<string, unknown>;
          if (!room.localDemo || typeof event.frame.id !== "string" || typeof data?.token !== "string") return;
          if (data.op === "bind") {
            if (!room.pendingViewers?.delete(JSON.stringify([version, event.frame.id, data.viewer, data.epoch]))) return;
            room.viewer = { id: event.frame.id, token: data.token };
          }
          if (room.viewer?.id !== event.frame.id || room.viewer.token !== data.token) return;
        }
        if (event.frame?.t === "call.presentation" && event.frame.event === "end" && event.frame.id === room.viewer?.id) room.viewer = undefined;
        if (event.frame?.t === "call.presentation" || event.frame?.t === "call.demo") this.options.present(room.id, { ...event.frame, callId: room.id, agentId: event.frame.id === "" ? "" : seat.agentId, floorVersion: version });
      } else this.calls.relay(room.id, event, member.indices);
    };
    const drop = () => {
      if (!this.has(room.id) || room.members.get(key) !== member) return;
      room.members.delete(key);
      if (room.active !== member) return;
      room.active = undefined;
      const anchor = this.options.seat(room.anchor);
      this.publish(room, { activeSpeaker: anchor, pendingSpeaker: null, pendingVersion: undefined, floorVersion: ++room.epoch, participants: [anchor, ...room.floor.participants.filter((p) => !same(p, anchor)).map(quiet)] });
      this.calls.floorError(room.id, "The connection dropped. You are back with " + anchor.name + ". Please repeat any unanswered request.");
    };
    const port = env ? await this.wire.connect(env, seat.agentId, emit, drop, group) : this.open(seat.agentId, emit, this.options.own ?? "here");
    const member: Member = { port, indices: new Map(), version: 0 };
    if (!this.has(room.id)) { port.close(); throw gone(); }
    const other = room.members.get(key);
    if (other) { port.close(); return other; }
    room.members.set(key, member);
    return member;
  }

  private raise(room: Room, who: Speaker): void {
    const seats = room.floor.participants;
    const seat = seats.find((p) => same(p, who));
    if (!seat || seat.state === "here" || seat.handRaised) return;
    const raised = { ...seat, handRaised: true, handOrder: ++room.hands };
    this.publish(room, { participants: seats.map((p) => p === seat ? raised : p) });
  }

  ready(agentId: string, taskId?: string): boolean {
    if (taskId) {
      const job = this.assigned.get(taskId);
      if (!job || job.who !== agentId) return false;
      job.done?.();
      job.done = undefined;
      return true;
    }
    let waiting = false;
    for (const room of this.rooms.values()) {
      if (room.anchor !== agentId || !room.active) continue;
      this.raise(room, this.options.seat(agentId));
      waiting = true;
    }
    for (const notify of this.listeners.get(agentId) ?? []) {
      notify();
      waiting = true;
    }
    return waiting;
  }

  private async move(room: Room, to: SwitchTarget, words: Words, owner: boolean, handoffId?: string): Promise<void> {
    const start = performance.now();
    const source = room.active;
    const initialVersion = room.floor.floorVersion;
    const chat = "threadId" in to ? await this.options.thread(room.anchor, to.threadId, owner) : undefined;
    const seat = chat ? this.options.seat(chat.agentId) : await this.target(room, to);
    if (!this.has(room.id) || (handoffId && (source !== room.active || initialVersion !== room.floor.floorVersion))) throw gone();
    const old = room.floor.activeSpeaker;
    if (same(old, seat)) {
      if (room.floor.participants.some((p) => same(p, seat) && p.handRaised)) {
        await this.dispatch(room, { ...words, first: true, report: true });
        this.publish(room, { participants: room.floor.participants.map((p) => same(p, seat) ? { ...p, handRaised: false, handOrder: undefined } : p) });
        return;
      }
      if (words.text) return this.dispatch(room, { ...words, first: false });
      throw new UserError(seat.name + " is already speaking.", 409);
    }
    const version = ++room.epoch;
    this.publish(room, { pendingSpeaker: seat, pendingVersion: version });
    const previous = room.active;
    const raised = room.floor.participants.find((p) => same(p, seat) && p.handRaised);
    let member: Member | undefined;
    let reserved = false;
    const existed = room.members.has(identity(seat));
    try {
      if (seat.environment || seat.agentId !== room.anchor) {
        member = await this.member(room, seat);
        await member.port.request(version, { type: "reserve", anchor: room.anchor, ...(room.localDemo ? { localDemo: 1 } : {}) });
        reserved = true;
        member.version = version;
        member.indices.clear();
      }
      if (!this.has(room.id) || room.floor.pendingVersion !== version || (member && room.members.get(identity(seat)) !== member)) throw gone();
      if (room.floor.participants.length >= ROOM_MAX && !room.floor.participants.some((p) => same(p, seat))) throw new UserError("The room is full.", 409);
      this.calls.passDraft(room.id);
      const report = room.floor.participants.some((p) => same(p, seat) && p.handRaised);
      const next: RoomSeat = { ...copySeat(member?.port.seat ?? seat), state: "here", leftAt: null, handRaised: false, handOrder: undefined };
      const rest = room.floor.participants.filter((p) => !same(p, seat)).map(quiet);
      this.publish(room, { activeSpeaker: next, utteranceId: words.id, participants: [next, ...rest], pendingSpeaker: null, pendingVersion: undefined, floorVersion: version });
      room.active = member;
      words.report = report;
    } catch (error) {
      if (member && !existed) {
        room.members.delete(identity(seat));
        member.port.close();
      } else if (reserved && member) void member.port.request(version, { type: "leave" }).catch(() => {});
      if (this.has(room.id)) this.publish(room, { pendingSpeaker: null, pendingVersion: undefined });
      throw error;
    }
    if (previous) {
      const next = room.floor.activeSpeaker;
      const receipt = handoffId ? { id: handoffId, agentId: next.agentId, name: next.name.slice(0, 100), server: next.environment?.name ?? this.options.own } : undefined;
      void previous.port.request(previous.version, { type: "leave", receipt }).catch(() => previous.port.close());
    } else this.onSuspend?.(room.id);
    this.options.log("floor-switch", room.anchor, { callId: room.id, version, routeMs: Math.round(performance.now() - start), remote: !!seat.environment, utteranceId: words.id });
    if (member && this.calls.hearingNow(room.id)) this.signal(room.id, "hear");
    const delivery = chat && member ? this.calls.address(this.calls.activeCall(seat.agentId)!.id, words, chat.intro).then(() => chat.done?.()) : this.dispatch(room, words);
    void delivery.catch(() => {
      if (!this.has(room.id)) return;
      if (raised && room.members.has(identity(seat))) {
        const seats = room.floor.participants.map((p) => same(p, seat) ? { ...p, handRaised: true, handOrder: raised.handOrder } : p);
        this.publish(room, { participants: seats });
      }
      if (room.floor.floorVersion === version) this.calls.floorError(room.id, "I could not confirm delivery. Please check before repeating the instruction.");
    });
  }

  async switch(id: string, to: SwitchTarget, question = "", utteranceId: string = randomUUID(), owner = true, handoffId?: string): Promise<void> {
    const room = this.rooms.get(id);
    if (!room) throw gone();
    if (room.pending) throw moving();
    const language = this.calls.speechLanguage(id);
    const move = this.move(room, to, { type: "words", id: utteranceId, text: question, first: true, language }, owner, handoffId);
    room.pending = move;
    try { await move; } finally { if (room.pending === move) room.pending = undefined; }
  }

  private dispatch(room: Room, words: Words): Promise<void> {
    if (!this.has(room.id)) throw gone();
    return room.active ? room.active.port.request(room.floor.floorVersion, words) : this.calls.address(room.id, words);
  }

  async words(id: string, piece: { source?: symbol; text: string; utteranceId?: string; version?: number; refused?: string; typed?: string; heardAt: number; heardTextAt: number; drawing?: DrawingMark }, language: string | null): Promise<boolean> {
    const room = this.rooms.get(id);
    if (!room) return false;
    const key = piece.utteranceId ?? randomUUID();
    if (room.utterances.has(key)) return true;
    room.utterances.add(key);
    piece.utteranceId = key;
    const refuseQuestion = (): never => {
      if (!piece.typed) this.calls.withholdContinuation(id, piece.source);
      throw new UserError(notDelivered, 409);
    };
    try {
      const pending = room.pending;
      if (pending) await pending.catch(() => {});
      if (!this.has(id)) return false;
      if (!this.onLine(room, piece)) return true;
      const route = this.route(room, piece.text);
      if (!route && explicitlyAddressedQuestion(piece.text, this.options.servers)) refuseQuestion();
      if (route && "error" in route) {
        if (route.question) refuseQuestion();
        piece.refused = route.error;
      } else if (route && !this.speaks(room, route.to)) {
        this.options.log("floor-command", room.anchor, { callId: id, utteranceId: key, sttMs: piece.heardTextAt - piece.heardAt });
        try {
          const from = room.floor.floorVersion;
          await this.switch(id, route.to, route.question, key);
          if (!piece.typed) this.calls.followSpeech(id, from, piece.source);
          return true;
        } catch (error) {
          if (route.question) refuseQuestion();
          if (!(error instanceof UserError) || !this.has(id) || piece.version !== room.floor.floorVersion) throw error;
          piece.refused = error.message;
        }
      }
      if (!room.active) return false;
      const drawing = piece.drawing?.floorVersion === room.floor.floorVersion ? piece.drawing : undefined;
      await this.dispatch(room, { type: "words", id: key, text: piece.text, first: false, language, drawing, ...(piece.refused ? { refused: piece.refused } : {}) });
    } catch (error) {
      if (!this.has(id)) return false;
      this.calls.quietInput(id, key);
      if (room.floor.floorVersion === piece.version && !this.calls.hearingNow(id)) this.signal(id, "quiet");
      this.calls.floorError(id, error instanceof UserError ? error.message : "I could not confirm delivery. Please check before repeating the instruction.");
    }
    return true;
  }

  pendingInput(id: string, version: unknown): Promise<void> | undefined {
    const room = this.rooms.get(id);
    return room && version !== undefined && version === room.floor.pendingVersion ? room.pending?.catch(() => {}) : undefined;
  }

  private onLine(room: Room, piece: { text: string; version?: number; source?: symbol; typed?: string }): boolean {
    const now = room.floor.floorVersion;
    if (piece.version !== now && !this.sameSpeaker(room.id, piece.version)) {
      if (this.calls.leftBehind(room.id, piece)) return false;
      throw new UserError("The speaker changed. Please address your message again.", 409);
    }
    piece.version = now;
    return true;
  }

  speakerAt(id: string, version = 1): RoomSeat | null {
    return this.roomOf(id)?.spoke.get(version) ?? null;
  }

  private roomOf(id: string): Room | undefined {
    return this.rooms.get(id) ?? this.ending.get(id);
  }

  sameSpeaker(id: string, version = 1): boolean {
    const room = this.roomOf(id);
    const then = room?.spoke.get(version);
    return !!room && !!then && same(then, room.floor.activeSpeaker);
  }

  stale(id: string, version: number | undefined, stream: string): boolean {
    if (!this.has(id) || this.speakerAt(id, version) || this.sameSpeaker(id, version)) return false;
    this.calls.quietInput(id, stream);
    this.calls.floorError(id, "The speaker changed. Please repeat your request.");
    return true;
  }

  signal(id: string, type: "quiet" | "cut" | "hear"): void {
    const room = this.rooms.get(id);
    if (room?.active) void room.active.port.request(room.floor.floorVersion, { type }).catch(() => {});
  }

  async invite(caller: string, input: Invitation): Promise<{ text: string }> {
    if (!input.target?.trim() || input.target.length > 150) throw unavailable();
    if ((input.text || input.taskId) && (!input.text?.trim() || input.text.length > 8000 || !input.taskId || !/^[\w-]{1,100}$/.test(input.taskId))) throw new UserError("Specify a task id and the explicit assignment.");
    const room = [...this.rooms.values()].find((one) => one.anchor === caller);
    const scopes = this.homeScopes().filter((s) => s.agentId === caller);
    if (!scopes.length) throw new UserError("Only a designated orchestrator can invite birds.", 403);
    if (room && scopes.some((s) => s.kind === "server")) return this.add(room, input);
    const guest = [...this.guests.values()].find((g) => g.agentId === caller);
    if (!guest && !room) throw gone();
    const parts = input.target.split("/");
    const target = parts.at(-1)!;
    if (parts.length > 2 || parts.length === 2 && parts[0] !== this.options.own || target === caller) throw unavailable();
    this.options.seat(target);
    if (!scopes.some((s) => s.kind === "server") && !this.options.sameProject(caller, target)) throw unavailable();
    if (room) return this.add(room, input, undefined, { agentId: target });
    if (!guest) throw gone();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish("The invitation could not be confirmed.", true), 10_000);
      const finish = (text: string, failed?: boolean) => {
        guest.invitations.delete(id);
        clearTimeout(timeout);
        if (failed) reject(new UserError(text, 409));
        else resolve({ text });
      };
      guest.invitations.set(id, finish);
      guest.emit(guest.version, { type: "invite", id, input: { target, taskId: input.taskId || undefined, text: input.text || undefined } });
    });
  }

  private admit(room: Room, member: Member): void {
    const seat = member.port.seat;
    if (room.members.get(identity(seat)) !== member) throw gone();
    if (room.floor.participants.some((p) => same(p, seat))) return;
    if (room.floor.participants.length >= ROOM_MAX) {
      room.members.delete(identity(seat));
      member.port.close();
      throw new UserError("The room is full.", 409);
    }
    this.publish(room, { participants: [...room.floor.participants, quiet(seat)] });
  }

  private async add(room: Room, input: Invitation, expected?: number, explicit?: SwitchTarget): Promise<{ text: string }> {
    if (room.pending) throw moving();
    const seat = await this.target(room, explicit ?? this.named(room, input.target));
    if (!seat.environment && seat.agentId === room.anchor) throw unavailable();
    const member = await this.member(room, seat);
    if (expected !== undefined && (expected !== room.floor.floorVersion || room.pending)) throw gone();
    this.admit(room, member);
    if (input.text || input.taskId) {
      if (!input.text?.trim() || input.text.length > 8000 || !input.taskId || !/^[\w-]{1,100}$/.test(input.taskId)) throw new UserError("Specify a task id and the explicit assignment.");
      const prior = room.tasks.get(input.taskId);
      const task = prior ?? { bird: identity(seat), id: randomUUID(), text: input.text };
      if (task.bird !== identity(seat) || task.text !== input.text) throw new UserError("Task already assigned.", 409);
      room.tasks.set(input.taskId, task);
      await member.port.request(0, { type: "assign", taskId: task.id, text: input.text });
    }
    return { text: input.taskId ? "Assigned " + input.taskId + "." : "Invited " + member.port.seat.name + "." };
  }

  private named(room: Room, name: string, local?: string): SwitchTarget {
    if (name === "back" && room.floor.participants[1]) return asTarget(room.floor.participants[1]);
    const [server, agentId, extra] = name.split("/");
    if (!server || (agentId !== undefined && !AGENT_ID.test(agentId)) || extra !== undefined) throw unavailable();
    if (this.options.servers.some((e) => e.name.toLowerCase() === server.toLowerCase())) return { environment: server, agentId };
    if (!AGENT_ID.test(name)) throw unavailable();
    return local ? { environment: local, agentId: name } : { agentId: name };
  }

  private guestHelp(host: string): string {
    return "Meeting hosted by " + host + ". When asked to switch, use crew transfer back, crew transfer <agent> for a local bird, crew transfer <Server> or crew transfer <Server>/<agent>. The host routes these through this call even if your directory is unreachable.";
  }

  guestRoute(agentId: string): string | undefined {
    const call = this.calls.activeCall(agentId);
    const host = call && this.guests.get(call.id)?.host;
    return host ? this.guestHelp(host) : undefined;
  }

  private async passFromGuest(room: Room, member: Member, seat: RoomSeat, version: number, event: Extract<Output, { type: "handoff" }>): Promise<void> {
    try {
      const target = event.target.trim();
      if (!target || target.length > 150 || /[\x00-\x1f]/.test(target)) throw unavailable();
      const to = this.named(room, target, seat.environment?.name);
      await this.switch(room.id, to, "", randomUUID(), false, event.id);
    } catch (error) {
      if (room.active !== member || version !== room.floor.floorVersion) return;
      const why = error instanceof UserError ? error.message.slice(0, 500) : "The speaker could not be changed.";
      await member.port.request(version, { type: "handoff-refused", id: event.id, error: why }).catch(() => {});
    }
  }

  private transferGuest(guest: Guest, input: TransferInput): Promise<Transferred> {
    if (!guest.host) throw new UserError("The host does not support guest transfers. Ask the caller to name the next bird.", 409);
    if (guest.handoff) throw moving();
    if (typeof input.thread === "string") throw new UserError("Guests can switch to a bird or server by name, or go back.", 409);
    const target = typeof input.target === "string" ? input.target.trim() : "";
    if (!target || target.length > 150 || /[\x00-\x1f]/.test(target)) throw unavailable();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = (result: HandoffReceipt | UserError) => {
        if (guest.handoff?.id !== id) return;
        clearTimeout(timer);
        guest.handoff = undefined;
        if (result instanceof UserError) return reject(result);
        const environment = !result.server || result.server === this.options.own ? undefined
          : this.options.servers.find((s) => s.name === result.server) ?? { name: result.server };
        resolve({ text: handedOff, callId: guest.id, to: { agentId: result.agentId, name: result.name, environment } });
      };
      const timer = setTimeout(() => finish(new UserError("The switch was not confirmed. Check who is speaking before retrying.", 504)), 18_000);
      guest.handoff = { id, finish };
      try { guest.emit(guest.version, { type: "handoff", id, target }); }
      catch { finish(gone()); }
    });
  }

  async transfer(call: CallView, input: TransferInput): Promise<Transferred> {
    const guest = this.guests.get(call.id);
    if (guest && guest.agentId === call.agentId) return this.transferGuest(guest, input);
    const room = this.rooms.get(call.id);
    if (!room || room.active || typeof input.target !== "string" && typeof input.thread !== "string") throw gone();
    const target = typeof input.thread === "string" ? { threadId: input.thread } : this.named(room, String(input.target));
    await this.switch(room.id, target, "", randomUUID(), false);
    const next = room.floor.activeSpeaker;
    return { callId: room.id, to: { agentId: next.agentId, name: next.name, environment: next.environment ?? undefined }, text: handedOff };
  }

  localDemo(id: string): boolean {
    return this.rooms.get(id)?.localDemo === true || this.guests.get(id)?.localDemo === true;
  }

  canPresent(id: string): boolean {
    return this.guest(id) || (!this.rooms.get(id)?.active && this.calls.get(id)?.status === "active");
  }

  sendPresentation(id: string, frame: object): boolean {
    const guest = this.guests.get(id);
    if (!guest) return false;
    guest.emit(guest.version, { type: "presentation", frame: { ...frame } });
    return true;
  }

  markDrawing(id: string, version?: number): DrawingMark | undefined {
    const room = this.rooms.get(id);
    if (!room || version !== room.floor.floorVersion || room.drawingFloor !== version) return;
    const mark = { floorVersion: version, key: randomUUID() };
    const frame = { action: "markDrawing", ...mark };
    this.controlPresentation(id, frame);
    return mark;
  }

  controlPresentation(id: string, frame: Record<string, unknown>): void {
    const room = this.rooms.get(id);
    if (!room) return;
    const version = room.floor.floorVersion;
    const automatic = frame.action === "sync" || frame.action === "disconnect";
    if (version !== frame.floorVersion && !(automatic && frame.floorVersion === undefined)) return;
    if (frame.action === "sync" && frame.localDemo === 1) room.localDemo = true;
    if (frame.action === "disconnect") {
      room.localDemo = false;
      room.viewer = undefined;
      room.pendingViewers?.clear();
    }
    if ((callerAction(frame.action) || frame.action === "local") && (room.floor.pendingSpeaker || room.floor.pendingVersion !== undefined)) return;
    if (frame.action === "select") room.drawingFloor = version;
    if (frame.action === "disconnect") room.drawingFloor = undefined;
    const activity = frame.action !== "local" || ["take", "release", "back", "forward", "active"].includes(String((frame.data as Record<string, unknown>)?.op));
    if (!room.active) {
      if (this.onPresent?.(id, frame) && activity) this.calls.presentationActivity(id, version);
      return;
    }
    let binding: string | undefined;
    if (frame.action === "local") {
      const data = frame.data as Record<string, unknown>;
      if (data.op === "ready" && typeof frame.id === "string" && typeof data.viewer === "string" && typeof data.epoch === "number") {
        const pending = room.pendingViewers ??= new Set();
        binding = JSON.stringify([version, frame.id, data.viewer, data.epoch + 1]);
        if (pending.size >= 8 || pending.has(binding)) return;
        pending.add(binding);
      }
    }
    void room.active.port.request(version, { type: "present", frame: { ...frame, t: "call.present" } }).then(() => {
      if (callerAction(frame.action) || (frame.action === "local" && activity)) this.calls.presentationActivity(id, version);
    }).catch(() => {}).finally(() => { if (binding) room.pendingViewers?.delete(binding); });
  }

  end(id: string, inbound?: Promise<void>): void {
    const room = this.rooms.get(id);
    if (!room) return;
    this.rooms.delete(id);
    if (inbound) {
      this.ending.set(id, room);
      const forget = () => this.ending.delete(id);
      void inbound.then(forget, forget);
    }
    this.onLeave?.(id);
    for (const member of room.members.values()) member.port.close();
  }

  close(): void {
    this.closing = true;
    for (const id of this.rooms.keys()) this.end(id);
    this.wire.close();
  }
}
