import { peerScopes } from "./voice/scopes.ts";
import type { MeetingScope } from "./voice/room.ts";
import { AGENT_ID, type Environment } from "./config.ts";
import { errorText, UserError } from "./errors.ts";
import { flat, fold } from "./fold.ts";
import { PEER_HEADER, type PeerSigner } from "./peerKey.ts";
import { TRANSFER_TEXT } from "./texts.ts";

export const DIRECTORY_TIMEOUT_MS = 4000;
export const DIRECTORY_CACHE_MS = 20_000;
export const DIRECTORY_FIRST_WAIT_MS = 2000;
export const DIRECTORY_MAX_BYTES = 256 * 1024;
export const ABOUT_MAX = 300;
export const DIRECTORY_SUBS_MAX = 20;
export const BOOT_LINE_MAX = 1000;
export const BOOT_AGENTS = 8;
const AGENTS_MAX = 100;
const BOOT_ABOUT = 80;
const NAME_MAX = 60;
const STATUS_MAX = 40;
const TITLE_MAX = 120;
export { flat, fold };
export const SUB_ID = /^[A-Za-z0-9_-]{1,60}$/;

export type DirectorySub = { id: string; title: string; task: string | null; status: string };
export type DirectoryAgent = { id: string; name: string; about: string; status: string; inCall: boolean; voiceChatOf?: { threadId: string; title: string }; subagents: DirectorySub[] };
export type DirectoryPayload = { scopes?: MeetingScope[]; ok: true; environment: string | null; front: string | null; agents: DirectoryAgent[] };
export type ServerListing = { scopes?: MeetingScope[]; name: string; url: string; front: string | null; agents: DirectoryAgent[] };
export type ServerFailure = { name: string; url: string; error: string };
export type ServerFront = { agentId: string; name: string };
export type ServerEntry = ServerListing | ServerFailure;

export type DirectorySource = {
  agents(): { id: string; name: string; status: string }[];
  front(): string | null;
  about(agentId: string): string;
  inCall(agentId: string): boolean;
  voiceChatOf(agentId: string): { threadId: string; title: string } | null;
  subagents(agentId: string): DirectorySub[];
};

export type DirectoryDeps = {
  scopes?(): MeetingScope[];
  environments: readonly Environment[];
  environmentName: string | null;
  source: DirectorySource;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  cacheMs?: number;
  log?(kind: string, detail: object): void;
  peer?: PeerSigner | null;
};

export type LocalSourceDeps = {
  views(): { id: string; name: string; status: string }[];
  front(): string | null;
  about(agentId: string): string;
  sourceThread(agentId: string): string | null;
  threadTitle(threadId: string): string | null;
  inCall(agentId: string): boolean;
  subagents(agentId: string): DirectorySub[];
};

export function frontAgentOf(configured: string | null, active: readonly { id: string; sourceThreadId?: string }[]): string | null {
  if (configured) return active.some((agent) => agent.id === configured) ? configured : null;
  const plain = active.filter((agent) => !agent.sourceThreadId);
  return plain.length === 1 ? plain[0]!.id : null;
}

export function isFailure(entry: ServerEntry): entry is ServerFailure {
  return "error" in entry;
}

export function localSource(deps: LocalSourceDeps): DirectorySource {
  return {
    agents: () => deps.views(),
    front: () => deps.front(),
    about: (agentId) => deps.about(agentId),
    inCall: (agentId) => deps.inCall(agentId),
    voiceChatOf: (agentId) => {
      const threadId = deps.sourceThread(agentId);
      if (!threadId) return null;
      let title = "";
      try {
        title = deps.threadTitle(threadId) ?? "";
      } catch {}
      return { threadId, title };
    },
    subagents: (agentId) => deps.subagents(agentId).slice(0, DIRECTORY_SUBS_MAX),
  };
}

export async function readLimited(response: Response, max: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > max) {
    await response.body?.cancel().catch(() => {});
    throw new Error("its answer is too large");
  }
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error("its answer is too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function networkError(error: unknown, timeoutMs: number): string {
  const failure = error as { name?: unknown; cause?: unknown } | null;
  if (failure?.name === "TimeoutError" || failure?.name === "AbortError") return `no answer within ${Math.round(timeoutMs / 100) / 10} s`;
  const cause = failure?.cause;
  return flat(errorText(cause instanceof Error ? cause : error), 200).replace(/\.+$/, "") || "network error";
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" ? flat(value, max) : null;
}

function subId(value: unknown): string | null {
  return typeof value === "string" && SUB_ID.test(value) ? value : null;
}

function readSub(raw: unknown): DirectorySub | null {
  if (!raw || typeof raw !== "object") return null;
  const sub = raw as Record<string, unknown>;
  const id = subId(sub.id);
  if (!id) return null;
  return { id, title: text(sub.title, TITLE_MAX) ?? "", task: text(sub.task, NAME_MAX) || null, status: text(sub.status, STATUS_MAX) ?? "" };
}

function readAgent(raw: unknown): DirectoryAgent | null {
  if (!raw || typeof raw !== "object") return null;
  const agent = raw as Record<string, unknown>;
  const id = typeof agent.id === "string" && agent.id.length <= NAME_MAX && AGENT_ID.test(agent.id) ? agent.id : null;
  if (!id) return null;
  const voice = agent.voiceChatOf && typeof agent.voiceChatOf === "object" ? (agent.voiceChatOf as Record<string, unknown>) : null;
  const threadId = voice ? subId(voice.threadId) : null;
  return {
    id,
    name: text(agent.name, NAME_MAX) || id,
    about: text(agent.about, ABOUT_MAX) ?? "",
    status: text(agent.status, STATUS_MAX) ?? "",
    inCall: agent.inCall === true,
    ...(threadId ? { voiceChatOf: { threadId, title: text(voice!.title, TITLE_MAX) ?? "" } } : {}),
    subagents: (Array.isArray(agent.subagents) ? agent.subagents : []).slice(0, AGENTS_MAX).map(readSub).filter((sub): sub is DirectorySub => sub !== null).slice(0, DIRECTORY_SUBS_MAX),
  };
}

export function parseDirectory(raw: unknown, server?: string): { scopes?: MeetingScope[]; front: string | null; agents: DirectoryAgent[] } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  if (body.ok !== true || !Array.isArray(body.agents)) return null;
  const agents = body.agents.slice(0, AGENTS_MAX).map(readAgent).filter((agent): agent is DirectoryAgent => agent !== null);
  const front = text(body.front, NAME_MAX) || null;
  const id = front && agents.filter((agent) => agent.id === front).length === 1 ? front : null;
  const scopes = server && Array.isArray(body.scopes) ? peerScopes(server, id, agents, body.scopes) : undefined;
  return { front: id, agents, ...(scopes ? { scopes } : {}) };
}

export class Directory {
  private readonly deps: DirectoryDeps;
  private readonly cache = new Map<string, { at: number; entry: ServerEntry }>();
  private readonly pending = new Map<string, Promise<ServerEntry>>();

  constructor(deps: DirectoryDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  get here(): string {
    return this.deps.environmentName ?? "here";
  }

  others(): Environment[] {
    const own = this.deps.environmentName;
    if (own === null || this.deps.environments.length < 2) return [];
    return this.deps.environments.filter((env) => env.name !== own);
  }

  scopes(): MeetingScope[] { return this.deps.scopes?.() ?? []; }

  local(): DirectoryPayload {
    const source = this.deps.source;
    const agents = source.agents().map((view): DirectoryAgent => {
      const voice = source.voiceChatOf(view.id);
      return {
        id: view.id,
        name: view.name,
        about: flat(source.about(view.id), ABOUT_MAX),
        status: view.status,
        inCall: source.inCall(view.id),
        ...(voice ? { voiceChatOf: voice } : {}),
        subagents: source.subagents(view.id).slice(0, DIRECTORY_SUBS_MAX),
      };
    });
    return { ok: true, environment: this.deps.environmentName, front: source.front(), agents, ...(this.deps.scopes ? { scopes: this.scopes() } : {}) };
  }

  frontOf(name: string): ServerFront | null {
    if (name === this.deps.environmentName) {
      const id = this.deps.source.front();
      if (!id) return null;
      return { agentId: id, name: this.deps.source.agents().find((agent) => agent.id === id)?.name ?? id };
    }
    const env = this.others().find((item) => item.name === name);
    if (!env) return null;
    if (!this.fresh(name)) void this.entry(env);
    const entry = this.cache.get(name)?.entry;
    if (!entry || isFailure(entry) || !entry.front) return null;
    const agent = entry.agents.find((item) => item.id === entry.front);
    return agent ? { agentId: agent.id, name: agent.name } : null;
  }

  all(): Promise<ServerEntry[]> {
    return Promise.all(this.others().map((env) => this.entry(env)));
  }

  async meetingDirectory() {
    const peers = await Promise.all(this.others().map((env) => this.entry(env, true)));
    const { environmentName, environments, source } = this.deps;
    const local = {
      name: environmentName ?? "This server",
      url: environments.find((env) => env.name === environmentName)?.url ?? "",
      local: true,
      agents: source.agents().filter(({ id }) => !source.voiceChatOf(id)).map(({ id, name }) => ({ id, name, inCall: source.inCall(id) })),
    };
    return { servers: [local, ...peers.map((peer) => ({
      name: peer.name, url: peer.url, local: false,
      ...(isFailure(peer) ? { agents: [], error: "Server unavailable" } : {
        agents: peer.agents.filter((agent) => !agent.voiceChatOf).map(({ id, name, inCall }) => ({ id, name, inCall })),
      }),
    }))] };
  }

  entry(env: Environment, refresh = false): Promise<ServerEntry> {
    const cached = !refresh && this.fresh(env.name);
    if (cached) return Promise.resolve(cached);
    const running = this.pending.get(env.name);
    if (running) return running;
    const next = this.ask(env)
      .then((entry) => {
        this.cache.set(env.name, { at: this.now(), entry });
        return entry;
      })
      .finally(() => this.pending.delete(env.name));
    this.pending.set(env.name, next);
    return next;
  }

  private async ask(env: Environment): Promise<ServerEntry> {
    const timeoutMs = this.deps.timeoutMs ?? DIRECTORY_TIMEOUT_MS;
    const fetcher = this.deps.fetch ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException("Directory timed out", "TimeoutError")), timeoutMs);
    try {
      const peer = this.deps.peer ?? null;
      const headers = { accept: "application/json", ...(peer ? { [PEER_HEADER]: peer.sign("GET", "/api/directory", env.name, "") } : {}) };
      const response = await fetcher(`${env.url}/api/directory`, { method: "GET", headers, redirect: "error", signal: controller.signal });
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        return this.failed(env, `HTTP ${response.status}`);
      }
      const text = await readLimited(response, DIRECTORY_MAX_BYTES);
      let parsed: ReturnType<typeof parseDirectory> = null;
      try {
        parsed = parseDirectory(JSON.parse(text), env.name);
      } catch {
        return this.failed(env, "its answer could not be read");
      }
      if (!parsed) return this.failed(env, "its answer could not be read");
      return { name: env.name, url: env.url, ...parsed };
    } catch (error) {
      return this.failed(env, networkError(error, timeoutMs));
    } finally {
      clearTimeout(timer);
    }
  }

  private failed(env: Environment, error: string): ServerFailure {
    try {
      this.deps.log?.("directory-unreachable", { server: env.name, error });
    } catch {}
    return { name: env.name, url: env.url, error };
  }

  private fresh(name: string): ServerEntry | null {
    const cached = this.cache.get(name);
    return cached && this.now() - cached.at < (this.deps.cacheMs ?? DIRECTORY_CACHE_MS) ? cached.entry : null;
  }

  async ready(maxMs = DIRECTORY_FIRST_WAIT_MS): Promise<void> {
    const others = this.others();
    if (others.every((env) => this.fresh(env.name) !== null)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, maxMs);
    });
    await Promise.race([this.all().catch(() => []), waited]);
    clearTimeout(timer);
  }

  bootstrapLines(): string[] {
    return this.others().map((env) => {
      const entry = this.fresh(env.name);
      return !entry || isFailure(entry) ? `${env.name}: unreachable` : this.bootLine(env.name, entry);
    });
  }

  private bootLine(name: string, entry: ServerListing): string {
    if (entry.agents.length === 0) return `${name}: no agents`;
    const front = entry.agents.find((agent) => agent.id === entry.front) ?? null;
    const ordered = front ? [front, ...entry.agents.filter((agent) => agent !== front)] : entry.agents;
    const head = `${name}: ${front ? `front «${front.name}» · ` : ""}`;
    const items = ordered.slice(0, BOOT_AGENTS + (front ? 1 : 0)).map((agent) => `${agent.id}${agent.about ? ` (${flat(agent.about, BOOT_ABOUT)})` : ""}`);
    for (let count = items.length; count > 0; count -= 1) {
      const more = ordered.length - count;
      const line = `${head}${items.slice(0, count).join(", ")}${more > 0 ? `, … and ${more} more: crew directory ${name}` : ""}`;
      if (line.length <= BOOT_LINE_MAX) return line;
    }
    return `${head}${ordered.length} agents: crew directory ${name}`;
  }

  private server(name: string): { env: Environment | null; here: boolean } {
    const key = name.trim().toLowerCase();
    if (this.deps.environmentName !== null && key === this.deps.environmentName.toLowerCase()) return { env: null, here: true };
    if (key === "here" && this.deps.environmentName === null) return { env: null, here: true };
    const env = this.others().find((item) => item.name.toLowerCase() === key) ?? null;
    if (!env) {
      const names = [this.here, ...this.others().map((item) => item.name)].join(", ");
      throw new UserError(TRANSFER_TEXT.unknownServer(name.trim(), names), 404);
    }
    return { env, here: false };
  }

  async report(named: string | null): Promise<{ text: string; servers: (ServerEntry & { here?: boolean })[] }> {
    const wanted = named && named.trim() ? this.server(named) : null;
    const local = this.local();
    const here: ServerListing & { here: boolean } = { name: this.here, url: "", front: local.front, agents: local.agents, ...(local.scopes ? { scopes: local.scopes } : {}), here: true };
    const servers: (ServerEntry & { here?: boolean })[] = wanted ? (wanted.here ? [here] : [await this.entry(wanted.env!)]) : [here, ...(await this.all())];
    const lines = servers.flatMap((entry) => this.lines(entry, wanted !== null));
    return { text: lines.length > 0 ? lines.join("\n") : `${this.here}: no agents`, servers };
  }

  private lines(entry: ServerEntry, withSubs: boolean): string[] {
    if (isFailure(entry)) return [`${entry.name}: unreachable (${entry.error})`];
    if (entry.agents.length === 0) return [`${entry.name}: no agents`];
    const scopes = (entry.scopes ?? []).map((s) => `${entry.name} · ${s.kind} ${s.name} · orchestrator ${s.agentId ?? s.error}`);
    return [...entry.agents.flatMap((agent) => {
      const head = `${entry.name}/${agent.id} «${agent.name}»${agent.id === entry.front ? " (front)" : ""} · ${agent.status}${agent.inCall ? " · in a call" : ""}${agent.about ? ` · ${agent.about}` : ""}`;
      return withSubs ? [head, ...agent.subagents.map((sub) => `  ${sub.id} · ${sub.status} · «${sub.title}»`)] : [head];
    }), ...scopes];
  }
}
