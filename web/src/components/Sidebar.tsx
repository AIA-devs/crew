import { useState } from "react";
import type { ConnState } from "../client.ts";
import type { AgentView, SubView } from "../types.ts";
import { relativeShort } from "../time.ts";
import { attentionOf, cls, plural, safeUrl, statusLabel, SUB_LABEL, subTone } from "../util.ts";
import { Avatar } from "./Avatar.tsx";
import { PhoneIcon } from "./icons.tsx";

const CONN_LABEL: Record<ConnState, string> = { open: "онлайн", connecting: "подключаюсь…", closed: "нет связи" };

export function ConnIndicator({ conn }: { conn: ConnState }) {
  return (
    <span className={cls("conn", `conn-${conn}`)} role="status" aria-live="polite" data-conn={conn}>
      <span className="conn-dot" />
      {CONN_LABEL[conn]}
    </span>
  );
}

function SubRow({ sub, now }: { sub: SubView; now: number }) {
  const tone = subTone(sub);
  const href = tone === "queued" ? undefined : safeUrl(sub.link);
  const time = relativeShort(sub.activityAt, now);
  const body = (
    <>
      <span className={cls("dot", `dot-${tone}`)} role="img" aria-label={SUB_LABEL[tone]} />
      <span className="sub-main">
        <span className="sub-title">{sub.title}</span>
        <span className="sub-bottom">
          <span className="sub-activity">{tone === "queued" ? SUB_LABEL.queued : sub.activity || SUB_LABEL[tone]}</span>
          {time && <span className="sub-time">{time}</span>}
        </span>
      </span>
    </>
  );
  return (
    <li>
      {href ? (
        <a className={cls("sub", `sub-${tone}`)} href={href} target="_blank" rel="noopener noreferrer" title={`${sub.title} · ${SUB_LABEL[tone]} · открыть в T3`} data-sub={sub.id}>
          {body}
        </a>
      ) : (
        <div className={cls("sub", `sub-${tone}`)} title={`${sub.title} · ${SUB_LABEL[tone]}`} data-sub={sub.id}>
          {body}
        </div>
      )}
    </li>
  );
}

function AgentEntry({
  agent,
  selected,
  inCall,
  onSelect,
  now
}: {
  agent: AgentView;
  selected: boolean;
  inCall: boolean;
  onSelect: (id: string) => void;
  now: number;
}) {
  const [showDone, setShowDone] = useState(false);
  const subs = agent.subagents ?? [];
  const attention = attentionOf(agent);
  const active = [...subs.filter((s) => s.state === "active"), ...subs.filter((s) => s.state === "queued")];
  const finished = subs.filter((s) => s.state !== "active" && s.state !== "queued");
  return (
    <div className={cls("contact-group", selected && "is-selected")}>
      <button
        type="button"
        className="contact"
        onClick={() => onSelect(agent.id)}
        aria-current={selected ? "page" : undefined}
        data-agent={agent.id}
      >
        <span className="contact-avatar">
          <Avatar id={agent.id} name={agent.name} size={42} />
          <span className={cls("presence", `presence-${agent.status}`)} />
        </span>
        <span className="contact-main">
          <span className="contact-top">
            <span className="contact-name">{agent.name}</span>
            {agent.unread > 0 && (
              <span className="badge" role="img" aria-label={`${agent.unread} непрочитанных`}>
                {agent.unread}
              </span>
            )}
          </span>
          <span className="contact-bottom">
            {inCall ? (
              <span className="status status-call">
                <PhoneIcon size={12} /> в звонке
              </span>
            ) : (
              <span className={cls("status", `status-${agent.status}`)}>{statusLabel(agent.status)}</span>
            )}
            {attention > 0 && (
              <span className="q-pill">
                {attention === agent.openQuestions
                  ? `${attention} ${plural(attention, "вопрос", "вопроса", "вопросов")}`
                  : `${attention} ${plural(attention, "ждёт", "ждут", "ждут")} ответа`}
              </span>
            )}
          </span>
        </span>
      </button>
      {subs.length > 0 && (
        <ul className="subs" aria-label={`Саб-агенты ${agent.name}`}>
          {active.map((s) => (
            <SubRow key={s.id} sub={s} now={now} />
          ))}
          {finished.length > 0 && (
            <li>
              <button type="button" className="subs-more" onClick={() => setShowDone((v) => !v)} aria-expanded={showDone}>
                {showDone ? "Скрыть завершённых" : `Завершённые · ${finished.length}`}
              </button>
            </li>
          )}
          {showDone && finished.map((s) => <SubRow key={s.id} sub={s} now={now} />)}
        </ul>
      )}
    </div>
  );
}

export function Sidebar({
  agents,
  ready,
  selectedId,
  callAgentId,
  conn,
  onSelect,
  now
}: {
  agents: AgentView[];
  ready: boolean;
  selectedId: string | null;
  callAgentId: string | null;
  conn: ConnState;
  onSelect: (id: string) => void;
  now: number;
}) {
  return (
    <aside className="sidebar">
      <header className="sidebar-head">
        <span className="brand">Crew</span>
        <ConnIndicator conn={conn} />
      </header>
      <nav className="contacts" aria-label="Агенты">
        {agents.map((a) => (
          <AgentEntry
            key={a.id}
            agent={a}
            selected={a.id === selectedId}
            inCall={a.id === callAgentId}
            onSelect={onSelect}
            now={now}
          />
        ))}
        {!ready && <p className="contacts-empty">Загружаю…</p>}
        {ready && agents.length === 0 && <p className="contacts-empty">Агентов пока нет</p>}
      </nav>
    </aside>
  );
}
