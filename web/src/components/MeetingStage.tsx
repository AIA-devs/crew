import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { calls, type Session } from "../callSession.ts";
import type { EnvironmentLink } from "../environments.ts";
import { captionAuthor, inviteChoices, liveCaptions, meetingRoster, memberKey, scopeRows } from "../meeting.ts";
import { pressTile, usePress } from "../roomSwitch.ts";
import { PHASE_LABEL, type StagePhase } from "../stagePhase.ts";
import { duration } from "../time.ts";
import { callSince } from "../transfer.ts";
import type { AgentView, CallView, MeetingFloor } from "../types.ts";
import { useNow } from "../useNow.ts";
import { cls } from "../util.ts";
import { CallText } from "./CallText.tsx";
import { BirdTile, Hand, identity, MeetingPeople, type SelectMember } from "./MeetingPeople.tsx";
import { PresentationPane, usePresentation } from "./PresentationPane.tsx";
import { ChevronDownIcon, CloseIcon, HangupIcon, MaximizeIcon, MessageIcon, MicIcon, MicOffIcon, MinimizeIcon, MonitorIcon, PanelRightIcon, UsersIcon, WaveformIcon } from "./icons.tsx";

type Props = {
  open: boolean;
  session: Session;
  call: CallView;
  floor: MeetingFloor;
  hostName: string;
  phase: StagePhase;
  agents: AgentView[];
  legs: Record<string, CallView>;
  servers: EnvironmentLink[];
  warning: string;
  otherRing: { call: CallView; agentName: string } | null;
  minimize(): void;
  showInfo?: () => void;
  hangup: RefObject<HTMLButtonElement | null>;
};

function MeetingClock({ since }: { since: number }) {
  const now = useNow(1000);
  return <time className="meet-clock" aria-label="Call duration">{duration(now - since)}</time>;
}

function CaptionLines({ call, floor, hostName, session }: Pick<Props, "call" | "floor" | "hostName" | "session">) {
  const lines = liveCaptions(call.transcript, floor);
  const caption = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = caption.current;
    if (!el) return;
    const tail = () => { el.scrollTop = el.scrollHeight; };
    tail();
    const observer = new ResizeObserver(tail);
    observer.observe(el);
    return () => observer.disconnect();
  }, [call.transcript]);
  return (
    <div className="meet-captions" role="log" aria-label="Transcript" ref={caption}>
      {lines.map(({ line, index }) => {
        const silent = line.who === "agent" && session.unspoken.includes(index);
        return (
          <p key={index}>
            <strong>{captionAuthor(line, hostName)}</strong>{" "}{line.text}{silent && " (not heard)"}
          </p>
        );
      })}
    </div>
  );
}

function MeetingAlerts({ session, phase, warning, otherRing }: Pick<Props, "session" | "phase" | "warning" | "otherRing">) {
  if (otherRing) return (
    <div className="meet-alert" role="alert">
      <span>{otherRing.agentName} is calling</span>
      <button type="button" onClick={() => { calls.hangUp(); calls.accept(otherRing.call); }}>End and answer</button>
      <button type="button" onClick={() => calls.decline(otherRing.call)}>Decline</button>
    </div>
  );
  if (phase === "offline") return <div className="meet-alert" role="status">Reconnecting…</div>;
  if (session.mic === "starting") return <div className="meet-alert" role="status">{session.micNote ?? "Starting microphone…"}</div>;
  if (session.micError) return (
    <div role="alert" className="meet-alert">
      <span>{session.micError}</span>
      <button type="button" onClick={() => calls.retryMic()}>Retry</button>
    </div>
  );
  return warning ? <div role="alert" className="meet-alert">{warning}</div> : null;
}

export function MeetingStage({ open, session, call, floor, hostName, phase, agents, legs, servers, warning, otherRing, minimize, showInfo, hangup }: Props) {
  const [captions, setCaptions] = useState(true);
  const [panel, setPanel] = useState<"people" | "message" | null>(null);
  const [hidden, hide] = useState<string | null>(null);
  const [expanded, expand] = useState(false);
  const people = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const press = usePress();
  const home = servers.find((s) => s.current)?.name ?? floor.scopes?.find((s) => s.local && s.kind === "server")?.name ?? "";
  const scopes = useMemo(() => scopeRows(floor, home), [floor.scopes, home]);
  const members = meetingRoster(floor, call.agentId, home, agents, scopes);
  const speaker = members[0];
  const hands = members.filter((m) => m.hand !== null).length;
  const pending = floor.pendingSpeaker
    ? [floor.pendingSpeaker.name, floor.pendingSpeaker.environment?.name].filter(Boolean).join(" · ")
    : press?.callId === call.id ? press.name : null;
  const locked = !!pending || floor.pendingVersion != null || phase === "offline";
  const presentation = usePresentation(session.callId, session.agentId);
  const share = presentation && hidden !== presentation.id ? presentation : null;
  const full = !!share && expanded;
  const previous = share?.frozen ? memberKey(share.presenter) : null;
  const presenter = presentation && [presentation.presenter.name, presentation.presenter.environment?.name ?? home].filter(Boolean).join(" · ");
  const others = share ? [...members] : members.slice(1);
  if (previous) {
    const index = others.findIndex((m) => !m.active && !m.hand && m.key === previous);
    if (index > hands + 1) others.splice(hands + 1, 0, ...others.splice(index, 1));
  }
  const queueHead = members.find((m) => m.hand === 1)?.key;
  const focusSpeaker = () => rail.current?.parentElement?.querySelector<HTMLElement>(".meet-bird.is-active")?.focus({ preventScroll: true });

  useLayoutEffect(() => {
    if (!presentation) expand(false);
    if (hidden && presentation?.id !== hidden) hide(null);
  }, [presentation?.id, hidden]);

  useLayoutEffect(() => {
    rail.current?.scrollTo(0, 0);
  }, [speaker.key, queueHead, share?.id, full]);

  useLayoutEffect(() => {
    if (panel === "message") editor.current?.querySelector("input")?.focus();
  }, [panel]);

  const closePanel = () => {
    (panel === "people" ? people : message).current?.focus();
    setPanel(null);
  };
  useLayoutEffect(() => {
    if (panel) closePanel();
  }, [floor.floorVersion, speaker.key]);
  const select: SelectMember = (choice) => {
    if (locked || !pressTile(choice, call.id)) return;
    if (panel) closePanel();
    else focusSpeaker();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    if (panel) closePanel();
    else if (full) expand(false);
    else minimize();
  };

  return (
    <div className={cls("meet", full && "is-expanded")} onKeyDown={escape}>
      <div className="meet-space">
        <div className="meet-center" inert={panel === "people"}>
          <div className={cls("meet-grid", !!others.length && !full && "has-rail")}>
            {presentation && (
              <section className="meet-share" hidden={!share} aria-label={"Presentation by " + presenter}>
                <header>
                  <MonitorIcon size={20} />
                  <span className="meet-presenter">{presenter}</span>
                  <span className="meet-share-title">{presentation.title || (presentation.kind === "demo" ? "Demo" : "Drawing")}</span>
                  <button type="button" className="meet-icon" onClick={() => expand(!full)} aria-label={full ? "Return to room" : "Full screen"} title={full ? "Return to room" : "Full screen"}>
                    {full ? <MinimizeIcon /> : <MaximizeIcon />}
                  </button>
                  <button type="button" className="meet-icon" aria-label="Hide presentation" title="Hide presentation" onClick={() => { hide(presentation.id); expand(false); }}><CloseIcon /></button>
                </header>
                <div className="meet-content"><PresentationPane presentation={presentation} visible={!!share && open && !locked && panel !== "people"} /></div>
              </section>
            )}
            {!share && <BirdTile member={speaker} phase={phase} locked={locked} select={select} previous={false} />}
            <div className="meet-rail" ref={rail} hidden={!others.length || full}>
              {others.map((member) => <BirdTile key={member.key} member={member} phase={phase} locked={locked} select={select} previous={previous === member.key} />)}
            </div>
          </div>
          <div className="meet-status" role="status" aria-atomic="true">
            {pending ? <span>Connecting to {pending}…</span> :
              <span className={!share && (phase === "thinking" || phase === "joining") ? "" : "sr-only"}>{identity(speaker)} · {PHASE_LABEL[phase]}</span>}
          </div>
          {presentation && !share && <button className="meet-restore" type="button" onClick={() => hide(null)}><MonitorIcon size={18} /> Show presentation</button>}
        </div>
        {panel === "people" && <MeetingPeople members={members} scopes={scopes} choices={inviteChoices(floor, agents, servers, legs)} locked={locked} select={select} close={closePanel} />}
      </div>
      <MeetingAlerts session={session} phase={phase} warning={warning} otherRing={otherRing} />
      {captions && <CaptionLines call={call} floor={floor} hostName={hostName} session={session} />}
      {panel === "message" && (
        <div className="meet-editor" ref={editor}>
          <CallText key={speaker.key} agentId={session.agentId} callId={locked ? null : call.id} name={identity(speaker)} floorVersion={floor.floorVersion} />
          <button type="button" className="meet-icon" onClick={closePanel} aria-label="Close message"><CloseIcon /></button>
        </div>
      )}
      <div className="meet-title">
        <MeetingClock since={callSince(session, call)} />
        {showInfo && (
          <button type="button" className="meet-icon" onClick={showInfo} aria-label="Show sub-agents" title="Show sub-agents">
            <PanelRightIcon size={20} />
          </button>
        )}
        {full && <WaveformIcon size={16} />}
        <span title={full ? "Active speaker" : undefined}>{full ? identity(speaker) : "Crew"}</span>
      </div>
      <div className="meet-controls" role="group" aria-label="Call controls">
        <button type="button" className={cls("meet-icon", "meet-mic", session.muted && "is-muted")} onClick={() => calls.toggleMute()} disabled={session.mic === "error"}
          aria-pressed={session.muted} aria-label={session.muted ? "Unmute microphone" : "Mute microphone"} title={session.muted ? "Unmute" : "Mute"}>
          {session.muted ? <MicOffIcon size={24} /> : <MicIcon size={24} />}
        </button>
        <button type="button" className="meet-icon meet-cc" aria-pressed={captions} aria-label="Captions" title="Captions" onClick={() => setCaptions(!captions)}>
          <span aria-hidden="true">CC</span>
        </button>
        <button type="button" ref={hangup} className="meet-icon meet-end" aria-label="End call" title="End call" onClick={() => calls.hangUp()}><HangupIcon size={26} /></button>
        <div className="meet-tools">
          <button type="button" className="meet-icon" ref={people} aria-label={`People, ${members.length} in the call${hands ? ", " + hands + " raised" : ""}`} title="People" aria-expanded={panel === "people"} onClick={() => setPanel(panel === "people" ? null : "people")}>
            <UsersIcon size={23} />
            {hands ? <Hand number={hands} /> : <span className="meet-count">{members.length}</span>}
          </button>
          <button type="button" className="meet-icon" aria-label="Message in call" ref={message} title="Message in call" aria-expanded={panel === "message"} onClick={() => setPanel(panel === "message" ? null : "message")}><MessageIcon size={22} /></button>
        </div>
        <button type="button" className="meet-icon meet-min" aria-label="Minimize call" title="Minimize call" onClick={minimize}><ChevronDownIcon size={24} /></button>
      </div>
    </div>
  );
}
