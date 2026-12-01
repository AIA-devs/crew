import { useRef, useState, useSyncExternalStore } from "react";
import { calls } from "../callSession.ts";
import type { Outgoing } from "../client.ts";
import { Markdown } from "../markdown.tsx";
import { clock } from "../time.ts";
import type { Message, QuestionBody } from "../types.ts";
import { cls, plainText, truncate } from "../util.ts";
import { recorder, useRecorder } from "../voiceRecorder.ts";
import { RecTimer } from "./Composer.tsx";
import { CheckIcon, CloseIcon, MicIcon, SendIcon } from "./icons.tsx";

function answerLabel(answer: string | undefined): string {
  const a = (answer ?? "").trim();
  if (!a || a === "yes" || /^да\s*[—-]\s*принимаю рекомендацию/i.test(a)) return "Да, как рекомендовано";
  return a;
}

function chosen(value: string): string {
  return value.trim().toLowerCase() === "yes" ? "Да" : value.trim();
}

function pendingText(p: Outgoing, online: boolean): string {
  if (p.kind === "voice") return p.ackedAt !== null ? "Распознаю голосовой ответ…" : online ? "Отправляю голосовой ответ…" : "Голосовой ответ ждёт связи…";
  const label = `«${chosen(p.text)}»`;
  if (p.ackedAt !== null) return `Ответ ${label} доставлен…`;
  return online ? `Отправляю ответ ${label}…` : `Ответ ${label} ждёт связи — отправлю, как только появится`;
}

function norm(value: string): string {
  return value.trim().toLowerCase().replace(/[.!…]+$/u, "").trim();
}

function duplicatesYes(option: string, recommendation: string): boolean {
  const o = norm(option);
  return o === "да" || o === "yes" || (!!recommendation && o === norm(recommendation));
}

export function QuestionCard({
  message,
  pending,
  online,
  onAnswer,
  onVoice,
  onRetry
}: {
  message: Message;
  pending: Outgoing | undefined;
  online: boolean;
  onAnswer: (value: string) => void;
  onVoice: (data: ArrayBuffer, mime: string) => void;
  onRetry: (clientId: string) => void;
}) {
  const b = message.body as QuestionBody;
  const [text, setText] = useState("");
  const rec = useRecorder();
  const session = useSyncExternalStore(calls.subscribe, calls.getState);
  const owner = `question:${message.agentId}:${b.questionId}`;
  const mine = rec?.owner === owner ? rec : null;
  const voiceRef = useRef(onVoice);
  voiceRef.current = onVoice;
  const answered = b.status === "answered";
  const failed = !!pending?.failed && !answered;
  const busy = !!pending && !pending.failed && !answered;
  const options = (b.options ?? []).filter((o) => typeof o === "string" && o.trim() && !(b.recommendation && duplicatesYes(o, b.recommendation)));
  const questionText = truncate(plainText(b.question ?? ""), 120);

  const submitText = () => {
    const t = text.trim();
    if (!t || busy) return;
    onAnswer(t);
    setText("");
  };

  const stopRec = async () => {
    const out = await recorder.stop(owner);
    if (out) voiceRef.current(out.data, out.mime);
  };

  return (
    <article
      className={cls("qcard", b.urgent && "is-urgent", answered && "is-answered", busy && "is-busy")}
      data-question={b.questionId}
      data-status={b.status}
    >
      <header className="qcard-head">
        <span className={cls("qcard-kind", b.urgent && "is-urgent")}>{b.urgent ? "Срочно" : "Вопрос"}</span>
        <span className="qcard-task">{b.task}</span>
        <time className="qcard-time" dateTime={message.createdAt}>
          {clock(message.createdAt)}
        </time>
      </header>
      {b.context && <Markdown className="qcard-context" text={b.context} />}
      <Markdown className="qcard-question" text={b.question} />
      {b.recommendation && (
        <div className={cls("qcard-rec", answered && "is-past")}>
          <div className="qcard-rec-text">
            <span className="qcard-label">{answered ? "Рекомендация" : "Рекомендую"}</span>
            <Markdown text={b.recommendation} />
          </div>
          {!answered && (
            <button
              type="button"
              className="btn-yes"
              disabled={busy || !!mine}
              onClick={() => onAnswer("yes")}
              aria-label={`Да — ${questionText}`}
              title="Да, как рекомендовано"
            >
              Да
            </button>
          )}
        </div>
      )}
      {!answered && options.length > 0 && (
        <div className="qcard-options" role="group" aria-label="Варианты">
          {options.map((o) => (
            <button key={o} type="button" className="btn-option" disabled={busy || !!mine} onClick={() => onAnswer(o)}>
              {o}
            </button>
          ))}
        </div>
      )}
      {!answered &&
        (mine ? (
          <div className="qcard-recording recording" role="status">
            <button type="button" className="icon-btn" onClick={() => recorder.cancel(owner)} aria-label="Отменить голосовой ответ" title="Отменить">
              <CloseIcon />
            </button>
            <span className="rec-dot" aria-hidden="true" />
            <RecTimer since={mine.since} />
            <span className="rec-hint">{mine.since === null ? "Включаю микрофон…" : "Говори ответ"}</span>
            <button
              type="button"
              className="action-btn mic-btn is-recording"
              onClick={() => void stopRec()}
              disabled={mine.since === null}
              aria-label="Отправить голосовой ответ"
              title="Отправить голосовой ответ"
            >
              <SendIcon />
            </button>
          </div>
        ) : (
          <form
            className="qcard-free"
            onSubmit={(e) => {
              e.preventDefault();
              submitText();
            }}
          >
            <input
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Свой ответ…"
              aria-label="Ответ своими словами"
              disabled={busy}
            />
            <button
              type="button"
              className="icon-btn qcard-mic"
              onClick={() => void recorder.start(owner, () => void stopRec())}
              disabled={busy || !!session}
              aria-label="Ответить голосом"
              title="Ответить голосом"
            >
              <MicIcon />
            </button>
            <button type="submit" className="btn-plain" disabled={busy || !text.trim()}>
              Ответить
            </button>
          </form>
        ))}
      {busy && pending && <p className="qcard-sending">{pendingText(pending, online)}</p>}
      {failed && pending && (
        <p className="qcard-failed" role="alert">
          {pending.kind === "voice" ? "Голосовой ответ не доставлен" : `Ответ «${answerLabel(pending.text)}» не доставлен`}
          {pending.error ? `: ${pending.error}` : ""}
          {" · "}
          <button type="button" className="link-btn" onClick={() => onRetry(pending.clientId)}>
            Повторить
          </button>
        </p>
      )}
      {answered && (
        <div className="qcard-answer">
          <CheckIcon size={18} />
          <span>
            Твой ответ: <strong>{answerLabel(b.answer)}</strong>
          </span>
          {b.answeredAt && <time dateTime={b.answeredAt}>{clock(b.answeredAt)}</time>}
        </div>
      )}
      {!answered && b.ifNoAnswer && (
        <p className="qcard-ifno">
          <span>Если не ответишь:</span> {b.ifNoAnswer}
        </p>
      )}
    </article>
  );
}
