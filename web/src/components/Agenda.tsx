import { useEffect, useRef, useState } from "react";
import { client } from "../client.ts";
import { ageLabel } from "../time.ts";
import { toast } from "../toast.ts";
import type { AgendaItem, AgentView } from "../types.ts";
import { cls } from "../util.ts";
import { CheckIcon } from "./icons.tsx";

export const CONFIRM_MS = 6000;
const LEAVE_MS = 220;
const NONE: AgendaItem[] = [];

export type Row<T> = { item: T; leaving: boolean };

export function agendaCount(agent: AgentView): number {
  return agent.agenda?.length ?? 0;
}

export function useLeavingRows<T extends { id: string }>(items: T[]): Row<T>[] {
  const [rows, setRows] = useState<Row<T>[]>(() => items.map((item) => ({ item, leaving: false })));
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    const ids = new Set(items.map((i) => i.id));
    let gone: string[] = [];
    setRows((prev) => {
      const next: Row<T>[] = items.map((item) => ({ item, leaving: false }));
      prev.forEach((r, i) => {
        if (ids.has(r.item.id)) return;
        if (!r.leaving) gone.push(r.item.id);
        next.splice(Math.min(i, next.length), 0, { item: r.item, leaving: true });
      });
      return next;
    });
    const t = setTimeout(() => {
      if (gone.length === 0) return;
      const drop = new Set(gone);
      gone = [];
      setRows((prev) => prev.filter((r) => !(r.leaving && drop.has(r.item.id))));
    }, LEAVE_MS);
    timers.current.push(t);
  }, [items]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  return rows;
}

export function useDonePending(openIds: string[]) {
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const key = openIds.join(" ");
  useEffect(() => {
    setPending((prev) => {
      if (prev.size === 0) return prev;
      const open = new Set(openIds);
      const next = new Set([...prev].filter((id) => open.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [key]);
  useEffect(() => {
    if (pending.size === 0) return;
    const t = setTimeout(() => {
      setPending(new Set());
      toast("Couldn’t remove it from the list. Try again.");
    }, CONFIRM_MS);
    return () => clearTimeout(t);
  }, [pending]);
  const mark = (id: string, send: () => boolean) => {
    if (pending.has(id)) return;
    if (!send()) {
      toast("No connection to the server");
      return;
    }
    setPending((prev) => new Set(prev).add(id));
  };
  return { pending, mark };
}

function usePending(agent: AgentView) {
  const items = agent.agenda ?? NONE;
  const { pending, mark } = useDonePending(items.map((i) => i.id));
  const remove = (itemId: string) => mark(itemId, () => client.agendaDone(agent.id, itemId));
  return { pending, remove };
}

export function Agenda({ agent, now, phone, flash = 0 }: { agent: AgentView; now: number; phone: boolean; flash?: number }) {
  const items = agent.agenda ?? NONE;
  const rows = useLeavingRows(items);
  const { pending, remove } = usePending(agent);
  const [flashing, setFlashing] = useState(false);
  useEffect(() => {
    if (!flash) return;
    setFlashing(true);
    const t = setTimeout(() => setFlashing(false), 900);
    return () => clearTimeout(t);
  }, [flash]);
  if (rows.length === 0) return null;
  const count = items.length || rows.length;
  const title = `To discuss · ${count}`;
  const list = (
    <ul className="agenda-list" aria-label={`To discuss with ${agent.name}`}>
      {rows.map(({ item, leaving }) => {
        const busy = pending.has(item.id);
        return (
          <li key={item.id} className={cls("agenda-item", busy && "is-pending", leaving && "is-leaving")} data-item={item.id}>
            <div className="agenda-main">
              <p className="agenda-text">{item.text}</p>
              <span className="agenda-age">{ageLabel(item.createdAt, now)}</span>
            </div>
            <button
              type="button"
              className="agenda-done"
              onClick={() => remove(item.id)}
              disabled={busy || leaving}
              aria-busy={busy || undefined}
              aria-label={`Discussed, remove: ${item.text}`}
              title="Discussed: remove from the list"
            >
              <CheckIcon size={14} strokeWidth={2.4} />
            </button>
          </li>
        );
      })}
    </ul>
  );
  if (phone) {
    return (
      <section className="agenda is-phone" aria-label="To discuss">
        <h2 className="info-section">{title}</h2>
        <div className="info-group">{list}</div>
      </section>
    );
  }
  return (
    <section className={cls("agenda", "panel-card", flashing && "is-flash")} aria-label="To discuss">
      <h3 className="panel-card-label agenda-head">{title}</h3>
      {list}
    </section>
  );
}
