export const ROOM_MAX = 12;
export const SEAT_NAME_MAX = 60;

export type SeatPlace = { name: string; url: string };
export type SeatTask = { threadId: string; title: string };

export type RoomSeat = {
  agentId: string;
  name: string;
  look: string | null;
  environment: SeatPlace | null;
  taskOnly?: boolean;
  task: SeatTask | null;
  state: "here" | "left";
  leftAt: number | null;
  handRaised?: boolean;
  handOrder?: number;
};

export type MeetingScope = { kind: "server" | "project"; name: string; environment: string | null; agentId: string | null; agentName: string | null; error?: string; local?: boolean };

export type MeetingFloor = { scopes?: MeetingScope[]; roomId: string; pendingVersion?: number; utteranceId?: string; revision: number; floorVersion: number; activeSpeaker: RoomSeat; pendingSpeaker: RoomSeat | null; participants: RoomSeat[] };

export type SeatOwner = { agentId: string; name: string; environment?: SeatPlace | null };

function placeKey(place: SeatPlace | null | undefined): string {
  return place ? place.name.toLowerCase() : "";
}

function samePlace(seat: { agentId: string; environment?: SeatPlace | null }, other: { agentId: string; environment?: SeatPlace | null }): boolean {
  return seat.agentId === other.agentId && placeKey(seat.environment) === placeKey(other.environment);
}

function localPlace(place: SeatPlace | null | undefined, own: SeatPlace | null): SeatPlace | null {
  if (!place) return null;
  return own && placeKey(place) === placeKey(own) ? null : { ...place };
}

export function copySeat(seat: RoomSeat): RoomSeat {
  return { ...seat, environment: seat.environment ? { ...seat.environment } : null, task: seat.task ? { ...seat.task } : null };
}

function left(seat: RoomSeat, at: number): RoomSeat {
  return { ...seat, name: seat.name.slice(0, SEAT_NAME_MAX), state: "left", leftAt: at };
}

export function seatRoom(before: readonly RoomSeat[], here: RoomSeat, from: SeatOwner | null, at: number, own: SeatPlace | null = null): RoomSeat[] {
  const gone = from ? { agentId: from.agentId, name: from.name, environment: localPlace(from.environment, own) } : null;
  let leaving: RoomSeat | null = gone && !samePlace(gone, here) ? left({ ...gone, look: null, task: null, state: "left", leftAt: at }, at) : null;
  let found = false;
  const seats: RoomSeat[] = [];
  for (const raw of before) {
    const seat = { ...copySeat(raw), environment: localPlace(raw.environment, own) };
    if (samePlace(seat, here) || seats.some((other) => samePlace(other, seat))) continue;
    if (leaving && samePlace(seat, leaving)) {
      if (!found) leaving = left(seat, at);
      found = true;
      continue;
    }
    seats.push(left(seat, seat.leftAt ?? at));
  }
  return [{ ...copySeat(here), environment: null, state: "here" as const, leftAt: null }, ...(leaving ? [leaving] : []), ...seats].slice(0, ROOM_MAX);
}

export function leftNow(seats: readonly RoomSeat[], from: SeatOwner, at: number, own: SeatPlace | null = null): RoomSeat[] {
  const gone = { agentId: from.agentId, environment: localPlace(from.environment, own) };
  return seats.map((seat) => (seat.state === "left" && samePlace(seat, gone) ? { ...copySeat(seat), leftAt: at } : copySeat(seat)));
}

export function sentRoom(seats: readonly RoomSeat[], own: SeatPlace | null): RoomSeat[] {
  return seats.slice(0, ROOM_MAX).map((seat) => {
    const copied = copySeat(seat);
    return copied.environment || !own ? copied : { ...copied, environment: { ...own } };
  });
}
