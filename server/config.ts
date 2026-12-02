import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export type AgentConfig = {
  id: string;
  name: string;
  projectRoot: string;
  identity: string;
  worktrees: boolean;
  connectors?: string[];
  linkLaunched?: boolean;
};

export type Config = {
  home: string;
  host: string;
  port: number;
  t3Bin: string;
  t3Db: string;
  t3Mode: "real" | "fake";
  voiceMode: "elevenlabs" | "fake";
  voiceId: string;
  ttsModel: string;
  ttsFallbackModel: string;
  sttModel: string;
  sttLiveModel: string;
  speechRate: number;
  pollMs: number;
  callPollMs: number;
  callFreshTokens: number;
  effortTurn: boolean;
  capTokens: number;
  idleDropTokens: number;
  startWarnTokens: number;
  provider: string;
  bgModel: string;
  bgEffort: string;
  keepWarmMs: number;
  keepAliveEveryMs: number;
  tailMessages: number;
  timezone: string;
  quietHours: string;
  watchdogMs: number;
  agentsFile: string;
  voicesFile: string;
  rulesDir: string;
  webDist: string;
  repoRoot: string;
  apnsKeyFile: string | null;
  apnsKeyId: string | null;
  apnsTeamId: string | null;
  apnsHost: string | null;
  iosBundleId: string;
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    home: absolute(env.CREW_HOME || "~/crew", process.cwd()),
    host: env.CREW_HOST || "0.0.0.0",
    port: int(env.CREW_PORT, 4830),
    t3Bin: absolute(env.T3_BIN || "/home/orchestrator/.t3/runtime/versions/0.1.10/t3", process.cwd()),
    t3Db: absolute(env.T3_DB || "~/.t3/userdata/statev2.sqlite", process.cwd()),
    t3Mode: env.CREW_T3 === "fake" ? "fake" : "real",
    voiceMode: env.CREW_VOICE === "fake" ? "fake" : "elevenlabs",
    voiceId: env.CREW_VOICE_ID || "SAz9YHcvj6GT2YYXdXww",
    ttsModel: env.CREW_TTS_MODEL || "eleven_v4_turbo",
    ttsFallbackModel: env.CREW_TTS_FALLBACK_MODEL || "eleven_flash_v2_5",
    sttModel: env.CREW_STT_MODEL || "scribe_v3",
    sttLiveModel: env.CREW_STT_LIVE_MODEL || "scribe_v3_live",
    speechRate: speechRate(env.CREW_SPEECH_RATE),
    pollMs: int(env.CREW_POLL_MS, 1500),
    callPollMs: int(env.CREW_CALL_POLL_MS, 250),
    callFreshTokens: int(env.CREW_CALL_FRESH_TOKENS, 80000),
    effortTurn: env.CREW_EFFORT_TURN !== "0",
    capTokens: int(env.CREW_CAP_TOKENS, 300000),
    idleDropTokens: int(env.CREW_IDLE_DROP_TOKENS, 200000),
    startWarnTokens: int(env.CREW_START_WARN_TOKENS, 70000),
    provider: (env.CREW_PROVIDER ?? "").trim(),
    bgModel: env.CREW_BG_MODEL?.trim() || "claude-sonnet-5-5",
    bgEffort: env.CREW_BG_EFFORT?.trim() || "low",
    keepWarmMs: int(env.CREW_KEEP_WARM_MS, 10800000),
    keepAliveEveryMs: int(env.CREW_KEEPALIVE_MS, 3000000),
    tailMessages: int(env.CREW_TAIL, 6),
    timezone: validTimeZone(env.CREW_TZ) ?? "UTC",
    quietHours: (env.CREW_QUIET_HOURS ?? "").trim(),
    watchdogMs: int(env.CREW_WATCHDOG_MS, 1800000),
    agentsFile: absolute(env.CREW_AGENTS || "config/agents.json", repoRoot),
    voicesFile: absolute(env.CREW_VOICES || "config/voices.json", repoRoot),
    rulesDir: absolute(env.CREW_RULES_DIR || "agents", repoRoot),
    webDist: absolute(env.CREW_WEB_DIST || "web/dist", repoRoot),
    repoRoot,
    apnsKeyFile: env.CREW_APNS_KEY_FILE?.trim() ? absolute(env.CREW_APNS_KEY_FILE.trim(), process.cwd()) : null,
    apnsKeyId: env.CREW_APNS_KEY_ID?.trim() || null,
    apnsTeamId: env.CREW_APNS_TEAM_ID?.trim() || null,
    apnsHost: env.CREW_APNS_HOST?.trim().replace(/\/+$/, "") || null,
    iosBundleId: env.CREW_IOS_BUNDLE_ID?.trim() || "dev.aiadevs.crew",
  };
}

export function loadAgents(cfg: Config): AgentConfig[] {
  const raw: unknown = JSON.parse(readFileSync(cfg.agentsFile, "utf8"));
  if (!Array.isArray(raw)) throw new Error(`${cfg.agentsFile}: expected an array of agents`);
  const seen = new Set<string>();
  const baseDir = dirname(cfg.agentsFile);
  return raw.map((entry, index) => {
    const item = entry as Record<string, unknown>;
    const id = String(item.id ?? "");
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`${cfg.agentsFile}: agent ${index} has an invalid id`);
    if (seen.has(id)) throw new Error(`${cfg.agentsFile}: duplicate agent id ${id}`);
    seen.add(id);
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
    };
  });
}
