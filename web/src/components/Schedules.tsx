import { Fragment, useEffect, useRef, useState } from "react";
import { client } from "../client.ts";
import { everyLabel, untilShort, whenShort } from "../time.ts";
import { toast } from "../toast.ts";
import type { AgentView, ScheduleItem } from "../types.ts";
import { cls } from "../util.ts";
import { AlarmIcon, CloseIcon, EyeIcon, RepeatIcon } from "./icons.tsx";

const CONFIRM_MS = 6000;
const LEAVE_MS = 220;
const NONE: ScheduleItem[] = [];

type Row = { item: ScheduleItem; leaving: boolean };
type Kind = "once" | "repeat" | "watch";

const KIND_LABEL: Record<Kind, string> = { once: "Reminder", repeat: "Repeating reminder", watch: "Watcher" };

function kindOf(item: ScheduleItem): Kind {
  if (item.kind === "watch") return "watch";
  return item.repeat ? "repeat" : "once";
}

function metaOf(item: ScheduleItem, now: number): string[] {
  if (item.kind === "watch") {
    const until = item.until ? untilShort(item.until, now) : "";
    return ["Watching", everyLabel(item.every), until && `until ${until}`].filter((part): part is string => !!part);
  }
  return [whenShort(item.nextAt, now), item.repeat].filter((part): part is string => !!part);
}

function KindIcon({ kind }: { kind: Kind }) {
  const Icon = kind === "watch" ? EyeIcon : kind === "repeat" ? RepeatIcon : AlarmIcon;
  return <Icon size={14} strokeWidth={2} />;
}

function useRows(items: ScheduleItem[]): Row[] {
  const [rows, setRows] = useState<Row[]>(() => items.map((item) => ({ item, leaving: false })));
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    const ids = new Set(items.map((i) => i.id));
    let gone: string[] = [];
    setRows((prev) => {
      const next: Row[] = items.map((item) => ({ item, leaving: false }));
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

function usePending(agent: AgentView) {
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const items = agent.schedules ?? NONE;
  useEffect(() => {
    setPending((prev) => {
      if (prev.size === 0) return prev;
      const open = new Set(items.map((i) => i.id));
      const next = new Set([...prev].filter((id) => open.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [items]);
  useEffect(() => {
    if (pending.size === 0) return;
    const t = setTimeout(() => {
      setPending(new Set());
      toast("Couldn’t remove it. Try again.");
    }, CONFIRM_MS);
    return () => clearTimeout(t);
  }, [pending]);
  const remove = (itemId: string) => {
    if (pending.has(itemId)) return;
    if (!client.scheduleCancel(agent.id, itemId)) {
      toast("No connection to the server");
      return;
    }
    setPending((prev) => new Set(prev).add(itemId));
  };
  return { pending, remove };
}

export function Schedules({ agent, now, phone }: { agent: AgentView; now: number; phone: boolean }) {
  const items = agent.schedules ?? NONE;
  const rows = useRows(items);
  const { pending, remove } = usePending(agent);
  if (rows.length === 0) return null;
  const count = items.length || rows.length;
  const title = `Reminders · ${count}`;
  const list = (
    <ul className="sched-list" aria-label={`Reminders of ${agent.name}`}>
      {rows.map(({ item, leaving }) => {
        const busy = pending.has(item.id);
        const kind = kindOf(item);
        const failing = kind === "watch" && item.failing;
        return (
          <li
            key={item.id}
            className={cls("sched-item", busy && "is-pending", leaving && "is-leaving", failing && "is-failing")}
            data-item={item.id}
            data-kind={kind}
            title={kind === "watch" && item.check ? `Check: ${item.check}` : undefined}
          >
            <span className="sched-ind" role="img" aria-label={KIND_LABEL[kind]}>
              <KindIcon kind={kind} />
            </span>
            <div className="sched-main">
              <p className="sched-text">{item.text}</p>
              <span className="sched-meta">
                {metaOf(item, now).map((part, i) => (
                  <Fragment key={i}>
                    {i > 0 && " · "}
                    <span className="sched-part">{part}</span>
                  </Fragment>
                ))}
                {failing && (
                  <>
                    {" · "}
                    <span className="sched-part sched-fail">check failing</span>
                  </>
                )}
              </span>
            </div>
            <button
              type="button"
              className="sched-cancel"
              onClick={() => remove(item.id)}
              disabled={busy || leaving}
              aria-busy={busy || undefined}
              aria-label={`Remove: ${item.text}`}
              title={kind === "watch" ? "Stop watching" : "Cancel the reminder"}
            >
              <CloseIcon size={12} strokeWidth={2.4} />
            </button>
          </li>
        );
      })}
    </ul>
  );
  if (phone) {
    return (
      <section className="schedules is-phone" aria-label="Reminders">
        <h2 className="info-section">{title}</h2>
        <div className="info-group">{list}</div>
      </section>
    );
  }
  return (
    <section className="schedules panel-card" aria-label="Reminders">
      <h3 className="panel-card-label sched-head">{title}</h3>
      {list}
    </section>
  );
}
