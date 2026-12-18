import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { client } from "../client.ts";
import { toast } from "../toast.ts";
import type { TodoItem } from "../types.ts";
import { cls } from "../util.ts";
import { CONFIRM_MS, useLeavingRows, type Row } from "./Agenda.tsx";
import { CheckIcon, CloseIcon, PlusIcon } from "./icons.tsx";

export const TODO_MAX = 200;

type Change = { done?: boolean; title?: string; remove?: true; at: number };

export type TodoEdit = { done: boolean } | { title: string } | "remove";

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function settled(change: Change, item: TodoItem | undefined): boolean {
  if (!item) return true;
  if (change.remove) return false;
  if (change.done !== undefined && item.done !== change.done) return false;
  if (change.title !== undefined && item.title !== change.title) return false;
  return true;
}

export function useTodoChanges(todos: TodoItem[]) {
  const [pending, setPending] = useState<Record<string, Change>>({});

  useEffect(() => {
    setPending((prev) => {
      const ids = Object.keys(prev);
      if (ids.length === 0) return prev;
      const byId = new Map(todos.map((t) => [t.id, t]));
      const next: Record<string, Change> = {};
      for (const id of ids) if (!settled(prev[id], byId.get(id))) next[id] = prev[id];
      return Object.keys(next).length === ids.length ? prev : next;
    });
  }, [todos]);

  useEffect(() => {
    const ids = Object.keys(pending);
    if (ids.length === 0) return;
    const first = Math.min(...ids.map((id) => pending[id].at));
    const t = setTimeout(() => {
      const now = Date.now();
      const expired = ids.filter((id) => now - pending[id].at >= CONFIRM_MS);
      if (expired.length === 0) return;
      setPending((prev) => {
        const next = { ...prev };
        for (const id of expired) if (prev[id] === pending[id]) delete next[id];
        return next;
      });
      toast("Couldn’t update the task");
    }, Math.max(0, first + CONFIRM_MS - Date.now()));
    return () => clearTimeout(t);
  }, [pending]);

  const shown = useMemo(() => {
    if (Object.keys(pending).length === 0) return todos;
    const out: TodoItem[] = [];
    for (const t of todos) {
      const c = pending[t.id];
      if (!c) out.push(t);
      else if (!c.remove) out.push({ ...t, done: c.done ?? t.done, title: c.title ?? t.title });
    }
    return out;
  }, [todos, pending]);

  const change = (id: string, edit: TodoEdit): void => {
    const sent = edit === "remove" ? client.removeTodo(id) : client.setTodo(id, edit);
    if (!sent) {
      toast("No connection to the server");
      return;
    }
    const at = Date.now();
    setPending((prev) => ({ ...prev, [id]: edit === "remove" ? { remove: true, at } : { ...prev[id], ...edit, at } }));
  };

  return { shown, change };
}

function TitleField({ initial, onDone }: { initial: string; onDone: (draft: string | null, refocus: boolean) => void }) {
  const [draft, setDraft] = useState(initial);
  const field = useRef<HTMLInputElement>(null);
  const closed = useRef(false);

  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const finish = (save: boolean, refocus: boolean) => {
    if (closed.current) return;
    closed.current = true;
    onDone(save ? draft : null, refocus);
  };

  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true, true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finish(false, true);
    }
  };

  return (
    <input
      ref={field}
      type="text"
      className="todo-field todo-edit"
      value={draft}
      maxLength={TODO_MAX}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onKeyDown={onKey}
      onBlur={() => finish(true, false)}
      aria-label="Edit task"
    />
  );
}

function TodoRow({ row, editing, onEdit, onEdited, onChange }: { row: Row<TodoItem>; editing: boolean; onEdit: () => void; onEdited: (draft: string | null, refocus: boolean) => void; onChange: (edit: TodoEdit) => void }) {
  const { item, leaving } = row;
  return (
    <li className={cls("todo-item", item.done && "is-done", leaving && "is-leaving")} data-todo={item.id} inert={leaving || undefined}>
      <button type="button" className="todo-check" onClick={() => onChange({ done: !item.done })} aria-label={`${item.done ? "Mark not done" : "Mark done"}: ${item.title}`}>
        <CheckIcon size={14} strokeWidth={2.6} />
      </button>
      {editing ? (
        <TitleField initial={item.title} onDone={onEdited} />
      ) : (
        <button type="button" className="todo-title" onClick={onEdit} aria-label={`Edit task: ${item.title}`}>
          {item.title}
        </button>
      )}
      <button type="button" className="todo-remove" onClick={() => onChange("remove")} aria-label={`Delete task: ${item.title}`} title="Delete">
        <CloseIcon size={14} strokeWidth={2.2} />
      </button>
    </li>
  );
}

export function TodoSection({ todos, online, onChange }: { todos: TodoItem[]; online: boolean; onChange: (id: string, edit: TodoEdit) => void }) {
  const rows = useLeavingRows(todos);
  const [editing, setEditing] = useState<string | null>(null);
  const [refocus, setRefocus] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const open = todos.filter((t) => !t.done).length;

  useEffect(() => {
    if (!refocus) return;
    list.current?.querySelector<HTMLElement>(`[data-todo="${CSS.escape(refocus)}"] .todo-title`)?.focus({ preventScroll: true });
    setRefocus(null);
  }, [refocus]);

  const edited = (item: TodoItem) => (text: string | null, back: boolean) => {
    setEditing(null);
    const title = text === null ? "" : oneLine(text);
    if (title && title !== item.title) onChange(item.id, { title });
    if (back) setRefocus(item.id);
  };

  const add = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    const title = oneLine(draft);
    if (!title) return;
    if (!client.addTodo(title)) {
      toast("No connection to the server");
      return;
    }
    setDraft("");
  };

  return (
    <section className="inbox-section" aria-label="To-do" data-section="todo">
      <h2 className="inbox-section-head">
        <span>To-do</span>
        {open > 0 && <span className="inbox-section-count">{open}</span>}
      </h2>
      <div className="todo-card">
        <ul className="todo-list" ref={list}>
          {rows.map((row) => (
            <TodoRow
              key={row.item.id}
              row={row}
              editing={editing === row.item.id && !row.leaving}
              onEdit={() => setEditing(row.item.id)}
              onEdited={edited(row.item)}
              onChange={(edit) => onChange(row.item.id, edit)}
            />
          ))}
        </ul>
        <div className="todo-add">
          <span className="todo-plus" aria-hidden="true">
            <PlusIcon size={16} />
          </span>
          <input
            type="text"
            className="todo-field todo-new"
            value={draft}
            placeholder="New task"
            maxLength={TODO_MAX}
            disabled={!online}
            onChange={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={add}
            aria-label="New task"
          />
        </div>
      </div>
    </section>
  );
}
