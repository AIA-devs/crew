import { type DragEvent, useEffect, useRef, useState } from "react";
import { addFiles } from "../attachments.ts";
import type { ConnState, Outgoing } from "../client.ts";
import { calls as callSessions, type Session } from "../callSession.ts";
import { duration, parseTime } from "../time.ts";
import type { ActivityKind, AgentView, Attachment, CallView, Message, Phase, ReplyRef } from "../types.ts";
import { useNow } from "../useNow.ts";
import { agentDot, attentionOf, cls, count, safeUrl, statusLabel } from "../util.ts";
import { ActivityTag, activityOf } from "./Activity.tsx";
import { agendaCount } from "./Agenda.tsx";
import { Avatar } from "./Avatar.tsx";
import { CallBar, markCallOrigin } from "./CallStage.tsx";
import { Composer } from "./Composer.tsx";
import { ChevronLeftIcon, ExternalIcon, PanelLeftIcon, PanelRightIcon, PhoneIcon } from "./icons.tsx";
import { MessageList } from "./MessageList.tsx";
import { ConnIndicator } from "./Sidebar.tsx";

function HeaderTimer({ since }: { since: number }) {
  const now = useNow(1000);
  return <>{duration(now - since)}</>;
}

export function callStart(session: Session, call: CallView | null): number {
  return call?.direction === "in" ? (parseTime(call.startedAt) ?? session.since) : session.since;
}

export function statusParts(agent: AgentView, activityShown = false): string[] {
  const parts: string[] = [];
  const attention = attentionOf(agent);
  if (agent.openQuestions > 0) parts.push(count(agent.openQuestions, "question"));
  else if (attention > 0) parts.push("waiting for you");
  const subs = (agent.subagents ?? []).filter((s) => s.state === "active" || s.state === "queued").length;
  if (subs > 0) parts.push(count(subs, "sub-agent"));
  if (parts.length === 0 && !(activityShown && agent.status === "working")) parts.push(statusLabel(agent.status));
  return parts;
}

function carriesFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

export function ChatPane({
  agent,
  messages,
  outbox,
  calls,
  session,
  sessionCall,
  sessionAgentName,
  sessionActivity,
  phase,
  minimized,
  liveCall,
  narrow,
  leftHidden,
  rightOpen,
  conn,
  now,
  focusRequest,
  onBack,
  onInfo,
  onShowLeft,
  onToggleRight,
  onShowAgenda,
  onSend,
  onVoice,
  onAnswer,
  onVoiceAnswer,
  onRetry,
  onCall,
  onMaximize,
  scrollRequest,
  attentive
}: {
  agent: AgentView;
  messages: Message[];
  outbox: Outgoing[];
  calls: Record<string, CallView>;
  session: Session | null;
  sessionCall: CallView | null;
  sessionAgentName: string;
  sessionActivity: ActivityKind | null;
  phase: Phase | undefined;
  minimized: boolean;
  liveCall: CallView | null;
  narrow: boolean;
  leftHidden: boolean;
  rightOpen: boolean;
  conn: ConnState;
  now: number;
  focusRequest: number;
  onBack: () => void;
  onInfo: () => void;
  onShowLeft: () => void;
  onToggleRight: () => void;
  onShowAgenda: () => void;
  onSend: (text: string, replyTo: ReplyRef | null, attachments: Attachment[]) => void;
  onVoice: (data: ArrayBuffer, mime: string, replyTo: ReplyRef | null, attachments: Attachment[]) => void;
  onAnswer: (questionId: string, value: string) => void;
  onVoiceAnswer: (questionId: string, data: ArrayBuffer, mime: string) => void;
  onRetry: (clientId: string) => void;
  onCall: (from: Element | null) => void;
  onMaximize: () => void;
  scrollRequest: number;
  attentive: boolean;
}) {
  const link = safeUrl(agent.link);
  const inCall = !!session && session.agentId === agent.id;
  const dot = agentDot(agent, inCall);
  const strip = liveCall && liveCall.status === "active" && liveCall.id !== session?.callId ? liveCall : null;
  const activity = inCall ? null : activityOf(agent);
  const parts = statusParts(agent, !!activity);
  const agenda = agendaCount(agent);
  const agendaText = `${agenda} to discuss`;
  const [stripShown, setStripShown] = useState(!!strip);
  useEffect(() => setStripShown(!!strip), [strip?.id]);
  const [dropping, setDropping] = useState(false);
  const dragDepth = useRef(0);
  const dropHandlers = {
    onDragEnter: (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      dragDepth.current += 1;
      setDropping(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDropping(false);
    },
    onDrop: (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDropping(false);
      addFiles(agent.id, Array.from(e.dataTransfer.files));
    }
  };

  const status = (
    <p className={cls("chat-sub", inCall && "is-call")}>
      <span className={cls("dot", `dot-${dot}`)} aria-hidden="true" />
      {inCall && session && (
        <span className="chat-sub-call">
          <PhoneIcon size={12} strokeWidth={2.2} />
          <HeaderTimer since={callStart(session, sessionCall)} />
        </span>
      )}
      <ActivityTag kind={activity} />
      {parts.length > 0 && (
        <span className="chat-sub-text">
          {inCall ? "· " : ""}
          {parts.join(" · ")}
        </span>
      )}
      {agenda > 0 && !narrow && (
        <>
          <span className="chat-sub-sep" aria-hidden="true">
            ·
          </span>
          <button type="button" className="chat-sub-agenda" onClick={onShowAgenda} title="Show the list to discuss">
            {agendaText}
          </button>
        </>
      )}
    </p>
  );

  return (
    <section className={cls("chat", narrow && "chat-phone")} aria-label={`Chat with ${agent.name}`} {...dropHandlers}>
      {dropping && (
        <div className="drop-zone" aria-hidden="true">
          <span>Drop files to attach</span>
        </div>
      )}
      {narrow ? (
        <header className="chat-head phone-head">
          <button type="button" className="back-btn" onClick={onBack} aria-label="Back to agents">
            <ChevronLeftIcon size={28} strokeWidth={2.2} />
            <span>Crew</span>
          </button>
          <button type="button" className="phone-head-title" onClick={onInfo} aria-label={`${agent.name}: details and sub-agents`}>
            <span className="chat-name">{agent.name}</span>
            {status}
          </button>
          <div className="phone-head-tools">
            {conn !== "open" && <ConnIndicator conn={conn} />}
            <button type="button" className="icon-btn accent call-btn" onClick={(e) => onCall(e.currentTarget)} disabled={!!session || !!liveCall} aria-label={`Call ${agent.name}`} title={`Call ${agent.name}`}>
              <PhoneIcon size={22} strokeWidth={2} />
            </button>
            <button type="button" className="avatar-btn" onClick={onInfo} aria-label={agenda > 0 ? `About ${agent.name}, ${agendaText}` : `About ${agent.name}`}>
              <Avatar id={agent.id} name={agent.name} size={36} />
              {agenda > 0 && (
                <span className="avatar-agenda" aria-hidden="true">
                  {agenda}
                </span>
              )}
            </button>
          </div>
        </header>
      ) : (
        <header className="chat-head">
          <button type="button" className="icon-btn show-left" onClick={onShowLeft} aria-label="Show agents panel" title="Show agents panel" tabIndex={leftHidden ? 0 : -1} aria-hidden={!leftHidden}>
            <PanelLeftIcon size={18} />
          </button>
          <Avatar id={agent.id} name={agent.name} size={32} />
          <div className="chat-title">
            <h1 className="chat-name">{agent.name}</h1>
            {status}
          </div>
          {link && (
            <a className="icon-btn" href={link} target="_blank" rel="noopener noreferrer" aria-label="Open in T3" title="Open in T3">
              <ExternalIcon size={18} />
            </a>
          )}
          <button
            type="button"
            className={cls("icon-btn", "toggle-right", rightOpen && "is-on")}
            onClick={onToggleRight}
            aria-pressed={rightOpen}
            aria-label="Sub-agents panel"
            title={rightOpen ? "Hide sub-agents" : "Show sub-agents"}
          >
            <PanelRightIcon size={18} />
          </button>
        </header>
      )}
      <CallBar
        session={minimized ? session : null}
        agentName={sessionAgentName}
        call={sessionCall}
        phase={phase}
        activity={sessionActivity}
        offline={conn !== "open"}
        onMaximize={onMaximize}
      />
      <div className={cls("call-strip-wrap", stripShown && "is-open")}>
        {strip && (
          <div className="call-strip" role="status">
            <span className="bar-dot" aria-hidden="true" />
            <span className="bar-title">Call in progress</span>
            <span className="bar-note">on another device</span>
            <span className="bar-fill" />
            <button type="button" className="pill-btn" onClick={(e) => {
              markCallOrigin(e.currentTarget);
              callSessions.rejoin(strip);
            }} disabled={!!session}>
              Join
            </button>
            <button type="button" className="pill-btn danger" onClick={() => callSessions.endRemote(strip)}>
              End
            </button>
          </div>
        )}
      </div>
      <MessageList
        agent={agent}
        messages={messages}
        outbox={outbox}
        calls={calls}
        online={conn === "open"}
        session={session}
        phase={phase}
        onAnswer={onAnswer}
        onVoiceAnswer={onVoiceAnswer}
        onRetry={onRetry}
        scrollRequest={scrollRequest}
        attentive={attentive}
        now={now}
      />
      <Composer
        key={agent.id}
        agentId={agent.id}
        agentName={agent.name}
        showCall={!narrow}
        callDisabled={!!session || !!liveCall}
        focusRequest={focusRequest}
        onSend={onSend}
        onVoice={onVoice}
        onCall={onCall}
      />
    </section>
  );
}
