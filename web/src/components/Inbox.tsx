import { useEffect, type ReactNode } from "react";
import { client, type ConnState, type Outgoing } from "../client.ts";
import { ageLabel, clock } from "../time.ts";
import type { AgentView, CallBody, InboxItem, InboxKind, Message, PullRequest } from "../types.ts";
import { cls, inboxSummary, safeUrl } from "../util.ts";
import { useDonePending, useLeavingRows, type Row } from "./Agenda.tsx";
import { Avatar } from "./Avatar.tsx";
import { CheckIcon, ChevronLeftIcon, ExternalIcon, InboxIcon, PhoneIcon, PhoneInIcon, PhoneOutIcon, PullRequestIcon } from "./icons.tsx";
import { NoticeBody } from "./MessageList.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { SecretCard } from "./SecretCard.tsx";
import { ConnIndicator } from "./Sidebar.tsx";
import { messageTick } from "../ticks.ts";

type SectionKey = "answer" | "calls" | "prs" | "agenda";

const SECTION_OF: Record<InboxKind, SectionKey> = { question: "answer", secret: "answer", prompt: "answer", "missed-call": "calls", pr: "prs", agenda: "agenda" };

const SECTIONS: { key: SectionKey; title: string }[] = [
  { key: "answer", title: "Needs an answer" },
  { key: "calls", title: "Missed calls" },
  { key: "prs", title: "Pull requests" },
  { key: "agenda", title: "To discuss" }
];

type Chip = { label: string; tone: "green" | "red" | "grey" | "amber" };

const REVIEW_CHIP: Record<NonNullable<PullRequest["review"]>, Chip> = {
  approved: { label: "Approved", tone: "green" },
  changes_requested: { label: "Changes requested", tone: "red" },
  review_required: { label: "Review required", tone: "grey" }
};

const CHECKS_CHIP: Record<NonNullable<PullRequest["checks"]>, Chip> = {
  passing: { label: "Checks passing", tone: "green" },
  failing: { label: "Checks failing", tone: "red" },
  running: { label: "Checks running", tone: "amber" }
};

function prChips(pr: PullRequest): Chip[] {
  const chips: Chip[] = [];
  if (pr.review && REVIEW_CHIP[pr.review]) chips.push(REVIEW_CHIP[pr.review]);
  if (pr.checks && CHECKS_CHIP[pr.checks]) chips.push(CHECKS_CHIP[pr.checks]);
  if (pr.conflicts === true) chips.push({ label: "Conflicts", tone: "red" });
  return chips;
}

function PrCard({ pr, agentId, agent, actions }: { pr: PullRequest; agentId: string | null; agent: AgentView | undefined; actions: Actions }) {
  const url = safeUrl(pr.url);
  const chips = prChips(pr);
  const ref = `${pr.repo} #${pr.number}`;
  return (
    <div className="inbox-card inbox-pr">
      <div className="inbox-pr-head">
        <span className="inbox-pr-icon" aria-hidden="true">
          <PullRequestIcon size={16} strokeWidth={2} />
        </span>
        <span className="inbox-pr-text">
          {url ? (
            <a className="inbox-pr-title" href={url} target="_blank" rel="noopener noreferrer">
              {pr.title}
            </a>
          ) : (
            <span className="inbox-pr-title">{pr.title}</span>
          )}
          <span className="inbox-pr-ref">{pr.author ? `${ref} · by ${pr.author}` : ref}</span>
        </span>
      </div>
      {chips.length > 0 && (
        <div className="inbox-chips">
          {chips.map((c) => (
            <span key={c.label} className={cls("inbox-chip", `tone-${c.tone}`)}>
              {c.label}
            </span>
          ))}
        </div>
      )}
      <div className="inbox-actions">
        {url && (
          <a className="btn-option inbox-github" href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${ref} on GitHub`}>
            <ExternalIcon size={14} strokeWidth={2} />
            Open on GitHub
          </a>
        )}
        {agentId && (
          <button type="button" className="btn-option" onClick={() => actions.onOpenChat(agentId)} aria-label={`Open the chat with ${agent?.name ?? agentId}`}>
            Open chat
          </button>
        )}
      </div>
    </div>
  );
}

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

function AgendaCard({ item, agentId, agent, pending, onDone, actions }: { item: InboxItem; agentId: string; agent: AgentView | undefined; pending: boolean; onDone: () => void; actions: Actions }) {
  const text = item.agenda?.text ?? "";
  const name = agent?.name ?? agentId;
  return (
    <div className={cls("inbox-card inbox-agenda", pending && "is-pending")}>
      <p className="inbox-agenda-text">{text}</p>
      <div className="inbox-actions">
        <button type="button" className="btn-option inbox-call-btn" onClick={(e) => actions.onCall(agentId, e.currentTarget)} disabled={actions.callBusy(agentId)} aria-label={`Call ${name}`}>
          <PhoneIcon size={14} strokeWidth={2} />
          Call
        </button>
        <button type="button" className="btn-option" onClick={() => actions.onOpenChat(agentId)} aria-label={`Open the chat with ${name}`}>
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
  const agentId = item.agentId ?? "";
  const name = agent?.name ?? agentId;
  if (item.kind === "pr") return item.pr ? <PrCard pr={item.pr} agentId={item.agentId} agent={agent} actions={actions} /> : null;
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
  return agentId ? <AgendaCard item={item} agentId={agentId} agent={agent} pending={pendingDone} onDone={onDone} actions={actions} /> : null;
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

  useEffect(() => {
    client.refreshInbox();
    return client.on("open", () => client.refreshInbox());
  }, []);

  const renderRow = ({ item, leaving }: Row<InboxItem>): ReactNode => {
    const agentId = item.agentId;
    const agent = agentId ? byAgent.get(agentId) : undefined;
    const name = agent?.name ?? agentId ?? "";
    const done = () => {
      const agendaId = item.agenda?.id;
      if (!agendaId || !agentId) return;
      mark(item.id, () => client.agendaDone(agentId, agendaId));
    };
    return (
      <li key={item.id} className={cls("inbox-item", leaving && "is-leaving")} data-inbox={item.id} data-kind={item.kind} inert={leaving || undefined}>
        <div className="inbox-who">
          {agentId ? (
            <button type="button" className="inbox-agent" onClick={() => onOpenChat(agentId, item.kind === "missed-call")} title={`Open the chat with ${name}`}>
              <Avatar id={agentId} name={name} size={20} />
              <span className="inbox-agent-name">{name}</span>
            </button>
          ) : (
            <span className="inbox-agent inbox-repo">
              <span className="inbox-repo-icon" aria-hidden="true">
                <PullRequestIcon size={12} strokeWidth={2.2} />
              </span>
              <span className="inbox-agent-name">{item.pr?.repo ?? ""}</span>
            </span>
          )}
          <span className="inbox-age">{ageLabel(item.at, now)}</span>
        </div>
        <ItemBody item={item} agent={agent} messages={agentId ? messages[agentId] : undefined} outbox={outbox} pendingDone={pending.has(item.id)} onDone={done} actions={actions} />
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
