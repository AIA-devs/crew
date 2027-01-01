import type { CallEnvironment, CallView, MeetingTarget } from "./types.ts";

export const MEETING_LIMIT = 12;
const HISTORY_KEY = "crew.meetings.v1";
const HISTORY_LENGTH = 20;
const PICKER_HASH = "#/meetings?birds=";

export type Bird = { agentId: string; name: string; server: string; url: string; task?: boolean };
export type RecentMeeting = { id: string; startedAt: string; birds: Bird[] };
type Listing = CallEnvironment & {
  local: boolean;
  agents: { id: string; name: string; inCall: boolean }[];
  error?: string;
};
export type Choice = Bird & { local: boolean; busy: boolean };
export type Directory = { name: string; birds: Choice[]; unavailable: boolean }[];

export function birdKey(bird: Bird): string {
  return JSON.stringify([bird.url.replace(/\/+$/, ""), bird.server.toLowerCase(), bird.agentId, !!bird.task]);
}

function validGroup(data: unknown): data is Bird[] {
  return Array.isArray(data) && data.length >= 2 && data.length <= MEETING_LIMIT &&
    data.every((b) => b && typeof b.agentId === "string" && typeof b.name === "string" &&
      typeof b.server === "string" && typeof b.url === "string") &&
    new Set(data.map(birdKey)).size === data.length;
}

export function recentMeetings(): RecentMeeting[] {
  try {
    const saved: RecentMeeting[] = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return saved.filter((m) => m && typeof m.id === "string" && typeof m.startedAt === "string" && validGroup(m.birds)).slice(0, HISTORY_LENGTH);
  } catch {
    return [];
  }
}

export function rememberMeeting(call: CallView, home: CallEnvironment): void {
  if (!call.floor || call.status !== "active") return;
  const members = new Map<string, Bird>();
  for (const seat of [...call.floor.participants, call.floor.activeSpeaker]) {
    const { name: server, url } = seat.environment ?? home;
    const task = !!seat.task || seat.taskOnly === true;
    const bird = { server, url, agentId: seat.agentId, name: task ? "Task bird" : seat.name, ...(task && { task: true }) };
    members.set(birdKey(bird), bird);
  }
  if (members.size < 2) return;
  const birds = [...members.values()];
  const anchor = birds.findIndex((b) => b.url === home.url && b.server === home.name && b.agentId === call.agentId);
  if (anchor > 0) birds.unshift(...birds.splice(anchor, 1));
  birds.forEach((bird, index) => {
    if (bird.task) bird.agentId = "task-" + (index + 1);
  });
  const history = recentMeetings().filter((meeting) => meeting.id !== call.id);
  history.unshift({ id: call.id, startedAt: call.startedAt, birds });
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, HISTORY_LENGTH)));
  } catch {
  }
}

export function directoryOf(servers: Listing[], origin: string): Directory {
  if (servers.filter((s) => s.local).length !== 1) throw new Error("Missing host");
  return servers.map((s) => ({
    name: s.name,
    unavailable: !!s.error,
    birds: s.error ? [] : s.agents.map((a) => ({
      server: s.name, url: s.local && !s.url ? origin : s.url,
      agentId: a.id, name: a.name, local: s.local, busy: a.inCall
    }))
  }));
}

export type Dial = { host: string; participants: MeetingTarget[] } | { prepare: string; server: string };

export function dialGroup(birds: Bird[], choices: Map<string, Choice>): Dial | null {
  if (!validGroup(birds)) return null;
  const matched: Choice[] = [];
  for (const bird of birds) {
    const choice = choices.get(birdKey(bird));
    if (!choice || choice.busy || bird.task) return null;
    matched.push(choice);
  }
  const host = matched.find((bird) => bird.local);
  if (host) {
    const participants = matched.map(({ local, agentId, server }) => local ? { agentId } : { agentId, environment: server });
    return { host: host.agentId, participants };
  }
  const first = matched[0]!;
  if (!URL.canParse(first.url)) return null;
  const url = new URL(first.url);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
  url.hash = PICKER_HASH + encodeURIComponent(JSON.stringify(matched.map(({ server, url, agentId }) => ({ server, url, agentId, name: agentId }))));
  return { prepare: url.href, server: first.server };
}

export function linkedGroup(hash: string): Bird[] | null {
  if (!hash.startsWith(PICKER_HASH) || hash.length > 32_768) return null;
  try {
    const data = JSON.parse(decodeURIComponent(hash.slice(PICKER_HASH.length)));
    return validGroup(data) ? data : null;
  } catch {
    return null;
  }
}
