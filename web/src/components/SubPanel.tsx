import { useEffect, useMemo, useRef, useState } from "react";
import { relativeShort } from "../time.ts";
import type { AgentView, Message, SubView, VoiceView } from "../types.ts";
import { agentDot, cls, modelLabel, safeUrl, SUB_LABEL, subTone, tokensLabel, waitingSubs, type SubTone } from "../util.ts";
import { ActivityTag, activityOf as agentActivity } from "./Activity.tsx";
import { Agenda } from "./Agenda.tsx";
import { ArchiveAgent, LookCard } from "./AgentLook.tsx";
import { PinTile, ProfileCard } from "./AgentProfile.tsx";
import { Avatar } from "./Avatar.tsx";
import { statusParts } from "./ChatPane.tsx";
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, ExternalIcon, PhoneIcon } from "./icons.tsx";
import { Schedules } from "./Schedules.tsx";
import { VoiceCard, VoiceSheet } from "./VoicePicker.tsx";

function metaOf(sub: SubView, tone: SubTone, now: number): string {
  if (tone === "queued") return SUB_LABEL.queued;
  const time = relativeShort(sub.activityAt, now);
  return [SUB_LABEL[tone], time, sub.linked ? "linked" : null].filter(Boolean).join(" · ");
}

function activityOf(sub: SubView, tone: SubTone): string {
  if (tone === "queued") return sub.activity || "Starting";
  return sub.activity || SUB_LABEL[tone];
}

function SubRow({ sub, waiting, now, phone }: { sub: SubView; waiting: boolean; now: number; phone: boolean }) {
  const tone = subTone(sub, waiting);
  const href = tone === "queued" ? undefined : safeUrl(sub.link);
  const body = (
    <>
      <span className={cls("sub-ind", `tone-${tone}`)}>
        {tone === "done" ? <CheckIcon size={14} strokeWidth={2} /> : <span className="sub-dot" role="img" aria-label={SUB_LABEL[tone]} />}
      </span>
      <span className="sub-main">
        <span className="sub-title">{sub.title}</span>
        <span className="sub-activity">{activityOf(sub, tone)}</span>
        <span className="sub-meta">{metaOf(sub, tone, now)}</span>
      </span>
      {href && (phone ? <ChevronRightIcon size={16} strokeWidth={2} className="sub-go" /> : <ExternalIcon size={16} className="sub-go" />)}
    </>
  );
  return (
    <li>
      {href ? (
        <a className={cls("sub", `sub-${tone}`)} href={href} target="_blank" rel="noopener noreferrer" title={`${sub.title} · ${SUB_LABEL[tone]}${sub.linked ? " · linked: started outside Crew, Crew follows it" : ""} · open in T3`} data-sub={sub.id}>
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

function useSubs(agent: AgentView, messages: Message[]) {
  const subs = agent.subagents ?? [];
  const waiting = useMemo(() => waitingSubs(agent, messages), [agent, messages]);
  const rank = (s: SubView) => (waiting.has(s.id) ? 0 : s.state === "active" ? 1 : 2);
  const active = subs.filter((s) => s.state === "active" || s.state === "queued").sort((a, b) => rank(a) - rank(b));
  const finished = subs.filter((s) => s.state !== "active" && s.state !== "queued");
  return { active, finished, waiting };
}

function SubList({ agent, messages, now, phone }: { agent: AgentView; messages: Message[]; now: number; phone: boolean }) {
  const [showDone, setShowDone] = useState(false);
  const { active, finished, waiting } = useSubs(agent, messages);
  return (
    <>
      <ul className="subs" aria-label={`Sub-agents of ${agent.name}`}>
        {active.map((s) => (
          <SubRow key={s.id} sub={s} waiting={waiting.has(s.id)} now={now} phone={phone} />
        ))}
        {active.length === 0 && <li className="subs-empty">No sub-agents at work</li>}
      </ul>
      {finished.length > 0 && (
        <>
          <button type="button" className={cls("subs-more", showDone && "is-open")} onClick={() => setShowDone((v) => !v)} aria-expanded={showDone}>
            <span>Completed · {finished.length}</span>
            <ChevronDownIcon size={16} />
          </button>
          {showDone && (
            <ul className="subs subs-done" aria-label="Completed sub-agents">
              {finished.map((s) => (
                <SubRow key={s.id} sub={s} waiting={false} now={now} phone={phone} />
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

function ModelCard({ agent, withAvatar }: { agent: AgentView; withAvatar: boolean }) {
  const model = modelLabel(agent.model ?? "");
  const tokens = tokensLabel(agent.contextTokens);
  return (
    <div className="panel-card model-card">
      {withAvatar && <Avatar id={agent.id} name={agent.name} size={40} />}
      <div className="panel-card-text">
        <span className="panel-card-label">Model</span>
        <span className="panel-card-main">{model || "Unknown"}</span>
        <span className="panel-card-sub">{tokens ? `${tokens} in context` : "Context size not known yet"}</span>
      </div>
    </div>
  );
}

function useVoiceSheet(agentId: string, shown: boolean) {
  const [open, setOpen] = useState(false);
  const [refocus, setRefocus] = useState(0);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => setOpen(false), [agentId, shown]);
  useEffect(() => {
    if (refocus) opener.current?.focus({ preventScroll: true });
  }, [refocus]);
  const close = () => {
    setOpen(false);
    setRefocus((n) => n + 1);
  };
  return { open, opener, show: () => setOpen(true), close };
}

export function SubPanel({ agent, messages, voices, now, open, overlay, agendaRequest = 0, onClose }: { agent: AgentView; messages: Message[]; voices: VoiceView[]; now: number; open: boolean; overlay: boolean; agendaRequest?: number; onClose: () => void }) {
  const { active } = useSubs(agent, messages);
  const sheet = useVoiceSheet(agent.id, open);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (agendaRequest) scroller.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [agendaRequest]);
  return (
    <aside className={cls("right", overlay && "is-overlay")} aria-label="Sub-agents panel" inert={!open} aria-hidden={!open}>
      <div className="right-inner">
        <header className="panel-head">
          <h2 className="panel-title">Sub-agents</h2>
          <span className="pill">{active.length} active</span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Hide sub-agents" title="Hide sub-agents">
            <CloseIcon size={18} />
          </button>
        </header>
        <div className="panel-scroll" ref={scroller} inert={sheet.open}>
          <Agenda key={agent.id} agent={agent} now={now} phone={false} flash={agendaRequest} />
          <Schedules key={`s-${agent.id}`} agent={agent} now={now} phone={false} />
          <SubList agent={agent} messages={messages} now={now} phone={false} />
          <div className="panel-foot">
            <LookCard agent={agent} phone={false} />
            <ProfileCard agent={agent} phone={false} />
            <VoiceCard agent={agent} voices={voices} onOpen={sheet.show} phone={false} opener={sheet.opener} />
            <ModelCard agent={agent} withAvatar />
            <ArchiveAgent agent={agent} phone={false} />
          </div>
        </div>
        <VoiceSheet agent={agent} voices={voices} open={sheet.open} phone={false} onClose={sheet.close} />
      </div>
    </aside>
  );
}

export function AgentInfo({ agent, messages, voices, now, inCall, callBusy, onBack, onCall }: { agent: AgentView; messages: Message[]; voices: VoiceView[]; now: number; inCall: boolean; callBusy: boolean; onBack: () => void; onCall: (from: Element | null) => void }) {
  const { active } = useSubs(agent, messages);
  const sheet = useVoiceSheet(agent.id, true);
  const link = safeUrl(agent.link);
  const dot = agentDot(agent, inCall);
  const activity = inCall ? null : agentActivity(agent);
  return (
    <section className="info" aria-label={`${agent.name}: details`}>
      <header className="info-head">
        <button type="button" className="back-btn" onClick={onBack} aria-label="Back to the chat">
          <ChevronLeftIcon size={28} strokeWidth={2.2} />
          <span>Chat</span>
        </button>
      </header>
      <div className="info-scroll">
        <div className="info-hero">
          <Avatar id={agent.id} name={agent.name} size={96} />
          <h1 className="info-name">{agent.name}</h1>
          <p className="info-status">
            <span className={cls("dot", `dot-${dot}`)} aria-hidden="true" />
            <ActivityTag kind={activity} />
            {statusParts(agent, !!activity).join(" · ")}
          </p>
        </div>
        <div className="info-actions">
          <button type="button" className="info-tile" onClick={(e) => onCall(e.currentTarget)} disabled={callBusy}>
            <PhoneIcon size={22} strokeWidth={2} />
            <span>Call</span>
          </button>
          {link && (
            <a className="info-tile" href={link} target="_blank" rel="noopener noreferrer">
              <ExternalIcon size={22} strokeWidth={2} />
              <span>Open in T3</span>
            </a>
          )}
          <PinTile agent={agent} />
        </div>
        <Agenda key={agent.id} agent={agent} now={now} phone />
        <Schedules key={`s-${agent.id}`} agent={agent} now={now} phone />
        <h2 className="info-section">Sub-agents · {active.length} active</h2>
        <div className="info-group">
          <SubList agent={agent} messages={messages} now={now} phone />
        </div>
        <h2 className="info-section">Look</h2>
        <div className="info-group">
          <LookCard agent={agent} phone />
        </div>
        <h2 className="info-section">Name and character</h2>
        <div className="info-group">
          <ProfileCard agent={agent} phone />
        </div>
        <h2 className="info-section">Voice</h2>
        <div className="info-group">
          <VoiceCard agent={agent} voices={voices} onOpen={sheet.show} phone opener={sheet.opener} />
        </div>
        <h2 className="info-section">Model</h2>
        <ModelCard agent={agent} withAvatar={false} />
        <div className="info-group info-archive">
          <ArchiveAgent agent={agent} phone />
        </div>
      </div>
      <VoiceSheet agent={agent} voices={voices} open={sheet.open} phone onClose={sheet.close} />
    </section>
  );
}
