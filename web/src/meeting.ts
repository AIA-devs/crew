import { lookFromKey } from "./brand/bird.ts";
import type { EnvironmentLink } from "./environments.ts";
import { roomTasks } from "./room.ts";
import type { AgentView, CallView, Look, MeetingFloor, MeetingScope, RoomSeat, SwitchTo, TranscriptLine } from "./types.ts";

export type MeetingMember = {
  key: string;
  agentId: string;
  name: string;
  server: string;
  look: Look | null;
  host: boolean;
  orchestrator: boolean;
  active: boolean;
  pending: boolean;
  hand: number | null;
  to: SwitchTo;
};

export type MeetingChoice = {
  key: string;
  name: string;
  detail: string;
  agent?: AgentView;
  busy?: boolean;
  to: SwitchTo;
};

function addressKey(server: string | null | undefined, agentId: string): string {
  return JSON.stringify([server?.toLowerCase() ?? null, agentId]);
}

export function memberKey(seat: RoomSeat): string {
  return addressKey(seat.environment?.name, seat.agentId);
}

export function speakerLabel(floor: MeetingFloor, home?: string): string {
  const active = floor.activeSpeaker;
  const duplicate = floor.participants.some((p) => p.agentId !== active.agentId && p.name === active.name &&
    p.environment?.name.toLowerCase() === active.environment?.name.toLowerCase());
  const name = duplicate ? active.name + " (" + active.agentId + ")" : active.name;
  return [name, active.environment?.name ?? home].filter(Boolean).join(" · ");
}

export function matchesFloor(floor: MeetingFloor, speaker: RoomSeat | undefined, version: number | undefined): boolean {
  return version === floor.floorVersion && (!speaker || memberKey(speaker) === memberKey(floor.activeSpeaker));
}

export function currentLine(floor: MeetingFloor, line: TranscriptLine): boolean {
  return matchesFloor(floor, line.speaker, line.floorVersion ?? (line.speaker ? floor.floorVersion : 1));
}

export type ScopeRow = {
  key: string;
  project: boolean;
  label: string;
  detail: string;
  member: string | null;
  choice: MeetingChoice | null;
};

function isLocal(scope: MeetingScope, home: string) {
  return scope.local ?? (!scope.environment || scope.environment.toLowerCase() === home.toLowerCase());
}

export function scopeRows(floor: MeetingFloor, home: string): ScopeRow[] {
  const rows = new Map<string, ScopeRow>();
  for (const scope of floor.scopes ?? []) {
    const project = scope.kind === "project";
    const local = isLocal(scope, home);
    const server = local ? null : scope.environment;
    const key = JSON.stringify([scope.kind, server?.toLowerCase(), scope.name.toLowerCase()]);
    const label = project ? [scope.name, scope.environment ?? home].filter(Boolean).join(" · ") : scope.name;
    const error = rows.has(key) ? "Multiple orchestrators" : scope.error;
    if (error || !scope.agentId?.trim() || (!local && !server?.trim())) {
      rows.set(key, { key, project, label, detail: error || "No orchestrator", member: null, choice: null });
      continue;
    }
    const agentId = scope.agentId;
    const name = scope.agentName || agentId;
    const to = server ? { environment: server, agentId } : { agentId };
    rows.set(key, { key, project, label, detail: name, member: addressKey(server, agentId), choice: { key, name, detail: label, to } });
  }
  return [...rows.values()].sort((a, b) => Number(a.project) - Number(b.project));
}

export function meetingRoster(floor: MeetingFloor, host: string, home: string, agents: AgentView[], scopes = scopeRows(floor, home)): MeetingMember[] {
  const active = memberKey(floor.activeSpeaker);
  const pending = floor.pendingSpeaker && memberKey(floor.pendingSpeaker);
  const unique = new Map(floor.participants.map((p) => [memberKey(p), p]));
  unique.set(active, floor.activeSpeaker);
  const waiting = [...unique.values()]
    .filter((p) => p.handRaised && memberKey(p) !== active)
    .sort((a, b) => (a.handOrder ?? Infinity) - (b.handOrder ?? Infinity))
    .map(memberKey);
  const members: MeetingMember[] = [];
  const orchestrators = new Set(scopes.map((s) => s.member));
  for (const [key, seat] of unique) {
    const local = seat.environment ? undefined : agents.find((a) => a.id === seat.agentId);
    const order = waiting.indexOf(key);
    members.push({
      key,
      agentId: seat.agentId,
      name: local?.name ?? seat.name,
      look: local?.look ?? lookFromKey(seat.look),
      server: seat.environment?.name ?? home,
      host: !seat.environment && host === seat.agentId,
      orchestrator: orchestrators.has(key),
      active: key === active,
      pending: key === pending,
      hand: order === -1 ? null : order + 1,
      to: seat.environment ? { environment: seat.environment.name, agentId: seat.agentId } : { agentId: seat.agentId }
    });
  }
  const rank = (m: MeetingMember) => m.active ? 0 : m.hand ?? members.length;
  return members.sort((a, b) => rank(a) - rank(b)).map((m) =>
    members.some((other) => m !== other && m.name === other.name && m.server === other.server)
      ? { ...m, name: m.name + " (" + m.agentId + ")" } : m
  );
}

export function inviteChoices(floor: MeetingFloor, agents: AgentView[], servers: EnvironmentLink[], calls: Record<string, CallView>): MeetingChoice[] {
  const local = [...floor.participants, floor.activeSpeaker].filter((s) => !s.environment);
  const busy = new Set(Object.values(calls).filter((c) => c.status === "active" || c.status === "ringing").map((c) => c.agentId));
  const options: MeetingChoice[] = [];
  const home = servers.find((s) => s.current)?.name ?? "This server";
  const counts = new Map<string, number>();
  for (const { name } of agents) counts.set(name, (counts.get(name) ?? 0) + 1);
  for (const agent of agents) {
    if (local.some((s) => s.agentId === agent.id)) continue;
    const inCall = busy.has(agent.id);
    const name = counts.get(agent.name)! > 1 ? agent.name + " (" + agent.id + ")" : agent.name;
    options.push({ key: "agent:" + agent.id, name, detail: inCall ? "In another call" : home, agent, busy: inCall, to: { agentId: agent.id } });
  }
  for (const server of floor.scopes ? [] : servers) {
    if (server.current) continue;
    if (server.frontId && floor.participants.some((s) => s.environment?.name.toLowerCase() === server.name.toLowerCase() && s.agentId === server.frontId)) continue;
    options.push({ key: "server:" + server.name, name: server.name, detail: server.front || "Other server", to: { environment: server.name } });
  }
  for (const task of roomTasks(agents).filter((t) => !local.some((s) => s.task?.threadId === t.threadId)).slice(0, 6)) {
    options.push({ key: "task:" + task.threadId, name: task.title.trim() || "Untitled task", detail: task.owner, to: { threadId: task.threadId } });
  }
  return options;
}

export function captionAuthor(line: TranscriptLine, hostName: string): string {
  if (line.who === "andrei") return "You";
  const speaker = line.speaker;
  if (!speaker) return hostName;
  return [speaker.name, speaker.environment?.name].filter(Boolean).join(" · ");
}

export function liveCaptions(transcript: TranscriptLine[], floor: MeetingFloor) {
  const lines: { line: TranscriptLine; index: number }[] = [];
  for (let index = transcript.length - 1; index >= 0 && lines.length < 2; index--) {
    const line = transcript[index];
    if (!currentLine(floor, line) || !line.text.trim()) continue;
    lines.unshift({ line: line.speaker ? line : { ...line, speaker: floor.activeSpeaker }, index });
  }
  return lines;
}
