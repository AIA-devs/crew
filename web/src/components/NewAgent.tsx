import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { AGENT_AREA_MAX, AGENT_NAME_MAX, AGENT_PERSONA_MAX, agentNameValid, agentSlug, cleanAgentName } from "../agentSlug.ts";
import { randomLook, type Look } from "../brand/bird.ts";
import { client } from "../client.ts";
import { dayLabel } from "../time.ts";
import { toast } from "../toast.ts";
import type { ArchivedAgent } from "../types.ts";
import { cls } from "../util.ts";
import { Avatar } from "./Avatar.tsx";
import { CloseIcon } from "./icons.tsx";
import { LookPicker, LookStage, shuffledLook } from "./LookPicker.tsx";

const COUNT_FROM = 0.8;
const DEFAULT_DIR = "~/projects";

function folderOf(projectsDir: string, slug: string): string {
  const dir = projectsDir.replace(/\/+$/, "");
  return dir ? `${dir}/${slug}` : `/${slug}`;
}

type Request = { seq: number; opener: HTMLElement | null };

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

export function openNewAgent(opener: HTMLElement | null = null): void {
  request = { seq: ++seq, opener };
  emit();
}

export function closeNewAgent(): void {
  if (!request) return;
  request = null;
  emit();
}

export function useNewAgentOpen(): boolean {
  return useSyncExternalStore(subscribe, () => request !== null);
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function trapTab(e: ReactKeyboardEvent<HTMLElement>, root: HTMLElement | null): void {
  if (e.key !== "Tab" || !root) return;
  const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.tabIndex >= 0 && (el.offsetParent !== null || el === document.activeElement));
  if (items.length === 0) {
    e.preventDefault();
    root.focus();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || active === root || !root.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || !root.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}

function Counter({ length, max }: { length: number; max: number }) {
  if (length < max * COUNT_FROM) return null;
  return (
    <span className={cls("pf-field-count", length >= max && "is-full")} aria-live="polite">
      {length} / {max}
    </span>
  );
}

function useScrollEdges(): [(el: HTMLDivElement | null) => void, { above: boolean; below: boolean }] {
  const [edges, setEdges] = useState({ above: false, below: false });
  const cleanup = useRef<(() => void) | null>(null);
  const attach = useCallback((el: HTMLDivElement | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (!el) return;
    const measure = () => {
      const above = el.scrollTop > 1;
      const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      setEdges((e) => (e.above === above && e.below === below ? e : { above, below }));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    const mo = new MutationObserver(() => {
      for (const child of Array.from(el.children)) ro.observe(child);
      measure();
    });
    mo.observe(el, { childList: true });
    el.addEventListener("scroll", measure, { passive: true });
    measure();
    cleanup.current = () => {
      ro.disconnect();
      mo.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, []);
  return [attach, edges];
}

function ArchivedRow({ agent, now }: { agent: ArchivedAgent; now: number }) {
  const [pending, setPending] = useState(false);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    []
  );
  const day = dayLabel(agent.archivedAt, now);
  const when = day ? `archived ${day === "Today" || day === "Yesterday" ? day.toLowerCase() : day}` : "archived";
  const restore = () => {
    if (pending) return;
    setPending(true);
    client.restoreAgent(agent.id).then(
      () => {
        toast(`${agent.name} is back in the list.`);
        if (alive.current) setPending(false);
      },
      (err: Error) => {
        toast(err.message);
        if (alive.current) setPending(false);
      }
    );
  };
  return (
    <li className="na-archived-row" data-archived={agent.id}>
      <Avatar id={agent.id} name={agent.name} look={agent.look} size={36} />
      <span className="na-archived-text">
        <span className="na-archived-name">{agent.name}</span>
        <span className="na-archived-when">{when}</span>
      </span>
      <button type="button" className={cls("form-btn", pending && "is-pending")} onClick={restore} disabled={pending} aria-label={`Restore ${agent.name}`} aria-busy={pending || undefined}>
        {pending ? "Restoring…" : "Restore"}
      </button>
    </li>
  );
}

function Dialog({ req, narrow, now, onCreated }: { req: Request; narrow: boolean; now: number; onCreated: (agentId: string) => void }) {
  const archived = useSyncExternalStore(client.subscribe, () => client.getState().archived);
  const info = useSyncExternalStore(client.subscribe, () => client.getState().newAgent);
  const [look, setLook] = useState<Look>(() => randomLook());
  const [name, setName] = useState("");
  const [area, setArea] = useState("");
  const [persona, setPersona] = useState("");
  const [voiceChat, setVoiceChat] = useState(false);
  const [threadUrl, setThreadUrl] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panel = useRef<HTMLFormElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const [scrollRef, edges] = useScrollEdges();
  const title = useId();
  const folderId = useId();
  const nameId = useId();
  const errorId = useId();
  const folded = cleanAgentName(name);
  const slug = agentSlug(folded);
  const dir = info?.projectsDir || DEFAULT_DIR;
  const voiceMode = info?.voiceChats === true && voiceChat;
  const sourceThreadUrl = voiceMode ? threadUrl.trim() : "";
  const ready = agentNameValid(folded) && slug.length > 0 && (voiceMode || area.trim().length > 0);

  useLayoutEffect(() => {
    nameField.current?.focus({ preventScroll: true });
    const opener = req.opener;
    return () => {
      alive.current = false;
      const target = opener && document.contains(opener) ? opener : null;
      target?.focus({ preventScroll: true });
    };
  }, []);

  const close = () => closeNewAgent();

  const onKey = (e: ReactKeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing) {
      e.preventDefault();
      close();
      return;
    }
    trapTab(e, panel.current);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (pending || !ready) return;
    setPending(true);
    setError(null);
    const text = persona.trim();
    const purpose = area.trim() || "Discuss ideas and help me think through tasks in voice calls.";
    client.createAgent(folded, look, purpose, text || null, sourceThreadUrl).then(
      (agentId) => {
        if (!alive.current) return;
        closeNewAgent();
        onCreated(agentId);
      },
      (err: Error) => {
        if (!alive.current) return;
        setPending(false);
        setError(err.message);
      }
    );
  };

  const folderLine = name.trim() === "" ? `Folder: ${folderOf(dir, "marketing")}` : slug ? `Folder: ${folderOf(dir, slug)}` : "The name needs a letter or a digit.";

  return createPortal(
    <div
      className={cls("memory-layer", "na-layer")}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <form
        ref={panel}
        className={cls("memory-dialog", "na-dialog", narrow && "is-phone")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title}
        aria-busy={pending || undefined}
        data-above={edges.above ? "" : undefined}
        data-below={edges.below ? "" : undefined}
        tabIndex={-1}
        onKeyDown={onKey}
        onSubmit={submit}
        noValidate
      >
        <header className="memory-head">
          <h2 className="memory-title" id={title}>
            New agent
          </h2>
          <button type="button" className="icon-btn small" onClick={close} aria-label="Close" title="Close (Esc)">
            <CloseIcon size={18} />
          </button>
        </header>
        <div className="na-scroll" ref={scrollRef}>
          <LookStage look={look} size={narrow ? 136 : 128} disabled={pending} onShuffle={() => setLook((l) => shuffledLook(l))} />
          <div className="na-fields">
            {info?.voiceChats && (
              <label>
                <input type="checkbox" checked={voiceChat} disabled={pending} onChange={(e) => {
                  setVoiceChat(e.target.checked);
                  setError(null);
                }} /> Voice chat
              </label>
            )}
            {voiceMode && (
              <label className="pf-field">
                <span className="pf-field-label">T3 Code thread link <span className="na-optional">optional</span></span>
                <input
                  className="pf-field-input"
                  type="url"
                  placeholder="https://app.t3.codes/threads/…"
                  value={threadUrl}
                  maxLength={2048}
                  readOnly={pending}
                  onChange={(e) => {
                    setThreadUrl(e.target.value);
                    setError(null);
                  }}
                />
                <span className="na-folder">Use Copy Thread in T3 Code on the same server. Crew opens a separate copy for the conversation.</span>
              </label>
            )}
            <div className="pf-field">
              <label className="pf-field-label" htmlFor={nameId}>
                Name
              </label>
              <input
                ref={nameField}
                id={nameId}
                type="text"
                className="pf-field-input"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
                maxLength={AGENT_NAME_MAX}
                placeholder="Marketing"
                readOnly={pending}
                autoComplete="off"
                spellCheck={false}
                aria-describedby={sourceThreadUrl ? undefined : folderId}
                aria-invalid={name.trim() !== "" && !slug ? true : undefined}
              />
              {!sourceThreadUrl && <span className={cls("na-folder", name.trim() === "" && "is-example", name.trim() !== "" && !slug && "is-warn")} id={folderId}>
                {folderLine}
              </span>}
            </div>
            <div className="na-look" role="group" aria-label="Look">
              <span className="pf-field-label">Look</span>
              <LookPicker look={look} disabled={pending} onChange={setLook} />
            </div>
            <label className="pf-field">
              <span className="pf-field-label">What it does{voiceMode && <span className="na-optional"> optional</span>}</span>
              <textarea
                className="pf-field-input pf-field-area"
                value={area}
                onChange={(e) => {
                  setArea(e.target.value);
                  setError(null);
                }}
                maxLength={AGENT_AREA_MAX}
                rows={narrow ? 5 : 4}
                placeholder="Its area in your words: what it looks after, where, what matters"
                readOnly={pending}
                required={!voiceMode}
              />
              <Counter length={area.length} max={AGENT_AREA_MAX} />
            </label>
            <label className="pf-field">
              <span className="pf-field-label">
                Character <span className="na-optional">optional</span>
              </span>
              <textarea
                className="pf-field-input pf-field-area na-persona"
                value={persona}
                onChange={(e) => setPersona(e.target.value)}
                maxLength={AGENT_PERSONA_MAX}
                rows={narrow ? 4 : 3}
                placeholder="A few traits, for fun: how it talks, what it’s like"
                readOnly={pending}
              />
              <Counter length={persona.length} max={AGENT_PERSONA_MAX} />
            </label>
          </div>
          {archived.length > 0 && (
            <section className="na-archived" aria-labelledby={`${title}-archived`}>
              <h3 className="na-archived-title" id={`${title}-archived`}>
                Archived
              </h3>
              <ul className="na-archived-list">
                {archived.map((a) => (
                  <ArchivedRow key={a.id} agent={a} now={now} />
                ))}
              </ul>
            </section>
          )}
        </div>
        <footer className="na-foot">
          {error && (
            <p className="na-error" role="alert" id={errorId}>
              {error}
            </p>
          )}
          <div className="na-actions">
            <button type="button" className="form-btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" className={cls("form-btn", "primary", pending && "is-pending")} disabled={!ready || pending} aria-describedby={error ? errorId : undefined}>
              {pending ? "Creating…" : "Create"}
            </button>
          </div>
        </footer>
      </form>
    </div>,
    document.body
  );
}

export function NewAgentDialog({ narrow, now, onCreated }: { narrow: boolean; now: number; onCreated: (agentId: string) => void }) {
  const req = useSyncExternalStore(subscribe, () => request);
  if (!req) return null;
  return <Dialog key={req.seq} req={req} narrow={narrow} now={now} onCreated={onCreated} />;
}
