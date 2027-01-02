import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { playbackLevel, startRingtone } from "../audio/index.ts";
import { calls, type Session } from "../callSession.ts";
import type { EnvironmentLink } from "../environments.ts";
import { speakerLabel } from "../meeting.ts";
import { inRoom, joinedLine, joinedSpeech } from "../room.ts";
import { useRoomMotion } from "../roomMotion.ts";
import { duration } from "../time.ts";
import { callSince } from "../transfer.ts";
import type { ActivityKind, AgentView, CallView, Look, Phase } from "../types.ts";
import { useNow } from "../useNow.ts";
import { runFigureMotion } from "../figureMotion.ts";
import { PHASE_LABEL, stagePhase, type StagePhase } from "../stagePhase.ts";
import { cls, prefersReducedMotion } from "../util.ts";
import { ACTIVITY_LABEL, ActivityIcon, useSwap } from "./Activity.tsx";
import { Avatar, CrewLogo, useAgentTint, type AvatarState } from "./Avatar.tsx";
import { TapToContinue } from "./CallHandoff.tsx";
import { joinedOf, RoomGroups, RoomSay, RoomUnder, useRoom, useSeatFocus, useTransferShown } from "./CallRoom.tsx";
import { CallText } from "./CallText.tsx";
import { MeetingStage } from "./MeetingStage.tsx";
import { Hand } from "./MeetingPeople.tsx";
import { HangupIcon, MaximizeIcon, MessageIcon, MicIcon, MicOffIcon, MinimizeIcon, PanelRightIcon, PhoneFillIcon, PhoneIcon, RefreshIcon, WifiOffIcon } from "./icons.tsx";

const ORB_STATE: Record<StagePhase, AvatarState> = {
  offline: "idle",
  joining: "idle",
  connecting: "idle",
  listening: "listening",
  thinking: "thinking",
  speaking: "speaking",
  muted: "idle",
  nomic: "idle"
};

let origin: { x: number; y: number } | null = null;

export function markCallOrigin(el: Element | null): void {
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return;
  origin = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function callButtonCenter(): { x: number; y: number } | null {
  const btn = document.querySelector(".composer .call-btn, .phone-head .call-btn");
  if (!btn) return null;
  const r = btn.getBoundingClientRect();
  if (r.width === 0) return null;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function Timer({ since }: { since: number }) {
  const now = useNow(1000);
  return <>{duration(now - since)}</>;
}

type PillState = { phase: StagePhase; activity: ActivityKind | null };

function pillOf(phase: StagePhase, activity: ActivityKind | null | undefined): PillState {
  return { phase, activity: phase === "thinking" && activity && activity !== "thinking" ? activity : null };
}

function pillLabel(p: PillState): string {
  return p.activity ? ACTIVITY_LABEL[p.activity].toLowerCase() : PHASE_LABEL[p.phase];
}

function PhaseGlyph({ phase, activity = null }: { phase: StagePhase; activity?: ActivityKind | null }) {
  if (activity) {
    return (
      <span className="glyph glyph-act" aria-hidden="true">
        <ActivityIcon kind={activity} size={16} />
      </span>
    );
  }
  if (phase === "thinking" || phase === "connecting" || phase === "joining" || phase === "offline") {
    return (
      <span className="glyph glyph-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    );
  }
  if (phase === "speaking" || phase === "listening") {
    return (
      <span className={cls("glyph", "glyph-bars", phase === "listening" && "is-level")} aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
    );
  }
  return <span className="glyph glyph-line" aria-hidden="true" />;
}

export function PhasePill({ phase, activity }: { phase: StagePhase; activity?: ActivityKind | null }) {
  const state = pillOf(phase, activity);
  const pills = useSwap(`${state.phase}:${state.activity ?? ""}`, state);
  return (
    <span className="pill-slot" aria-live="polite">
      {pills.map(({ key, value, out }) => (
        <span key={key} className={cls("call-phase", `phase-${value.phase}`, value.activity && `act-${value.activity}`, out ? "is-out" : "is-in")} data-activity={!out && value.activity ? value.activity : undefined} aria-hidden={out}>
          <PhaseGlyph phase={value.phase} activity={value.activity} />
          <span className={cls(!out && "call-phase-label")}>{pillLabel(value)}</span>
        </span>
      ))}
    </span>
  );
}

function splitError(text: string, agentName: string): { title: string; body: string } {
  const m = /^(.*?[.!?])\s+(.*)$/.exec(text.trim());
  const title = (m ? m[1] : text).replace(/[.!?]$/, "");
  const rest = m ? m[2] : "";
  return { title, body: `${rest ? `${rest} ` : ""}Until then ${agentName} can’t hear you.` };
}

function useLevels(root: RefObject<HTMLElement | null>, active: boolean, speaking: boolean): void {
  const speakingRef = useRef(speaking);
  speakingRef.current = speaking;
  useEffect(() => {
    const el = root.current;
    if (!el || !active) return;
    if (prefersReducedMotion()) {
      el.style.setProperty("--level", "0");
      el.style.setProperty("--amp", "0");
      return;
    }
    let mic = 0;
    const off = calls.subscribeLevel((level) => {
      mic = level;
    });
    const stop = runFigureMotion(el, () => {
      const speaking = speakingRef.current;
      let playback = 0;
      if (speaking) {
        try {
          playback = playbackLevel();
        } catch {
          playback = 0;
        }
      }
      return { mic, playback, speaking };
    });
    return () => {
      off();
      stop();
    };
  }, [active, root]);
}

function Rings({ agentId, agentName, phase, size, who, look }: { agentId: string; agentName: string; phase: StagePhase; size: "desk" | "phone" | "ring"; who?: string; look?: Look | null }) {
  const state = ORB_STATE[phase];
  const tint = useAgentTint(agentId, look);
  const figure = <Avatar id={agentId} name={agentName} figure="full" size={size === "desk" ? 176 : 156} state={state} look={look} className="call-avatar" />;
  return (
    <div className={cls("rings", `rings-${size}`, `ph-${phase}`)} style={tint ? { ["--ft" as string]: tint } : undefined}>
      <span className="ring r1" />
      <span className="ring r2" />
      <svg className="arc" viewBox="0 0 100 100" aria-hidden="true">
        <rect x="2.3" y="2.3" width="95.4" height="95.4" rx="29.6" pathLength={100} />
      </svg>
      <span className="rings-figure">
        {who ? (
          <span className="room-who" data-who={who}>
            {figure}
          </span>
        ) : (
          figure
        )}
      </span>
    </div>
  );
}

type Shown = { session: Session; agentName: string; call: CallView | null; phase: Phase | undefined; activity: ActivityKind | null; mini: boolean };

export function CallStage({
  session,
  agentName,
  call,
  phase,
  activity,
  agents,
  calls: legs,
  servers,
  offline,
  voiceWarning,
  otherRing,
  minimized,
  narrow,
  onShowInfo,
  onMinimize,
  onTypeInChat
}: {
  session: Session | null;
  agentName: string;
  call: CallView | null;
  phase: Phase | undefined;
  activity: ActivityKind | null;
  agents: AgentView[];
  calls: Record<string, CallView>;
  servers: EnvironmentLink[];
  offline: boolean;
  voiceWarning: string;
  otherRing: { call: CallView; agentName: string } | null;
  minimized: boolean;
  narrow: boolean;
  onShowInfo?: () => void;
  onMinimize: () => void;
  onTypeInChat: (agentId: string) => void;
}) {
  const [kept, setKept] = useState<Shown | null>(session ? { session, agentName, call, phase, activity, mini: minimized } : null);
  const [entered, setEntered] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const tr = useRef<HTMLDivElement>(null);
  const hangup = useRef<HTMLButtonElement>(null);
  const tap = useRef<HTMLButtonElement>(null);
  const sessionKey = session ? String(session.since) : null;
  const tapping = !!session?.tap;

  useEffect(() => {
    if (session) {
      setKept({ session, agentName, call, phase, activity, mini: minimized });
      return;
    }
    if (!kept) return;
    setEntered(false);
    const t = setTimeout(() => setKept(null), prefersReducedMotion() ? 140 : 540);
    return () => clearTimeout(t);
  }, [session, agentName, call, phase, activity, minimized]);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const place = (p: { x: number; y: number } | null) => {
      const r = el.getBoundingClientRect();
      const at = p ?? { x: r.left + r.width / 2, y: r.top + r.height * 0.9 };
      el.style.setProperty("--cx", `${Math.round(at.x - r.left)}px`);
      el.style.setProperty("--cy", `${Math.round(at.y - r.top)}px`);
    };
    if (sessionKey) {
      place(origin ?? callButtonCenter());
      origin = null;
      setEntered(false);
      let r2 = 0;
      const r1 = requestAnimationFrame(() => {
        r2 = requestAnimationFrame(() => setEntered(true));
      });
      return () => {
        cancelAnimationFrame(r1);
        cancelAnimationFrame(r2);
      };
    }
    place(callButtonCenter());
  }, [sessionKey]);

  const live = session ? { session, agentName, call, phase, activity, mini: minimized } : kept;
  const open = !!session && !minimized;
  const meeting = !tapping && live?.call?.floor ? live.call : null;

  useEffect(() => {
    if (open && entered) (tapping ? tap.current : hangup.current)?.focus({ focusVisible: false } as FocusOptions);
  }, [open, entered, tapping, meeting?.id]);

  const stage = live ? stagePhase(live.session, live.phase, offline) : "connecting";
  useLevels(root, open, stage === "speaking");
  const room = useRoom(live && !meeting ? { session: live.session, agentName: live.agentName, calls: legs, agents, servers, offline } : null);
  useRoomMotion(root, room && open ? room.layout.large.who : null);
  useSeatFocus(root, room && open ? room.layout.large.who : null);

  const transcript = live?.call?.transcript ?? [];
  useLayoutEffect(() => {
    const el = tr.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    el.classList.toggle("is-overflow", el.scrollHeight > el.clientHeight + 1);
  });

  if (!live) return null;
  if (meeting?.floor) {
    return (
      <div
        ref={root}
        className={cls("call-stage is-meeting", entered && !!session && "is-open", live.mini && "is-mini")}
        role="dialog"
        aria-modal={open && narrow}
        aria-label={`Call with ${speakerLabel(meeting.floor)}`}
        aria-hidden={!open}
        inert={!open}
        data-phase={stage}
      >
        <MeetingStage key={meeting.id} open={open} session={live.session} call={meeting} floor={meeting.floor}
          hostName={live.agentName} phase={stage} agents={agents} legs={legs} servers={servers}
          warning={voiceWarning} otherRing={otherRing} minimize={onMinimize} showInfo={onShowInfo} hangup={hangup} />
      </div>
    );
  }
  if (!room) return null;
  const s = live.session;
  const name = live.agentName;
  const { layout, seated } = room;
  const large = layout.large;
  const server = servers.find((env) => env.current)?.name ?? null;
  const timer = <span className="st-time call-timer">{s.callId ? <Timer since={callSince(s, live.call)} /> : "0:00"}</span>;
  const visible = transcript.slice(-3);
  const offset = transcript.length - visible.length;
  const micErr = s.micError ? splitError(s.micError, name) : null;
  const sub = s.leaving ? "" : !s.micError && s.mic === "starting" ? (s.micNote ?? "Turning on the microphone…") : !s.micError && s.muted ? "Your microphone is off" : "";
  const closing = !session;

  return (
    <div
      ref={root}
      className={cls("call-stage", narrow && "is-phone", entered && !!session && "is-open", live.mini && "is-mini", closing && "is-closing", tapping && "is-tap")}
      role="dialog"
      aria-modal={open && narrow}
      aria-label={`Call with ${name}`}
      aria-hidden={!open}
      inert={!open}
      data-phase={stage}
    >
      <div className="stage-bg" aria-hidden="true" />
      <div className="st-top st-in" style={{ ["--i" as string]: 0 }} inert={tapping}>
        {narrow && (
          <button type="button" className="glass-btn st-min" onClick={onMinimize} aria-label="Minimize call" title="Minimize">
            <MinimizeIcon size={20} strokeWidth={2} />
          </button>
        )}
        <span className={cls("st-dot", s.callId && "is-live")} aria-hidden="true" />
        <span className="st-agent">{layout.top.label ?? name}</span>
        {timer}
        <span className="st-fill" />
        <span className="room-count">{inRoom(layout.top.count)}</span>
        {onShowInfo && (
          <button type="button" className="glass-btn" onClick={onShowInfo} aria-label="Show sub-agents" title="Show sub-agents">
            <PanelRightIcon size={18} />
          </button>
        )}
        {!narrow && (
          <button type="button" className="glass-btn st-min" onClick={onMinimize} aria-label="Minimize call" title="Minimize">
            <MinimizeIcon size={18} />
          </button>
        )}
      </div>
      <div className="st-center room-main" inert={tapping}>
        <div className="st-in st-av" style={{ ["--i" as string]: 1 }}>
          <Rings agentId={large.agentId} agentName={large.name} phase={s.joining && !offline ? "joining" : stage} size={narrow ? "phone" : "desk"} who={large.who} look={large.remote ? large.look : undefined} />
        </div>
        <div className="room-info">
          <div key={large.who} className="room-id st-in" style={{ ["--i" as string]: 2 }}>
            <h2 className="call-name">{large.name}</h2>
            <RoomUnder large={large} />
          </div>
          <div className="st-in" style={{ ["--i" as string]: 3 }}>
            <PhasePill phase={stage} activity={live.activity} />
          </div>
          <RoomSay transfer={s.transfer} announce={!s.leaving} note={sub} />
        </div>
      </div>
      <RoomGroups groups={layout.groups} callId={s.callId} shown={seated && !tapping} />
      <div className="st-body" inert={tapping}>
        {otherRing && (
          <div className="call-other" role="alert">
            <PhoneIcon size={16} />
            <span className="call-other-text">{otherRing.agentName} is calling</span>
            <button
              type="button"
              className="pill-btn green"
              onClick={(e) => {
                markCallOrigin(e.currentTarget);
                calls.hangUp();
                calls.accept(otherRing.call);
              }}
            >
              End and answer
            </button>
            <button type="button" className="pill-btn glass" onClick={() => calls.decline(otherRing.call)}>
              Decline
            </button>
          </div>
        )}
        {offline && (
          <p className="call-banner call-offline" role="status">
            <WifiOffIcon size={16} strokeWidth={2} />
            <span>
              Connection lost, reconnecting.
              {s.queued > 0 && ` What you say will be sent when it’s back (phrases: ${s.queued}).`}
            </span>
          </p>
        )}
        {voiceWarning && !offline && (
          <p className="call-banner call-voice" role="alert">
            {voiceWarning}
          </p>
        )}
        <div className={cls("call-alert call-warn", micErr && "is-on")} role={micErr ? "alert" : undefined} aria-hidden={!micErr}>
          {micErr && (
            <>
              <span className="call-alert-icon" aria-hidden="true">
                <MicOffIcon size={22} strokeWidth={2} />
              </span>
              <span className="call-alert-title">{micErr.title}</span>
              <span className="call-alert-body">{micErr.body}</span>
              <span className="call-alert-actions">
                <button type="button" className="pill-btn white call-retry" onClick={() => calls.retryMic()}>
                  <RefreshIcon size={16} strokeWidth={2} />
                  Try again
                </button>
                <button type="button" className="pill-btn glass" onClick={() => onTypeInChat(s.agentId)}>
                  Type in chat
                </button>
              </span>
            </>
          )}
        </div>
        <div
          className={cls("call-transcript", micErr && "is-faded")}
          ref={tr}
          role="log"
          aria-label="Transcript"
        >
          {visible.length === 0 ? (
            <p className="call-hint">{s.callId ? "Speak any time. You can interrupt." : `You can start talking, ${name} will catch up`}</p>
          ) : (
            visible.map((l, i) => {
              const index = offset + i;
              const silent = l.who === "agent" && s.unspoken.includes(index);
              const latest = i === visible.length - 1;
              return (
                <p key={index} className={cls("tline", `tline-${l.who}`, !latest && "is-old", silent && "is-silent")}>
                  <span className="tline-who">{l.who === "andrei" ? "You" : name}</span>
                  <span className="tline-text">
                    {latest
                      ? l.text.split(/(\s+)/).map((w, k) => (
                          <span key={k} className="w" style={{ animationDelay: `${Math.min(k * 22, 900)}ms` }}>
                            {w}
                          </span>
                        ))
                      : l.text}
                    {silent && <span className="tline-note"> (not heard)</span>}
                  </span>
                </p>
              );
            })
          )}
        </div>
      </div>
      <div className={cls("st-ctl", narrow && "is-phone")} inert={tapping}>
        <CallText agentId={s.agentId} callId={s.leaving ? null : s.callId} name={name} />
        <div className="st-ctl-row">
          <button
            type="button"
            className={cls("ctl", "ctl-mute", "st-in", s.muted && "is-on", s.mic === "error" && "is-dim")}
            style={{ ["--i" as string]: 4 }}
            onClick={() => calls.toggleMute()}
            disabled={s.mic === "error"}
            aria-pressed={s.muted}
            aria-label={s.muted ? "Unmute microphone" : "Mute microphone"}
          >
            <span className="cb">
              <span className="ic-a">
                <MicIcon size={28} strokeWidth={2} />
              </span>
              <span className="ic-b">
                <MicOffIcon size={28} strokeWidth={2} />
              </span>
            </span>
            <span className="lbl">{s.muted ? "Unmute" : "Mute"}</span>
          </button>
          {narrow ? (
            <button type="button" className="ctl st-in" style={{ ["--i" as string]: 5 }} onClick={onMinimize} aria-label="Back to the chat">
              <span className="cb">
                <MessageIcon size={26} strokeWidth={2} />
              </span>
              <span className="lbl">Chat</span>
            </button>
          ) : (
            <button type="button" ref={hangup} className="ctl ctl-end st-in" style={{ ["--i" as string]: 5 }} onClick={() => calls.hangUp()} aria-label="End call">
              <span className="cb red">
                <HangupIcon size={30} />
              </span>
              <span className="lbl">{s.callId ? "End" : "Cancel"}</span>
            </button>
          )}
        </div>
        {narrow && (
          <button type="button" ref={hangup} className="ctl ctl-end ctl-big st-in" style={{ ["--i" as string]: 6 }} onClick={() => calls.hangUp()} aria-label="End call">
            <span className="cb red">
              <HangupIcon size={32} />
            </span>
          </button>
        )}
      </div>
      {s.tap && !closing && <TapToContinue name={name} server={server} button={tap} onContinue={() => calls.continueCall()} onSkip={() => calls.hangUp()} />}
    </div>
  );
}

export function CallBar({
  session,
  home,
  agentName,
  call,
  phase,
  activity,
  offline,
  onMaximize
}: {
  session: Session | null;
  home?: string;
  agentName: string;
  call: CallView | null;
  phase: Phase | undefined;
  activity: ActivityKind | null;
  offline: boolean;
  onMaximize: () => void;
}) {
  const [kept, setKept] = useState<{ session: Session; agentName: string; call: CallView | null; phase: Phase | undefined; activity: ActivityKind | null } | null>(session ? { session, agentName, call, phase, activity } : null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (session) {
      setKept({ session, agentName, call, phase, activity });
      const r = requestAnimationFrame(() => setOpen(true));
      return () => cancelAnimationFrame(r);
    }
    setOpen(false);
    const t = setTimeout(() => setKept(null), 280);
    return () => clearTimeout(t);
  }, [session, agentName, call, phase, activity]);
  const live = session ? { session, agentName, call, phase, activity } : kept;
  const stage = live ? stagePhase(live.session, live.phase, offline) : "connecting";
  const floor = live?.call?.floor;
  const speaker = floor?.activeSpeaker;
  const hands = floor?.participants.filter((p) => p.handRaised).length ?? 0;
  const label = floor ? speakerLabel(floor, home) : [live?.agentName, home].filter(Boolean).join(" · ");
  const pill = pillOf(stage, speaker ? null : live?.activity);
  const shown = useTransferShown(live?.session.transfer);
  const move = shown ? joinedOf(live?.session.transfer) : null;
  return (
    <div className={cls("callbar", open && !!session && "is-open")} aria-hidden={!session} inert={!session}>
      {live && (
        <div className="callbar-inner" role="region" aria-label={`Call with ${label}`}>
          <span className="bar-dot" aria-hidden="true" />
          <span className={cls("bar-title", move && "is-joined")}>{move ? joinedLine(move) : `Call with ${label}`}</span>
          {hands > 0 && <span role="img" aria-label={`Raised hands, ${hands}`}><Hand number={hands} /></span>}
          <span className="sr-only" aria-live="polite">
            {speaker ? label : move && !live.session.leaving ? joinedSpeech(move) : ""}
          </span>
          <span className="bar-time">{live.session.callId ? <Timer since={callSince(live.session, live.call)} /> : "0:00"}</span>
          <span className={cls("bar-phase", `phase-${stage}`, pill.activity && `act-${pill.activity}`)} data-activity={pill.activity ?? undefined}>
            <PhaseGlyph phase={stage} activity={pill.activity} />
            <span>{pillLabel(pill)}</span>
          </span>
          <span className="bar-fill" />
          <button
            type="button"
            className={cls("bar-btn", live.session.muted && "is-on")}
            onClick={() => calls.toggleMute()}
            aria-pressed={live.session.muted}
            aria-label={live.session.muted ? "Unmute microphone" : "Mute microphone"}
          >
            {live.session.muted ? <MicOffIcon size={16} /> : <MicIcon size={16} />}
          </button>
          <button type="button" className="bar-btn red" onClick={() => calls.hangUp()} aria-label="End call">
            <HangupIcon size={18} />
          </button>
          <button type="button" className="bar-btn plain" onClick={onMaximize} aria-label="Open call screen" title="Open call screen">
            <MaximizeIcon size={16} />
          </button>
        </div>
      )}
    </div>
  );
}

export function IncomingCall({
  call,
  agentName,
  narrow,
  onDecline,
  onMessage
}: {
  call: CallView;
  agentName: string;
  narrow: boolean;
  onDecline: () => void;
  onMessage: () => void;
}) {
  const accept = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    accept.current?.focus({ focusVisible: false } as FocusOptions);
    setLeaving(false);
    const r = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(r);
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

  const decline = () => {
    if (leaving) return;
    calls.decline(call);
    if (prefersReducedMotion()) {
      onDecline();
      return;
    }
    setLeaving(true);
    setTimeout(onDecline, 220);
  };

  const take = () => {
    markCallOrigin(accept.current);
    calls.accept(call);
  };

  const reason = call.reason || "Wants to talk";

  if (narrow) {
    return (
      <div className={cls("ring-card", "is-phone", shown && "is-shown", leaving && "is-leaving")} role="alertdialog" aria-modal="true" aria-label={`${agentName} is calling`}>
        <div className="stage-bg" aria-hidden="true" />
        <p className="ring-caption">
          <CrewLogo kind="lockup" height={13} dark />
          call
        </p>
        <h2 className="ring-name">{agentName}</h2>
        <p className="ring-reason call-reason">{reason}</p>
        <div className="ring-figure">
          <Rings agentId={call.agentId} agentName={agentName} phase="connecting" size="ring" />
        </div>
        <div className="ring-fill" />
        <div className="ring-msg">
          <button type="button" className="ctl" onClick={onMessage} aria-label="Reply with a message">
            <span className="cb small">
              <MessageIcon size={22} strokeWidth={2} />
            </span>
            <span className="lbl">Message</span>
          </button>
        </div>
        <div className="ring-actions">
          <button type="button" className="ctl" onClick={decline} aria-label="Decline call">
            <span className="cb red big">
              <HangupIcon size={34} />
            </span>
            <span className="lbl">Decline</span>
          </button>
          <button type="button" ref={accept} className="ctl" onClick={take} aria-label="Accept call">
            <span className="cb green big">
              <PhoneFillIcon size={30} />
            </span>
            <span className="lbl">Accept</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={cls("ring-card", shown && "is-shown", leaving && "is-leaving")} role="alertdialog" aria-label={`${agentName} is calling`}>
      <div className="ring-top">
        <span className="ring-av">
          <span className="ring-halo" aria-hidden="true" />
          <Avatar id={call.agentId} name={agentName} size={44} />
        </span>
        <span className="ring-who">
          <span className="ring-name">{agentName}</span>
          <span className="ring-calling">
            <PhoneIcon size={13} strokeWidth={2.2} />
            is calling you
          </span>
        </span>
      </div>
      <p className="ring-reason call-reason">«{reason}»</p>
      <div className="ring-buttons">
        <button type="button" className="pillbtn red" onClick={decline} aria-label="Decline call">
          <HangupIcon size={20} />
          Decline
        </button>
        <button type="button" ref={accept} className="pillbtn green" onClick={take} aria-label="Accept call">
          <PhoneFillIcon size={18} />
          Accept
        </button>
      </div>
      <button type="button" className="ring-reply" onClick={onMessage}>
        Reply with a message
      </button>
    </div>
  );
}
