import { useEffect, useRef, useState, type ComponentType } from "react";
import type { ActivityKind, AgentView } from "../types.ts";
import { cls } from "../util.ts";
import { BulbIcon, GlobeIcon, NotebookIcon, TerminalIcon, UsersIcon } from "./icons.tsx";

export const ACTIVITY_LABEL: Record<ActivityKind, string> = {
  thinking: "Thinking",
  agents: "Messaging sub-agents",
  web: "Searching the web",
  memory: "Checking notes",
  tools: "Running a command"
};

const ACTIVITY_ICON: Record<ActivityKind, ComponentType<{ size?: number; strokeWidth?: number }>> = {
  thinking: BulbIcon,
  agents: UsersIcon,
  web: GlobeIcon,
  memory: NotebookIcon,
  tools: TerminalIcon
};

export function activityOf(agent: AgentView | null | undefined): ActivityKind | null {
  const kind = agent?.activity?.kind;
  return kind && kind in ACTIVITY_LABEL ? kind : null;
}

export function ActivityIcon({ kind, size }: { kind: ActivityKind; size: number }) {
  const Icon = ACTIVITY_ICON[kind];
  return <Icon size={size} strokeWidth={2} />;
}

type Swapped<T> = { key: number; id: string; value: T; out: boolean };

export function useSwap<T>(id: string, value: T, outMs = 180): Swapped<T>[] {
  const [items, setItems] = useState<Swapped<T>[]>([{ key: 0, id, value, out: false }]);
  const seq = useRef(0);
  useEffect(() => {
    setItems((list) => {
      const current = list[list.length - 1];
      if (current && current.id === id && !current.out) return list;
      const key = ++seq.current;
      return [...list.filter((p) => !p.out).map((p) => ({ ...p, out: true })), { key, id, value, out: false }];
    });
    const t = setTimeout(() => setItems((list) => list.filter((p) => !p.out)), outMs);
    return () => clearTimeout(t);
  }, [id]);
  return items;
}

export function ActivityTag({ kind, size = "small" }: { kind: ActivityKind | null; size?: "small" | "typing" }) {
  const items = useSwap(kind ?? "", kind);
  if (items.every((p) => !p.value)) return null;
  return (
    <span className={cls("act-slot", `act-${size}`)}>
      {items.map((p) =>
        p.value ? (
          <span key={p.key} className={cls("act-tag", `act-${p.value}`, p.out ? "is-out" : "is-in")} data-activity={p.out ? undefined : p.value} aria-hidden={p.out || undefined}>
            <ActivityIcon kind={p.value} size={size === "typing" ? 14 : 12} />
            <span className="act-label">{ACTIVITY_LABEL[p.value]}</span>
          </span>
        ) : null
      )}
    </span>
  );
}
