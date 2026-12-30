import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { AGENT_ID_MAX, AGENT_NAME_MAX, agentNameValid, cleanAgentName } from "../web/src/agentSlug.ts";
import { AGENT_ID, type AgentConfig, type Environment } from "./config.ts";
import { ABOUT_MAX, flat, fold, networkError, readLimited } from "./directory.ts";
import { errorText, UserError } from "./errors.ts";
import { hostAllowed, originAllowed } from "./http.ts";
import { PEER_HEADER, type PeerChecker, requestPath } from "./peerKey.ts";
import { answerPeer, jsonObject, ownAddress, readCapped } from "./peerRequest.ts";
import { ownerName } from "./protocol.ts";
import { type AgentResult, type CreateInput, freeLook } from "./roster.ts";
import { AGENT_ERRORS, PROJECT_TEXT, TRANSFER_TEXT } from "./texts.ts";
import { toTrash, UnsafeMove } from "./trash.ts";

export const ADMIN_BODY_MAX = 16 * 1024;
export const ADMIN_BODY_MS = 10_000;
export const ADMIN_RATE_MAX = 10;
export const ADMIN_STRANGERS_MAX = 30;
export const ADMIN_RATE_MS = 60_000;
export const ADMIN_TIMEOUT_MS = 25_000;
export const ADMIN_ANSWER_MAX = 64 * 1024;
export const TITLE_MAX = 60;
const NAME_MAX = 60;
const LINES_MAX = 200;
const LINE_MAX = 400;
const ANSWER_MAX = 300;
const LIST_LINE = /^[a-z0-9][a-z0-9-]{0,39} «[^«»]{1,80}» · (?:active|archived|removed) · \S/;
const NONE_LINE = /^no agents on \S/;
const COMMANDS = ["create", "list", "archive", "restore", "remove"] as const;
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

type Command = (typeof COMMANDS)[number];
type Wanted = { command: Command; id: string | null; title: string | null; about: string | null };
type Bucket = { hits: number[]; loggedAt: number | null };
type Exchange = { ok: true; text: string } | { ok: false; status: number; error: string; reason: string | null };

export type ProjectBy = { agentId: string; environment?: string };
export type ProjectInput = { command?: unknown; id?: unknown; title?: unknown; about?: unknown; on?: unknown; all?: unknown };
export type AdminRequest = { method?: string; path?: string; headers: IncomingHttpHeaders; body(): Promise<Buffer | string> };
export type AdminAnswer = { status: number; body: Record<string, unknown>; read: boolean };

export type ProjectRoster = {
  serial<T>(work: () => Promise<T> | T): Promise<T>;
  create(input: CreateInput, id: string, createdBy?: string): Promise<AgentResult>;
  archive(agentId: string): AgentResult;
  restore(agentId: string): AgentResult;
  definitionOf(agentId: string): AgentConfig | null;
};

export type ProjectsDeps = {
  projectsDir: string;
  home: string;
  environments: readonly Environment[];
  environmentName: string | null;
  frontAgent: string | null;
  adminFrom: readonly string[];
  allowedOrigins?: string[];
  roster: ProjectRoster;
  agents: { readonly list: readonly AgentConfig[]; has(agentId: string): boolean; displayName(agentId: string): string; config(agentId: string): AgentConfig };
  store: { agent(agentId: string): { name: string; alias: string | null; look: string | null; archived_at: string | null } | null; archivedAgents(): { id: string; name: string; alias: string | null }[] };
  front(): string | null;
  peer: PeerChecker | null;
  clock: () => Date;
  notice(agentId: string, text: string): void;
  log(kind: string, agentId: string | null, detail: object): void;
  fetch?: typeof fetch;
  timeoutMs?: number;
  bodyMs?: number;
};

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function clean(text: string, max: number): string {
  const one = text.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

function validId(id: string): boolean {
  return id.length <= AGENT_ID_MAX && AGENT_ID.test(id) && !id.endsWith("-");
}

function shownId(value: unknown): string | null {
  return typeof value === "string" ? flat(value, NAME_MAX) : null;
}

function answerText(command: Command, text: string, server: string): string {
  if (command !== "list") return clean(text, ANSWER_MAX) || PROJECT_TEXT.noText(server);
  const lines = text.split("\n");
  const kept = lines.filter((line) => LIST_LINE.test(line)).slice(0, LINES_MAX);
  if (kept.length > 0) return kept.map((line) => clean(line, LINE_MAX)).join("\n");
  return lines.length === 1 && NONE_LINE.test(lines[0]!) ? PROJECT_TEXT.none(server) : PROJECT_TEXT.noText(server);
}

export class Projects {
  private readonly deps: ProjectsDeps;
  private readonly strangers: Bucket = { hits: [], loggedAt: null };
  private readonly senders = new Map<string, Bucket>();

  constructor(deps: ProjectsDeps) {
    this.deps = deps;
  }

  private here(): string {
    return this.deps.environmentName ?? "this server";
  }

  private now(): number {
    return this.deps.clock().getTime();
  }

  private others(): Environment[] {
    return this.deps.environments.filter((env) => env.name !== this.deps.environmentName);
  }

  async run(callerId: string, input: ProjectInput): Promise<{ text: string }> {
    let on: Environment | null = null;
    try {
      this.mayRun(callerId);
      const wanted = this.wanted(input, false);
      on = this.server(input.on);
      if (input.all !== undefined && input.all !== null && input.all !== false) {
        if (input.all !== true || on || wanted.command !== "list") throw new UserError(PROJECT_TEXT.usage);
        return { text: await this.listAll(callerId) };
      }
      if (on) return { text: await this.send(callerId, on, wanted) };
      return { text: await this.dispatch(wanted, { agentId: callerId }) };
    } catch (error) {
      const command = typeof input.command === "string" ? flat(input.command, 20) : null;
      if (error instanceof UserError) this.deps.log("project-refused", callerId, { command, id: shownId(input.id), ...(on ? { on: on.name } : {}), error: error.message, by: { agentId: callerId } });
      else this.deps.log("project-failed", callerId, { command, error: errorText(error) });
      throw error;
    }
  }

  private configured(): void {
    if (!this.deps.frontAgent) throw new UserError(PROJECT_TEXT.noneConfigured, 403);
  }

  private mayRun(callerId: string): void {
    const { agents } = this.deps;
    this.configured();
    if (agents.has(callerId) && agents.config(callerId).sourceThreadId) throw new UserError(PROJECT_TEXT.voiceChat, 403);
    const front = this.deps.front();
    if (!front) throw new UserError(PROJECT_TEXT.noFront, 403);
    if (front !== callerId) throw new UserError(PROJECT_TEXT.onlyFront(agents.displayName(front)), 403);
  }

  private text(value: unknown, field: string, max: number, remote: boolean): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") throw new UserError(remote ? PROJECT_TEXT.unreadable(`${field} is not text`) : PROJECT_TEXT.usage);
    return (remote ? flat(value, max) : fold(value)) || null;
  }

  private wanted(input: ProjectInput, remote: boolean): Wanted {
    const command = COMMANDS.find((item) => item === input.command);
    if (!command) throw new UserError(remote ? PROJECT_TEXT.unreadable(`command is not one of ${COMMANDS.join(", ")}`) : PROJECT_TEXT.usage);
    if (command === "list") return { command, id: null, title: null, about: null };
    const id = typeof input.id === "string" ? input.id : "";
    if (!validId(id)) throw new UserError(PROJECT_TEXT.badId);
    if (command !== "create") return { command, id, title: null, about: null };
    const title = this.text(input.title, "title", TITLE_MAX, remote);
    if (title !== null && !agentNameValid(cleanAgentName(title))) throw new UserError(remote ? AGENT_ERRORS.name : `--title: ${AGENT_ERRORS.name}`);
    const about = this.text(input.about, "about", ABOUT_MAX, remote);
    if (about !== null && about.length > ABOUT_MAX) throw new UserError(PROJECT_TEXT.aboutTooLong);
    return { command, id, title, about };
  }

  private server(on: unknown): Environment | null {
    if (on === undefined || on === null) return null;
    if (typeof on !== "string") throw new UserError(PROJECT_TEXT.usage);
    const key = on.trim().toLowerCase();
    const own = this.deps.environmentName;
    if (!key || key === "here" || (own !== null && own.toLowerCase() === key)) return null;
    const env = this.others().find((item) => item.name.toLowerCase() === key);
    if (!env) throw new UserError(TRANSFER_TEXT.unknownServer(flat(on, NAME_MAX), [this.here(), ...this.others().map((item) => item.name)].join(", ")), 404);
    return env;
  }

  private dispatch(wanted: Wanted, by: ProjectBy): Promise<string> {
    return this.deps.roster.serial(async () => {
      if (wanted.command === "list") return this.list();
      const id = wanted.id!;
      if (wanted.command === "create") return this.create(id, wanted.title, wanted.about, by);
      if (wanted.command === "archive") return this.archive(id, by);
      if (wanted.command === "restore") return this.restore(id, by);
      return this.remove(id, by);
    });
  }

  private nameOf(id: string): string {
    const { agents, store, roster } = this.deps;
    if (agents.has(id)) return agents.displayName(id);
    const row = store.agent(id);
    return row?.alias ?? row?.name ?? roster.definitionOf(id)?.name ?? id;
  }

  private async create(id: string, title: string | null, about: string | null, by: ProjectBy): Promise<string> {
    const { agents, store, roster } = this.deps;
    const name = title ? cleanAgentName(title) : [...id].slice(0, AGENT_NAME_MAX).join("");
    const taken = new Set(agents.list.map((agent) => store.agent(agent.id)?.look ?? "").filter(Boolean));
    const createdBy = by.environment ? `${by.environment}/${by.agentId}` : by.agentId;
    const result = await roster.create({ name, look: freeLook(id, taken), area: about ?? PROJECT_TEXT.defaultAbout(ownerName()), persona: null }, id, createdBy);
    if (!result.ok) throw this.refusal(result, 409);
    const folder = agents.config(id).projectRoot;
    this.deps.log("project-created", id, { id, name, folder, by });
    return PROJECT_TEXT.created(id, name, this.here(), folder);
  }

  private list(): string {
    const { agents, store, roster } = this.deps;
    const lines = agents.list.map((agent) => PROJECT_TEXT.line(agent.id, agents.displayName(agent.id), "active", agent.projectRoot));
    for (const row of store.archivedAgents()) {
      if (agents.has(row.id)) continue;
      const definition = roster.definitionOf(row.id);
      const name = row.alias ?? row.name ?? definition?.name ?? row.id;
      lines.push(definition?.trash ? PROJECT_TEXT.line(row.id, name, "removed", definition.trash) : PROJECT_TEXT.line(row.id, name, "archived", definition?.projectRoot ?? "-"));
    }
    return lines.length > 0 ? lines.join("\n") : PROJECT_TEXT.none(this.here());
  }

  private refusal(result: { error: string; failed?: boolean }, status: number): UserError {
    return result.failed ? new UserError(PROJECT_TEXT.failedOn(this.here()), 500) : new UserError(fold(result.error), status);
  }

  private frontStays(id: string): void {
    if (id === this.deps.frontAgent) throw new UserError(PROJECT_TEXT.frontStays(this.nameOf(id), this.here()), 409);
  }

  private archive(id: string, by: ProjectBy): string {
    const { agents, store, roster } = this.deps;
    this.frontStays(id);
    if (!agents.has(id)) {
      if (store.agent(id)?.archived_at) return PROJECT_TEXT.archived(id, this.nameOf(id), this.here());
      throw new UserError(AGENT_ERRORS.noAgent(id), 404);
    }
    const name = agents.displayName(id);
    const result = roster.archive(id);
    if (!result.ok) throw this.refusal(result, 409);
    this.deps.log("project-archived", id, { id, name, by });
    return PROJECT_TEXT.archived(id, name, this.here());
  }

  private restore(id: string, by: ProjectBy): string {
    const { agents, store, roster } = this.deps;
    const result = roster.restore(id);
    if (!result.ok) throw this.refusal(result, store.agent(id) ? 409 : 404);
    const name = agents.displayName(id);
    const folder = agents.config(id).projectRoot;
    this.deps.log("project-restored", id, { id, name, folder, by });
    return PROJECT_TEXT.restored(id, name, this.here(), folder);
  }

  private remove(id: string, by: ProjectBy): string {
    const { agents, store, roster } = this.deps;
    this.frontStays(id);
    if (agents.has(id)) throw new UserError(PROJECT_TEXT.archiveFirst(agents.displayName(id)), 409);
    const row = store.agent(id);
    if (!row?.archived_at) throw new UserError(AGENT_ERRORS.noAgent(id), 404);
    const name = this.nameOf(id);
    const definition = roster.definitionOf(id);
    if (!definition) throw new UserError(PROJECT_TEXT.notMade(name), 409);
    if (definition.trash) throw new UserError(PROJECT_TEXT.alreadyRemoved(name, definition.trash), 409);
    let trash: string;
    try {
      trash = toTrash(this.deps.projectsDir, this.deps.home, definition, name, this.deps.clock(), (kind, detail) => this.deps.log(kind, id, detail));
    } catch (error) {
      if (error instanceof UnsafeMove) this.deps.log("trash-move-unsafe", id, error.paths);
      if (error instanceof UserError) throw error;
      this.deps.log("project-remove-failed", id, { id, error: errorText(error) });
      throw new UserError(PROJECT_TEXT.failedOn(this.here()), 500);
    }
    this.deps.log("project-removed", id, { id, name, folder: definition.projectRoot, trash, by });
    const front = this.deps.front();
    if (front) {
      try {
        this.deps.notice(front, PROJECT_TEXT.removedNotice(name, trash, id));
      } catch (error) {
        this.deps.log("project-notice-failed", front, { error: errorText(error) });
      }
    }
    return PROJECT_TEXT.removed(id, name, this.here(), trash);
  }

  private async exchange(callerId: string, env: Environment, wanted: Wanted): Promise<Exchange> {
    const own = this.deps.environmentName;
    const peer = this.deps.peer;
    if (!peer) return { ok: false, status: 403, error: PROJECT_TEXT.noKey, reason: null };
    if (own === null) return { ok: false, status: 503, error: TRANSFER_TEXT.noOwnName, reason: null };
    const body = {
      from: { environment: own, agentId: callerId, name: flat(this.deps.agents.displayName(callerId), NAME_MAX) },
      command: wanted.command,
      ...(wanted.id ? { id: wanted.id } : {}),
      ...(wanted.title ? { title: wanted.title } : {}),
      ...(wanted.about ? { about: wanted.about } : {}),
    };
    const payload = JSON.stringify(body);
    const timeoutMs = this.deps.timeoutMs ?? ADMIN_TIMEOUT_MS;
    let status: number;
    let raw: string;
    try {
      const response = await (this.deps.fetch ?? fetch)(`${env.url}/api/admin`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-crew-admin": "1", [PEER_HEADER]: peer.sign("POST", "/api/admin", env.name, payload) },
        body: payload,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = response.status;
      raw = await readLimited(response, ADMIN_ANSWER_MAX);
    } catch (error) {
      const reason = networkError(error, timeoutMs);
      return { ok: false, status: 502, error: PROJECT_TEXT.noAnswer(env.name, reason), reason };
    }
    const answer = jsonObject(raw) ?? {};
    if (status === 200 && answer.ok === true && typeof answer.text === "string") return { ok: true, text: answerText(wanted.command, answer.text, env.name) };
    const said = typeof answer.error === "string" ? clean(answer.error, ANSWER_MAX) : "";
    if (said === TRANSFER_TEXT.forbidden) return { ok: false, status: 403, error: PROJECT_TEXT.refusedThere(env.name, own), reason: null };
    if (!said) return { ok: false, status: 502, error: PROJECT_TEXT.noAnswer(env.name, `HTTP ${status}`), reason: `HTTP ${status}` };
    return { ok: false, status: status >= 400 && status < 500 ? status : 502, error: said, reason: null };
  }

  private async send(callerId: string, env: Environment, wanted: Wanted): Promise<string> {
    const done = await this.exchange(callerId, env, wanted);
    if (!done.ok) throw new UserError(done.error, done.status);
    return done.text;
  }

  private async listAll(callerId: string): Promise<string> {
    const others = this.others();
    if (others.length > 0 && !this.deps.peer) throw new UserError(PROJECT_TEXT.noKey, 403);
    const list: Wanted = { command: "list", id: null, title: null, about: null };
    const local = await this.dispatch(list, { agentId: callerId });
    const remote = await Promise.all(others.map(async (env) => ({ env, done: await this.exchange(callerId, env, list) })));
    const block = (name: string, text: string) => [`${name}:`, ...text.split("\n").map((line) => `  ${line}`)];
    return [
      ...block(this.here(), local),
      ...remote.flatMap(({ env, done }) => (done.ok ? block(env.name, done.text) : [done.reason ? PROJECT_TEXT.silent(env.name, done.reason) : done.error.startsWith(`${env.name} `) ? done.error : `${env.name}: ${done.error}`])),
    ].join("\n");
  }

  async admin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = () => readCapped(req, ADMIN_BODY_MAX, this.deps.bodyMs ?? ADMIN_BODY_MS);
    const answer = await this.receive({ method: req.method, path: requestPath(req.url), headers: req.headers, body });
    answerPeer(res, answer.status, answer.body);
  }

  async receive(request: AdminRequest): Promise<AdminAnswer> {
    const headers = request.headers;
    const peer = this.deps.peer;
    const forbidden = (why: string, read = false) => ({ ...this.stranger(403, TRANSFER_TEXT.forbidden, why, true), read });
    if (!peer) return forbidden("no key");
    if (header(headers["x-crew-admin"])?.trim() !== "1") return forbidden("header");
    if (request.method !== "POST") return forbidden("method");
    if (!hostAllowed(header(headers.host), ownAddress(this.deps.environments, this.deps.environmentName), this.deps.allowedOrigins ?? [])) return forbidden("host");
    if (!originAllowed(header(headers.origin), header(headers.host), this.deps.allowedOrigins ?? [])) return forbidden("origin");
    const here = this.deps.environmentName;
    if (here === null) return forbidden("nameless");
    if (!/^application\/json\b/i.test(header(headers["content-type"])?.trim() ?? "")) return forbidden("content-type");
    const signature = header(headers[PEER_HEADER]);
    if (!peer.fresh(signature)) return forbidden("signature");
    let raw: Buffer | string;
    try {
      raw = await request.body();
    } catch {
      return forbidden("body", true);
    }
    const verdict = peer.verify(signature, request.method, request.path ?? "/api/admin", here, raw);
    if (verdict === "busy") return { status: 429, body: { ok: false, error: TRANSFER_TEXT.peersBusy }, read: true };
    if (verdict !== "ok") return forbidden("signature", true);
    const parsed = jsonObject(raw);
    if (parsed === null) return { ...this.stranger(400, PROJECT_TEXT.unreadable("not JSON"), "body"), read: true };
    const from = this.sender(parsed);
    if (typeof from === "string") return { ...(from === TRANSFER_TEXT.forbidden ? this.stranger(403, from, "sender") : this.stranger(400, PROJECT_TEXT.unreadable(from), "body")), read: true };
    const bucket = this.bucketOf(from.env.name);
    if (!this.take(bucket, ADMIN_RATE_MAX)) {
      this.logRefusal(bucket, { status: 429, fromEnvironment: from.env.name });
      return { status: 429, body: { ok: false, error: PROJECT_TEXT.tooMany }, read: true };
    }
    return { ...(await this.perform(parsed, from)), read: true };
  }

  private async perform(parsed: Record<string, unknown>, from: { env: Environment; agentId: string }): Promise<Omit<AdminAnswer, "read">> {
    const by: ProjectBy = { agentId: from.agentId, environment: from.env.name };
    const command = typeof parsed.command === "string" ? flat(parsed.command, 20) : null;
    const outcome = (result: string) => this.deps.log("project-remote", null, { from: from.env.name, agentId: from.agentId, command, id: shownId(parsed.id), outcome: result });
    try {
      this.configured();
      const text = await this.dispatch(this.wanted(parsed, true), by);
      outcome("ok");
      return { status: 200, body: { ok: true, text } };
    } catch (error) {
      if (!(error instanceof UserError)) {
        outcome(PROJECT_TEXT.failed);
        this.deps.log("project-failed", null, { command, error: errorText(error), by });
        return { status: 500, body: { ok: false, error: PROJECT_TEXT.failed } };
      }
      outcome(error.message);
      this.deps.log("project-refused", null, { command, id: shownId(parsed.id), error: error.message, by });
      return { status: error.status, body: { ok: false, error: error.message } };
    }
  }

  private sender(parsed: Record<string, unknown>): { env: Environment; agentId: string } | string {
    const from = parsed.from && typeof parsed.from === "object" && !Array.isArray(parsed.from) ? (parsed.from as Record<string, unknown>) : null;
    if (!from) return "from is missing";
    const environment = typeof from.environment === "string" ? fold(from.environment).toLowerCase() : "";
    const env = this.others().find((item) => item.name.toLowerCase() === environment);
    if (!env || !this.deps.adminFrom.includes(env.name)) return TRANSFER_TEXT.forbidden;
    const agentId = typeof from.agentId === "string" ? fold(from.agentId) : "";
    if (!agentId || agentId.length > AGENT_ID_MAX || !AGENT_ID.test(agentId)) return "from.agentId is not an agent id";
    return { env, agentId };
  }

  private take(bucket: Bucket, max: number): boolean {
    const now = this.now();
    while (bucket.hits.length > 0 && now - bucket.hits[0]! >= ADMIN_RATE_MS) bucket.hits.shift();
    if (bucket.hits.length >= max) return false;
    bucket.hits.push(now);
    return true;
  }

  private logRefusal(bucket: Bucket, detail: object): void {
    const now = this.now();
    if (bucket.loggedAt !== null && now - bucket.loggedAt < ADMIN_RATE_MS) return;
    bucket.loggedAt = now;
    this.deps.log("project-remote-refused", null, detail);
  }

  private stranger(status: number, error: string, why: string, silent = false): Omit<AdminAnswer, "read"> {
    if (!this.take(this.strangers, ADMIN_STRANGERS_MAX)) {
      this.logRefusal(this.strangers, { status: silent ? 403 : 429, why });
      return silent ? { status: 403, body: { ok: false, error: TRANSFER_TEXT.forbidden } } : { status: 429, body: { ok: false, error: PROJECT_TEXT.tooMany } };
    }
    this.logRefusal(this.strangers, { status, why });
    return { status, body: { ok: false, error } };
  }

  private bucketOf(server: string): Bucket {
    const key = server.toLowerCase();
    const found = this.senders.get(key);
    if (found) return found;
    const made: Bucket = { hits: [], loggedAt: null };
    this.senders.set(key, made);
    return made;
  }
}
