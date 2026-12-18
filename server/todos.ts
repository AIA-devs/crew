import { UserError } from "./errors.ts";
import type { Store, TodoRow } from "./store.ts";

export const TODO_TITLE_MAX = 200;
export const TODO_DONE_SHOWN = 20;

export type TodoItem = {
  id: string;
  title: string;
  done: boolean;
  createdAt: string;
  updatedAt: string;
  doneAt: string | null;
};

export type TodoChange = { done?: boolean; title?: string };

export type TodoOutcome = "changed" | "same" | "unknown";

export type TodosDeps = {
  store: Store;
  broadcast(msg: object): void;
};

export function foldTitle(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function validTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const title = foldTitle(raw);
  return title && title.length <= TODO_TITLE_MAX ? title : null;
}

export function todoTitle(raw: string): string {
  const title = foldTitle(raw ?? "");
  if (!title) throw new UserError(`the title is empty; give one line of at most ${TODO_TITLE_MAX} characters`);
  if (title.length > TODO_TITLE_MAX) throw new UserError(`the title is ${title.length} characters; keep it to one line of at most ${TODO_TITLE_MAX}`);
  return title;
}

export function todoNumber(id: unknown): number | null {
  const match = /^t?(\d+)$/.exec(String(id ?? "").trim());
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) ? n : null;
}

export function todoLabel(id: string): string {
  const n = todoNumber(id);
  return n === null ? id.trim() : `t${n}`;
}

export function todoItem(row: TodoRow): TodoItem {
  return { id: `t${row.id}`, title: row.title, done: row.doneAt !== null, createdAt: row.createdAt, updatedAt: row.updatedAt, doneAt: row.doneAt };
}

export class Todos {
  private readonly deps: TodosDeps;

  constructor(deps: TodosDeps) {
    this.deps = deps;
  }

  items(): TodoItem[] {
    return this.deps.store.todos(TODO_DONE_SHOWN).map(todoItem);
  }

  add(raw: string, agentId: string | null): TodoItem {
    const row = this.deps.store.addTodo(todoTitle(raw), agentId ?? "andrei");
    this.record("todo-add", agentId, row);
    this.changed();
    return todoItem(row);
  }

  setDone(id: string, done: boolean, agentId: string | null): TodoOutcome {
    return this.update(id, { done }, agentId);
  }

  rename(id: string, raw: string, agentId: string | null): TodoOutcome {
    return this.update(id, { title: raw }, agentId);
  }

  update(id: string, change: TodoChange, agentId: string | null): TodoOutcome {
    const title = change.title === undefined ? undefined : todoTitle(change.title);
    const n = todoNumber(id);
    const before = n === null ? null : this.deps.store.todo(n);
    if (n === null || !before) return "unknown";
    const renamed = title !== undefined && title !== before.title;
    const toggled = change.done !== undefined && change.done !== (before.doneAt !== null);
    if (!renamed && !toggled) return "same";
    const after = this.deps.store.updateTodo(n, { ...(renamed ? { title } : {}), ...(toggled ? { doneAt: change.done ? this.deps.store.now() : null } : {}) })!;
    if (renamed) this.record("todo-rename", agentId, after);
    if (toggled) this.record(change.done ? "todo-done" : "todo-undone", agentId, after);
    this.changed();
    return "changed";
  }

  remove(id: string, agentId: string | null): "changed" | "unknown" {
    const n = todoNumber(id);
    const row = n === null ? null : this.deps.store.todo(n);
    if (n === null || !row || !this.deps.store.deleteTodo(n)) return "unknown";
    this.record("todo-remove", agentId, row);
    this.changed();
    return "changed";
  }

  private record(kind: string, agentId: string | null, row: TodoRow): void {
    this.deps.store.addEvent(kind, agentId, { itemId: `t${row.id}`, title: row.title, by: agentId ?? "andrei" });
  }

  private changed(): void {
    this.deps.broadcast({ t: "todos", items: this.items() });
  }
}
