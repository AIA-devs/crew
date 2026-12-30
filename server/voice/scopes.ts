import { basename } from "node:path";
import type { AgentConfig } from "../config.ts";
import { flat } from "../fold.ts";
import type { MeetingScope } from "./room.ts";

type Person = { id: string; name: string };
const missing = "No orchestrator configured";
const ambiguous = "Several possible orchestrators";
const invalid = "Configured orchestrator unavailable";

function scope(kind: MeetingScope["kind"], name: string, environment: string | null, people: Person[], id: string | null, error?: string): MeetingScope {
  const match = id && !error ? people.find((p) => p.id === id) : undefined;
  return { kind, name, environment, agentId: match?.id ?? null, agentName: match?.name ?? null, ...(match ? {} : { error: error ?? (id ? invalid : people.length > 1 ? ambiguous : missing) }) };
}

export function localScopes(own: string | null, front: string | null, configured: string | null, rules: string, agents: readonly AgentConfig[], display: (id: string) => string): MeetingScope[] {
  const eligible = agents.filter((a) => !a.sourceThreadId).map((a) => ({ id: a.id, name: display(a.id), root: a.projectRoot }));
  const serverPeople = configured ? agents.map((a) => ({ id: a.id, name: display(a.id) })) : eligible;
  const result = [scope("server", own ?? "Here", own, serverPeople, front, configured && !front ? invalid : undefined)];
  const projects = new Map<string, { name: string; roots: Set<string>; people: Person[]; ids: string[] }>();
  const get = (name: string) => {
    const key = name.toLowerCase();
    const group = projects.get(key) ?? { name, roots: new Set<string>(), people: [] as Person[], ids: [] as string[] };
    projects.set(key, group);
    return group;
  };
  for (const agent of eligible) {
    const name = flat(basename(agent.root), 100);
    if (!name) continue;
    const project = get(name);
    project.roots.add(agent.root);
    project.people.push(agent);
  }
  for (const item of rules.split(",").filter((part) => part.trim())) {
    const [name, id, ...extra] = item.split("=").map((part) => part.trim());
    if (!name || !id || extra.length) throw new Error("CREW_PROJECT_ORCHESTRATORS expects project=agent entries separated by commas");
    get(name).ids.push(id);
  }
  for (const { name, people, roots, ids } of projects.values()) {
    const id = ids[0] ?? (people.length === 1 ? people[0]!.id : null);
    result.push(scope("project", name, own, people, id, roots.size > 1 || ids.length > 1 ? ambiguous : undefined));
  }
  return result;
}

export function peerScopes(server: string, front: string | null, agents: Person[], raw: unknown): MeetingScope[] {
  const result = [scope("server", server, server, agents, front)];
  if (!Array.isArray(raw)) return result;
  const projects = new Map<string, MeetingScope>();
  for (const item of raw.slice(0, 101)) {
    if (item?.kind !== "project" || typeof item.name !== "string") continue;
    const name = flat(item.name, 100);
    if (!name) continue;
    const key = name.toLowerCase();
    const error = projects.has(key) ? ambiguous : [ambiguous, missing, invalid].includes(item.error) ? String(item.error) : undefined;
    projects.set(key, scope("project", name, server, agents, typeof item.agentId === "string" ? item.agentId : null, error));
  }
  return [...result, ...projects.values()];
}
