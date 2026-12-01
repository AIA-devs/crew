import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { callFromBody, type Outgoing } from "../client.ts";
import { linkify, Markdown } from "../markdown.tsx";
import { clock, dayKey, dayLabel, duration, parseTime } from "../time.ts";
import type { AgentView, CallView, Message, TextBody } from "../types.ts";
import { cls, t3Link } from "../util.ts";
import { Avatar } from "./Avatar.tsx";
import { ChevronIcon, MicIcon, PhoneInIcon, PhoneOutIcon } from "./icons.tsx";
import { QuestionCard } from "./QuestionCard.tsx";

function callStatusText(c: CallView, now: number): string {
  switch (c.status) {
    case "ringing":
      return "звонит…";
    case "active":
      return "идёт сейчас";
    case "missed":
      return "пропущен";
    case "declined":
      return "отклонён";
    default: {
      const start = parseTime(c.startedAt);
      const end = parseTime(c.endedAt) ?? (start !== null ? now : null);
      return start !== null && end !== null ? duration(end - start) : "завершён";
    }
  }
}

function CallRow({ message, call, agentName, now }: { message: Message; call: CallView; agentName: string; now: number }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [open]);
  const mine = call.direction === "in";
  const expandable = call.transcript.length > 0 || !!call.reason;
  const bad = call.status === "missed" || call.status === "declined";
  return (
    <div className={cls("row", mine ? "row-me" : "row-agent")} data-message={message.id}>
      <div ref={box} className={cls("callrow", `callrow-${call.status}`, open && "is-open")} data-call={call.id}>
        <button
          type="button"
          className="callrow-head"
          onClick={() => expandable && setOpen((v) => !v)}
          aria-expanded={expandable ? open : undefined}
          disabled={!expandable}
        >
          <span className={cls("callrow-icon", bad && "is-bad")}>{mine ? <PhoneOutIcon size={18} /> : <PhoneInIcon size={18} />}</span>
          <span className="callrow-text">
            <span className="callrow-label">{mine ? "Исходящий звонок" : "Входящий звонок"}</span>
            <span className={cls("callrow-status", bad && "is-bad")}>{callStatusText(call, now)}</span>
          </span>
          <time className="callrow-time" dateTime={call.startedAt}>
            {clock(call.startedAt)}
          </time>
          {expandable && <ChevronIcon size={16} className="callrow-chev" />}
        </button>
        {open && (
          <div className="callrow-body">
            {call.reason && (
              <p className="callrow-reason">
                <span>Повод:</span> {call.reason}
              </p>
            )}
            {call.transcript.map((l, i) => (
              <p key={i} className={cls("tline", `tline-${l.who}`)}>
                <span className="tline-who">{l.who === "andrei" ? "Ты" : agentName}</span>
                <span className="tline-text">{l.text}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Notice({ message }: { message: Message }) {
  const link = t3Link(message);
  return (
    <div className={cls("notice", link !== null && "notice-t3")} data-message={message.id}>
      <span className="notice-text">{linkify(String(message.body?.text ?? ""), `n${message.id}`)}</span>
      {link && (
        <a className="notice-btn" href={link} target="_blank" rel="noopener noreferrer">
          Открыть в T3
        </a>
      )}
    </div>
  );
}

function TextBubble({ message }: { message: Message }) {
  const b = (message.body ?? { text: "" }) as TextBody;
  const mine = message.role === "andrei";
  return (
    <div className={cls("row", mine ? "row-me" : "row-agent")} data-message={message.id}>
      <div className={cls("bubble", mine ? "bubble-me" : "bubble-agent")}>
        {b.via === "voice" && (
          <span className="via">
            <MicIcon size={13} />
            голосовое
          </span>
        )}
        {mine ? <div className="plain">{b.text}</div> : <Markdown text={b.text ?? ""} />}
        <time className="meta" dateTime={message.createdAt}>
          {clock(message.createdAt)}
        </time>
      </div>
    </div>
  );
}

function pendingStatus(item: Outgoing, online: boolean): string {
  if (item.ackedAt !== null) return item.kind === "voice" ? "распознаю…" : "доставлено";
  if (item.sentAt === null && !online) return "ждёт связи…";
  return "отправляется…";
}

function PendingBubble({ item, online, onRetry }: { item: Outgoing; online: boolean; onRetry: (clientId: string) => void }) {
  return (
    <div className="row row-me" data-pending={item.clientId} data-state={item.failed ? "failed" : item.ackedAt !== null ? "acked" : "sending"}>
      <div className={cls("bubble bubble-me is-pending", item.failed && "is-failed")}>
        {item.kind === "voice" ? (
          <span className="via">
            <MicIcon size={13} />
            голосовое
          </span>
        ) : (
          <div className="plain">{item.text}</div>
        )}
        {item.failed ? (
          <span className="meta meta-failed" role="alert">
            {item.error ? `не доставлено: ${item.error}` : "не доставлено"} ·{" "}
            <button type="button" className="link-btn" onClick={() => onRetry(item.clientId)}>
              Повторить
            </button>
          </span>
        ) : (
          <span className="meta">{pendingStatus(item, online)}</span>
        )}
      </div>
    </div>
  );
}

export function MessageList({
  agent,
  messages,
  outbox,
  calls,
  online,
  onAnswer,
  onVoiceAnswer,
  onRetry,
  scrollRequest,
  now
}: {
  agent: AgentView;
  messages: Message[];
  outbox: Outgoing[];
  calls: Record<string, CallView>;
  online: boolean;
  onAnswer: (questionId: string, value: string) => void;
  onVoiceAnswer: (questionId: string, data: ArrayBuffer, mime: string) => void;
  onRetry: (clientId: string) => void;
  scrollRequest: number;
  now: number;
}) {
  const pending = outbox.filter((o) => o.kind === "text" || (o.kind === "voice" && !o.questionId));
  const cardPending = (questionId: string): Outgoing | undefined => {
    let found: Outgoing | undefined;
    for (const o of outbox) if (o.questionId === questionId) found = o;
    return found;
  };
  const shown = messages.filter((m) => !(m.kind === "text" && m.body?.via === "call"));
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastAgent = useRef<string | null>(null);
  const seenMax = useRef(0);
  const lastRequest = useRef(scrollRequest);
  const [unseen, setUnseen] = useState<number | null>(null);
  const last = messages[messages.length - 1];
  const lastSig = last ? `${last.id}:${JSON.stringify(last.body).length}` : "";
  const maxId = shown.reduce((n, m) => Math.max(n, m.id), 0);

  const topOf = (el: HTMLElement, id: number): number | null => {
    const node = el.querySelector(`[data-message="${id}"]`);
    if (!node) return null;
    return node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 12;
  };

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const bottom = () => el.scrollHeight - el.clientHeight;
    if (lastAgent.current !== agent.id) {
      lastAgent.current = agent.id;
      seenMax.current = maxId;
      lastRequest.current = scrollRequest;
      stick.current = true;
      setUnseen(null);
      el.scrollTop = bottom();
      return;
    }
    const fresh = shown.filter((m) => m.id > seenMax.current);
    seenMax.current = Math.max(seenMax.current, maxId);
    if (lastRequest.current !== scrollRequest) {
      lastRequest.current = scrollRequest;
      stick.current = true;
      setUnseen(null);
      el.scrollTop = bottom();
      return;
    }
    const firstOther = fresh.find((m) => m.role !== "andrei");
    if (firstOther) {
      if (!stick.current) {
        setUnseen((u) => u ?? firstOther.id);
        return;
      }
      const top = topOf(el, firstOther.id);
      el.scrollTop = top === null ? bottom() : Math.min(bottom(), Math.max(0, top));
      stick.current = el.scrollTop >= bottom() - 4;
      return;
    }
    if (stick.current) el.scrollTop = bottom();
  }, [agent.id, maxId, lastSig, pending.length, scrollRequest]);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    stick.current = atBottom;
    if (atBottom && unseen !== null) setUnseen(null);
  };

  const jump = () => {
    const el = ref.current;
    if (!el || unseen === null) return;
    const top = topOf(el, unseen);
    setUnseen(null);
    if (top === null) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    el.scrollTop = Math.max(0, top);
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const items: ReactNode[] = [];
  let lastDay = "";
  for (const m of shown) {
    const dk = dayKey(m.createdAt);
    if (dk !== lastDay) {
      lastDay = dk;
      items.push(
        <div key={`d${dk}`} className="day-sep">
          <span>{dayLabel(m.createdAt, now)}</span>
        </div>
      );
    }
    if (m.kind === "notice" || m.role === "system") {
      items.push(<Notice key={m.id} message={m} />);
    } else if (m.kind === "question") {
      items.push(
        <div key={m.id} className="row row-card" data-message={m.id}>
          <QuestionCard
            message={m}
            pending={cardPending(m.body?.questionId)}
            online={online}
            onAnswer={(v) => onAnswer(m.body.questionId, v)}
            onVoice={(data, mime) => onVoiceAnswer(m.body.questionId, data, mime)}
            onRetry={onRetry}
          />
        </div>
      );
    } else if (m.kind === "call") {
      const fromBody = callFromBody(m);
      const c = fromBody ? (calls[fromBody.id] ?? fromBody) : null;
      if (c) items.push(<CallRow key={m.id} message={m} call={c} agentName={agent.name} now={now} />);
    } else {
      items.push(<TextBubble key={m.id} message={m} />);
    }
  }
  for (const p of pending) items.push(<PendingBubble key={p.clientId} item={p} online={online} onRetry={onRetry} />);

  return (
    <div className="messages-wrap">
      <div className="messages" ref={ref} onScroll={onScroll} role="log" aria-live="polite" aria-label={`Переписка с ${agent.name}`}>
        {shown.length === 0 && pending.length === 0 ? (
          <div className="chat-intro">
            <Avatar id={agent.id} name={agent.name} size={64} />
            <p className="chat-intro-name">{agent.name}</p>
            <p>Здесь будет переписка. Напиши, запиши голосовое или позвони.</p>
          </div>
        ) : (
          <div className="messages-inner">{items}</div>
        )}
      </div>
      {unseen !== null && (
        <button type="button" className="jump-new" onClick={jump}>
          ↓ новые сообщения
        </button>
      )}
    </div>
  );
}
