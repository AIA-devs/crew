import { useLayoutEffect, useRef } from "react";
import type { MeetingChoice, MeetingMember, ScopeRow } from "../meeting.ts";
import type { StagePhase } from "../stagePhase.ts";
import { cls } from "../util.ts";
import { Avatar } from "./Avatar.tsx";
import { CloseIcon, MicOffIcon, ServerIcon, TaskIcon } from "./icons.tsx";

export type SelectMember = (choice: MeetingChoice | MeetingMember) => void;

export function Hand({ number }: { number: number }) {
  return (
    <span className="meet-hand" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
        <path d="M5 13V5.8a1.4 1.4 0 0 1 2.8 0V12h1V3a1.4 1.4 0 0 1 2.8 0v9h1V2.4a1.4 1.4 0 1 1 2.8 0V12h1V5a1.4 1.4 0 0 1 2.8 0v10a8 8 0 0 1-14.4 4.8l-3.5-5a1.6 1.6 0 0 1 2.4-2.1l2.4 2.4Z" />
      </svg>
      {number}
    </span>
  );
}

export function identity(member: MeetingMember): string {
  return [member.name, member.server].filter(Boolean).join(" · ");
}

function memberLabel(member: MeetingMember): string {
  const who = identity(member) + (member.host ? ", host" : "") + (member.orchestrator ? ", orchestrator" : "");
  if (member.active) return who + ", active speaker";
  return "Switch to " + who + (member.hand ? ", hand raised, number " + member.hand : "");
}

export function BirdTile({ member, phase, locked, select, previous }: {
  member: MeetingMember;
  phase: StagePhase;
  locked: boolean;
  select: SelectMember;
  previous: boolean;
}) {
  const active = member.active;
  const state = active && (phase === "listening" || phase === "speaking" || phase === "thinking") ? phase : "idle";
  return (
    <button
      type="button"
      className={cls("meet-bird", active && "is-active", member.pending && "is-pending", previous && "was-presenting")}
      data-member={member.key}
      aria-current={active || undefined}
      aria-label={memberLabel(member)}
      aria-disabled={active || locked}
      aria-busy={member.pending || undefined}
      title={memberLabel(member)}
      tabIndex={active ? -1 : 0}
      onClick={() => { if (!locked && !active) select(member); }}
    >
      <Avatar id={member.agentId} name={member.name} look={member.look} size={160} figure="full" state={state} className={active ? "call-avatar" : undefined} />
      <span className="meet-corner">
        {member.hand ? <Hand number={member.hand} /> : active ? (
          <span className={cls("meet-sound", state === "speaking" && "is-talking")} aria-hidden="true"><i /><i /><i /></span>
        ) : <MicOffIcon size={16} />}
      </span>
      <span className="meet-label">
        <span className="meet-name">{member.name}</span>
        {member.server && <span className="meet-server">{member.server}</span>}
        {member.host && <span className="meet-host">Host</span>}
      </span>
    </button>
  );
}

export function MeetingPeople({ members, scopes, choices, locked, select, close }: {
  members: MeetingMember[];
  scopes: ScopeRow[];
  choices: MeetingChoice[];
  locked: boolean;
  select: SelectMember;
  close: () => void;
}) {
  const dismiss = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => dismiss.current?.focus(), []);
  return (
    <aside className="meet-people" aria-label="People">
      <header>
        <h2>People</h2>
        <button type="button" className="meet-icon" onClick={close} ref={dismiss} aria-label="Close people"><CloseIcon size={22} /></button>
      </header>
      <div className="meet-list">
        <h3>In this call ({members.length})</h3>
        {members.map((m) => (
          <button type="button" key={m.key} aria-label={memberLabel(m)} aria-disabled={locked || m.active} onClick={() => { if (!m.active && !locked) select(m); }}>
            <Avatar id={m.agentId} look={m.look} name={m.name} size={36} />
            <span>{m.name}<small>{[m.server, m.host && "Host", m.orchestrator && "Orchestrator", m.active && "Active speaker"].filter(Boolean).join(" · ")}</small></span>
            {m.hand && <Hand number={m.hand} />}
          </button>
        ))}
        {scopes.length > 0 && <h3>Orchestrators</h3>}
        {scopes.map(({ key, project, label, detail, member, choice }) => (
          <button
            type="button"
            key={key}
            aria-label={`${project ? "Project" : "Server"} ${label}, ${detail}`}
            disabled={!choice || locked || members[0].key === member}
            onClick={() => { if (choice) select(choice); }}
          >
            <span className="meet-list-icon">{project ? <TaskIcon /> : <ServerIcon />}</span>
            <span>{label}<small className={!choice ? "meet-issue" : undefined}>{detail}</small></span>
          </button>
        ))}
        {choices.length > 0 && <h3>Bring into the call</h3>}
        {choices.map((c) => (
          <button
            type="button"
            key={c.key}
            aria-label={"Invite " + c.name + (c.busy ? ", in another call" : "")}
            disabled={locked || c.busy}
            onClick={() => select(c)}
          >
            {c.agent ? <Avatar id={c.agent.id} name={c.name} size={36} /> :
              <span className="meet-list-icon">{"threadId" in c.to ? <TaskIcon /> : <ServerIcon />}</span>}
            <span>{c.name}<small>{c.detail}</small></span>
          </button>
        ))}
      </div>
    </aside>
  );
}
