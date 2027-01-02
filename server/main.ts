import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Actions, type CallControl, normalizeCallText } from "./actions.ts";
import { Agents } from "./agents.ts";
import { Api } from "./api.ts";
import { Catalog } from "./presentation/catalog.ts";
import { PresentationService } from "./presentation/service.ts";
import { Chat } from "./chat.ts";
import { type AgentConfig, applyEnvFile, type Config, FALLBACK_LEFT_DEFAULT, loadAgents, loadAppAgents, loadConfig, validSpeechRate } from "./config.ts";
import { Directory, localSource } from "./directory.ts";
import { errorText, UserError } from "./errors.ts";
import { Files } from "./files.ts";
import { Transcripts } from "./transcripts.ts";
import { createHttpServer, webBundle, wsHostsLine } from "./http.ts";
import { ownAddress } from "./peerRequest.ts";
import { Memory } from "./memory.ts";
import { MemoryCommands } from "./memoryCommands.ts";
import { MemoryKeeper } from "./memoryKeeper.ts";
import { SpeakFirst } from "./speakfirst.ts";
import { Prompts } from "./prompts.ts";
import { PullRequests, type Runner } from "./prs.ts";
import { CREW_MESSAGES, formatStamp, isOwnerHeader, setOwnerName } from "./protocol.ts";
import { Push, type PushSender } from "./push/push.ts";
import { type GitRun, Roster } from "./roster.ts";
import { type FilePolicy, policyFromConfig } from "./serverFiles.ts";
import { Peers } from "./peers.ts";
import { PeerKey, peerKeyLine, peerKeyOpen, readPeerKey } from "./peerKey.ts";
import { Projects } from "./projects.ts";
import { type CheckRunner, Scheduler } from "./schedules.ts";
import { Shares } from "./shares.ts";
import { Store } from "./store.ts";
import { TEXT } from "./texts.ts";
import { gitHead, Subagents } from "./subagents.ts";
import { Subscriptions } from "./subscriptions.ts";
import { type CallHooks, Supervisor } from "./supervisor.ts";
import { HeldQueue } from "./held.ts";
import { Settler } from "./settler.ts";
import { Transfers } from "./transfers.ts";
import { TreeSource } from "./tree.ts";
import { type CloseWorktree, closeWorktree } from "./worktrees.ts";
import { Sleep } from "./sleep.ts";
import { claudeTempRoot, TempFolders } from "./tempFolders.ts";
import { Todos } from "./todos.ts";
import { FakeT3 } from "./t3/fake.ts";
import { setT3Host } from "./t3/host.ts";
import { RealT3 } from "./t3/real.ts";
import { CLAUDE_DRIVER, isTerminal, type T3 } from "./t3/types.ts";
import { FAKE_CLAUDE_CREDENTIALS, fakeUsageFetch, type Fetcher, Usage } from "./usage.ts";
import { Limits } from "./limits.ts";
import { LoginAlarm } from "./loginAlarm.ts";
import { isLoginText, type LoginAccount, Logins } from "./logins.ts";
import { Fallback } from "./fallback.ts";
import { localScopes } from "./voice/scopes.ts";
import { Meetings } from "./voice/meeting.ts";
import { CallManager } from "./voice/call.ts";
import { lookFromKey, lookKey } from "../web/src/brand/bird.ts";
import { readElevenLabsKey, readSpeechifyKey } from "./voice/key.ts";
import { createVoiceProvider, type VoiceProvider } from "./voice/provider.ts";
import { loadVoices, previewLanguage, type Voice, voicePreview, voiceViews } from "./voice/voices.ts";
import { FfmpegTools, type VideoTools } from "./video.ts";
import { Watchdog } from "./watchdog.ts";
import { type CallActions, Hub, WsServer } from "./ws.ts";

const KEEPER_POLL_MS = 5000;

export type CallLike = CallHooks & CallControl & CallActions;

export type AppOverrides = {
  t3?: T3;
  voice?: VoiceProvider;
  calls?: (deps: ConstructorParameters<typeof CallManager>[0]) => CallLike;
  gitHead?: (root: string) => Promise<string>;
  closeWorktree?: CloseWorktree;
  tempRoot?: string;
  randomSuffix?: () => string;
  clock?: () => Date;
  uptime?: () => number;
  agents?: AgentConfig[];
  voices?: Voice[];
  random?: () => number;
  push?: { badgeDelayMs?: number; testCardMs?: number; sender?: PushSender };
  prRunner?: Runner;
  usageFetch?: Fetcher;
  readCredentials?: (path: string) => string | null;
  runCheck?: CheckRunner;
  checkTimeoutMs?: number;
  git?: GitRun;
  treePollMs?: number;
  videoTools?: VideoTools | null;
  diskFree?: (dir: string) => number;
  fetch?: typeof fetch;
};

export type App = {
  cfg: Config;
  store: Store;
  t3: T3;
  fake: FakeT3 | null;
  hub: Hub;
  chat: Chat;
  files: Files;
  transcripts: Transcripts;
  shares: Shares;
  agents: Agents;
  subs: Subagents;
  actions: Actions;
  supervisor: Supervisor;
  prompts: Prompts;
  pullRequests: PullRequests;
  usage: Usage;
  limits: Limits;
  fallback: Fallback;
  logins: Logins;
  loginAlarm: LoginAlarm;
  watchdog: Watchdog;
  tempFolders: TempFolders;
  api: Api;
  ws: WsServer;
  server: Server;
  calls: CallLike;
  push: Push;
  sleep: Sleep;
  todos: Todos;
  serverFiles: FilePolicy | null;
  schedules: Scheduler;
  roster: Roster;
  keeper: MemoryKeeper;
  memory: Memory;
  commands: MemoryCommands;
  peers: Peers;
  tree: TreeSource;
  meeting: Meetings;
  transfers: Transfers;
  directory: Directory;
  projects: Projects;
  peerKeyOff: string | null;
  peerKeyLine: string;
  token: string;
  listen(): Promise<number>;
  start(): void;
  stop(): Promise<void>;
};

export function ensureToken(home: string): string {
  const path = join(home, "cli-token");
  if (!existsSync(path)) writeFileSync(path, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {}
  return readFileSync(path, "utf8").trim();
}

function cut(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const SILENT_HEADERS = ["[Crew · profile]", "[Crew · checkpoint]", "[Crew · prepare for context refresh]", "[Crew · keepalive]", "[Crew · call starting]", "[Crew · he switched to"];
const SILENT_OWNER_HEADERS = ["call ended]", "declined the call]", "missed the call]"];
const STAMP_FIELD = / · (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{4}-\d{2}-\d{2} \d{2}:\d{2}\]$/;

export function fakeReply(text: string): string | null {
  const topic = (reply: string) => `[[topic: general]]\n${reply}`;
  if (text.startsWith("[Crew · new context")) {
    const at = text.lastIndexOf(CREW_MESSAGES.handle);
    const input = at >= 0 ? text.slice(at + CREW_MESSAGES.handle.length).trim() : "";
    return input ? fakeReply(input) : topic("(silent)");
  }
  const [rawHeader = "", ...rest] = text.split("\n");
  const header = rawHeader.replace(STAMP_FIELD, "]");
  const body = rest.join("\n").trim();
  if (SILENT_HEADERS.some((prefix) => header.startsWith(prefix)) || SILENT_OWNER_HEADERS.some((rest) => isOwnerHeader(header, rest))) return topic("(silent)");
  if (isOwnerHeader(header, "call]")) {
    const said = rest.find((line) => line.trim() && !line.startsWith("(")) ?? "";
    return topic(`Понял: ${cut(said, 80)}. Сейчас всё идёт по плану.`);
  }
  if (isOwnerHeader(header, "answer")) return topic(`Принято, продолжаю.\n\n(получено: ${header})`);
  if (header.startsWith("[Sub-agent") || header.startsWith("[Linked thread")) return topic(`Саб-агент закончил ход, я посмотрел результат: ${cut(body, 100)}\n\n(получено: ${header})`);
  if (header.startsWith("[Crew · created")) {
    const name = /Your name: (.+?)\.$/m.exec(body)?.[1] ?? "новый агент";
    const area = /^Your area, in his words: (.*)$/m.exec(body)?.[1] ?? "";
    return topic(`Привет! Я ${name}. Понял свою область так: ${cut(area, 120).replace(/[.!?…]+$/, "")}. Расскажи, с чего начать и где лежит то, что мне нужно.`);
  }
  if (header.startsWith("[Watchdog")) return topic(`Проверю саб-агентов, о которых сообщил сторож.\n\n(получено: ${header})`);
  if (header.startsWith("[Crew · reminder") || header.startsWith("[Crew · watch")) {
    if (header.includes(" · removed by ")) return topic("(silent)");
    const what = header.startsWith("[Crew · reminder") ? "Напоминаю" : header.includes(" · expired") ? "Не дождался" : header.includes(" · check failing") ? "Проверка сломана, чиню" : "Дождался";
    return topic(`${what}: ${cut(rest[0] ?? "", 120)}`);
  }
  return topic(`Понял: «${cut(body, 120)}». Сейчас разберусь и вернусь с планом.\n\n(получено: ${header})`);
}

export function forgetUnknownFakeThreads(store: Store, fake: FakeT3, agents: Agents): number {
  let forgotten = 0;
  for (const agent of agents.list) {
    const threadId = store.agent(agent.id)?.current_thread_id;
    if (threadId && !fake.threads.has(threadId)) {
      store.endAgentThread(threadId, "fake T3 restarted");
      store.updateAgent(agent.id, { current_thread_id: null, prepare_run_id: null });
      forgotten += 1;
    }
  }
  for (const sub of store.activeSubs()) {
    if (!agents.has(sub.agent_id)) continue;
    if (!fake.threads.has(sub.thread_id)) {
      store.updateSub(sub.thread_id, { state: "stopped" });
      forgotten += 1;
    }
  }
  if (forgotten > 0) store.addEvent("fake-threads-forgotten", null, { count: forgotten });
  return forgotten;
}

function unavailableVoice(reason: string): VoiceProvider {
  return {
    transcribe: () => Promise.reject(new Error(`voice is unavailable: ${reason}`)),
    speak: () => Promise.reject(new Error(`voice is unavailable: ${reason}`)),
  };
}

function catalogue(cfg: Config, store: Store): Voice[] {
  try {
    return loadVoices(cfg.voicesFile, cfg.repoRoot);
  } catch (error) {
    console.error(`crew: voice catalogue not loaded: ${errorText(error)}`);
    store.addEvent("voices-unavailable", null, { file: cfg.voicesFile, error: errorText(error) });
    return [];
  }
}

function gitVersion(repoRoot: string): string | null {
  try {
    return execFileSync("git", ["-C", repoRoot, "rev-parse", "--short", "HEAD"], { stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).toString().trim() || null;
  } catch {
    return null;
  }
}

function packageVersion(repoRoot: string): string {
  try {
    return String(JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version ?? "0.0.0");
  } catch {
    return "0.0.0";
  }
}

export function createApp(cfg: Config, overrides: AppOverrides = {}): App {
  const clock = overrides.clock ?? (() => new Date());
  setOwnerName(cfg.ownerName);
  setT3Host(cfg.t3Host);
  mkdirSync(join(cfg.home, "agents"), { recursive: true });
  mkdirSync(join(cfg.home, "audio-cache"), { recursive: true });
  const store = new Store(join(cfg.home, "crew.sqlite"), clock);
  const token = ensureToken(cfg.home);
  const fake = overrides.t3 ? (overrides.t3 instanceof FakeT3 ? overrides.t3 : null) : cfg.t3Mode === "fake" ? new FakeT3({ now: clock }) : null;
  const t3: T3 = overrides.t3 ?? fake ?? new RealT3({ db: cfg.t3Db, bin: cfg.t3Bin, versionsDir: join(cfg.t3Home, "runtime", "versions"), host: cfg.t3Host, home: cfg.t3Home });
  const hub = new Hub();
  const banner = (key: string, level: "info" | "error", text: string | null) => hub.setBanner(key, level, text);
  let push: Push | null = null;
  const broadcast = (msg: object) => {
    hub.broadcast(msg);
    push?.observe(msg);
  };
  const chat = new Chat(store, broadcast);
  const files = new Files({ home: cfg.home, store, clock, video: overrides.videoTools === undefined ? FfmpegTools.find() : overrides.videoTools, log: (kind, detail) => store.addEvent(kind, null, detail), free: overrides.diskFree });
  const sleep = new Sleep({ store, clock, broadcast });
  const todos = new Todos({ store, broadcast });
  let supervisor: Supervisor | null = null;
  let calls: CallLike | null = null;
  let subs: Subagents | null = null;
  let schedules: Scheduler | null = null;
  let peers: Peers | null = null;
  let transfers: Transfers | null = null;
  let directory: Directory | null = null;
  const voices = overrides.voices ?? catalogue(cfg, store);
  const speechRateNow = () => validSpeechRate(store.setting("speechRate")) ?? cfg.speechRate;
  const setSpeechRate = (value: unknown) => {
    const rate = validSpeechRate(value);
    if (rate === null) return;
    store.setSetting("speechRate", rate);
    store.addEvent("speech-rate", null, { rate });
    broadcast({ t: "settings", speechRate: rate });
  };
  const pushAgent = (agentId: string) => {
    try {
      supervisor?.pushAgent(agentId);
    } catch {}
  };
  const limits = new Limits({ store, clock, timeZone: cfg.timezone, meters: () => usage.meters(), accountMeter: (home) => usage.accountMeter(home), notice: (agentId, text) => void chat.notice(agentId, text), banner: (text) => banner("limit", "info", text) });
  const fallback: Fallback = new Fallback({
    store,
    clock,
    chains: { agent: [cfg.provider || "claudeAgent", ...(cfg.providerFallback ?? [])], sub: [cfg.subProvider || "claudeAgent", ...(cfg.subProviderFallback ?? [])] },
    own: (agentId, role) => agents.ownInstances(agentId, role),
    agents: () => agents.list.map((agent) => ({ id: agent.id, name: agents.displayName(agent.id) })),
    leftPercent: cfg.fallbackLeftPercent ?? FALLBACK_LEFT_DEFAULT,
    claudeHome: cfg.claudeHome,
    instances: () => t3.instances?.(null, true) ?? null,
    ownerMeter: () => usage.meters().find((meter) => meter.id === "claude") ?? null,
    accountMeter: (home) => usage.accountMeter(home),
    banner: (text) => banner("fallback", "info", text),
    label: (iso) => limits.label(iso),
  });
  const claudeAccounts = (): LoginAccount[] | null => {
    const list = t3.instances?.() ?? null;
    if (list === null) return null;
    const accounts = list.filter((item) => item.driver === CLAUDE_DRIVER).map((item) => fallback.account(item.id));
    return [...new Map(accounts.map(({ home, name, own }) => [home, { home, name, own }])).values()];
  };
  const logins = new Logins({
    store,
    clock,
    account: (instanceId) => {
      const { home, name, own } = fallback.account(instanceId);
      return { home, name, own };
    },
    used: (home) => claudeAccounts()?.some((account) => account.home === home) ?? true,
    signIn: (home) => usage.signIn(home),
    mark: (home) => usage.signInMark(home),
    paused: (home) => limits.loginPaused(home).filter((pause) => !pause.quiet).map((pause) => pause.threadId),
    ready: (home, threadId) => limits.loginReady(home, threadId),
    working: (threadId, since, home) => {
      const run = t3.latestRun(threadId);
      if (!run || run.requestedAt < since || isTerminal(run.status)) return false;
      const instance = t3.ranOn?.(threadId, run.runId);
      const list = t3.instances?.(null, true);
      if (!instance || !list?.some(item => item.id === instance && item.driver === CLAUDE_DRIVER) ||
          fallback.account(instance, list).home !== home) return false;
      const activity = t3.runActivity(run.runId);
      return activity !== null && !isLoginText(activity.text);
    },
    changed: () => void supervisor?.poll().catch(() => {}),
  });
  const fileAgents = overrides.agents ?? loadAgents(cfg);
  const fileIds = new Set(fileAgents.map((agent) => agent.id));
  const made = loadAppAgents(cfg.home, fileIds);
  for (const id of made.duplicates) store.addEvent("agent-duplicate", id, { id, file: cfg.agentsFile });
  for (const item of made.invalid) store.addEvent("agent-definition-invalid", null, item);
  const archivedIds = new Set(store.archivedAgents().map((row) => row.id));
  const agents: Agents = new Agents({
    cfg,
    agents: [...fileAgents, ...made.agents].filter((agent) => !archivedIds.has(agent.id)),
    store,
    t3,
    chat,
    clock,
    banner,
    callActive: (agentId, callId) => {
      const call = calls?.activeCall(agentId);
      return call?.status === "active" && (callId === undefined || call.id === callId);
    },
    callTook: (callId, runId, resentFrom, busy, version) => calls?.agentTook?.(callId, runId, resentFrom, busy, version),
    callQuiet: (agentId) => {
      const call = calls?.activeCall(agentId);
      return call?.status === "active" && calls?.quiet?.(agentId) ? call.id : null;
    },
    releasing: (threadId) => held.releasing(threadId),
    onChange: pushAgent,
    onSettingsChange: () => hub.broadcast({ t: "subscriptions.changed" }),
    subLines: (agentId) => subs?.bootstrapLines(agentId) ?? [],
    scheduleLines: (agentId) => schedules?.lines(agentId) ?? [],
    peerLines: (agentId) => peers?.lines(agentId) ?? { agents: [], conversations: [] },
    serverLines: () => directory?.bootstrapLines() ?? [],
    serversReady: () => directory?.ready() ?? Promise.resolve(),
    sleep: () => sleep.state(),
    voices,
    random: overrides.random,
    limits,
    fallback,
    logins,
    loginWait: (agentId, instanceId) => loginAlarm.wait(agentId, instanceId),
    keeper: () => keeper,
  });
  const keeper: MemoryKeeper = new MemoryKeeper({ store, t3, agents, clock, timeZone: cfg.timezone, model: cfg.memoryModel, effort: cfg.memoryEffort, fallback, logins, provider: cfg.provider || "claudeAgent", enabled: cfg.memoryPass, notice: (agentId, text) => void chat.notice(agentId, text) });
  agents.init();
  agents.assignVoices();
  peers = new Peers({ store, agents, chat, clock });
  schedules = new Scheduler({ store, agents, clock, timezone: cfg.timezone, onChange: pushAgent, runCheck: overrides.runCheck, checkTimeoutMs: overrides.checkTimeoutMs });
  if (fake) forgetUnknownFakeThreads(store, fake, agents);
  subs = new Subagents({
    store,
    t3,
    chat,
    agents,
    gitHead: overrides.gitHead ?? (fake ? (root) => gitHead(root).catch(() => "main") : gitHead),
    randomSuffix: overrides.randomSuffix,
    banner,
    onChange: pushAgent,
    clock,
    bg: { model: cfg.bgModel, effort: cfg.bgEffort },
    provider: cfg.subProvider,
    claudeHome: cfg.claudeHome,
    meter: (home) => (home === null ? (usage.meters().find((meter) => meter.id === "claude") ?? null) : usage.accountMeter(home)),
    limits,
    fallback,
    logins,
    sendMaxTokens: cfg.subSendMaxTokens,
    closeWorktree: overrides.closeWorktree ?? (fake ? undefined : closeWorktree),
    messagesDir: join(cfg.home, "sub-messages"),
  });
  let voice: VoiceProvider;
  if (overrides.voice) voice = overrides.voice;
  else {
    try {
      voice = createVoiceProvider({
        mode: cfg.voiceMode, voiceId: cfg.voiceId, ttsModel: cfg.ttsModel, fallbackModel: cfg.ttsFallbackModel,
        sttModel: cfg.sttModel, sttLiveModel: cfg.sttLiveModel, home: cfg.home,
        keyFile: cfg.elevenLabsKeyFile, speechifyKeyFile: cfg.speechifyKeyFile,
      });
      if (cfg.voiceMode !== "fake" && !readElevenLabsKey(cfg.elevenLabsKeyFile)) {
        store.addEvent("voice-unavailable", null, { error: "ElevenLabs key not found" });
        banner("voice-key", "error", cfg.voiceMode === "speechify" ? TEXT.transcriptionKeyMissing : TEXT.voiceKeyMissing);
      }
      if (cfg.voiceMode === "speechify" && !readSpeechifyKey(cfg.speechifyKeyFile)) {
        store.addEvent("voice-unavailable", null, { error: "Speechify key not found" });
        banner("speechify-key", "error", TEXT.speechifyKeyMissing);
      }
    } catch (error) {
      store.addEvent("voice-unavailable", null, { error: errorText(error) });
      voice = unavailableVoice(errorText(error));
    }
  }
  const transcripts = new Transcripts({
    store,
    files,
    chat,
    voice: () => voice,
    kick: (agentId) => void agents.kick(agentId).catch((error) => store.addEvent("transcript-kick-failed", agentId, { error: errorText(error) })),
    log: (kind, agentId, detail) => store.addEvent(kind, agentId, detail),
  });
  const memory = new Memory({ store, clock, dir: (agentId) => agents.memoryDir(agentId), has: (agentId) => agents.has(agentId), log: (kind, agentId, detail) => store.addEvent(kind, agentId, detail) });
  let ws: WsServer | null = null;
  const actions = new Actions({ store, files, transcripts, chat, agents, voice: () => voice, calls: () => (transfers ? transfers.ticketed(calls!) : calls!), clock, onChange: pushAgent, broadcast, wake: (how) => sleep.wake(how), memory, memoryChanged: (agentId) => ws?.memoryChanged(agentId) });
  const shares = new Shares(cfg.home, { store, files, actions, clock, log: (kind, agentId, detail) => store.addEvent(kind, agentId, detail) });
  const callDeps: ConstructorParameters<typeof CallManager>[0] = {
    voice,
    home: cfg.home,
    drawingContext: (id, agent, mark) => presentations.drawingContext(id, agent, mark),
    sendToAgent: async (agentId, text, source, callId, opts) => {
      const floorVersion = calls?.floorVersion?.(callId);
      const payload = { ...(opts?.steer ? { steer: true } : {}), ...(floorVersion ? { floorVersion } : {}) };
      if (source === "andrei-call") {
        const demo = presentations.demoContext(callId, agentId);
        if (demo) text += "\n" + demo;
      }
      const result = await agents.sendToAgent(agentId, normalizeCallText(text, source), source, { callId, payload });
      if (!result.ok) throw new Error(result.error);
      return { merged: result.merged === true, runId: result.runId, into: result.into ?? null, busy: result.busy === true || result.queued, queued: result.queued };
    },
    agentBusy: (agentId) => agents.working(agentId),
    turnSent: (agentId, callId) => agents.turnSent(agentId, callId),
    withdrawTurn: (agentId, callId) => agents.withdrawTurn(agentId, callId),
    saveCall: (call) => actions.saveCall(call),
    savePart: (call) => actions.savePart(call),
    postMissedReason: (agentId, reason) => actions.postMissedReason(agentId, reason),
    broadcast,
    sendAudio: (callId, header, bytes) => hub.sendAudio(callId, header, bytes),
    now: clock,
    banner,
    lastAgentText: (agentId) => {
      const last = store.recentMessages(agentId, 50).filter((message) => message.role === "agent" && message.kind === "text").at(-1);
      return typeof last?.body?.text === "string" ? last.body.text : null;
    },
    voiceFor: (agentId) => agents.voiceId(agentId),
    prepareCall: (agentId, callId) => agents.prepareCall(agentId, callId),
    noticeFor: (agentId) => loginAlarm.noticeFor(agentId),
    overtaken: (callId, runId, key) => supervisor?.overtaken(callId, runId, key) === true,
    online: (callId) => ws?.online(callId) ?? Promise.resolve(false),
    speechRate: speechRateNow,
    log: (kind, agentId, detail) => store.addEvent(kind, agentId, detail),
    agentName: (agentId) => agents.displayName(agentId),
    moveClient: (fromCallId, toCallId) => hub.moveCall(fromCallId, toCallId),
    flushEarly: (agentId) => supervisor?.flushEarly(agentId),
    notice: (agentId, text) => void chat.notice(agentId, text),
    seatOf: (agentId) => {
      const config = agents.has(agentId) ? agents.config(agentId) : null;
      const key = store.agent(agentId)?.look ?? (config?.baseLook ? lookKey(config.baseLook) : null);
      const threadId = config?.sourceThreadId ?? null;
      return { look: lookFromKey(key) ? key : null, task: threadId ? { threadId, title: t3.thread(threadId)?.title ?? "" } : null };
    },
    environment: cfg.environments.find((env) => env.name === cfg.environmentName) ?? null,
    switchCall: (callId, to, note, ready) => transfers!.switchCall(callId, to, note, ready),
  };
  const loginAlarm = new LoginAlarm({ logins, store, chat, agents, clock, calls: () => calls!, voice: () => voice, home: cfg.home, accounts: () => claudeAccounts() ?? [fallback.account(CLAUDE_DRIVER)], banner: (text) => banner("login", "error", text) });
  calls = overrides.calls ? overrides.calls(callDeps) : new CallManager(callDeps);
  const closed = actions.closeStaleCalls();
  if (closed > 0) store.addEvent("stale-calls-closed", null, { count: closed });
  const settler = new Settler({ store, t3, clock, inCall: (agentId) => calls?.activeCall(agentId) != null, turnHoldMs: cfg.turnHoldMs, limited: (threadId) => limits.paused(threadId) });
  const held = new HeldQueue({
    store,
    t3,
    clock,
    blocked: (threadId) => {
      if (limits.held(threadId)) return true;
      const agentId = store.agentForThread(threadId);
      if (agentId && agents.has(agentId)) return agents.loginHeld(agentId, threadId);
      const sub = store.sub(threadId);
      return sub !== null && subs !== null && logins.holds(subs.instanceOf(sub), threadId);
    },
  });
  const prompts = new Prompts({ store, t3, chat, clock, agentName: (agentId) => agents.list.find((agent) => agent.id === agentId)?.name ?? agentId, active: (agentId) => agents.has(agentId), wake: (how) => sleep.wake(how) });
  const pullRequests = new PullRequests({
    query: cfg.prQuery,
    pollMs: cfg.prPollMs,
    agents: () => agents.list.map((agent) => ({ id: agent.id, projectRoot: agent.projectRoot })),
    onChange: () => supervisor?.scheduleInbox(),
    log: (kind, detail) => store.addEvent(kind, null, detail),
    run: overrides.prRunner,
    now: () => clock().getTime(),
  });
  const usage: Usage = new Usage({
    enabled: cfg.usage,
    pollMs: cfg.usagePollMs,
    claudeCredentials: cfg.claudeCredentials,
    accounts: () => {
      const known = subs;
      const list = known?.instanceList() ?? [];
      return list.flatMap((item) => {
        if (item.usageDenied || item.customAuth) return [];
        const view = known!.instance(item.id, list);
        return view.own && view.home !== null ? [view.home] : [];
      });
    },
    elevenLabsKey: () => (cfg.usageFake ? "fake" : readElevenLabsKey(cfg.elevenLabsKeyFile)),
    store,
    onChange: () => broadcast({ t: "usage", meters: usage.meters() }),
    log: (kind, detail) => store.addEvent(kind, null, detail),
    fetch: overrides.usageFetch ?? (cfg.usageFake ? fakeUsageFetch(() => clock().getTime()) : undefined),
    readCredentials: overrides.readCredentials ?? (cfg.usageFake ? () => FAKE_CLAUDE_CREDENTIALS : undefined),
    now: () => clock().getTime(),
  });
  supervisor = new Supervisor({ taskReady: (id, taskId) => calls instanceof CallManager && !!calls.meeting?.ready(id, taskId), cfg, store, t3, agents, chat, clock, calls: () => calls!, broadcast, banner, subs, settler, held, prompts, pullRequests, wake: (how, at) => sleep.wake(how, at), limits, fallback, logins, loginAlarm, callable: (threadId) => transfers?.callable(threadId) ?? false });
  limits.refreshBanner();
  chat.onAgentChange = pushAgent;
  const watchdog = new Watchdog({ cfg, store, t3, agents, supervisor, clock, banner, limits });
  const tempFolders = new TempFolders({ store, t3, clock, root: overrides.tempRoot ?? (fake ? null : claudeTempRoot()), projectRoots: () => agents.list.map((agent) => agent.projectRoot), stamp: (at) => agents.stamp(at) });
  const log = (kind: string, agentId: string | null, detail: unknown) => {
    try {
      store.addEvent(kind, agentId, detail);
    } catch {}
  };
  const peerFile = readPeerKey(cfg.peerKeyFile);
  const peer = peerFile.key ? new PeerKey(peerFile.key, { now: () => clock().getTime(), uptime: overrides.uptime }) : null;
  if (peerFile.problem && cfg.environments.some((env) => env.name !== cfg.environmentName)) log("peer-key-off", null, { reason: peerFile.problem, file: cfg.peerKeyFile });
  if (peerFile.key && peerKeyOpen(peerFile)) log("peer-key-mode", null, { file: cfg.peerKeyFile, mode: `0${(peerFile.mode & 0o777).toString(8)}` });
  push = new Push({
    cfg,
    store,
    views: () => supervisor!.views(),
    agentName: (agentId) => agents.displayName(agentId),
    clients: () => hub.clientStates(),
    leftAt: () => hub.leftAt,
    asleep: () => sleep.asleep(),
    log,
    now: clock,
    badgeDelayMs: overrides.push?.badgeDelayMs,
    testCardMs: overrides.push?.testCardMs,
    sender: overrides.push?.sender,
  });
  store.addEvent("push-config", null, push.status);
  let serverFiles = policyFromConfig(cfg, agents.list);
  const roster = new Roster({
    cfg,
    store,
    t3,
    agents,
    clock,
    fileAgents: new Map(fileAgents.map((agent) => [agent.id, agent])),
    callBusy: (agentId) => {
      const status = calls?.activeCall(agentId)?.status;
      return status === "ringing" || status === "active";
    },
    broadcast,
    announce: (agentId) => supervisor!.announce(agentId),
    forget: (agentId) => supervisor!.forgetView(agentId),
    rootsChanged: () => {
      serverFiles = policyFromConfig(cfg, agents.list);
    },
    resync: () => void ws?.broadcastSnapshot(),
    log,
    notice: (agentId, text) => void chat.notice(agentId, text),
    git: overrides.git,
  });
  transfers = new Transfers({
    environments: cfg.environments,
    environmentName: cfg.environmentName,
    frontAgent: cfg.frontAgent,
    allowedOrigins: cfg.allowedOrigins,
    calls: () => calls!,
    agents,
    resolve: (from, target) => peers!.resolve(from, target),
    subThread: (agentId, ref) => subs!.resolve(agentId, ref).thread_id,
    store,
    t3,
    voiceChatFor: (creatorId, threadId) => roster.voiceChatFor(creatorId, threadId),
    post: (agentId, body) => void chat.post(agentId, "system", "notice", body),
    log: (kind, agentId, detail) => log(kind, agentId, detail),
    fetch: overrides.fetch,
    peer,
  });
  transfers.checkFront();
  const known = transfers;
  directory = new Directory({
    scopes: () => localScopes(cfg.environmentName, known.front(), cfg.frontAgent, cfg.projectOrchestrators ?? "", agents.list, (id) => agents.displayName(id)),
    environments: cfg.environments,
    environmentName: cfg.environmentName,
    source: localSource({
      views: () =>
        agents.list.flatMap((agent) => {
          try {
            const view = supervisor!.agentView(agent.id);
            return [{ id: agent.id, name: view.name, status: view.status }];
          } catch {
            return [];
          }
        }),
      front: () => known.front(),
      about: (agentId) => agents.areaSummary(agentId),
      sourceThread: (agentId) => (agents.has(agentId) ? (agents.config(agentId).sourceThreadId ?? null) : null),
      threadTitle: (threadId) => t3.thread(threadId)?.title ?? null,
      inCall: (agentId) => {
        const status = calls?.activeCall(agentId)?.status;
        return status === "active" || status === "ringing";
      },
      subagents: (agentId) => store.subs(agentId).filter((sub) => sub.state === "active" || sub.state === "queued").map((sub) => ({ id: sub.thread_id, title: sub.title, task: sub.task, status: subs!.statusOf(sub) })),
    }),
    fetch: overrides.fetch,
    log: (kind, detail) => log(kind, null, detail),
    peer,
  });
  directory.scopes();
  const meeting = new Meetings({
    calls: calls as CallManager, simulated: cfg.t3Mode === "fake" && cfg.voiceMode === "fake", directory, servers: cfg.environments, own: cfg.environmentName, peer,
    agents: () => agents.list.map(({ id }) => ({ agentId: id, name: agents.displayName(id), environment: null })),
    available: (id) => !loginAlarm.noticeFor(id),
    seat: (agentId) => {
      if (!agents.has(agentId)) throw new UserError("This bird is unavailable.", 404);
      const seat = callDeps.seatOf!(agentId);
      return { agentId, name: agents.displayName(agentId), ...seat, state: "here", leftAt: null, environment: null };
    },
    thread: (caller, id, owner) => known.meetingThread(caller, id, owner),
    sameProject: (a, b) => agents.config(a).projectRoot === agents.config(b).projectRoot,
    assign: (id, taskId, text) => {
      agents.queue(id, "[Crew · meeting assignment]\n" + text + "\n(Work independently. Keep the report in your own context until invited to speak.)", "other", { payload: { meetingTask: taskId } });
      void agents.kick(id).catch(() => log("meeting-assignment-failed", id, { taskId }));
    },
    present: (id, frame) => { hub.sendPresentation(id, frame); },
    log,
  });
  if (calls instanceof CallManager) calls.meeting = meeting;
  known.meeting = meeting;
  const catalog = new Catalog(cfg, peer, overrides.fetch);
  const presentations = new PresentationService({
    config: cfg, catalog,
    active: (id) => calls!.activeCall(id),
    current: (id, thread) => store.agent(id)?.current_thread_id === thread,
    localDemo: (id) => meeting.localDemo(id),
    canPresent: (id) => (meeting.has(id) || meeting.guest(id)) && meeting.canPresent(id),
    narrate: (id, text) => calls instanceof CallManager ? calls.presentStep(id, text) : Promise.resolve(null),
    send: (id, frame) => meeting.sendPresentation(id, frame) || hub.sendPresentation(id, frame),
    speak: (id, text) => calls!.agentSays?.(id, text),
    point: (agent, thread, call, version, line) => agents.drawingSelection(agent, thread, call, version, line),
  });
  meeting.onPresent = (id, frame) => presentations.control(id, frame);
  meeting.onSuspend = meeting.onLeave = (id) => {
    hub.presentationStream.clear(id);
    presentations.leave(id);
  };
  const projects = new Projects({
    projectsDir: cfg.projectsDir,
    home: cfg.home,
    environments: cfg.environments,
    environmentName: cfg.environmentName,
    frontAgent: cfg.frontAgent,
    adminFrom: cfg.adminFrom,
    allowedOrigins: cfg.allowedOrigins,
    roster,
    agents,
    store,
    front: () => known.front(),
    peer,
    clock,
    notice: (agentId, text) => void chat.notice(agentId, text),
    log,
    fetch: overrides.fetch,
  });
  const tree = new TreeSource({
    t3,
    store,
    views: () => supervisor!.views(),
    projectRoot: (agentId) => agents.list.find((agent) => agent.id === agentId)?.projectRoot ?? null,
    subWaiting: (threadId) => prompts.subWaitingKind(threadId) !== undefined,
    clock,
    log,
  });
  const memoryCommands = new MemoryCommands({ store, dir: (agentId) => agents.memoryDir(agentId), day: () => formatStamp(clock(), cfg.timezone).slice(4, 14), stamp: (at) => formatStamp(new Date(at), cfg.timezone), name: (agentId) => agents.displayName(agentId), changed: (agentId) => ws?.memoryChanged(agentId) });
  const api = new Api({ presentation: (id, thread, command, body) => presentations.run(id, thread, command, body), meeting, memory: memoryCommands, token: () => token, store, t3, agents, subs, actions, supervisor, watchdog, clock, timezone: cfg.timezone, fake, push, sleep, todos, clients: () => hub.clientStates(), schedules, peers, roster, tree: () => tree.build(), tempFolders, transfers, directory, projects });
  const wsServer = new WsServer({
    present: (id, frame) => meeting.controlPresentation(id, frame),
    meeting: calls instanceof CallManager ? meeting : undefined,
    hub,
    store,
    chat,
    actions,
    calls: () => calls!,
    views: () => supervisor!.views(),
    agentIds: () => agents.list.map((agent) => agent.id),
    log,
    webVersion: () => webBundle(cfg.webDist),
    voices: () => voiceViews(voices),
    speechRate: speechRateNow,
    setSpeechRate,
    setVoice: (agentId, voiceId) => agents.setVoice(agentId, voiceId),
    setProfile: (agentId, alias, persona) => agents.setProfile(agentId, alias, persona),
    agendaDone: (agentId, itemId) => void agents.doneAgenda(agentId, itemId, "andrei"),
    scheduleCancel: (agentId, itemId) => void schedules!.cancel(agentId, itemId, "andrei"),
    setPinned: (agentId, pinned) => void agents.setPinned(agentId, pinned),
    sleep: () => sleep.state(),
    setSleep: (on) => void sleep.set(on, null, "client", "always"),
    todos: () => todos.items(),
    todoAdd: (title) => void todos.add(title, null),
    todoSet: (id, change) => void todos.update(id, change, null),
    todoRemove: (id) => void todos.remove(id, null),
    deviceRegistered: () => push?.scheduleBadge(),
    answerSecret: (input) => prompts.answer(input),
    inbox: () => supervisor!.inbox(),
    refreshInbox: () => void pullRequests.refresh(),
    usage: () => usage.meters(),
    refreshUsage: () => void usage.refresh(),
    subscriptions: new Subscriptions({ t3, agents, usage, store, fake: cfg.usageFake }),
    memory,
    archived: () => roster.archived(),
    newAgent: () => roster.newAgentInfo(),
    agentCommand: (command) => roster.run(command),
    memoryPollMs: cfg.pollMs,
    tree: () => tree.build(),
    treePollMs: overrides.treePollMs,
    now: () => clock().getTime(),
  });
  ws = wsServer;
  const speakFirst = new SpeakFirst({
    t3,
    transcriptsDir: cfg.claudeTranscripts,
    moreTranscriptsDirs: () => (t3.instances?.() ?? []).filter((item) => item.driver === CLAUDE_DRIVER && item.home !== null && resolve(item.home) !== resolve(cfg.claudeHome)).map((item) => join(item.home!, "projects")),
    agentForThread: (threadId) => agents.agentForThread(threadId),
    inCall: (agentId) => calls?.activeCall(agentId)?.status === "active",
    log: (kind, agentId, detail) => log(kind, agentId, detail),
  });
  const startedAt = clock().toISOString();
  const version = { crew: packageVersion(cfg.repoRoot), git: gitVersion(cfg.repoRoot), node: process.version };
  const server = createHttpServer({
    webDist: cfg.webDist,
    allowedOrigins: cfg.allowedOrigins,
    environments: cfg.environments,
    environmentName: cfg.environmentName,
    api,
    ws: wsServer,
    files,
    shares,
    store,
    serverFiles: () => serverFiles,
    agentIds: () => agents.list.map((agent) => agent.id),
    preToolHook: (input, threadId) => speakFirst.decide(input, threadId),
    handoff: (req, res) => known.handoff(req, res),
    directory: () => directory!.local(),
    meetingDirectory: () => directory!.meetingDirectory(),
    visuals: () => catalog.local.exportDefinitions(),
    environmentFront: (name) => directory!.frontOf(name),
    admin: (req, res) => projects.admin(req, res),
    peer,
    now: () => clock().getTime(),
    log: (kind, detail) => log(kind, null, detail),
    voicePreview: (voiceId, language) => voicePreview(voices, voice, cfg.home, voiceId, previewLanguage(language)),
    health: () => {
      const health = t3.health();
      return {
        ok: true,
        version,
        startedAt,
        uptimeSec: Math.round((clock().getTime() - Date.parse(startedAt)) / 1000),
        t3: { mode: fake ? "fake" : cfg.t3Host.id, dbReadable: health.dbOk, cliOk: health.cliOk },
        voice: cfg.voiceMode,
        agents: agents.list.length,
        clients: hub.clients.size,
      };
    },
  });
  if (fake) fake.autoReply = (threadId, text) => (agents.agentForThread(threadId) ? fakeReply(text) : null);
  let started = false;
  let pruner: ReturnType<typeof setInterval> | null = null;
  let keeping: ReturnType<typeof setInterval> | null = null;
  let preparingAlarm: Promise<void> | null = null;
  const prepareAlarm = () => {
    preparingAlarm ??= loginAlarm.prepare()
      .catch((error) => log("login-speech-failed", null, { error: errorText(error) }))
      .finally(() => { preparingAlarm = null; });
  };
  const prune = () => {
    try {
      const removed = files.prune();
      shares.prune();
      if (removed > 0) store.addEvent("files-pruned", null, { removed });
    } catch (error) {
      log("files-prune-failed", null, { error: errorText(error) });
    }
    try {
      subs?.reminders?.sweep();
    } catch (error) {
      log("sub-messages-sweep-failed", null, { error: errorText(error) });
    }
  };
  return {
    cfg,
    store,
    t3,
    fake,
    hub,
    chat,
    files,
    transcripts,
    shares,
    agents,
    subs,
    actions,
    supervisor,
    prompts,
    pullRequests,
    usage,
    limits,
    fallback,
    logins,
    loginAlarm,
    watchdog,
    tempFolders,
    api,
    ws: wsServer,
    server,
    calls,
    push,
    sleep,
    todos,
    get serverFiles() {
      return serverFiles;
    },
    schedules: schedules!,
    roster,
    keeper,
    memory,
    commands: memoryCommands,
    peers: peers!,
    tree,
    transfers,
    meeting,
    directory,
    projects,
    peerKeyOff: peerFile.problem,
    peerKeyLine: peerKeyLine(peerFile, cfg.peerKeyFile),
    token,
    listen: () =>
      new Promise<number>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once("error", onError);
        server.listen(cfg.port, cfg.host, () => {
          server.off("error", onError);
          resolve((server.address() as AddressInfo).port);
        });
      }),
    start: () => {
      if (started) return;
      started = true;
      supervisor!.start();
      pullRequests.start();
      usage.start();
      watchdog.start();
      schedules!.start();
      push!.start();
      prune();
      void tempFolders.kick();
      transcripts.resume();
      shares.resume();
      prepareAlarm();
      keeping = setInterval(() => void keeper.tick().catch((error) => log("memory-pass-error", null, { error: errorText(error) })), KEEPER_POLL_MS);
      keeping.unref?.();
      pruner = setInterval(() => {
        prune();
        void tempFolders.kick();
        prepareAlarm();
      }, 60 * 60 * 1000);
      pruner.unref?.();
    },
    stop: async () => {
      if (pruner) clearInterval(pruner);
      if (keeping) clearInterval(keeping);
      supervisor!.stop();
      pullRequests.stop();
      usage.stop();
      watchdog.stop();
      schedules!.stop();
      await transcripts.stop();
      await shares.idle();
      await tempFolders.stop();
      await supervisor!.idle();
      await logins.settled();
      await preparingAlarm;
      await schedules!.idle();
      push!.stop();
      const draining = wsServer.close();
      meeting.close();
      await Promise.all([draining, presentations.close()]);
      if (calls instanceof CallManager) calls.shutdown();
      await new Promise<void>((resolve) => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      await Promise.resolve()
        .then(() => t3.close())
        .catch((error) => console.error(`crew: T3 session not revoked: ${errorText(error)}`));
      store.close();
    },
  };
}

function isMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMain()) {
  const envFile = applyEnvFile();
  let cfg: Config;
  try {
    cfg = loadConfig();
  } catch (error) {
    console.error(`crew: cannot start: ${errorText(error)}`);
    process.exit(1);
  }
  let app: App;
  try {
    app = createApp(cfg);
  } catch (error) {
    console.error(`crew: cannot start: ${errorText(error)}`);
    process.exit(1);
  }
  try {
    const port = await app.listen();
    app.start();
    console.log(`crew: listening on http://${cfg.host}:${port} (home ${cfg.home}, T3 ${cfg.t3Mode}, voice ${cfg.voiceMode}, ${app.agents.list.length} agents, owner ${cfg.ownerName}, settings ${envFile ?? "environment only"})`);
    console.log(app.serverFiles ? `crew: server files open inside ${app.serverFiles.rootsText}` : "crew: server files off (CREW_FILE_ROOTS)");
    console.log(app.serverFiles?.places.length ? `crew: folders shown inside ${app.serverFiles.workspaceText}` : "crew: folders off (CREW_WORKSPACE)");
    console.log(app.files.video ? "crew: videos get a poster, a frame sheet and a transcript (ffmpeg)" : "crew: no ffmpeg: videos get no poster, frame sheet or transcript");
    console.log(app.push.enabled ? `crew: push to iPhone on (bundle ${cfg.iosBundleId})` : `crew: push to iPhone off (missing ${app.push.status.missing.join(", ")})`);
    console.log(`crew: ${app.peerKeyLine}`);
    console.log(`crew: ${wsHostsLine(ownAddress(cfg.environments, cfg.environmentName), cfg.allowedOrigins)}`);
  } catch (error) {
    console.error(`crew: cannot listen on ${cfg.host}:${cfg.port}: ${errorText(error)}`);
    process.exit(1);
  }
  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`crew: ${signal}, stopping`);
    const force = setTimeout(() => process.exit(0), 20_000);
    force.unref();
    app.stop().finally(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("unhandledRejection", (reason) => {
    console.error(`crew: unhandled rejection: ${errorText(reason)}`);
    try {
      app.store.addEvent("unhandled-rejection", null, { error: errorText(reason) });
    } catch {}
  });
  process.on("uncaughtException", (error) => {
    console.error(`crew: uncaught exception: ${errorText(error)}`);
    try {
      app.store.addEvent("uncaught-exception", null, { error: errorText(error) });
    } catch {}
  });
}
