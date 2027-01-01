import { randomUUID } from "node:crypto";
import type { Environment } from "../config.ts";
import type { Directory } from "../directory.ts";
import { UserError } from "../errors.ts";
import type { PeerChecker } from "../peerKey.ts";
import type { TransferInput, Transferred } from "../transfers.ts";
import type { CallManager, CallView, SwitchTarget } from "./call.ts";
import { asTarget, identity, voiceRoute, type GuestRequest, type Invitation, type Output, type Speaker } from "./floor.ts";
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
  agents(): Speaker[];
  thread(caller: string, id: string, owner?: boolean): Promise<{ agentId: string; intro?: string[]; done?(): void }>;
  sameProject(a: string, b: string): boolean;
  assign(id: string, taskId: string, text: string): void;
  present(callId: string, frame: object): void;
  log(kind: string, agentId: string, detail: object): void;
};
type Words = Extract<GuestRequest, { type: "words" }>;
type Member = { port: Port; version: number; indices: Map<number, number> };
type Room = {
  id: string; anchor: string; floor: MeetingFloor; members: Map<string, Member>; active?: Member;
  refreshed: number; spoke: Map<number, RoomSeat>; same: Set<number>; discovery?: Promise<void>; pending?: Promise<void>; epoch: number; hands: number; roster: Speaker[]; utterances: Set<string>; tasks: Map<string, { bird: string; id: string; text: string }>;
};
type Guest = {
  id: string;
  version: number;
  emit: Sink;
  agentId: string;
  invitations: Map<string, (result: string, error?: boolean) => void>;
};
const gone = () => new UserError("This bird is no longer on the line.", 409);
const moving = () => new UserError("The call is already moving.", 409);
const unavailable = () => new UserError("Please name the bird and its server.", 404);
const same = (a: Speaker, b: Speaker) => identity(a) === identity(b);
const quiet = (seat: RoomSeat): RoomSeat => ({ ...copySeat(seat), state: "left", leftAt: null });

export class Meetings {
  readonly wire: FloorWire;
  private readonly options: Options;
  private readonly calls: CallManager;
  private readonly rooms = new Map<string, Room>();
  private ended?: Room;
  private readonly guests = new Map<string, Guest>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly assigned = new Map<string, { who: string; done?: () => void }>();
  private closing = false;
  onPresent?: (callId: string, frame: Record<string, unknown>) => void;
  onSuspend?: (callId: string) => void;
  onLeave?: (callId: string) => void;

  constructor(options: Options) {
    this.options = options;
    this.calls = options.calls;
    this.wire = new FloorWire({ ...options, open: (id, emit, from) => this.open(id, emit, from) });
  }

  has(id: string): boolean { return this.rooms.has(id); }
  guest(id: string): boolean { return this.guests.has(id); }

  start(id: string): void {
    if (this.has(id) || this.guest(id)) return;
    const call = this.calls.get(id);
    if (!call || call.status !== "active" || call.from || call.notice) return;
    const seat = this.options.seat(call.agentId);
    const floor: MeetingFloor = { scopes: this.homeScopes(), roomId: id, activeSpeaker: seat, pendingSpeaker: null, participants: [seat], floorVersion: 1, revision: 1 };
    const room: Room = { id, anchor: call.agentId, floor, refreshed: 0, epoch: 1, hands: 0, spoke: new Map([[1, seat]]), same: new Set(), members: new Map(), roster: [], utterances: new Set(), tasks: new Map() };
    this.calls.updateFloor(id, floor);
    this.rooms.set(id, room);
    this.discover(room);
  }

  private discover(room: Room): void {
    if (room.discovery) return;
    room.refreshed = Date.now();
    const id = room.id;
    room.discovery = this.options.directory.all().then((rows) => {
      if (!this.has(id)) return;
      room.roster = rows.flatMap((row) => "agents" in row ? row.agents.map((a) => ({ agentId: a.id, name: a.name, environment: { name: row.name, url: row.url } })) : []);
      const remote = rows.flatMap((row): MeetingScope[] => "agents" in row ? (row.scopes ?? peerScopes(row.name, row.front, row.agents, [])).map((s) => ({ ...s, local: false })) :
        [{ kind: "server", name: row.name, agentId: null, agentName: null, environment: row.name, error: "Server unavailable", local: false }]);
      const scopes = [...this.homeScopes(), ...remote];
      if (JSON.stringify(scopes) !== JSON.stringify(room.floor.scopes)) this.publish(room, { scopes });
    }).catch(() => {}).finally(() => { room.discovery = undefined; });
  }

  private homeScopes(): MeetingScope[] {
    return this.options.directory.scopes().map((s) => ({ ...s, local: true }));
  }

  private route(room: Room, text: string) {
    return voiceRoute(text, room.floor.participants, [...this.options.agents(), ...room.roster], [...this.options.servers], this.options.own, room.floor.scopes);
  }

  addressed(id: string, text: string): boolean {
    const room = this.rooms.get(id);
    const route = room ? this.route(room, text) : null;
    return !!room && !!route && "to" in route && !this.speaks(room, route.to);
  }

  private speaks(room: Room, to: SwitchTarget): boolean {
    const now = room.floor.activeSpeaker;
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
          guest = { id, agentId, version, emit, invitations: new Map() };
          this.guests.set(id, guest);
          return;
        }
        if (!guest || guest.version !== version) throw gone();
        const id = guest.id;
        switch (input.type) {
          case "leave": leave(); break;
          case "invited": guest.invitations.get(input.id)?.(input.result, input.error); break;
          case "present": this.onPresent?.(id, { ...input.frame, callId: id, floorVersion: version }); break;
          case "cut": this.calls.bargeIn(id); break;
          case "hear": this.calls.hearing(id); break;
          case "quiet": this.calls.quietInput(id); break;
          case "words":
            if (heard.has(input.id)) return;
            heard.add(input.id);
            if (input.text) addressed = id;
            await this.calls.address(id, input);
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
      if (!agentId || !/^[a-z0-9][a-z0-9-]*$/.test(agentId)) throw unavailable();
      return { agentId, name: found?.name ?? agentId, environment: server, task: null, look: null, state: "left", leftAt: null };
    }
    if (!id) throw unavailable();
    return this.options.seat(id);
  }

  private async member(room: Room, seat: RoomSeat): Promise<Member> {
    const key = identity(seat);
    const known = room.members.get(key);
    if (known) return known;
    if (room.floor.participants.length >= ROOM_MAX && !room.floor.participants.some((p) => same(p, seat))) throw new UserError("The room is full.", 409);
    const env = seat.environment;
    const emit: Sink = (version, event) => {
      if (room.members.get(key) !== member || !this.has(room.id)) return;
      if (event.type === "hand") return this.raise(room, seat);
      if (room.active !== member || version !== room.floor.floorVersion) return;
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
        if (event.frame?.t === "call.presentation") this.options.present(room.id, { ...event.frame, callId: room.id, agentId: event.frame.id === "" ? "" : seat.agentId, floorVersion: version });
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
    const port = env ? await this.wire.connect(env, seat.agentId, emit, drop) : this.open(seat.agentId, emit, this.options.own ?? "here");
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

  private async move(room: Room, to: SwitchTarget, words: Words, owner: boolean): Promise<void> {
    const start = performance.now();
    const chat = "threadId" in to ? await this.options.thread(room.anchor, to.threadId, owner) : undefined;
    const seat = chat ? this.options.seat(chat.agentId) : await this.target(room, to);
    if (!this.has(room.id)) throw gone();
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
        await member.port.request(version, { type: "reserve" });
        reserved = true;
        member.version = version;
        member.indices.clear();
      }
      if (!this.has(room.id) || room.floor.pendingVersion !== version || (member && room.members.get(identity(seat)) !== member)) throw gone();
      this.calls.passDraft(room.id);
      const report = room.floor.participants.some((p) => same(p, seat) && p.handRaised);
      const next: RoomSeat = { ...copySeat(member?.port.seat ?? seat), state: "here", leftAt: null, handRaised: false, handOrder: undefined };
      const rest = room.floor.participants.filter((p) => !same(p, seat)).map(quiet);
      this.publish(room, { activeSpeaker: next, utteranceId: words.id, participants: [next, ...rest], pendingSpeaker: null, pendingVersion: undefined, floorVersion: version });
      room.active = member;
      room.same.clear();
      words.report = report;
    } catch (error) {
      if (member && !existed) {
        room.members.delete(identity(seat));
        member.port.close();
      } else if (reserved && member) void member.port.request(version, { type: "leave" }).catch(() => {});
      if (this.has(room.id)) this.publish(room, { pendingSpeaker: null, pendingVersion: undefined });
      throw error;
    }
    if (previous) void previous.port.request(previous.version, { type: "leave" }).catch(() => previous.port.close());
    else this.onSuspend?.(room.id);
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

  async switch(id: string, to: SwitchTarget, question = "", utteranceId: string = randomUUID(), owner = true): Promise<void> {
    const room = this.rooms.get(id);
    if (!room) throw gone();
    if (room.pending) throw moving();
    const language = this.calls.speechLanguage(id);
    const move = this.move(room, to, { type: "words", id: utteranceId, text: question, first: true, language }, owner);
    room.pending = move;
    try { await move; } finally { if (room.pending === move) room.pending = undefined; }
  }

  private dispatch(room: Room, words: Words): Promise<void> {
    if (!this.has(room.id)) throw gone();
    return room.active ? room.active.port.request(room.floor.floorVersion, words) : this.calls.address(room.id, words);
  }

  async words(id: string, piece: { text: string; utteranceId?: string; version?: number; refused?: string; typed?: string; heardAt: number; heardTextAt: number }, language: string | null): Promise<boolean> {
    const room = this.rooms.get(id);
    if (!room) return false;
    const key = piece.utteranceId ?? randomUUID();
    if (room.utterances.has(key)) return true;
    room.utterances.add(key);
    piece.utteranceId = key;
    try {
      const pending = room.pending;
      if (pending) await pending;
      if (!this.has(id)) return false;
      if (!this.onLine(room, piece)) return true;
      if (Date.now() - room.refreshed >= 20_000) this.discover(room);
      let route = this.route(room, piece.text);
      if (room.discovery && ((route && "error" in route) || /^[^,;:!?]{1,90}[,;:]/u.test(piece.text) || /\bproject\b|проект/iu.test(piece.text))) {
        await room.discovery;
        if (!this.has(id)) return false;
        if (!this.onLine(room, piece)) return true;
        route = this.route(room, piece.text);
      }
      if (route && "error" in route) piece.refused = route.error;
      else if (route && !this.speaks(room, route.to)) {
        this.options.log("floor-command", room.anchor, { callId: id, utteranceId: key, sttMs: piece.heardTextAt - piece.heardAt });
        try {
          const from = room.floor.floorVersion;
          await this.switch(id, route.to, route.question, key);
          room.same.add(from);
          return true;
        } catch (error) {
          if (!(error instanceof UserError) || !this.has(id) || piece.version !== room.floor.floorVersion) throw error;
          piece.refused = error.message;
        }
      }
      if (!room.active) return false;
      await this.dispatch(room, { type: "words", id: key, text: piece.text, first: false, language, ...(piece.refused ? { refused: piece.refused } : {}) });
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

  private onLine(room: Room, piece: { text: string; version?: number }): boolean {
    const now = room.floor.floorVersion;
    if (piece.version !== now && !this.sameSpeaker(room.id, piece.version)) {
      if (this.calls.leftBehind(room.id, piece.version, piece.text)) return false;
      throw new UserError("The speaker changed. Please address your message again.", 409);
    }
    piece.version = now;
    return true;
  }

  speakerAt(id: string, version = 1): RoomSeat | null {
    return this.roomOf(id)?.spoke.get(version) ?? null;
  }

  private roomOf(id: string): Room | undefined {
    return this.rooms.get(id) ?? (this.ended?.id === id ? this.ended : undefined);
  }

  sameSpeaker(id: string, version = 1): boolean {
    const room = this.roomOf(id);
    const then = room?.spoke.get(version);
    return !!room && (room.same.has(version) || (!!then && same(then, room.floor.activeSpeaker)));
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

  private async add(room: Room, input: Invitation, expected?: number, explicit?: SwitchTarget): Promise<{ text: string }> {
    if (room.pending) throw moving();
    const seat = await this.target(room, explicit ?? this.named(room, input.target));
    if (!seat.environment && seat.agentId === room.anchor) throw unavailable();
    const member = await this.member(room, seat);
    if (expected !== undefined && (expected !== room.floor.floorVersion || room.pending)) throw gone();
    if (!room.floor.participants.some((p) => same(p, seat))) this.publish(room, { participants: [...room.floor.participants, quiet(member.port.seat)] });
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

  private named(room: Room, name: string): SwitchTarget {
    if (name === "back" && room.floor.participants[1]) return asTarget(room.floor.participants[1]);
    const [server, agentId, extra] = name.split("/");
    if (!server || agentId === "" || extra !== undefined) throw unavailable();
    if (this.options.servers.some((e) => e.name.toLowerCase() === server?.toLowerCase())) return { environment: server!, agentId };
    return { agentId: name };
  }

  async transfer(call: CallView, input: TransferInput): Promise<Transferred> {
    const room = this.rooms.get(call.id);
    if (!room || room.active || typeof input.target !== "string" && typeof input.thread !== "string") throw gone();
    const target = typeof input.thread === "string" ? { threadId: input.thread } : this.named(room, String(input.target));
    await this.switch(room.id, target, "", randomUUID(), false);
    const next = room.floor.activeSpeaker;
    return { callId: room.id, to: { agentId: next.agentId, name: next.name, environment: next.environment ?? undefined }, text: "The requested bird has the floor. Reply (silent)." };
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

  controlPresentation(id: string, frame: Record<string, unknown>): boolean {
    const room = this.rooms.get(id);
    if (!room) return this.guest(id);
    if (room.floor.floorVersion !== frame.floorVersion && !(frame.floorVersion === undefined && (frame.action === "sync" || frame.action === "disconnect"))) return true;
    if (!room.active) return false;
    void room.active.port.request(room.floor.floorVersion, { type: "present", frame: { ...frame, t: "call.present" } }).catch(() => {});
    return true;
  }

  end(id: string): void {
    const room = this.rooms.get(id);
    if (!room) return;
    this.rooms.delete(id);
    this.ended = room;
    this.onLeave?.(id);
    for (const member of room.members.values()) member.port.close();
  }

  close(): void {
    this.closing = true;
    for (const id of this.rooms.keys()) this.end(id);
    this.wire.close();
  }
}
