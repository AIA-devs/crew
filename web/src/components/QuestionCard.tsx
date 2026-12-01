import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { calls } from "../callSession.ts";
import type { Outgoing } from "../client.ts";
import { Markdown } from "../markdown.tsx";
import { clock } from "../time.ts";
import type { Message, QuestionBody } from "../types.ts";
import { cls, isYesAnswer, plainText, prefersReducedMotion, truncate } from "../util.ts";
import { recorder, useRecorder } from "../voiceRecorder.ts";
import { LevelBars, RecTimer } from "./Composer.tsx";
import { ArrowUpIcon, CheckIcon, ClockIcon, CloseIcon, MicIcon } from "./icons.tsx";

function chosen(value: string): string {
  return value.trim().toLowerCase() === "yes" ? "Yes" : value.trim();
}

function pendingText(p: Outgoing, online: boolean): string {
  if (p.kind === "voice") return p.ackedAt !== null ? "Recognizing the voice answer…" : online ? "Sending the voice answer…" : "The voice answer will be sent when the connection is back";
  const label = `“${truncate(chosen(p.text), 60)}”`;
  if (p.ackedAt !== null) return `Answer ${label} delivered…`;
  return online ? `Sending answer ${label}…` : `Answer ${label} will be sent when the connection is back`;
}

function norm(value: string): string {
  return value.trim().toLowerCase().replace(/[.!…]+$/u, "").trim();
}

function duplicatesYes(option: string, recommendation: string): boolean {
  const o = norm(option);
  return o === "да" || o === "yes" || (!!recommendation && o === norm(recommendation));
}

type View = "open" | "closing" | "answered";

export function QuestionCard({
  message,
  agentName,
  pending,
  online,
  onAnswer,
  onVoice,
  onRetry
}: {
  message: Message;
  agentName: string;
  pending: Outgoing | undefined;
  online: boolean;
  onAnswer: (value: string) => void;
  onVoice: (data: ArrayBuffer, mime: string) => void;
  onRetry: (clientId: string) => void;
}) {
  const b = message.body as QuestionBody;
  const [text, setText] = useState("");
  const [typing, setTyping] = useState(false);
  const rec = useRecorder();
  const session = useSyncExternalStore(calls.subscribe, calls.getState);
  const owner = `question:${message.agentId}:${b.questionId}`;
  const mine = rec?.owner === owner ? rec : null;
  const voiceRef = useRef(onVoice);
  voiceRef.current = onVoice;
  const answered = b.status === "answered";
  const failed = !!pending?.failed && !answered;
  const busy = !!pending && !pending.failed && !answered;
  const picked = busy && pending?.kind === "answer" ? pending.text : null;
  const options = (b.options ?? []).filter((o) => typeof o === "string" && o.trim() && !(b.recommendation && duplicatesYes(o, b.recommendation)));
  const questionText = truncate(plainText(b.question ?? ""), 120);
  const [view, setView] = useState<View>(answered ? "answered" : "open");
  const clickedAt = useRef(0);
  const bodies = useRef<HTMLDivElement>(null);
  const full = useRef<HTMLDivElement>(null);
  const done = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!answered) {
      setView("open");
      return;
    }
    if (view !== "open") return;
    if (prefersReducedMotion()) {
      setView("answered");
      return;
    }
    const wait = Math.max(0, clickedAt.current + 420 - Date.now());
    const t = setTimeout(() => setView("closing"), wait);
    return () => clearTimeout(t);
  }, [answered]);

  useLayoutEffect(() => {
    const box = bodies.current;
    if (!box) return;
    if (view !== "closing") {
      box.style.height = "";
      box.style.transition = "";
      return;
    }
    const from = full.current?.offsetHeight ?? 0;
    const to = done.current?.offsetHeight ?? 0;
    box.style.transition = "none";
    box.style.height = `${from}px`;
    void box.offsetHeight;
    box.style.transition = "height var(--d-collapse) var(--ease-standard)";
    box.style.height = `${to}px`;
    const t = setTimeout(() => setView("answered"), 340);
    return () => clearTimeout(t);
  }, [view]);

  useEffect(() => {
    if (typing) input.current?.focus();
  }, [typing]);

  const answer = (value: string) => {
    if (busy) return;
    clickedAt.current = Date.now();
    onAnswer(value);
  };

  const submitText = () => {
    const t = text.trim();
    if (!t || busy) return;
    answer(t);
    setText("");
  };

  const stopRec = async () => {
    const out = await recorder.stop(owner);
    if (out) {
      clickedAt.current = Date.now();
      voiceRef.current(out.data, out.mime);
    }
  };

  const startRec = () => void recorder.start(owner, () => void stopRec());

  const yesAnswer = isYesAnswer(b.answer);
  const answerLabel = yesAnswer ? "Yes" : (b.answer ?? "").trim();
  const note = yesAnswer && b.recommendation ? plainText(b.recommendation) : "";
  const hasText = text.trim().length > 0;

  return (
    <article
      className={cls("qcard", b.urgent && view !== "answered" && "is-urgent", view !== "open" && "is-answered", busy && "is-busy", `view-${view}`)}
      data-question={b.questionId}
      data-status={b.status}
      aria-label={`Question from ${agentName}: ${questionText}`}
    >
      <header className="qcard-head">
        <span className={cls("qcard-kind", b.urgent && "is-urgent")}>{b.urgent ? "Urgent" : "Question"}</span>
        <span className="qcard-task">{b.task}</span>
        <time className="qcard-time" dateTime={message.createdAt}>
          {clock(message.createdAt)}
        </time>
      </header>
      <div className="qcard-bodies" ref={bodies}>
        {view !== "answered" && (
          <div className="qfull" ref={full} inert={view === "closing"} aria-hidden={view === "closing"}>
            <div className="qcard-texts">
              {b.context && <Markdown className="qcard-context" text={b.context} />}
              <Markdown className="qcard-question" text={b.question} />
            </div>
            {b.recommendation && (
              <div className="qcard-rec">
                <div className="qcard-rec-text">
                  <span className="qcard-label">Recommended</span>
                  <Markdown text={b.recommendation} />
                </div>
                <button
                  type="button"
                  className={cls("btn-yes", (picked === "yes" || (view === "closing" && yesAnswer)) && "is-done")}
                  disabled={busy || !!mine || view !== "open"}
                  onClick={() => answer("yes")}
                  aria-label={`Yes — ${questionText}`}
                  title="Yes, as recommended"
                >
                  <span className="yes-label">Yes</span>
                  <svg className="yes-check" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                </button>
              </div>
            )}
            <div className="qcard-options" role="group" aria-label="Options">
              {options.map((o) => (
                <button key={o} type="button" className={cls("btn-option", picked === o && "is-chosen")} disabled={busy || !!mine || view !== "open"} onClick={() => answer(o)}>
                  {o}
                </button>
              ))}
              <button type="button" className={cls("btn-option chip", "chip-voice")} onClick={startRec} disabled={busy || !!session || !!mine || view !== "open"}>
                <MicIcon size={15} />
                Voice
              </button>
              <button type="button" className={cls("btn-option chip", "chip-type", typing && "is-on")} onClick={() => setTyping((v) => !v)} disabled={busy || !!mine || view !== "open"} aria-expanded={typing}>
                Type a reply
              </button>
            </div>
            {view === "open" &&
              (mine ? (
                <div className="qcard-recording recording" role="status">
                  <button type="button" className="round-btn cancel-btn" onClick={() => recorder.cancel(owner)} aria-label="Cancel the voice answer" title="Cancel">
                    <CloseIcon size={16} />
                  </button>
                  <span className="rec-dot" aria-hidden="true" />
                  <RecTimer since={mine.since} />
                  {mine.since === null ? <span className="rec-hint">Turning on the microphone…</span> : <LevelBars active count={60} />}
                  <button type="button" className="round-btn send-btn" onClick={() => void stopRec()} disabled={mine.since === null} aria-label="Send voice answer" title="Send voice answer">
                    <ArrowUpIcon size={18} />
                  </button>
                </div>
              ) : (
                <form
                  className={cls("qcard-free", typing && "is-typing", hasText && "has-text")}
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitText();
                  }}
                >
                  <input ref={input} type="text" value={text} onChange={(e) => setText(e.target.value)} placeholder="Reply in your own words" aria-label="Reply in your own words" disabled={busy} />
                  <span className="swap">
                    <button type="button" className="round-btn mic-btn" onClick={startRec} disabled={busy || !!session} aria-label="Answer by voice" title="Answer by voice" tabIndex={hasText ? -1 : 0}>
                      <MicIcon size={18} />
                    </button>
                    <button type="submit" className="round-btn send-btn" disabled={busy || !hasText} aria-label="Send reply" title="Send reply" tabIndex={hasText ? 0 : -1}>
                      <ArrowUpIcon size={16} />
                    </button>
                  </span>
                </form>
              ))}
            {busy && pending && <p className="qcard-sending">{pendingText(pending, online)}</p>}
            {failed && pending && (
              <p className="qcard-failed" role="alert">
                {pending.kind === "voice" ? "The voice answer wasn’t delivered" : `Answer “${truncate(chosen(pending.text), 60)}” wasn’t delivered`}
                {pending.error ? `: ${pending.error}` : ""}
                {" · "}
                <button type="button" className="link-btn" onClick={() => onRetry(pending.clientId)}>
                  Retry
                </button>
              </p>
            )}
            {b.ifNoAnswer && (
              <p className="qcard-ifno">
                <ClockIcon size={13} />
                <span>
                  <strong>If no answer:</strong> {b.ifNoAnswer}
                </span>
              </p>
            )}
          </div>
        )}
        {view !== "open" && (
          <div className="qans" ref={done}>
            <p className="qans-question">{plainText(b.question ?? "")}</p>
            <div className="qcard-answer">
              <span className="qans-check" aria-hidden="true">
                <CheckIcon size={12} strokeWidth={2.4} />
              </span>
              <span className="qans-text">
                You answered <strong>{answerLabel}</strong>
              </span>
              {b.answeredAt && (
                <time className="qans-time" dateTime={b.answeredAt}>
                  {clock(b.answeredAt)}
                </time>
              )}
            </div>
            {note && <p className="qans-note">{note}</p>}
          </div>
        )}
      </div>
    </article>
  );
}
