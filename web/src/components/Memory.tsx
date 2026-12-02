import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { client, type Outgoing } from "../client.ts";
import { clock, dayLabel, relativeShort } from "../time.ts";
import type { AgentView, MemoryAction, MemoryItem, MemorySection } from "../types.ts";
import { cls, truncate } from "../util.ts";
import { Avatar } from "./Avatar.tsx";
import { CloseIcon } from "./icons.tsx";

const MAX_LINE = 1000;

type Request = { seq: number; agentId: string | null; opener: HTMLElement | null };

let request: Request | null = null;
let seq = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function openMemory(agentId: string | null, opener: HTMLElement | null = null): void {
  request = { seq: ++seq, agentId, opener };
  emit();
}

export function closeMemory(): void {
  if (!request) return;
  request = null;
  emit();
}

export function useMemoryOpen(): boolean {
  return useSyncExternalStore(subscribe, () => request !== null);
}

function askedAgo(iso: string, now: number): string {
  const short = relativeShort(iso, now);
  if (!short || short === "now") return "asked just now";
  return /\d (min|h)$/.test(short) ? `asked ${short} ago` : `asked on ${short}`;
}

function updatedLabel(iso: string | null, now: number): string {
  if (!iso) return "No memory files yet";
  const day = dayLabel(iso, now);
  if (!day) return "";
  const when = day === "Today" || day === "Yesterday" ? day.toLowerCase() : day;
  return `Updated ${when} at ${clock(iso)}`;
}

type Pending = { action: MemoryAction; text: string | null; at: string; sending: "" | "sending" | "offline" };

function pendingOf(item: MemoryItem, local: Outgoing | null): Pending | null {
  if (item.pending) return { ...item.pending, sending: "" };
  if (!local?.memory) return null;
  const sending = local.ackedAt !== null ? "" : local.sentAt === null && !client.connected ? "offline" : "sending";
  return { action: local.memory.action, text: local.memory.action === "correct" ? local.text : null, at: local.createdAt, sending };
}

function pendingText(p: Pending, now: number): string {
  const when = p.sending === "sending" ? "sending…" : p.sending === "offline" ? "waiting for connection…" : askedAgo(p.at, now);
  if (p.action === "forget") return `Forgetting… · ${when}`;
  return `Correcting to «${truncate(p.text ?? "", 80)}» · ${when}`;
}

function LineText({ section, item }: { section: MemorySection; item: MemoryItem }) {
  if (section.key === "tasks" && item.title) {
    return (
      <span className="memory-line">
        <span className="memory-task-title">{item.title}</span>
        {item.state && <span className="memory-task-state">{item.state}</span>}
      </span>
    );
  }
  return (
    <span className="memory-line">
      <span className="memory-text">
        {section.key === "decisions" && item.date && <span className="memory-date">{item.date}</span>}
        {item.text}
      </span>
    </span>
  );
}

type Mode = "view" | "confirm" | "edit";

function MemoryRow({ agentId, section, item, outgoing, now }: { agentId: string; section: MemorySection; item: MemoryItem; outgoing: Outgoing | null; now: number }) {
  const [mode, setMode] = useState<Mode>("view");
  const [draft, setDraft] = useState(item.text);
  const row = useRef<HTMLLIElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const confirmBtn = useRef<HTMLButtonElement>(null);
  const local = outgoing && !outgoing.failed ? outgoing : null;
  const failed = outgoing?.failed ? outgoing : null;
  const pending = pendingOf(item, local);
  const clean = draft.replace(/\s+/g, " ").trim();
  const canSave = clean.length > 0 && clean !== item.text.trim() && clean.length <= MAX_LINE;

  useEffect(() => {
    if (mode === "edit") {
      const el = field.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    } else if (mode === "confirm") confirmBtn.current?.focus({ preventScroll: true });
  }, [mode]);

  useEffect(() => {
    if (pending) setMode("view");
  }, [!!pending]);

  const back = () => {
    setMode("view");
    row.current?.focus({ preventScroll: true });
  };

  const forget = () => {
    client.fixMemory(agentId, item.id, "forget");
    back();
  };

  const save = (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSave) return;
    client.fixMemory(agentId, item.id, "correct", clean);
    back();
  };

  const onFieldKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      back();
    } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      save();
    }
  };

  const onConfirmKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    back();
  };

  return (
    <li ref={row} tabIndex={-1} className={cls("memory-row", pending && "is-pending", mode !== "view" && `is-${mode}`)} data-item={item.id}>
      {mode === "edit" ? (
        <form className="memory-edit" onSubmit={save}>
          <textarea
            ref={field}
            className="pf-field-input memory-field"
            value={draft}
            maxLength={MAX_LINE}
            rows={Math.min(6, Math.max(2, Math.ceil(draft.length / 64)))}
            onChange={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={onFieldKey}
            aria-label="Corrected line"
          />
          <div className="memory-edit-actions">
            <button type="button" className="form-btn" onClick={back}>
              Cancel
            </button>
            <button type="submit" className="form-btn primary" disabled={!canSave}>
              Save
            </button>
          </div>
        </form>
      ) : (
        <div className="memory-row-main">
          <div className="memory-row-text">
            <LineText section={section} item={item} />
            {pending && <span className="memory-pending">{pendingText(pending, now)}</span>}
          </div>
          {!pending && mode === "view" && (
            <div className="memory-tools">
              <button
                type="button"
                className="memory-btn"
                onClick={() => {
                  setDraft(item.text);
                  setMode("edit");
                }}
              >
                Correct
              </button>
              <button type="button" className="memory-btn" onClick={() => setMode("confirm")}>
                Forget
              </button>
            </div>
          )}
          {!pending && mode === "confirm" && (
            <div className="memory-confirm" role="group" aria-label="Forget this line?" onKeyDown={onConfirmKey}>
              <span className="memory-confirm-q">Forget this line?</span>
              <button ref={confirmBtn} type="button" className="memory-btn is-danger" onClick={forget}>
                Forget
              </button>
              <span className="memory-confirm-sep" aria-hidden="true">
                ·
              </span>
              <button type="button" className="memory-btn" onClick={back}>
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
      {failed && !pending && mode === "view" && (
        <p className="memory-error" role="alert">
          {failed.error ?? "Not delivered."}
          {!failed.error && (
            <>
              {" · "}
              <button type="button" className="link-btn" onClick={() => client.retry(failed.clientId)}>
                Retry
              </button>
            </>
          )}
        </p>
      )}
    </li>
  );
}

function latestFix(outbox: Outgoing[], agentId: string, itemId: string): Outgoing | null {
  let found: Outgoing | null = null;
  for (const o of outbox) if (o.kind === "memory" && o.agentId === agentId && o.memory?.itemId === itemId) found = o;
  return found;
}

function Dialog({ req, agents, narrow, now }: { req: Request; agents: AgentView[]; narrow: boolean; now: number }) {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const [chosen, setChosen] = useState<string | null>(req.agentId);
  const agentId = chosen && agents.some((a) => a.id === chosen) ? chosen : (agents[0]?.id ?? null);
  const panel = useRef<HTMLDivElement>(null);
  const title = useId();
  const loaded = agentId !== null && agentId in state.memories;
  const view = agentId ? (state.memories[agentId] ?? null) : null;

  useEffect(() => {
    client.watchMemory(agentId);
  }, [agentId]);

  useEffect(
    () => () => {
      client.watchMemory(null);
      client.dropFailedMemory();
    },
    []
  );

  useLayoutEffect(() => {
    const el = panel.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? panel.current;
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const opener = req.opener;
    return () => {
      const target = opener && document.contains(opener) ? opener : null;
      target?.focus({ preventScroll: true });
    };
  }, []);

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    closeMemory();
  };

  const onAgentKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const idx = agents.findIndex((a) => a.id === agentId);
    if (idx < 0) return;
    e.preventDefault();
    const next = agents[(idx + (e.key === "ArrowRight" ? 1 : agents.length - 1)) % agents.length];
    setChosen(next.id);
    requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>(`[data-memory-agent="${CSS.escape(next.id)}"]`)?.focus());
  };

  return createPortal(
    <div
      className="memory-layer"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeMemory();
      }}
    >
      <div ref={panel} className={cls("memory-dialog", narrow && "is-phone")} role="dialog" aria-modal="true" aria-labelledby={title} tabIndex={-1} onKeyDown={onKey}>
        <header className="memory-head">
          <h2 className="memory-title" id={title}>
            What I remember
          </h2>
          <button type="button" className="icon-btn small" onClick={closeMemory} aria-label="Close" title="Close (Esc)">
            <CloseIcon size={18} />
          </button>
        </header>
        <div className="memory-agents" role="radiogroup" aria-label="Agent" onKeyDown={onAgentKey}>
          {agents.map((a) => (
            <button
              key={a.id}
              type="button"
              role="radio"
              aria-checked={a.id === agentId}
              tabIndex={a.id === agentId ? 0 : -1}
              className={cls("memory-agent", a.id === agentId && "is-on")}
              onClick={() => setChosen(a.id)}
              data-memory-agent={a.id}
            >
              <Avatar id={a.id} name={a.name} size={22} />
              <span className="memory-agent-name">{a.name}</span>
            </button>
          ))}
        </div>
        <div className="memory-scroll" key={agentId ?? ""}>
          {!loaded ? (
            <p className="memory-note">{state.conn === "open" ? "Loading…" : "Waiting for the connection…"}</p>
          ) : !view ? (
            <p className="memory-note">No memory to show for this agent.</p>
          ) : (
            view.sections.map((section, i) => (
              <section key={`${section.key}:${section.title}:${i}`} className="memory-section" aria-label={section.title} data-section={section.key}>
                <h3 className="memory-section-head">
                  <span className="memory-section-title">{section.title}</span>
                  <span className="memory-count">{section.items.length}</span>
                </h3>
                {section.items.length === 0 ? (
                  <p className="memory-empty">Nothing here</p>
                ) : (
                  <ul className="memory-list">
                    {section.items.map((item) => (
                      <MemoryRow key={item.id} agentId={view.agentId} section={section} item={item} outgoing={latestFix(state.outbox, view.agentId, item.id)} now={now} />
                    ))}
                  </ul>
                )}
              </section>
            ))
          )}
        </div>
        <footer className="memory-foot">{loaded && view ? updatedLabel(view.updatedAt, now) : ""}</footer>
      </div>
    </div>,
    document.body
  );
}

export function MemoryDialog({ agents, narrow, now }: { agents: AgentView[]; narrow: boolean; now: number }) {
  const req = useSyncExternalStore(subscribe, () => request);
  if (!req) return null;
  return <Dialog key={req.seq} req={req} agents={agents} narrow={narrow} now={now} />;
}
