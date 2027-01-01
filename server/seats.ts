import { AGENT_ID, type Environment } from "./config.ts";
import { lookFromKey } from "../web/src/brand/bird.ts";
import { SUB_ID } from "./directory.ts";
import { flat } from "./fold.ts";
import type { RoomSeat } from "./voice/call.ts";
import { ROOM_MAX } from "./voice/room.ts";

export const SEAT_NAME_MAX = 60;
export const SEAT_TITLE_MAX = 80;
export const SEAT_AHEAD_MS = 60_000;

export type SeatContext = { environments: readonly Environment[]; sender: Environment; now: number };

function seatPlace(raw: unknown, context: SeatContext): { name: string; url: string } | null {
  if (raw === undefined || raw === null) return { name: context.sender.name, url: context.sender.url };
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const { name } = raw as Record<string, unknown>;
  const key = typeof name === "string" ? flat(name, SEAT_NAME_MAX).toLowerCase() : "";
  const known = key ? context.environments.find((env) => env.name.toLowerCase() === key) : undefined;
  return known ? { name: known.name, url: known.url } : null;
}

function seatTask(raw: unknown): { threadId: string; title: string } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { threadId, title } = raw as Record<string, unknown>;
  if (typeof threadId !== "string" || !SUB_ID.test(threadId)) return null;
  return { threadId, title: typeof title === "string" ? flat(title, SEAT_TITLE_MAX) : "" };
}

function seatLeftAt(raw: unknown, now: number): number | null {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 && raw <= now + SEAT_AHEAD_MS ? raw : null;
}

function readSeat(raw: unknown, context: SeatContext): RoomSeat | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const seat = raw as Record<string, unknown>;
  const agentId = seat.agentId;
  if (typeof agentId !== "string" || agentId.length > SEAT_NAME_MAX || !AGENT_ID.test(agentId) || typeof seat.name !== "string") return null;
  const environment = seatPlace(seat.environment, context);
  if (!environment) return null;
  return {
    agentId,
    name: flat(seat.name, SEAT_NAME_MAX) || agentId,
    look: typeof seat.look === "string" && lookFromKey(seat.look) ? seat.look : null,
    environment,
    task: seatTask(seat.task),
    state: seat.state === "here" ? "here" : "left",
    leftAt: seatLeftAt(seat.leftAt, context.now),
  };
}

export function readRoom(raw: unknown, context: SeatContext): RoomSeat[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, ROOM_MAX).flatMap((item) => readSeat(item, context) ?? []);
}
