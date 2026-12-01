import { useEffect, useLayoutEffect, useRef } from "react";
import { startRingtone } from "../audio/index.ts";
import { calls, type Session } from "../callSession.ts";
import { duration, parseTime } from "../time.ts";
import type { CallView, Phase } from "../types.ts";
import { useNow } from "../useNow.ts";
import { cls } from "../util.ts";
import { Avatar } from "./Avatar.tsx";
import { MicIcon, MicOffIcon, PhoneDownIcon, PhoneIcon } from "./icons.tsx";

type PhaseKey = Phase | "connecting" | "offline";

const PHASE_LABEL: Record<PhaseKey, string> = {
  offline: "нет связи",
  connecting: "соединяю…",
  listening: "слушаю",
  thinking: "думаю",
  speaking: "говорю"
};

function PhaseGlyph({ phase }: { phase: PhaseKey }) {
  if (phase === "thinking" || phase === "connecting" || phase === "offline") {
    return (
      <span className="glyph glyph-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    );
  }
  if (phase === "speaking") {
    return (
      <span className="glyph glyph-bars" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
    );
  }
  return <span className="glyph glyph-ear" aria-hidden="true" />;
}

export function CallOverlay({
  session,
  agentId,
  agentName,
  call,
  phase,
  offline,
  voiceWarning,
  otherRing
}: {
  session: Session;
  agentId: string;
  agentName: string;
  call: CallView | null;
  phase: Phase | undefined;
  offline: boolean;
  voiceWarning: string;
  otherRing: { call: CallView; agentName: string } | null;
}) {
  const now = useNow(1000);
  const visual = useRef<HTMLDivElement>(null);
  const tr = useRef<HTMLDivElement>(null);
  const hangup = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    hangup.current?.focus();
  }, []);
  const phaseKey: PhaseKey = offline ? "offline" : !session.callId ? "connecting" : session.speaking ? "speaking" : (phase ?? "listening");
  const transcript = call?.transcript ?? [];
  const since = call?.direction === "in" ? (parseTime(call.startedAt) ?? session.since) : session.since;

  useEffect(() => {
    let raf = 0;
    let pending = 0;
    const off = calls.subscribeLevel((level) => {
      pending = Math.max(0, Math.min(1, level));
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        visual.current?.style.setProperty("--level", pending.toFixed(3));
      });
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  const pinned = useRef(true);

  useLayoutEffect(() => {
    const el = tr.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [transcript.length, session.muted, session.mic, session.micError, session.micNote, offline, session.queued, !!otherRing, voiceWarning]);

  useEffect(() => {
    const el = tr.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="call-overlay" role="dialog" aria-modal="true" aria-label={`Звонок: ${agentName}`} data-phase={phaseKey}>
      <div className="call-panel">
        <div className="call-top">
          <span className="call-kind">Звонок</span>
          {session.callId && <span className="call-timer">{duration(now - since)}</span>}
        </div>
        <div className={cls("call-visual", `phase-${phaseKey}`, session.muted && "is-muted")} ref={visual}>
          <span className="call-ring r1" />
          <span className="call-ring r2" />
          <Avatar id={agentId} name={agentName} size={104} className="call-avatar" />
        </div>
        <h2 className="call-name">{agentName}</h2>
        <div className={cls("call-phase", `phase-${phaseKey}`)} aria-live="polite">
          <PhaseGlyph phase={phaseKey} />
          <span className="call-phase-label">{PHASE_LABEL[phaseKey]}</span>
        </div>
        {voiceWarning && (
          <p className="call-warn call-voice" role="alert">
            {voiceWarning}
          </p>
        )}
        {offline && (
          <p className="call-warn call-offline" role="status">
            Связь пропала — переподключаюсь.
            {session.queued > 0 && ` Сказанное отправлю, когда связь вернётся (фраз: ${session.queued}).`}
          </p>
        )}
        {session.micError && (
          <p className="call-warn">
            {session.micError}{" "}
            <button type="button" className="call-retry" onClick={() => calls.retryMic()}>
              Ещё раз
            </button>
          </p>
        )}
        {!session.micError && session.mic === "starting" && <p className="call-note">{session.micNote ?? "Включаю микрофон…"}</p>}
        {!session.micError && session.mic !== "starting" && session.muted && <p className="call-note">Микрофон выключен</p>}
        {otherRing && (
          <div className="call-other" role="alert">
            <PhoneIcon size={16} />
            <span className="call-other-text">{otherRing.agentName} звонит</span>
            <button
              type="button"
              className="call-other-btn accept"
              onClick={() => {
                calls.hangUp();
                calls.accept(otherRing.call);
              }}
            >
              Завершить и ответить
            </button>
            <button type="button" className="call-other-btn" onClick={() => calls.decline(otherRing.call)}>
              Отклонить
            </button>
          </div>
        )}
        <div
          className="call-transcript"
          ref={tr}
          role="log"
          aria-label="Расшифровка"
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
        >
          {transcript.length === 0 ? (
            <p className="call-hint">{session.callId ? "Говори — я слушаю. Можно перебивать." : "Сейчас соединю…"}</p>
          ) : (
            transcript.slice(-40).map((l, i) => {
              const index = transcript.length - Math.min(40, transcript.length) + i;
              const silent = l.who === "agent" && session.unspoken.includes(index);
              return (
                <p key={index} className={cls("tline", `tline-${l.who}`, silent && "is-silent")}>
                  <span className="tline-who">{l.who === "andrei" ? "Ты" : agentName}</span>
                  <span className="tline-text">
                    {l.text}
                    {silent && <span className="tline-note"> (не прозвучало)</span>}
                  </span>
                </p>
              );
            })
          )}
        </div>
        <div className="call-controls">
          <button
            type="button"
            className={cls("round-btn", "mute", session.muted && "is-on")}
            onClick={() => calls.toggleMute()}
            aria-pressed={session.muted}
            aria-label={session.muted ? "Включить микрофон" : "Выключить микрофон"}
          >
            <span className="round">{session.muted ? <MicOffIcon size={26} /> : <MicIcon size={26} />}</span>
            <span className="round-label">{session.muted ? "Включить" : "Без звука"}</span>
          </button>
          <button type="button" ref={hangup} className="round-btn hangup" onClick={() => calls.hangUp()} aria-label="Завершить звонок">
            <span className="round">
              <PhoneDownIcon size={30} />
            </span>
            <span className="round-label">Завершить</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function IncomingCall({
  call,
  agentName,
  onDecline
}: {
  call: CallView;
  agentName: string;
  onDecline: () => void;
}) {
  const accept = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    accept.current?.focus();
  }, [call.id]);

  useEffect(() => {
    let ring: { stop(): void } | null = null;
    try {
      ring = startRingtone();
    } catch (err) {
      console.error(err);
    }
    return () => {
      try {
        ring?.stop();
      } catch {
        void 0;
      }
    };
  }, [call.id]);

  return (
    <div className="call-overlay incoming" role="alertdialog" aria-modal="true" aria-label={`${agentName} звонит`}>
      <div className="call-panel">
        <div className="call-top">
          <span className="call-kind">Входящий звонок</span>
        </div>
        <div className="call-visual phase-ringing">
          <span className="call-ring r1" />
          <span className="call-ring r2" />
          <Avatar id={call.agentId} name={agentName} size={104} className="call-avatar" />
        </div>
        <h2 className="call-name">{agentName}</h2>
        <p className="call-reason">{call.reason || "Хочет поговорить"}</p>
        <div className="call-spacer" />
        <div className="call-controls">
          <button
            type="button"
            className="round-btn decline"
            onClick={() => {
              calls.decline(call);
              onDecline();
            }}
            aria-label="Отклонить звонок"
          >
            <span className="round">
              <PhoneDownIcon size={30} />
            </span>
            <span className="round-label">Отклонить</span>
          </button>
          <button type="button" ref={accept} className="round-btn accept" onClick={() => calls.accept(call)} aria-label="Принять звонок">
            <span className="round">
              <PhoneIcon size={28} />
            </span>
            <span className="round-label">Принять</span>
          </button>
        </div>
      </div>
    </div>
  );
}
