import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { client } from "../client.ts";
import { Markdown } from "../markdown.tsx";
import { clock } from "../time.ts";
import type { Message, SecretBody } from "../types.ts";
import { cls, prefersReducedMotion, safeUrl, SECRET_STATUS, type SecretDone } from "../util.ts";
import { CheckIcon, ExternalIcon, LockIcon } from "./icons.tsx";

const DELIVERY: Record<SecretBody["delivery"], string> = {
  file: "Kept out of chat, in a private file this agent’s commands can read for 24 hours",
  ref: "Stored securely, never shown to the agent"
};

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function askedBy(from: SecretBody["from"] | undefined): string {
  if (!from || from.kind === "agent") return "";
  const who = from.kind === "linked" ? "Linked thread" : "Sub-agent";
  const title = typeof from.title === "string" ? from.title.trim() : "";
  return title ? `${who} · ${title}` : who;
}

type View = "open" | "closing" | "done";
type Busy = "save" | "decline" | null;

export function SecretCard({ message, agentName, online }: { message: Message; agentName: string; online: boolean }) {
  const b = message.body as SecretBody;
  const pending = b.status === "pending";
  const [view, setView] = useState<View>(pending ? "open" : "done");
  const [busy, setBusy] = useState<Busy>(null);
  const [filled, setFilled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const bodies = useRef<HTMLDivElement>(null);
  const full = useRef<HTMLDivElement>(null);
  const done = useRef<HTMLDivElement>(null);
  const clickedAt = useRef(0);
  const alive = useRef(true);
  const url = safeUrl(b.url);
  const from = askedBy(b.from);
  const label = typeof b.label === "string" && b.label.trim() ? b.label.trim() : "Secret";

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (pending) {
      setView("open");
      return;
    }
    if (input.current) input.current.value = "";
    setFilled(false);
    setError(null);
    if (view !== "open") return;
    if (prefersReducedMotion()) {
      setView("done");
      return;
    }
    const wait = Math.max(0, clickedAt.current + 400 - Date.now());
    const t = setTimeout(() => setView("closing"), wait);
    return () => clearTimeout(t);
  }, [pending]);

  useEffect(() => {
    if (error && pending) input.current?.focus();
  }, [error]);

  useLayoutEffect(() => {
    const box = bodies.current;
    if (!box) return;
    if (view !== "closing") {
      box.style.height = "";
      box.style.transition = "";
      return;
    }
    const fromH = full.current?.offsetHeight ?? 0;
    const toH = done.current?.offsetHeight ?? 0;
    box.style.transition = "none";
    box.style.height = `${fromH}px`;
    void box.offsetHeight;
    box.style.transition = "height var(--d-collapse) var(--ease-standard)";
    box.style.height = `${toH}px`;
    const t = setTimeout(() => setView("done"), 340);
    return () => clearTimeout(t);
  }, [view]);

  const send = async (answer: "save" | "decline") => {
    if (busy || !pending || !online) return;
    const field = input.current;
    const value = answer === "save" ? (field?.value ?? "") : "";
    if (answer === "save" && !value.trim()) return;
    setError(null);
    setBusy(answer);
    clickedAt.current = Date.now();
    try {
      await client.answerSecret(message.agentId, message.id, answer, value);
      if (field) field.value = "";
      if (alive.current) setFilled(false);
      setTimeout(() => {
        if (alive.current) setBusy(null);
      }, 5000);
    } catch (err) {
      if (!alive.current) return;
      setBusy(null);
      setError(err instanceof Error && err.message ? err.message : "Not saved. Try again.");
    }
  };

  const locked = !!busy || view !== "open" || !pending;
  const status = SECRET_STATUS[b.status as SecretDone] ?? SECRET_STATUS.cancelled;

  return (
    <article className={cls("qcard scard", view !== "open" && "is-answered", `view-${view}`)} data-secret={message.id} data-status={b.status} aria-label={`Secret request from ${agentName}: ${label}`}>
      <div className="qcard-bodies" ref={bodies}>
        {view !== "done" && (
          <div className="qfull" ref={full} inert={view === "closing"} aria-hidden={view === "closing"}>
            <header className="qcard-head">
              <span className="qcard-kind scard-kind">
                <LockIcon size={11} strokeWidth={2.4} />
                Secret
              </span>
              <span className="qcard-task">{from}</span>
              <time className="qcard-time" dateTime={message.createdAt}>
                {clock(message.createdAt)}
              </time>
            </header>
            <div className="qcard-texts">
              <p className="qcard-question scard-label">{label}</p>
              {b.reason && <Markdown className="qcard-context" text={b.reason} />}
            </div>
            {url && (
              <div className="scard-links">
                <a className="btn-option scard-open" href={url} target="_blank" rel="noopener noreferrer">
                  <ExternalIcon size={14} />
                  Open {hostOf(url)}
                </a>
              </div>
            )}
            <div className="scard-form">
              <div className="scard-field">
                <input
                  ref={input}
                  type="text"
                  className="secret-input"
                  name={`crew-secret-${message.id}`}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  enterKeyHint="done"
                  data-1p-ignore
                  data-lpignore="true"
                  data-bwignore
                  placeholder={b.placeholder?.trim() || "Paste the secret"}
                  aria-label={label}
                  disabled={locked}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    void send("save");
                  }}
                  onInput={(e) => {
                    setFilled(e.currentTarget.value.trim().length > 0);
                    if (error) setError(null);
                  }}
                />
              </div>
              <div className="scard-actions">
                <button type="button" className={cls("btn-yes scard-save", b.status === "saved" && "is-done")} disabled={locked || !filled || !online} onClick={() => void send("save")}>
                  <span className="yes-label">{busy === "save" ? "Saving…" : "Save securely"}</span>
                  <svg className="yes-check" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                </button>
                <button type="button" className="scard-decline" disabled={locked || !online} onClick={() => void send("decline")}>
                  {busy === "decline" ? "Declining…" : "Decline"}
                </button>
              </div>
            </div>
            {error && (
              <p className="qcard-failed scard-error" role="alert">
                {error}
              </p>
            )}
            {!online && !busy && <p className="qcard-sending">No connection to Crew. You can save it when the connection is back.</p>}
            <p className="qcard-ifno scard-delivery">
              <LockIcon size={13} />
              <span>{DELIVERY[b.delivery] ?? DELIVERY.ref}</span>
            </p>
          </div>
        )}
        {view !== "open" && (
          <div className="qans scard-done" ref={done}>
            <div className="qcard-answer">
              <span className={cls("qans-check", b.status !== "saved" && "is-quiet")} aria-hidden="true">
                {b.status === "saved" ? <CheckIcon size={12} strokeWidth={2.4} /> : <LockIcon size={11} strokeWidth={2.2} />}
              </span>
              <span className="qans-text">
                <strong>{label}</strong> · {status}
              </span>
              {b.answeredAt && (
                <time className="qans-time" dateTime={b.answeredAt}>
                  {clock(b.answeredAt)}
                </time>
              )}
            </div>
          </div>
        )}
      </div>
    </article>
  );
}
