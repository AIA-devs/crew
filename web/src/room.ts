import { lookFromKey } from "./brand/bird.ts";
import type { AgentView, CallEnvironment, Look, RoomSeat, SubView, SwitchTo } from "./types.ts";
import { agentDot, DOT_LABEL, modelLabel, SUB_LABEL, subTone } from "./util.ts";

export const ROOM_MAX = 12;
export const ROOM_TASKS_MAX = 6;
export const MINUTES_FROM_S = 600;

export type RoomServer = { name: string; url: string; current: boolean; front?: string | null };

export type RoomTask = { threadId: string; title: string; state: string; tone: string; agentId: string; owner: string; at: number | null };

export type OnLine = { agentId: string; name: string; environment: CallEnvironment | null; look?: string | null };

export type RoomInput = {
  room: RoomSeat[] | undefined;
  onLine: OnLine;
  agents: AgentView[];
  tasks: RoomTask[];
  servers: RoomServer[];
  inCall: ReadonlySet<string>;
  movedAt: number | null;
  joining: boolean;
  pending: string | null;
  locked: boolean;
  presenting: string | null;
  reports: string[];
  now: number;
};

export type TileKind = "seat" | "agent" | "task" | "server";

export type RoomTile = {
  key: string;
  kind: TileKind;
  who: string | null;
  agentId: string | null;
  name: string;
  look: Look | null;
  caption: string;
  brief: string;
  place: string | null;
  owner: string | null;
  tone: string | null;
  label: string;
  to: SwitchTo;
  press: boolean;
  pending: boolean;
  dim: boolean;
  hand: boolean;
  busy: boolean;
};

export type LargeTile = {
  key: string;
  who: string;
  agentId: string;
  remote: boolean;
  name: string;
  look: Look | null;
  task: string | null;
  server: string | null;
  model: string | null;
  joining: boolean;
};

export type GroupId = "left" | "here" | "servers";

export type RoomGroup = { id: GroupId; heading: string; tiles: RoomTile[] };

export type RoomLayout = { top: { label: string | null; count: number }; large: LargeTile; groups: RoomGroup[] };

export type Joined = { from: string; fromServer: string | null; to: string; server: string | null };

type Draft = Omit<RoomTile, "press" | "pending">;

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function placeOf(raw: unknown): CallEnvironment | null {
  if (!raw || typeof raw !== "object") return null;
  const place = raw as Record<string, unknown>;
  const name = text(place.name);
  return name && typeof place.url === "string" ? { name, url: place.url } : null;
}

function taskOf(raw: unknown): RoomSeat["task"] {
  if (!raw || typeof raw !== "object") return null;
  const task = raw as Record<string, unknown>;
  const threadId = text(task.threadId);
  return threadId && typeof task.title === "string" ? { threadId, title: task.title } : null;
}

function seatOf(raw: unknown, here: boolean): RoomSeat | null {
  if (!raw || typeof raw !== "object") return null;
  const seat = raw as Record<string, unknown>;
  const agentId = text(seat.agentId);
  if (!agentId) return null;
  const leftAt = typeof seat.leftAt === "number" && Number.isFinite(seat.leftAt) ? seat.leftAt : null;
  return {
    agentId,
    name: text(seat.name) ?? agentId,
    look: text(seat.look),
    environment: placeOf(seat.environment),
    task: taskOf(seat.task),
    state: here ? "here" : "left",
    leftAt: here ? null : leftAt
  };
}

export function seatsOf(raw: unknown): RoomSeat[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seats: RoomSeat[] = [];
  for (const one of raw) {
    if (seats.length >= ROOM_MAX) break;
    const wantsHere = !!one && typeof one === "object" && (one as Record<string, unknown>).state === "here";
    const seat = seatOf(one, wantsHere && !seats.some((other) => other.state === "here"));
    if (seat) seats.push(seat);
  }
  return seats;
}

function agoOf(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds >= MINUTES_FROM_S) return `${Math.floor(seconds / 60)} min`;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function leftAgo(at: number, now: number): string {
  return `left ${agoOf(at, now)} ago`;
}

export function inRoom(count: number): string {
  return `${count} in the room`;
}

export function acrossServers(move: Joined): boolean {
  return !!move.fromServer && !!move.server && move.fromServer.toLowerCase() !== move.server.toLowerCase();
}

export function joinedLine(move: Joined): string {
  if (!acrossServers(move)) return `${move.from} left · ${move.to} joined`;
  return `${move.from} · ${move.fromServer} left · ${move.to} · ${move.server} joined`;
}

export function joinedSpeech(move: Joined): string {
  if (!acrossServers(move)) return `${move.to} joined, ${move.from} left`;
  return `${move.to} on ${move.server} joined, ${move.from} on ${move.fromServer} left`;
}

export function underLine(large: LargeTile): string {
  return [large.task ? "task" : null, large.server, large.model].filter(Boolean).join(" · ");
}

function stamp(at: string | null): number | null {
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

function switchable(sub: SubView): boolean {
  if (sub.callable !== undefined) return sub.callable === true;
  if (sub.id.startsWith("pending-")) return false;
  if (sub.state === "done") return sub.runStatus === null || sub.runStatus === "completed";
  return sub.state === "active" && sub.runStatus === "completed";
}

export function roomTasks(agents: AgentView[]): RoomTask[] {
  const tasks = agents.flatMap((agent) =>
    agent.subagents.filter(switchable).map((sub): RoomTask => {
      const tone = subTone(sub, !!sub.waiting);
      return { threadId: sub.id, title: sub.title, state: SUB_LABEL[tone], tone, agentId: agent.id, owner: agent.name, at: stamp(sub.activityAt) };
    })
  );
  return [...tasks].sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity));
}

function placeName(place: CallEnvironment | null, current: string | null): string | null {
  if (!place) return null;
  return current && place.name.toLowerCase() === current.toLowerCase() ? null : place.name;
}

function whoOf(agentId: string, place: string | null): string {
  return `${place ?? ""}/${agentId}`;
}

function sameWho(seat: RoomSeat, onLine: OnLine, current: string | null): boolean {
  return seat.agentId === onLine.agentId && placeName(seat.environment, current) === placeName(onLine.environment, current);
}

function seated(input: RoomInput, current: string | null): RoomSeat[] {
  const room = input.room ?? [];
  const here = room.find((seat) => seat.state === "here");
  if (here && sameWho(here, input.onLine, current)) return [here, ...room.filter((seat) => seat !== here)];
  const at = input.movedAt ?? input.now;
  const back = room.find((seat) => sameWho(seat, input.onLine, current));
  const arriving: RoomSeat = { agentId: input.onLine.agentId, name: input.onLine.name, look: input.onLine.look ?? back?.look ?? null, environment: input.onLine.environment, task: back?.task ?? null, state: "here", leftAt: null };
  const rest = room
    .filter((seat) => !sameWho(seat, input.onLine, current))
    .map((seat): RoomSeat => (seat.state === "here" ? { ...seat, state: "left", leftAt: at } : seat));
  return [arriving, ...rest].slice(0, ROOM_MAX);
}

export const IN_ANOTHER_CALL = "in another call";

function lookFor(seat: RoomSeat, place: string | null, agents: AgentView[]): Look | null {
  const agent = place ? undefined : agents.find((one) => one.id === seat.agentId);
  return agent ? (agent.look ?? null) : lookFromKey(seat.look);
}

function largeTile(seat: RoomSeat, input: RoomInput, current: string | null): LargeTile {
  const place = placeName(seat.environment, current);
  const agent = place ? undefined : input.agents.find((one) => one.id === seat.agentId);
  return {
    key: `large:${whoOf(seat.agentId, place)}`,
    who: whoOf(seat.agentId, place),
    agentId: seat.agentId,
    remote: place !== null,
    name: agent?.name ?? seat.name,
    look: lookFor(seat, place, input.agents),
    task: seat.task?.title ?? null,
    server: place ?? (input.servers.length > 0 ? current : null),
    model: agent ? modelLabel(agent.model) : null,
    joining: input.joining
  };
}

function seatTile(seat: RoomSeat, input: RoomInput, current: string | null): Draft {
  const place = placeName(seat.environment, current);
  const busy = place === null && input.inCall.has(seat.agentId);
  const ago = busy ? IN_ANOTHER_CALL : seat.leftAt === null ? "left" : leftAgo(seat.leftAt, input.now);
  const short = busy ? IN_ANOTHER_CALL : seat.leftAt === null ? "left" : agoOf(seat.leftAt, input.now);
  const name = (place ? undefined : input.agents.find((agent) => agent.id === seat.agentId)?.name) ?? seat.name;
  return {
    key: `seat:${whoOf(seat.agentId, place)}`,
    kind: "seat",
    who: whoOf(seat.agentId, place),
    agentId: seat.agentId,
    name,
    look: lookFor(seat, place, input.agents),
    caption: place ? `${place} · ${ago}` : ago,
    brief: place ? `${place} · ${short}` : ago,
    place,
    owner: null,
    tone: null,
    label: `Bring ${name} in`,
    to: place ? { environment: place, agentId: seat.agentId } : { agentId: seat.agentId },
    dim: true,
    hand: false,
    busy
  };
}

function agentTile(agent: AgentView, input: RoomInput): Draft {
  const dot = agentDot(agent, input.inCall.has(agent.id));
  return {
    key: `agent:${agent.id}`,
    kind: "agent",
    who: whoOf(agent.id, null),
    agentId: agent.id,
    name: agent.name,
    look: agent.look ?? null,
    caption: DOT_LABEL[dot],
    brief: DOT_LABEL[dot],
    place: null,
    owner: null,
    tone: dot,
    label: `Bring ${agent.name} in`,
    to: { agentId: agent.id },
    dim: false,
    hand: false,
    busy: false
  };
}

function taskTile(task: RoomTask, hand: boolean): Draft {
  return {
    key: `task:${task.threadId}`,
    kind: "task",
    who: null,
    agentId: null,
    name: task.title,
    look: null,
    caption: hand ? "report ready" : task.state,
    brief: hand ? "report ready" : task.state,
    place: null,
    owner: task.owner,
    tone: hand ? "hand" : task.tone,
    label: `Bring ${task.title} in`,
    to: { threadId: task.threadId },
    dim: false,
    hand,
    busy: false
  };
}

function serverTile(server: RoomServer): Draft {
  return {
    key: `server:${server.name}`,
    kind: "server",
    who: null,
    agentId: null,
    name: server.name,
    look: null,
    caption: server.front ?? "",
    brief: server.front ?? "",
    place: null,
    owner: null,
    tone: null,
    label: `Go to ${server.name}`,
    to: { environment: server.name },
    dim: false,
    hand: false,
    busy: false
  };
}

function leftTiles(seats: RoomSeat[], input: RoomInput, current: string | null): Draft[] {
  return seats
    .filter((seat) => seat.state === "left")
    .sort((a, b) => (b.leftAt ?? -Infinity) - (a.leftAt ?? -Infinity))
    .map((seat) => seatTile(seat, input, current));
}

function hereTiles(seats: RoomSeat[], input: RoomInput, current: string | null): Draft[] {
  const local = new Set(seats.filter((seat) => placeName(seat.environment, current) === null).map((seat) => seat.agentId));
  const inRoomTasks = new Set(seats.flatMap((seat) => (seat.task ? [seat.task.threadId] : [])));
  const reports = new Set(input.reports);
  const open = input.tasks.filter((task) => !inRoomTasks.has(task.threadId));
  const raised = open.filter((task) => reports.has(task.threadId)).map((task) => taskTile(task, true));
  const bench = input.agents.filter((agent) => !local.has(agent.id) && agent.id !== input.onLine.agentId).map((agent) => agentTile(agent, input));
  const rest = open
    .filter((task) => !reports.has(task.threadId))
    .slice(0, ROOM_TASKS_MAX)
    .map((task) => taskTile(task, false));
  return [...raised, ...bench, ...rest];
}

function pressable(tiles: Draft[], input: RoomInput): RoomTile[] {
  return tiles.map((tile) => ({ ...tile, press: !input.locked && input.pending === null && !tile.busy, pending: tile.key === input.pending }));
}

function presenter(input: RoomInput, seats: RoomSeat[]): string | null {
  if (!input.presenting) return null;
  const name = seats.find((seat) => seat.agentId === input.presenting)?.name ?? input.agents.find((agent) => agent.id === input.presenting)?.name ?? null;
  return name ? `${name} is presenting` : null;
}

export function roomLayout(input: RoomInput): RoomLayout {
  const current = input.servers.find((server) => server.current)?.name ?? null;
  const seats = seated(input, current);
  const groups: RoomGroup[] = [
    { id: "left" as const, heading: "Were here", tiles: pressable(leftTiles(seats, input, current), input) },
    { id: "here" as const, heading: current ? `On ${current}` : "On this server", tiles: pressable(hereTiles(seats, input, current), input) },
    { id: "servers" as const, heading: "Other servers", tiles: pressable(input.servers.filter((server) => !server.current).map(serverTile), input) }
  ].filter((group) => group.tiles.length > 0);
  return {
    top: { label: presenter(input, seats) ?? current, count: seats.length },
    large: largeTile(seats[0]!, input, current),
    groups
  };
}
