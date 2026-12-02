import type { ReactNode } from "react";
import { client, type ConnState, type Outgoing } from "../client.ts";
import { ageLabel, clock } from "../time.ts";
import type { AgentView, CallBody, InboxItem, InboxKind, Message } from "../types.ts";
import { cls, inboxSummary, safeUrl } from "../util.ts";
import { useDonePending, useLeavingRows, type Row } from "./Agenda.tsx";
import { Avatar } from "./Avatar.tsx";
import { CheckIcon, ChevronLeftIcon, InboxIcon, PhoneIcon, PhoneInIcon, PhoneOutIcon } from "./icons.tsx";
import { NoticeBody } from "./MessageList.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { SecretCard } from "./SecretCard.tsx";
import { ConnIndicator } from "./Sidebar.tsx";
import { messageTick } from "../ticks.ts";

type SectionKey = "answer" | "calls" | "agenda";

const SECTION_OF: Record<InboxKind, SectionKey> = { question: "answer", secret: "answer", prompt: "answer", "missed-call": "calls", agenda: "agenda" };

const SECTIONS: { key: SectionKey; title: string }[] = [
  { key: "answer", title: "Needs an answer" },
  { key: "calls", title: "Missed calls" },
  { key: "agenda", title: "To discuss" }
];

export function InboxGlyph({ size }: { size: number }) {
  return (
    <span className="inbox-icon" style={{ width: size, height: size }} aria-hidden="true">
      <InboxIcon size={Math.round(size * 0.45)} strokeWidth={2} />
    </span>
  );
}

function latest(messages: Message[] | undefined, fallback: Message | undefined): Message | undefined {
  if (!fallback) return undefined;
  return messages?.find((m) => m.id === fallback.id) ?? fallback;
}

type Actions = {
  online: boolean;
  callBusy: (agentId: string) => boolean;
  onOpenChat: (agentId: string, read?: boolean) => void;
  onCall: (agentId: string, from: Element | null, read?: boolean) => void;
};

function MissedCall({ message, agent, actions }: { message: Message; agent: AgentView | undefined; actions: Actions }) {
  const b = (message.body ?? {}) as CallBody;
  const reason = typeof b.reason === "string" ? b.reason.trim() : "";
  const name = agent?.name ?? message.agentId;
  return (
    <div className="inbox-card inbox-call">
      <div className="inbox-call-head">
        <span className="callrow-icon is-bad" aria-hidden="true">
          {b.direction === "in" ? <PhoneOutIcon size={18} /> : <PhoneInIcon size={18} />}
        </span>
        <span className="inbox-call-text">
          <span className="callrow-label">Missed call</span>
          <span className="inbox-call-meta">
            <time dateTime={b.startedAt ?? message.createdAt}>{clock(b.startedAt ?? message.createdAt)}</time>
            {reason && <span> · {reason}</span>}
          </span>
        </span>
      </div>
      <div className="inbox-actions">
        <button type="button" className="btn-option inbox-call-btn" onClick={(e) => actions.onCall(message.agentId, e.currentTarget, true)} disabled={actions.callBusy(message.agentId)} aria-label={`Call ${name} back`}>
          <PhoneIcon size={14} strokeWidth={2} />
          Call back
        </button>
        <button type="button" className="btn-option" onClick={() => actions.onOpenChat(message.agentId, true)} aria-label={`Open the chat with ${name}`}>
          Open chat
        </button>
      </div>
    </div>
  );
}

function AgendaCard({ item, agent, pending, onDone, actions }: { item: InboxItem; agent: AgentView | undefined; pending: boolean; onDone: () => void; actions: Actions }) {
  const text = item.agenda?.text ?? "";
  const name = agent?.name ?? item.agentId;
  return (
    <div className={cls("inbox-card inbox-agenda", pending && "is-pending")}>
      <p className="inbox-agenda-text">{text}</p>
      <div className="inbox-actions">
        <button type="button" className="btn-option inbox-call-btn" onClick={(e) => actions.onCall(item.agentId, e.currentTarget)} disabled={actions.callBusy(item.agentId)} aria-label={`Call ${name}`}>
          <PhoneIcon size={14} strokeWidth={2} />
          Call
        </button>
        <button type="button" className="btn-option" onClick={() => actions.onOpenChat(item.agentId)} aria-label={`Open the chat with ${name}`}>
          Open chat
        </button>
        <button type="button" className="btn-option inbox-done" onClick={onDone} disabled={pending} aria-busy={pending || undefined} aria-label={`Done: ${text}`} title="Discussed: remove from the list">
          <span className="inbox-done-check" aria-hidden="true">
            <CheckIcon size={12} strokeWidth={2.6} />
          </span>
          Done
        </button>
      </div>
    </div>
  );
}

function questionPending(outbox: Outgoing[], agentId: string, questionId: string): Outgoing | undefined {
  let found: Outgoing | undefined;
  for (const o of outbox) if (o.agentId === agentId && o.questionId === questionId) found = o;
  return found;
}

function ItemBody({
  item,
  agent,
  messages,
  outbox,
  pendingDone,
  onDone,
  actions
}: {
  item: InboxItem;
  agent: AgentView | undefined;
  messages: Message[] | undefined;
  outbox: Outgoing[];
  pendingDone: boolean;
  onDone: () => void;
  actions: Actions;
}) {
  const name = agent?.name ?? item.agentId;
  if (item.kind === "question" || item.kind === "secret") {
    const m = latest(messages, item.message);
    if (!m) return null;
    if (item.kind === "secret") return <SecretCard message={m} agentName={name} online={actions.online} />;
    const qid = String(m.body?.questionId ?? "");
    return (
      <QuestionCard
        message={m}
        agentName={name}
        pending={questionPending(outbox, m.agentId, qid)}
        tick={agent ? messageTick(m, agent) : null}
        online={actions.online}
        onAnswer={(value) => client.answer(m.agentId, qid, value)}
        onVoice={(data, mime) => client.sendVoice(m.agentId, mime, data, qid)}
        onRetry={(clientId) => client.retry(clientId)}
      />
    );
  }
  if (item.kind === "prompt") {
    const p = item.prompt;
    if (!p) return null;
    return (
      <div className="notice notice-t3 inbox-notice">
        <NoticeBody text={p.text} link={safeUrl(p.link) ?? ""} keyPrefix={`i${item.id}`} />
      </div>
    );
  }
  if (item.kind === "missed-call") {
    const m = latest(messages, item.message);
    return m ? <MissedCall message={m} agent={agent} actions={actions} /> : null;
  }
  return <AgendaCard item={item} agent={agent} pending={pendingDone} onDone={onDone} actions={actions} />;
}

export function InboxPane({
  items,
  agents,
  messages,
  outbox,
  conn,
  now,
  narrow,
  callBusy,
  onBack,
  onOpenChat,
  onCall
}: {
  items: InboxItem[];
  agents: AgentView[];
  messages: Record<string, Message[]>;
  outbox: Outgoing[];
  conn: ConnState;
  now: number;
  narrow: boolean;
  callBusy: (agentId: string) => boolean;
  onBack: () => void;
  onOpenChat: (agentId: string, read?: boolean) => void;
  onCall: (agentId: string, from: Element | null, read?: boolean) => void;
}) {
  const rows = useLeavingRows(items);
  const agendaIds = items.filter((i) => i.kind === "agenda").map((i) => i.id);
  const { pending, mark } = useDonePending(agendaIds);
  const summary = inboxSummary(items);
  const actions: Actions = { online: conn === "open", callBusy, onOpenChat, onCall };
  const byAgent = new Map(agents.map((a) => [a.id, a]));

  const renderRow = ({ item, leaving }: Row<InboxItem>): ReactNode => {
    const agent = byAgent.get(item.agentId);
    const name = agent?.name ?? item.agentId;
    const done = () => {
      const agendaId = item.agenda?.id;
      if (!agendaId) return;
      mark(item.id, () => client.agendaDone(item.agentId, agendaId));
    };
    return (
      <li key={item.id} className={cls("inbox-item", leaving && "is-leaving")} data-inbox={item.id} data-kind={item.kind} inert={leaving || undefined}>
        <div className="inbox-who">
          <button type="button" className="inbox-agent" onClick={() => onOpenChat(item.agentId, item.kind === "missed-call")} title={`Open the chat with ${name}`}>
            <Avatar id={item.agentId} name={name} size={20} />
            <span className="inbox-agent-name">{name}</span>
          </button>
          <span className="inbox-age">{ageLabel(item.at, now)}</span>
        </div>
        <ItemBody item={item} agent={agent} messages={messages[item.agentId]} outbox={outbox} pendingDone={pending.has(item.id)} onDone={done} actions={actions} />
      </li>
    );
  };

  const head = narrow ? (
    <header className="chat-head phone-head inbox-head">
      <button type="button" className="back-btn" onClick={onBack} aria-label="Back to agents">
        <ChevronLeftIcon size={28} strokeWidth={2.2} />
        <span>Crew</span>
      </button>
      <div className="phone-head-title">
        <h1 className="chat-name">Waiting for you</h1>
        <p className="chat-sub">
          <span className="chat-sub-text">{summary}</span>
        </p>
      </div>
      <div className="phone-head-tools">{conn !== "open" && <ConnIndicator conn={conn} />}</div>
    </header>
  ) : (
    <header className="chat-head inbox-head">
      <InboxGlyph size={32} />
      <div className="chat-title">
        <h1 className="chat-name">Waiting for you</h1>
        <p className="chat-sub">
          <span className="chat-sub-text">{summary}</span>
        </p>
      </div>
    </header>
  );

  return (
    <section className={cls("chat inbox", narrow && "chat-phone")} aria-label="Waiting for you">
      {head}
      <div className="inbox-scroll">
        {rows.length === 0 ? (
          <div className="chat-intro inbox-empty">
            <span className="inbox-empty-check" aria-hidden="true">
              <CheckIcon size={30} strokeWidth={2.2} />
            </span>
            <p className="chat-intro-name">Nothing waits for you</p>
          </div>
        ) : (
          <div className="inbox-inner">
            {SECTIONS.map((section) => {
              const list = rows.filter((r) => SECTION_OF[r.item.kind] === section.key);
              if (list.length === 0) return null;
              const shown = list.filter((r) => !r.leaving).length;
              return (
                <section key={section.key} className="inbox-section" aria-label={section.title} data-section={section.key}>
                  <h2 className="inbox-section-head">
                    <span>{section.title}</span>
                    {shown > 0 && <span className="inbox-section-count">{shown}</span>}
                  </h2>
                  <ul className="inbox-list">{list.map(renderRow)}</ul>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
