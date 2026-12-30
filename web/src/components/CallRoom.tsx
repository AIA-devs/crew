import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Session } from "../callSession.ts";
import type { EnvironmentLink } from "../environments.ts";
import { acrossServers, joinedSpeech, roomLayout, roomTasks, underLine, type Joined, type LargeTile, type OnLine, type RoomGroup, type RoomLayout, type RoomTile } from "../room.ts";
import { pressTile, usePress } from "../roomSwitch.ts";
import { transferLeft, type TransferNote } from "../transfer.ts";
import type { AgentView, CallView, RoomSeat } from "../types.ts";
import { useNow } from "../useNow.ts";
import { cls } from "../util.ts";
import { Avatar } from "./Avatar.tsx";
import { ChevronRightIcon, ReturnIcon, ServerIcon, TaskIcon } from "./icons.tsx";

export type RoomSource = {
  session: Session;
  agentName: string;
  calls: Record<string, CallView>;
  agents: AgentView[];
  servers: EnvironmentLink[];
  offline: boolean;
};

const NO_REPORTS: string[] = [];
const LEAD_SHORT = 4;
const SEAT_FOCUS_MS = 2_000;

function lastRoom(session: Session, calls: Record<string, CallView>): RoomSeat[] | undefined {
  const legs = [session.callId, ...[...session.legs].reverse()];
  for (const id of legs) {
    const room = id ? calls[id]?.room : undefined;
    if (room) return room;
  }
  return undefined;
}

function onLineOf(session: Session, agentName: string): OnLine {
  if (session.leaving && session.next) return { agentId: session.next.agentId, name: session.next.name, environment: { name: session.next.server, url: "" }, look: session.next.look };
  return { agentId: session.agentId, name: agentName, environment: null };
}

function busyAgents(session: Session, calls: Record<string, CallView>): ReadonlySet<string> {
  const own = new Set([session.callId, ...session.legs]);
  return new Set(
    Object.values(calls)
      .filter((call) => call.status === "active" && !own.has(call.id))
      .map((call) => call.agentId)
  );
}

export function useRoom(source: RoomSource | null): { layout: RoomLayout; seated: boolean } | null {
  const press = usePress();
  const now = useNow(1000);
  const agents = source?.agents;
  const tasks = useMemo(() => roomTasks(agents ?? []), [agents]);
  if (!source) return null;
  const { session, agentName, calls, servers, offline } = source;
  const room = lastRoom(session, calls);
  const layout = roomLayout({
    room,
    onLine: onLineOf(session, agentName),
    agents: source.agents,
    tasks,
    servers,
    inCall: busyAgents(session, calls),
    movedAt: session.transfer?.at ?? null,
    joining: !!session.joining,
    pending: press && press.callId === session.callId ? press.key : null,
    locked: !session.callId || !!session.leaving || !!session.tap || offline,
    presenting: null,
    reports: NO_REPORTS,
    now
  });
  return { layout, seated: !!room || !session.joining };
}

export function pressOn(tile: RoomTile, callId: string | null): void {
  if (tile.press && callId) pressTile(tile, callId);
}

export function RoomUnder({ large }: { large: LargeTile }) {
  const parts = underLine(large);
  return (
    <>
      <p className={cls("room-under", !parts && "is-empty")}>{parts}</p>
      {large.task && (
        <p className="room-chip">
          <TaskIcon size={14} strokeWidth={2} />
          <span className="room-chip-text">{large.task}</span>
        </p>
      )}
    </>
  );
}

export function joinedOf(transfer: TransferNote | undefined): Joined | null {
  return transfer ? { from: transfer.from, fromServer: transfer.fromServer, to: transfer.to, server: transfer.server } : null;
}

function focusLost(el: HTMLElement): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !el.contains(active);
}

export function useSeatFocus(root: RefObject<HTMLElement | null>, who: string | null): void {
  const onTile = useRef(false);
  const last = useRef(who);
  const owed = useRef<{ who: string; until: number } | null>(null);
  useEffect(() => {
    const note = (e: FocusEvent) => {
      onTile.current = e.target instanceof Element && !!root.current?.contains(e.target) && !!e.target.closest(".room-tile");
      owed.current = null;
    };
    document.addEventListener("focusin", note);
    return () => document.removeEventListener("focusin", note);
  }, [root]);
  useLayoutEffect(() => {
    const was = last.current;
    last.current = who;
    if (was && who && was !== who && onTile.current) owed.current = { who: was, until: Date.now() + SEAT_FOCUS_MS };
  }, [who]);
  useLayoutEffect(() => {
    const el = root.current;
    const want = owed.current;
    if (!el || !want) return;
    if (Date.now() > want.until) owed.current = null;
    else if (focusLost(el)) el.querySelector<HTMLElement>(`[data-tile="seat:${CSS.escape(want.who)}"]`)?.focus();
  });
}

export function useTransferShown(transfer: TransferNote | undefined): boolean {
  const [shown, setShown] = useState(() => transferLeft(transfer, Date.now()) > 0);
  const at = transfer?.at;
  useEffect(() => {
    const left = transferLeft(transfer, Date.now());
    setShown(left > 0);
    if (left <= 0) return;
    const t = setTimeout(() => setShown(false), left);
    return () => clearTimeout(t);
  }, [at]);
  return shown;
}

export function RoomSay({ transfer, announce, note }: { transfer: TransferNote | undefined; announce: boolean; note: string }) {
  const shown = useTransferShown(transfer);
  const move = joinedOf(transfer);
  const across = !!move && acrossServers(move);
  return (
    <div className="room-say">
      <p className={cls("st-sub", note && !shown ? "call-note" : "is-empty")} aria-live="polite">
        {shown ? "" : note}
      </p>
      <p className={cls("room-joined", shown && "is-on", across && "is-across")} aria-hidden="true">
        {move && (
          <>
            <span className="room-joined-part">
              <span className="room-joined-name is-left">{move.from}</span>
              <span className="room-joined-word">{across ? ` · ${move.fromServer} left · ` : " left · "}</span>
            </span>
            <span className="room-joined-part">
              <span className="room-joined-name">{move.to}</span>
              <span className="room-joined-word">{across ? ` · ${move.server} joined` : " joined"}</span>
            </span>
          </>
        )}
      </p>
      <span className="sr-only" aria-live="polite">
        {shown && announce && move ? joinedSpeech(move) : ""}
      </span>
    </div>
  );
}

function TileFigure({ tile }: { tile: RoomTile }) {
  if (tile.kind === "server") return <ServerIcon size={18} />;
  if (tile.kind === "task") return <TaskIcon size={18} strokeWidth={2} />;
  return <Avatar id={tile.agentId ?? tile.key} name={tile.name} size={36} look={tile.look} />;
}

function Caption({ tile }: { tile: RoomTile }) {
  const lead = tile.place ?? tile.owner;
  const rest = tile.place ? tile.caption.slice(tile.place.length) : tile.owner ? ` · ${tile.caption}` : tile.caption;
  const brief = tile.place && tile.brief !== tile.caption ? tile.brief.slice(tile.place.length) : null;
  return (
    <>
      {lead && <span className={cls("room-lead", lead.length > LEAD_SHORT && "is-long")}>{lead}</span>}
      <span className={cls("room-state", brief !== null && "is-wide")}>{rest}</span>
      {brief !== null && <span className="room-state is-brief">{brief}</span>}
    </>
  );
}

function TileButton({ tile, callId }: { tile: RoomTile; callId: string | null }) {
  const caption = useId();
  const held = !tile.press && !tile.pending;
  return (
    <button
      type="button"
      className={cls("room-tile", `is-${tile.kind}`, tile.dim && "is-dim", tile.pending && "is-pending", held && "is-held", tile.hand && "is-hand")}
      data-tile={tile.key}
      aria-label={tile.label}
      aria-describedby={caption}
      title={tile.pending ? undefined : [tile.name, tile.owner, tile.caption].filter(Boolean).join(" · ")}
      aria-disabled={held || tile.pending || undefined}
      aria-busy={tile.pending || undefined}
      onClick={() => pressOn(tile, callId)}
    >
      <span className="room-fig" data-who={tile.who ?? undefined}>
        <TileFigure tile={tile} />
        {tile.kind === "seat" && (
          <span className="room-back" aria-hidden="true">
            <ReturnIcon size={10} />
          </span>
        )}
        {tile.kind === "agent" && tile.tone && <span className={cls("dot", `dot-${tile.tone}`, "room-dot")} aria-hidden="true" />}
      </span>
      <span className="room-text">
        <span className="room-name">{tile.name}</span>
        <span className="room-cap" id={caption}>
          {tile.pending ? "joining…" : <Caption tile={tile} />}
        </span>
      </span>
      <ChevronRightIcon className="room-go" size={14} strokeWidth={2.2} />
    </button>
  );
}

function markSides(row: HTMLElement | null): void {
  if (!row) return;
  row.classList.toggle("is-more-x", row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
  row.classList.toggle("is-back-x", row.scrollLeft > 1);
}

function markMore(list: HTMLElement | null): void {
  if (!list) return;
  list.classList.toggle("is-more", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
  markSides(list);
}

function Group({ group, callId }: { group: RoomGroup; callId: string | null }) {
  const heading = useId();
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => markMore(list.current));
  return (
    <section className={cls("room-group", `room-${group.id}`)} aria-labelledby={heading}>
      <h3 className="room-h" id={heading}>
        <span className="room-h-text">{group.heading}</span>
      </h3>
      <ul ref={list} className="room-tiles" role="list" onScroll={(e) => markMore(e.currentTarget)}>
        {group.tiles.map((tile) => (
          <li key={tile.key} className="room-slot">
            <TileButton tile={tile} callId={callId} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RoomGroups({ groups, callId, shown }: { groups: RoomGroup[]; callId: string | null; shown: boolean }) {
  const row = useRef<HTMLElement>(null);
  useLayoutEffect(() => markSides(row.current));
  return (
    <section ref={row} className={cls("room-groups", `has-${groups.length}`, !shown && "is-waiting")} aria-label="The room" aria-hidden={!shown || undefined} inert={!shown} onScroll={(e) => markSides(e.currentTarget)}>
      {shown && groups.map((group) => <Group key={group.id} group={group} callId={callId} />)}
    </section>
  );
}
