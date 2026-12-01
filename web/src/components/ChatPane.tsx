import type { ConnState, Outgoing } from "../client.ts";
import { calls as callSessions, type Session } from "../callSession.ts";
import type { AgentView, CallView, Message } from "../types.ts";
import { cls, modelLabel, plural, safeUrl, statusLabel, tokensLabel } from "../util.ts";
import { Avatar } from "./Avatar.tsx";
import { Composer } from "./Composer.tsx";
import { BackIcon, ExternalIcon, PhoneIcon } from "./icons.tsx";
import { MessageList } from "./MessageList.tsx";
import { ConnIndicator } from "./Sidebar.tsx";

export function ChatPane({
  agent,
  messages,
  outbox,
  calls,
  session,
  liveCall,
  narrow,
  conn,
  now,
  onBack,
  onSend,
  onVoice,
  onAnswer,
  onVoiceAnswer,
  onRetry,
  onCall,
  scrollRequest
}: {
  agent: AgentView;
  messages: Message[];
  outbox: Outgoing[];
  calls: Record<string, CallView>;
  session: Session | null;
  liveCall: CallView | null;
  narrow: boolean;
  conn: ConnState;
  now: number;
  onBack: () => void;
  onSend: (text: string) => void;
  onVoice: (data: ArrayBuffer, mime: string) => void;
  onAnswer: (questionId: string, value: string) => void;
  onVoiceAnswer: (questionId: string, data: ArrayBuffer, mime: string) => void;
  onRetry: (clientId: string) => void;
  onCall: () => void;
  scrollRequest: number;
}) {
  const activeSubs = (agent.subagents ?? []).filter((s) => s.state === "active").length;
  const queuedSubs = (agent.subagents ?? []).filter((s) => s.state === "queued").length;
  const link = safeUrl(agent.link);
  const details = [modelLabel(agent.model ?? ""), tokensLabel(agent.contextTokens)].filter(Boolean).join(" · ");
  const strip = liveCall && liveCall.status === "active" && liveCall.id !== session?.callId ? liveCall : null;

  return (
    <section className="chat" aria-label={`Чат с ${agent.name}`}>
      <header className="chat-head">
        {narrow && (
          <button type="button" className="icon-btn back-btn" onClick={onBack} aria-label="К списку агентов">
            <BackIcon />
          </button>
        )}
        <Avatar id={agent.id} name={agent.name} size={38} />
        <div className="chat-title">
          <h1 className="chat-name">{agent.name}</h1>
          <p className="chat-sub">
            <span className={cls("status", `status-${agent.status}`)}>{statusLabel(agent.status)}</span>
            {activeSubs > 0 && (
              <span className="chat-subcount">
                {" · "}
                {activeSubs} {plural(activeSubs, "саб-агент", "саб-агента", "саб-агентов")}
              </span>
            )}
            {queuedSubs > 0 && <span className="chat-subcount">{` · ${queuedSubs} в очереди`}</span>}
          </p>
        </div>
        {narrow && conn !== "open" && <ConnIndicator conn={conn} />}
        <div className="chat-tools">
          {details && !narrow && <span className="chat-details">{details}</span>}
          {link && (
            <a className="icon-btn" href={link} target="_blank" rel="noopener noreferrer" aria-label="Открыть поток в T3" title="Открыть поток в T3">
              <ExternalIcon size={18} />
            </a>
          )}
        </div>
      </header>
      {strip && (
        <div className="call-strip" role="status">
          <PhoneIcon size={16} />
          <span>Идёт звонок</span>
          <button type="button" className="btn-plain small" onClick={() => callSessions.rejoin(strip)} disabled={!!session}>
            Подключиться
          </button>
          <button type="button" className="btn-plain small danger" onClick={() => callSessions.endRemote(strip)}>
            Завершить
          </button>
        </div>
      )}
      <MessageList
        agent={agent}
        messages={messages}
        outbox={outbox}
        calls={calls}
        online={conn === "open"}
        onAnswer={onAnswer}
        onVoiceAnswer={onVoiceAnswer}
        onRetry={onRetry}
        scrollRequest={scrollRequest}
        now={now}
      />
      <Composer
        key={agent.id}
        agentId={agent.id}
        agentName={agent.name}
        callDisabled={!!session || !!liveCall}
        onSend={onSend}
        onVoice={onVoice}
        onCall={onCall}
      />
    </section>
  );
}
