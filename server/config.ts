import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { type Look, lookFromKey } from "../web/src/brand/bird.ts";
import { JUST_LEFT_MS, type JustLeftMode, parseJustLeft } from "./push/policy.ts";
import { DEFAULT_PR_QUERY } from "./prs.ts";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export type AgentConfig = {
  id: string;
  name: string;
  projectRoot: string;
  identity: string;
  worktrees: boolean;
  connectors?: string[];
  linkLaunched?: boolean;
  maintainsCrew?: boolean;
  subProvider?: string;
  baseLook?: Look;
  createdAt?: string;
  sourceThreadId?: string;
  forkThreadId?: string;
  createdBy?: string;
  boundThreadId?: string;
  introduced?: boolean;
};

export const AGENT_ID = /^[a-z0-9][a-z0-9-]*$/;

export type GitAuthor = { name: string; email: string };

export function parseGitAuthor(value: string | undefined): GitAuthor | null {
  const text = (value ?? "").trim();
  if (!text) return null;
  const match = /^([^<>\n]+?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(text);
  if (!match) throw new Error(`CREW_GIT_AUTHOR: expected "Name <email>", such as "Alex <alex@example.com>", not ${JSON.stringify(text)}`);
  return { name: match[1]!.trim(), email: match[2]! };
}

export type Config = {
  configDir: string;
  ownerName: string;
  home: string;
  projectsDir: string;
  gitAuthor: GitAuthor | null;
  host: string;
  port: number;
  t3Home: string;
  t3Bin: string;
  t3Db: string;
  t3Mode: "real" | "fake";
  claudeHome: string;
  claudeTranscripts: string;
  voiceMode: "elevenlabs" | "fake";
  voiceId: string;
  ttsModel: string;
  ttsFallbackModel: string;
  sttModel: string;
  sttLiveModel: string;
  speechRate: number;
  pollMs: number;
  callPollMs: number;
  capTokens: number;
  idleDropTokens: number;
  startWarnTokens: number;
  provider: string;
  subProvider: string;
  providerFallback: string[];
  subProviderFallback: string[];
  fallbackLeftPercent: number;
  subSendMaxTokens: number;
  bgModel: string;
  bgEffort: string;
  prQuery: string | null;
  prPollMs: number;
  usage: boolean;
  usageFake: boolean;
  usagePollMs: number;
  claudeCredentials: string;
  keepWarmMs: number;
  turnHoldMs: number;
  keepAliveEveryMs: number;
  tailMessages: number;
  timezone: string;
  quietHours: string;
  watchdogMs: number;
  agentsFile: string;
  voicesFile: string;
  elevenLabsKeyFile: string;
  fileRoots: string[] | null;
  workspace: string[] | null;
  allowedOrigins: string[];
  environments: Environment[];
  environmentName: string | null;
  frontAgent: string | null;
  rulesDir: string;
  webDist: string;
  repoRoot: string;
  apnsKeyFile: string | null;
  apnsKeyId: string | null;
  apnsTeamId: string | null;
  apnsHost: string | null;
  iosBundleId: string;
  liveCards: boolean;
  pushJustLeft: JustLeftMode;
  pushJustLeftMs: number;
};

export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

function absolute(path: string, base: string): string {
  const expanded = expandHome(path);
  return isAbsolute(expanded) ? expanded : resolve(base, expanded);
}

function int(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

export const SPEECH_RATE_MIN = 1;
export const SPEECH_RATE_MAX = 2;

export function speechRate(value: string | undefined): number {
  const parsed = value === undefined || value.trim() === "" ? NaN : Number(value);
  if (!Number.isFinite(parsed)) return 1.5;
  return Math.min(SPEECH_RATE_MAX, Math.max(SPEECH_RATE_MIN, parsed));
}

export function validSpeechRate(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(SPEECH_RATE_MAX, Math.max(SPEECH_RATE_MIN, value));
}

export function validTimeZone(zone: string | undefined): string | null {
  if (!zone || !zone.trim()) return null;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone.trim() });
    return zone.trim();
  } catch {
    return null;
  }
}

export const DEFAULT_OWNER_NAME = "Owner";

export function cleanOwnerName(value: string | undefined): string {
  const clean = (value ?? "").replace(/[[\]·\r\n\t]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40).trim();
  return clean || DEFAULT_OWNER_NAME;
}

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  return absolute(env.CREW_CONFIG_DIR || "~/.config/crew", process.cwd());
}

export function applyEnvFile(env: NodeJS.ProcessEnv = process.env): string | null {
  const file = join(configDir(env), "crew.env");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  for (const [key, value] of Object.entries(parseEnv(text))) {
    if (key !== "CREW_CONFIG_DIR" && env[key] === undefined) env[key] = value;
  }
  return file;
}

function versionKey(name: string): number[] {
  return name.split(/[.-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : -1));
}

function byVersion(a: string, b: string): number {
  const left = versionKey(a);
  const right = versionKey(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? -1) - (right[i] ?? -1);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

export function findT3Bin(t3Home: string): string {
  const versions = join(t3Home, "runtime", "versions");
  let names: string[];
  try {
    names = readdirSync(versions);
  } catch {
    return "t3";
  }
  const found = names.filter((name) => existsSync(join(versions, name, "t3"))).sort(byVersion);
  const latest = found[found.length - 1];
  return latest ? join(versions, latest, "t3") : "t3";
}

export function prQuery(value: string | undefined, fake: boolean): string | null {
  const text = (value ?? "").trim();
  if (text.toLowerCase() === "off") return null;
  if (text) return text;
  return fake ? null : DEFAULT_PR_QUERY;
}

export function usageOn(value: string | undefined, fake: boolean): boolean {
  const text = (value ?? "").trim().toLowerCase();
  if (text === "off") return false;
  if (text) return true;
  return !fake;
}

export function instanceList(value: string | undefined, primary: string | undefined): string[] {
  const first = (primary ?? "").trim() || "claudeAgent";
  const out: string[] = [];
  for (const item of (value ?? "").split(/[\s,>]+/)) {
    const id = item.trim();
    if (id && id !== first && !out.includes(id)) out.push(id);
  }
  return out;
}

export const FALLBACK_LEFT_DEFAULT = 3;

export function leftPercent(value: string | undefined): number {
  const text = (value ?? "").trim().replace(/%$/, "");
  const number = text === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(number)) return FALLBACK_LEFT_DEFAULT;
  return Math.min(50, Math.max(0, number));
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

export type Environment = { name: string; url: string };

const MAX_ENVIRONMENT_NAME = 24;

export function parseEnvironments(value: string | undefined): Environment[] {
  const found: Environment[] = [];
  for (const item of (value ?? "").split(",")) {
    const at = item.indexOf("=");
    if (at < 1) continue;
    const name = item.slice(0, at).trim().slice(0, MAX_ENVIRONMENT_NAME);
    const url = item.slice(at + 1).trim().replace(/\/+$/, "");
    if (!name || !URL.canParse(url)) continue;
    const protocol = new URL(url).protocol;
    if (protocol !== "https:" && protocol !== "http:") continue;
    found.push({ name, url });
  }
  return found;
}

function originOf(url: string): string | null {
  return URL.canParse(url) ? new URL(url).origin : null;
}

export function uniqueEnvironments(environments: Environment[]): Environment[] {
  const seen = new Set<string>();
  for (const env of environments) {
    const key = env.name.toLowerCase();
    if (seen.has(key)) throw new Error(`CREW_ENVIRONMENTS names "${env.name}" twice`);
    seen.add(key);
  }
  return environments;
}

export function environmentName(value: string | undefined, environments: readonly Environment[], allowedOrigins: readonly string[]): string | null {
  const text = (value ?? "").trim();
  if (text) {
    const found = environments.find((env) => env.name === text) ?? environments.find((env) => env.name.toLowerCase() === text.toLowerCase());
    if (!found) throw new Error(`CREW_ENVIRONMENT "${text}" is not one of CREW_ENVIRONMENTS (${environments.map((env) => env.name).join(", ") || "none"})`);
    return found.name;
  }
  const origins = new Set(allowedOrigins.map(originOf).filter((origin): origin is string => origin !== null));
  const own = environments.filter((env) => origins.has(originOf(env.url) ?? ""));
  return own.length === 1 ? own[0]!.name : null;
}

export function fileRoots(value: string | undefined): string[] | null {
  if (value === undefined) return null;
  if (value.trim().toLowerCase() === "off") return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => resolve(absolute(item, process.cwd())));
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config = configDir(env);
  const t3Home = absolute(env.T3_HOME || env.T3CODE_HOME || "~/.t3", process.cwd());
  const claudeDir = absolute(env.CLAUDE_CONFIG_DIR || "~/.claude", process.cwd());
  const allowedOrigins = list(env.CREW_ALLOWED_ORIGINS);
  const environments = uniqueEnvironments(parseEnvironments(env.CREW_ENVIRONMENTS));
  return {
    configDir: config,
    ownerName: cleanOwnerName(env.CREW_OWNER_NAME),
    home: absolute(env.CREW_HOME || "~/crew", process.cwd()),
    projectsDir: absolute(env.CREW_PROJECTS_DIR?.trim() || "~/projects", process.cwd()),
    gitAuthor: parseGitAuthor(env.CREW_GIT_AUTHOR),
    host: env.CREW_HOST || "0.0.0.0",
    port: int(env.CREW_PORT, 4830),
    t3Home,
    t3Bin: env.T3_BIN ? absolute(env.T3_BIN, process.cwd()) : findT3Bin(t3Home),
    t3Db: absolute(env.T3_DB || join(t3Home, "userdata", "statev2.sqlite"), process.cwd()),
    t3Mode: env.CREW_T3 === "fake" ? "fake" : "real",
    claudeHome: claudeDir,
    claudeTranscripts: join(claudeDir, "projects"),
    voiceMode: env.CREW_VOICE === "fake" ? "fake" : "elevenlabs",
    voiceId: env.CREW_VOICE_ID || "SAz9YHcvj6GT2YYXdXww",
    ttsModel: env.CREW_TTS_MODEL || "eleven_v4_turbo",
    ttsFallbackModel: env.CREW_TTS_FALLBACK_MODEL || "eleven_flash_v2_5",
    sttModel: env.CREW_STT_MODEL || "scribe_v3",
    sttLiveModel: env.CREW_STT_LIVE_MODEL || "scribe_v3_live",
    speechRate: speechRate(env.CREW_SPEECH_RATE),
    pollMs: int(env.CREW_POLL_MS, 1500),
    callPollMs: int(env.CREW_CALL_POLL_MS, 250),
    capTokens: int(env.CREW_CAP_TOKENS, 300000),
    idleDropTokens: int(env.CREW_IDLE_DROP_TOKENS, 200000),
    startWarnTokens: int(env.CREW_START_WARN_TOKENS, 70000),
    provider: (env.CREW_PROVIDER ?? "").trim(),
    subProvider: (env.CREW_SUB_PROVIDER ?? "").trim(),
    providerFallback: instanceList(env.CREW_PROVIDER_FALLBACK, env.CREW_PROVIDER),
    subProviderFallback: instanceList(env.CREW_SUB_PROVIDER_FALLBACK, env.CREW_SUB_PROVIDER),
    fallbackLeftPercent: leftPercent(env.CREW_FALLBACK_LEFT),
    subSendMaxTokens: int(env.CREW_SUB_SEND_MAX_TOKENS, 400000),
    bgModel: env.CREW_BG_MODEL?.trim() || "claude-sonnet-5-5",
    bgEffort: env.CREW_BG_EFFORT?.trim() || "low",
    prQuery: prQuery(env.CREW_PR_QUERY, env.CREW_T3 === "fake"),
    prPollMs: Math.max(60_000, int(env.CREW_PR_POLL_MS, 300000)),
    usage: usageOn(env.CREW_USAGE, env.CREW_T3 === "fake"),
    usageFake: (env.CREW_USAGE ?? "").trim().toLowerCase() === "fake",
    usagePollMs: Math.max(60_000, int(env.CREW_USAGE_POLL_MS, 300000)),
    claudeCredentials: join(claudeDir, ".credentials.json"),
    keepWarmMs: int(env.CREW_KEEP_WARM_MS, 10800000),
    turnHoldMs: int(env.CREW_TURN_HOLD_MS, 600000),
    keepAliveEveryMs: int(env.CREW_KEEPALIVE_MS, 3000000),
    tailMessages: int(env.CREW_TAIL, 6),
    timezone: validTimeZone(env.CREW_TZ) ?? "UTC",
    quietHours: (env.CREW_QUIET_HOURS ?? "").trim(),
    watchdogMs: int(env.CREW_WATCHDOG_MS, 1800000),
    agentsFile: absolute(env.CREW_AGENTS || join(config, "agents.json"), repoRoot),
    voicesFile: absolute(env.CREW_VOICES || "config/voices.json", repoRoot),
    elevenLabsKeyFile: absolute(env.CREW_ELEVENLABS_KEY_FILE || join(config, "keys", "elevenlabs.key"), process.cwd()),
    fileRoots: fileRoots(env.CREW_FILE_ROOTS),
    workspace: fileRoots(env.CREW_WORKSPACE),
    allowedOrigins,
    environments,
    environmentName: environmentName(env.CREW_ENVIRONMENT, environments, allowedOrigins),
    frontAgent: (env.CREW_FRONT_AGENT ?? "").trim() || null,
    rulesDir: absolute(env.CREW_RULES_DIR || "agents", repoRoot),
    webDist: absolute(env.CREW_WEB_DIST || "web/dist", repoRoot),
    repoRoot,
    apnsKeyFile: env.CREW_APNS_KEY_FILE?.trim() ? absolute(env.CREW_APNS_KEY_FILE.trim(), process.cwd()) : null,
    apnsKeyId: env.CREW_APNS_KEY_ID?.trim() || null,
    apnsTeamId: env.CREW_APNS_TEAM_ID?.trim() || null,
    apnsHost: env.CREW_APNS_HOST?.trim().replace(/\/+$/, "") || null,
    iosBundleId: env.CREW_IOS_BUNDLE_ID?.trim() || "dev.aiadevs.crew",
    liveCards: (env.CREW_LIVE_CARDS ?? "").trim().toLowerCase() !== "off",
    pushJustLeft: parseJustLeft(env.CREW_PUSH_JUST_LEFT),
    pushJustLeftMs: int(env.CREW_PUSH_JUST_LEFT_S, JUST_LEFT_MS / 1000) * 1000,
  };
}

function subProviderOf(value: unknown): { subProvider?: string } {
  return typeof value === "string" && value.trim() ? { subProvider: value.trim() } : {};
}

export function loadAgents(cfg: Config): AgentConfig[] {
  if (!existsSync(cfg.agentsFile)) throw new Error(`no agents file at ${cfg.agentsFile}: copy config/agents.example.json there and edit it, or point CREW_AGENTS at your file (README, "Agents")`);
  const raw: unknown = JSON.parse(readFileSync(cfg.agentsFile, "utf8"));
  if (!Array.isArray(raw)) throw new Error(`${cfg.agentsFile}: expected an array of agents`);
  const seen = new Set<string>();
  const baseDir = dirname(cfg.agentsFile);
  const maintainers = raw.filter((entry) => (entry as Record<string, unknown> | null)?.maintainsCrew === true).map((entry) => String((entry as Record<string, unknown>).id ?? ""));
  if (maintainers.length > 1) throw new Error(`${cfg.agentsFile}: "maintainsCrew": true is set on ${maintainers.join(", ")}; only one agent maintains Crew`);
  return raw.map((entry, index) => {
    const item = entry as Record<string, unknown>;
    const id = String(item.id ?? "");
    if (!AGENT_ID.test(id)) throw new Error(`${cfg.agentsFile}: agent ${index} has an invalid id`);
    if (seen.has(id)) throw new Error(`${cfg.agentsFile}: duplicate agent id ${id}`);
    seen.add(id);
    const hasLook = item.look !== undefined && item.look !== null;
    const baseLook = hasLook ? lookFromKey(item.look) : null;
    if (hasLook && !baseLook) throw new Error(`${cfg.agentsFile}: agent ${id} has an invalid look ${JSON.stringify(item.look)}: use "<shape>-<color>-<crest>", such as "round-pink-heart"`);
    const identityRaw = String(item.identity ?? `agents/${id}.md`);
    const local = absolute(identityRaw, baseDir);
    const identity = isAbsolute(expandHome(identityRaw)) || existsSync(local) ? local : absolute(identityRaw, cfg.repoRoot);
    return {
      id,
      name: String(item.name ?? id),
      projectRoot: absolute(String(item.projectRoot ?? ""), cfg.repoRoot),
      identity,
      worktrees: item.worktrees !== false,
      ...(Array.isArray(item.connectors) ? { connectors: item.connectors.map((name) => String(name)) } : {}),
      ...(item.linkLaunched === true ? { linkLaunched: true } : {}),
      ...(item.maintainsCrew === true ? { maintainsCrew: true } : {}),
      ...subProviderOf(item.subProvider),
      ...(baseLook ? { baseLook } : {}),
    };
  });
}

export type AppAgentsResult = { agents: AgentConfig[]; duplicates: string[]; invalid: { folder: string; error: string }[] };

export function appAgentFile(home: string, id: string): string {
  return join(home, "agents", id, "agent.json");
}

export function appAreaFile(home: string, id: string): string {
  return join(home, "agents", id, "area.md");
}

export function readAppAgent(home: string, id: string): AgentConfig {
  const raw = JSON.parse(readFileSync(appAgentFile(home, id), "utf8")) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not an object");
  if (raw.id !== id || !AGENT_ID.test(id)) throw new Error(`its id ${JSON.stringify(raw.id)} does not match the folder ${id}`);
  if (typeof raw.name !== "string" || !raw.name.trim()) throw new Error("no name");
  if (typeof raw.projectRoot !== "string" || !isAbsolute(expandHome(raw.projectRoot))) throw new Error("no absolute projectRoot");
  return {
    id,
    name: raw.name,
    projectRoot: resolve(expandHome(raw.projectRoot)),
    identity: appAreaFile(home, id),
    worktrees: raw.worktrees !== false,
    ...(typeof raw.createdAt === "string" ? { createdAt: raw.createdAt } : {}),
    ...(typeof raw.sourceThreadId === "string" && raw.sourceThreadId ? { sourceThreadId: raw.sourceThreadId } : {}),
    ...(typeof raw.forkThreadId === "string" && raw.forkThreadId ? { forkThreadId: raw.forkThreadId } : {}),
    ...(typeof raw.createdBy === "string" && raw.createdBy ? { createdBy: raw.createdBy } : {}),
    ...(typeof raw.boundThreadId === "string" && raw.boundThreadId ? { boundThreadId: raw.boundThreadId } : {}),
    ...(typeof raw.introduced === "boolean" ? { introduced: raw.introduced } : {}),
    ...subProviderOf(raw.subProvider),
  };
}

export function loadAppAgents(home: string, taken: ReadonlySet<string>): AppAgentsResult {
  const dir = join(home, "agents");
  let folders: string[];
  try {
    folders = readdirSync(dir);
  } catch {
    return { agents: [], duplicates: [], invalid: [] };
  }
  const agents: AgentConfig[] = [];
  const duplicates: string[] = [];
  const invalid: { folder: string; error: string }[] = [];
  for (const folder of folders.sort()) {
    if (!existsSync(appAgentFile(home, folder))) continue;
    let agent: AgentConfig;
    try {
      agent = readAppAgent(home, folder);
    } catch (error) {
      invalid.push({ folder, error: (error as Error).message });
      continue;
    }
    if (taken.has(agent.id)) duplicates.push(agent.id);
    else agents.push(agent);
  }
  agents.sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id));
  return { agents, duplicates, invalid };
}
