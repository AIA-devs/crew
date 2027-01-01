import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyEnvFile, cleanOwnerName, loadAgents, loadAppAgents, loadConfig, repoRoot, validSpeechRate } from "../server/config.ts";
import { lookKey } from "../web/src/brand/bird.ts";
import { fakeReply } from "../server/main.ts";
import { setOwnerName } from "../server/protocol.ts";
import { T3_CODE, TALIA } from "../server/t3/host.ts";
import { Store } from "../server/store.ts";
import { type TodoItem, Todos } from "../server/todos.ts";
import { Clock, tempDir } from "./helpers.ts";

const dir = tempDir();
after(() => rmSync(dir, { recursive: true, force: true }));

describe("config", () => {
  test("defaults follow the contract", () => {
    const cfg = loadConfig({});
    assert.equal(cfg.configDir, join(homedir(), ".config/crew"));
    assert.equal(cfg.ownerName, "Owner");
    assert.equal(cfg.home, join(homedir(), "crew"));
    assert.equal(cfg.host, "0.0.0.0");
    assert.equal(cfg.port, 4830);
    assert.equal(cfg.t3Home, join(homedir(), ".t3"));
    assert.equal(cfg.t3Db, join(homedir(), ".t3/userdata/statev2.sqlite"));
    assert.equal(cfg.t3Mode, "real");
    assert.equal(cfg.voiceMode, "elevenlabs");
    assert.equal(cfg.voiceId, "SAz9YHcvj6GT2YYXdXww");
    assert.equal(cfg.ttsModel, "eleven_v4_turbo");
    assert.equal(cfg.ttsFallbackModel, "eleven_flash_v2_5");
    assert.equal(cfg.sttModel, "scribe_v3");
    assert.equal(cfg.sttLiveModel, "scribe_v3_live");
    assert.equal(cfg.speechRate, 1.5);
    assert.equal(cfg.pollMs, 1500);
    assert.equal(cfg.callPollMs, 250);
    assert.equal(cfg.capTokens, 300000);
    assert.equal(cfg.idleDropTokens, 200000);
    assert.equal(cfg.keepWarmMs, 10800000);
    assert.equal(cfg.turnHoldMs, 600000);
    assert.equal(cfg.keepAliveEveryMs, 3000000);
    assert.equal(cfg.tailMessages, 40);
    assert.deepEqual([cfg.longContext, cfg.hardCapTokens, cfg.capPauseMs], [[], 500_000, 3_600_000]);
    assert.equal(cfg.timezone, "UTC");
    assert.equal(cfg.quietHours, "");
    assert.equal(cfg.watchdogMs, 1800000);
    assert.equal(cfg.agentsFile, join(homedir(), ".config/crew/agents.json"));
    assert.equal(cfg.rulesDir, join(repoRoot, "agents"));
    assert.equal(cfg.voicesFile, join(repoRoot, "config/voices.json"));
    assert.deepEqual([cfg.bgModel, cfg.bgEffort], ["claude-sonnet-5-6", "high"]);
    assert.deepEqual([cfg.provider, cfg.subProvider], ["", ""]);
    assert.deepEqual([cfg.providerFallback, cfg.subProviderFallback, cfg.fallbackLeftPercent], [[], [], 3]);
    assert.equal(cfg.subSendMaxTokens, 400000);
    assert.equal(cfg.elevenLabsKeyFile, join(homedir(), ".config/crew/keys/elevenlabs.key"));
    assert.deepEqual(cfg.allowedOrigins, []);
    assert.equal(cfg.iosBundleId, "dev.aiadevs.crew");
    assert.equal(cfg.projectsDir, join(homedir(), "projects"));
    assert.equal(loadConfig({ CREW_PROJECTS_DIR: "~/work/agents" }).projectsDir, join(homedir(), "work/agents"));
    assert.equal(loadConfig({ CREW_PROJECTS_DIR: "/srv/agents" }).projectsDir, "/srv/agents");
  });

  test("CREW_LIVE_CARDS=off turns the lock screen question cards off; unset or any other value leaves them on", () => {
    assert.deepEqual(["off", " OFF ", "", "on", "1", undefined].map((value) => loadConfig(value === undefined ? {} : { CREW_LIVE_CARDS: value }).liveCards), [false, false, true, true, true, true]);
  });

  test("the install's folder holds the agents and the voice key; T3 paths follow T3_HOME; origins are a clean list", () => {
    const cfg = loadConfig({ CREW_CONFIG_DIR: join(dir, "install"), T3_HOME: join(dir, "t3home"), CREW_ALLOWED_ORIGINS: " https://a.example.ts.net:8443/ ,, http://b:4830 " });
    assert.equal(cfg.agentsFile, join(dir, "install", "agents.json"));
    assert.equal(cfg.elevenLabsKeyFile, join(dir, "install", "keys", "elevenlabs.key"));
    assert.equal(cfg.t3Db, join(dir, "t3home", "userdata", "statev2.sqlite"));
    assert.equal(cfg.t3Bin, null);
    assert.deepEqual(cfg.allowedOrigins, ["https://a.example.ts.net:8443", "http://b:4830"]);
    assert.equal(loadConfig({ T3CODE_HOME: join(dir, "t3code") }).t3Home, join(dir, "t3code"));
    assert.equal(loadConfig({ T3_BIN: "/opt/t3/t3", T3_HOME: join(dir, "t3home") }).t3Bin, "/opt/t3/t3");
    assert.equal(loadConfig({ CREW_ELEVENLABS_KEY_FILE: "/k/eleven.key" }).elevenLabsKeyFile, "/k/eleven.key");
  });

  test("the owner's name is one clean line; empty means Owner", () => {
    assert.deepEqual(["  Ваня  ", "[Bad · name]\n", "", undefined, "x".repeat(60)].map(cleanOwnerName), ["Ваня", "Bad name", "Owner", "Owner", "x".repeat(40)]);
  });

  test("crew.env in the install's folder fills only what the environment does not set", () => {
    const install = join(dir, "env-install");
    mkdirSync(install, { recursive: true });
    const env: NodeJS.ProcessEnv = { CREW_CONFIG_DIR: install, CREW_PORT: "4999" };
    assert.equal(applyEnvFile(env), null);
    writeFileSync(join(install, "crew.env"), "CREW_OWNER_NAME=Vanya\nCREW_PORT=4831\nCREW_ALLOWED_ORIGINS=\"https://v.example.ts.net:8443\"\nCREW_CONFIG_DIR=/elsewhere\n");
    assert.equal(applyEnvFile(env), join(install, "crew.env"));
    assert.deepEqual(env, { CREW_CONFIG_DIR: install, CREW_PORT: "4999", CREW_OWNER_NAME: "Vanya", CREW_ALLOWED_ORIGINS: "https://v.example.ts.net:8443" });
    const cfg = loadConfig(env);
    assert.deepEqual([cfg.ownerName, cfg.port, cfg.allowedOrigins], ["Vanya", 4999, ["https://v.example.ts.net:8443"]]);
  });

  test("env overrides", () => {
    const cfg = loadConfig({ CREW_HOME: "/tmp/x", CREW_PORT: "4831", CREW_T3: "fake", CREW_VOICE: "fake", CREW_CAP_TOKENS: "1000", CREW_IDLE_DROP_TOKENS: "500", CREW_KEEPALIVE_MS: "60000", CREW_KEEP_WARM_MS: "7200000", CREW_TAIL: "4", CREW_TZ: "Europe/Minsk", CREW_QUIET_HOURS: "23-07", CREW_POLL_MS: "bad" });
    assert.deepEqual(
      [cfg.home, cfg.port, cfg.t3Mode, cfg.voiceMode, cfg.capTokens, cfg.idleDropTokens, cfg.keepAliveEveryMs, cfg.keepWarmMs, cfg.tailMessages, cfg.timezone, cfg.quietHours, cfg.pollMs],
      ["/tmp/x", 4831, "fake", "fake", 1000, 500, 60000, 7200000, 4, "Europe/Minsk", "23-07", 1500],
    );
    assert.equal(loadConfig({ CREW_TZ: "Not/AZone" }).timezone, "UTC");
    assert.equal(loadConfig({ CREW_CALL_POLL_MS: "100" }).callPollMs, 100);
    const models = loadConfig({ CREW_TTS_MODEL: "eleven_flash_v2_5", CREW_TTS_FALLBACK_MODEL: "eleven_turbo_v2_5", CREW_VOICES: "/tmp/voices.json" });
    assert.deepEqual([models.ttsModel, models.ttsFallbackModel, models.voicesFile], ["eleven_flash_v2_5", "eleven_turbo_v2_5", "/tmp/voices.json"]);
    assert.deepEqual(["1.25", "1", "2", "0.5", "3", "fast", ""].map((value) => loadConfig({ CREW_SPEECH_RATE: value }).speechRate), [1.25, 1, 2, 1, 2, 1.5, 1.5]);
    const bg = loadConfig({ CREW_BG_MODEL: " claude-haiku-5-5 ", CREW_BG_EFFORT: "medium" });
    assert.deepEqual([bg.bgModel, bg.bgEffort], ["claude-haiku-5-5", "medium"]);
    assert.equal(loadConfig({ CREW_SUB_PROVIDER: " claudeSub " }).subProvider, "claudeSub");
    const chain = loadConfig({ CREW_PROVIDER: "claudeCrew", CREW_PROVIDER_FALLBACK: " claudeCrewMicro1 , claudeCrew,claudeCrewMicro1 claudeCrewOther ", CREW_SUB_PROVIDER_FALLBACK: "claudeMicro1 > claudeAgent", CREW_FALLBACK_LEFT: "5%" });
    assert.deepEqual([chain.providerFallback, chain.subProviderFallback, chain.fallbackLeftPercent], [["claudeCrewMicro1", "claudeCrewOther"], ["claudeMicro1"], 5], "the primary and repeats are dropped; without CREW_SUB_PROVIDER the primary is claudeAgent");
    assert.deepEqual(["", "x", "-1", "80", "0", "2.5"].map((value) => loadConfig({ CREW_FALLBACK_LEFT: value }).fallbackLeftPercent), [3, 3, 0, 50, 0, 2.5]);
    assert.equal(loadConfig({ CREW_TURN_HOLD_MS: "0" }).turnHoldMs, 0);
  });

  test("a speech rate from a page is a finite number, clamped to 1.0–2.0", () => {
    assert.deepEqual([1.3, 1, 2, 0.5, 3, Number.NaN, Number.POSITIVE_INFINITY, "1.5", null, undefined].map(validSpeechRate), [1.3, 1, 2, 1, 2, null, null, null, null, null]);
  });

  test("Andrei's profile loads with every identity next to its agents file; the example loads too", () => {
    const agents = loadAgents(loadConfig({ CREW_AGENTS: "profiles/andrei/agents.json" }));
    assert.deepEqual(agents.map((a) => a.id), ["heartbit", "recapp", "rvn", "yourproblemsuka", "claude-workers", "chats"]);
    for (const agent of agents) assert.equal(agent.identity, join(repoRoot, "profiles/andrei", `${agent.id}.md`));
    for (const agent of agents) assert.ok(readFileSync(agent.identity, "utf8").startsWith("## Your area: "), agent.id);
    assert.deepEqual(agents.map((a) => a.worktrees), [true, true, false, false, true, false]);
    assert.deepEqual(agents.filter((a) => a.maintainsCrew).map((a) => a.id), ["claude-workers"]);
    assert.deepEqual(agents.map((a) => a.baseLook && lookKey(a.baseLook)), ["round-pink-heart", "tri-teal-antenna", "tri-blue-sail", "round-green-bubble", "tri-violet-gear", "round-orange-sprout"]);
    const example = loadAgents(loadConfig({ CREW_AGENTS: "config/agents.example.json" }));
    assert.deepEqual(example.map((a) => [a.id, a.projectRoot]), [["my-project", join(homedir(), "projects/my-project")]]);
    assert.deepEqual(example[0]!.baseLook, { shape: "tri", color: "indigo", crest: "tuft" });
  });

  test("CREW_T3=talia chooses Talia with its own data folder; without it T3 Code stays, whatever else is set", () => {
    const talia = loadConfig({ CREW_T3: " Talia ", T3CODE_HOME: join(dir, "t3code") });
    assert.equal(talia.t3Host, TALIA);
    assert.equal(talia.t3Mode, "talia");
    assert.equal(talia.t3Home, join(homedir(), ".talia"), "Talia does not read T3CODE_HOME, which a T3 thread's shell has set");
    assert.equal(talia.t3Db, join(homedir(), ".talia/userdata/statev2.sqlite"));
    assert.equal(loadConfig({ CREW_T3: "talia", T3_HOME: join(dir, "own") }).t3Home, join(dir, "own"));
    for (const env of [{}, { CREW_T3: "" }, { CREW_T3: "real" }, { CREW_T3: "fake" }, { T3_HOME: join(homedir(), ".talia") }]) assert.equal(loadConfig(env).t3Host, T3_CODE);
    assert.throws(() => loadConfig({ CREW_T3: "tailia" }), /CREW_T3: expected "talia", or nothing for T3 Code, not "tailia"/);
  });

  test("a missing agents file stops the start with a pointer to the example", () => {
    assert.throws(() => loadAgents(loadConfig({ CREW_CONFIG_DIR: join(dir, "empty-install") })), /no agents file at .*empty-install\/agents\.json: copy config\/agents\.example\.json/);
  });

  test("the shared rules and the install examples name nobody: the owner, the server and the projects come from settings", () => {
    for (const file of ["agents/SHARED.md", "agents/SUBAGENT.md", "config/agent.example.md", "config/agents.example.json", "config/crew.env.example", "deploy/crew.service", "deploy/crew-apns.conf.example"]) {
      const text = readFileSync(join(repoRoot, file), "utf8");
      assert.doesNotMatch(text, /Andrei|Андре|claude-box|tail44dc01|(?<!CREW_PROJECT_)orchestrator|Tbilisi|recapp|KMW2MBWU83/i, file);
    }
    assert.deepEqual(readdirSync(join(repoRoot, "agents")).sort(), ["SHARED.md", "SUBAGENT.md"]);
    for (const file of ["agents/SHARED.md", "agents/SUBAGENT.md"]) assert.doesNotMatch(readFileSync(join(repoRoot, file), "utf8"), /\bt3_/, `${file}: a tool is written {{t3:thread_read}}, so that it has the name the agent sees`);
    assert.match(readFileSync(join(repoRoot, "agents/SHARED.md"), "utf8"), /^# You are \{\{name\}\}, one of \{\{owner\}\}'s super agents in Crew$/m);
    assert.match(readFileSync(join(repoRoot, "agents/SUBAGENT.md"), "utf8"), /You never talk to \{\{owner\}\}[^\n]* never into `send_to_user`/);
  });

  test("identity paths relative to the agents file win when they exist; bad ids are rejected", () => {
    mkdirSync(join(dir, "cfg", "agents"), { recursive: true });
    writeFileSync(join(dir, "cfg", "agents", "x.md"), "x");
    writeFileSync(join(dir, "cfg", "agents.json"), JSON.stringify([{ id: "x", name: "X", projectRoot: "/p", identity: "agents/x.md" }]));
    const agents = loadAgents(loadConfig({ CREW_AGENTS: join(dir, "cfg", "agents.json") }));
    assert.equal(agents[0]!.identity, join(dir, "cfg", "agents", "x.md"));
    assert.equal(agents[0]!.worktrees, true);
    writeFileSync(join(dir, "cfg", "bad.json"), JSON.stringify([{ id: "Bad Id", projectRoot: "/p" }]));
    assert.throws(() => loadAgents(loadConfig({ CREW_AGENTS: join(dir, "cfg", "bad.json") })), /invalid id/);
  });

  test("one agent may maintain Crew (\"maintainsCrew\": true); two stop the start naming them; any other value is no", () => {
    mkdirSync(join(dir, "maintainer"), { recursive: true });
    const file = join(dir, "maintainer", "agents.json");
    writeFileSync(file, JSON.stringify([{ id: "x", projectRoot: "/p", maintainsCrew: true }, { id: "y", projectRoot: "/p", maintainsCrew: "yes" }, { id: "z", projectRoot: "/p" }]));
    assert.deepEqual(loadAgents(loadConfig({ CREW_AGENTS: file })).map((a) => a.maintainsCrew ?? false), [true, false, false]);
    writeFileSync(file, JSON.stringify([{ id: "x", projectRoot: "/p", maintainsCrew: true }, { id: "y", projectRoot: "/p" }, { id: "z", projectRoot: "/p", maintainsCrew: true }]));
    assert.throws(() => loadAgents(loadConfig({ CREW_AGENTS: file })), /agents\.json: "maintainsCrew": true is set on x, z; only one agent maintains Crew/);
  });

  test("an agent may name the T3 provider instance for its sub-agents (\"subProvider\") and for itself (\"provider\"), or several in the order to use them, in the agents file and in an app agent's agent.json; blank or not a string is none", () => {
    mkdirSync(join(dir, "providers"), { recursive: true });
    const file = join(dir, "providers", "agents.json");
    writeFileSync(file, JSON.stringify([{ id: "x", projectRoot: "/p", subProvider: " claudeMicro1 " }, { id: "y", projectRoot: "/p", subProvider: "  " }, { id: "z", projectRoot: "/p", subProvider: 7 }, { id: "w", projectRoot: "/p", provider: ["claudeCrewMicro1", " claudeCrew ", "claudeCrew", 3], subProvider: "claudeMicro1, claudeSub" }]));
    assert.deepEqual(loadAgents(loadConfig({ CREW_AGENTS: file })).map((a) => [a.provider ?? null, a.subProvider ?? null]), [[null, ["claudeMicro1"]], [null, null], [null, null], [["claudeCrewMicro1", "claudeCrew"], ["claudeMicro1", "claudeSub"]]]);
    const home = join(dir, "providers", "home");
    mkdirSync(join(home, "agents", "made"), { recursive: true });
    writeFileSync(join(home, "agents", "made", "agent.json"), JSON.stringify({ id: "made", name: "Made", projectRoot: "/p/made", provider: ["claudeCrewMicro1", "claudeCrew"], subProvider: "claudeMicro1" }));
    const made = loadAppAgents(home, new Set()).agents[0]!;
    assert.deepEqual([made.provider, made.subProvider], [["claudeCrewMicro1", "claudeCrew"], ["claudeMicro1"]]);
  });

  test("an agents file entry may carry a look, its baseLook; an invalid one stops the start naming the agent", () => {
    mkdirSync(join(dir, "looks"), { recursive: true });
    writeFileSync(join(dir, "looks", "agents.json"), JSON.stringify([{ id: "x", name: "X", projectRoot: "/p", look: "round-brown-fan" }, { id: "y", name: "Y", projectRoot: "/p", look: null }, { id: "z", name: "Z", projectRoot: "/p" }]));
    assert.deepEqual(loadAgents(loadConfig({ CREW_AGENTS: join(dir, "looks", "agents.json") })).map((a) => a.baseLook ?? null), [{ shape: "round", color: "brown", crest: "fan" }, null, null]);
    for (const look of ["round-brown", "round-red-fan", { shape: "round", color: "brown", crest: "fan" }, 3]) {
      writeFileSync(join(dir, "looks", "bad.json"), JSON.stringify([{ id: "ok", name: "Ok", projectRoot: "/p" }, { id: "w", name: "W", projectRoot: "/p", look }]));
      assert.throws(() => loadAgents(loadConfig({ CREW_AGENTS: join(dir, "looks", "bad.json") })), /agent w has an invalid look/, JSON.stringify(look));
    }
  });

  test("agents made in the apps load from CREW_HOME/agents/<id>/agent.json, oldest first; duplicates and broken files are reported, not loaded", () => {
    const home = join(dir, "app-home");
    const write = (id: string, value: unknown) => {
      mkdirSync(join(home, "agents", id), { recursive: true });
      writeFileSync(join(home, "agents", id, "agent.json"), typeof value === "string" ? value : JSON.stringify(value));
    };
    mkdirSync(join(home, "agents", "plain"), { recursive: true });
    write("late", { id: "late", name: "Late", projectRoot: "/p/late", worktrees: true, createdAt: "2026-12-03T00:00:00.000Z" });
    write("early", { id: "early", name: "Early", projectRoot: "~/p/early", worktrees: true, createdAt: "2026-12-02T00:00:00.000Z" });
    write("taken", { id: "taken", name: "Taken", projectRoot: "/p/taken", createdAt: "2026-12-01T00:00:00.000Z" });
    write("broken", "{");
    write("other", { id: "else", name: "Else", projectRoot: "/p/else" });
    write("relative", { id: "relative", name: "Relative", projectRoot: "p/relative" });
    const loaded = loadAppAgents(home, new Set(["taken"]));
    assert.deepEqual(loaded.agents.map((a) => [a.id, a.name, a.projectRoot, a.identity, a.worktrees]), [
      ["early", "Early", join(homedir(), "p/early"), join(home, "agents/early/area.md"), true],
      ["late", "Late", "/p/late", join(home, "agents/late/area.md"), true],
    ]);
    assert.deepEqual(loaded.duplicates, ["taken"]);
    assert.deepEqual(loaded.invalid.map((item) => item.folder), ["broken", "other", "relative"]);
    assert.deepEqual(loadAppAgents(join(dir, "no-home"), new Set()), { agents: [], duplicates: [], invalid: [] });
  });
});

describe("deploy/crew.service", () => {
  test("restarts forever and does not wait for network-online", () => {
    const unit = readFileSync(join(repoRoot, "deploy", "crew.service"), "utf8");
    assert.match(unit, /^StartLimitIntervalSec=0$/m);
    assert.match(unit, /^Restart=always$/m);
    assert.doesNotMatch(unit, /network-online/);
    assert.match(unit, /^ExecStart=\/\S+\/node --no-warnings server\/main\.ts$/m);
    assert.doesNotMatch(unit, /^Environment=CREW_/m);
  });
});

describe("store", () => {
  test("schema, messages, questions, processed runs, outbox and heartbeat", () => {
    const clock = new Clock();
    const path = join(dir, "crew.sqlite");
    const store = new Store(path, clock.now);
    store.ensureAgent("a", "A");
    store.ensureAgent("a", "A renamed");
    assert.equal(store.agent("a")!.name, "A renamed");
    assert.equal(store.agent("a")!.read_message_id, 0);
    const m = store.addMessage("a", "agent", "question", { questionId: "q1", status: "open" });
    assert.equal(store.findQuestion("a", "q1")!.id, m.id);
    assert.equal(store.openQuestions("a").length, 1);
    store.updateMessage(m.id, { questionId: "q1", status: "answered" });
    assert.equal(store.openQuestions("a").length, 0);
    assert.equal(store.unread("a", 0), 1);
    store.markProcessed("r1", "t1");
    store.markProcessed("r1", "t1");
    assert.equal(store.isProcessed("r1"), true);
    store.enqueue("a", "hello", "andrei-text", null, { text: "hello" });
    assert.equal(store.outbox("a")[0]!.text, "hello");
    store.dequeue(store.outbox("a")[0]!.id);
    assert.equal(store.outbox("a").length, 0);
    store.heartbeat();
    clock.advance(60_000);
    store.heartbeat();
    assert.equal(store.events("heartbeat").length, 1);
    assert.equal(store.lastHeartbeat(), new Date(clock.ms).toISOString());
    store.addAgentThread("t1", "a", "first start");
    store.updateAgent("a", { current_thread_id: "t2" });
    assert.equal(store.agentForThread("t1"), "a");
    assert.equal(store.agentForThread("t2"), "a");
    assert.equal(store.agentForThread("t3"), null);
    assert.equal(store.setting("speechRate"), null);
    store.setSetting("speechRate", 1.4);
    store.setSetting("speechRate", 1.8);
    store.close();
    const reopened = new Store(path, clock.now);
    assert.equal(reopened.agent("a")!.current_thread_id, "t2");
    assert.equal(reopened.setting("speechRate"), 1.8);
    reopened.close();
  });

  test("an older devices table gets the Live Activity columns on open; the card state is kept per APNs env across a reopen", () => {
    const clock = new Clock();
    const path = join(dir, "cards.sqlite");
    const old = new Store(path, clock.now);
    old.registerDevice({ deviceId: "phone", platform: "ios", env: "production", bundleId: "dev.aiadevs.crew", apnsToken: "ab".repeat(32) });
    old.db.exec("ALTER TABLE devices DROP COLUMN live_activity_token; ALTER TABLE devices DROP COLUMN live_activities; DROP TABLE live_cards;");
    old.close();
    const store = new Store(path, clock.now);
    assert.deepEqual([store.device("phone")!.liveActivityToken, store.device("phone")!.liveActivities, store.device("phone")!.apnsToken], [null, null, "ab".repeat(32)]);
    store.registerDevice({ deviceId: "phone", platform: "ios", env: "production", bundleId: "dev.aiadevs.crew", liveActivityToken: "cd".repeat(32), liveActivities: true });
    assert.deepEqual([store.device("phone")!.liveActivityToken, store.device("phone")!.liveActivities], ["cd".repeat(32), true]);
    assert.equal(store.clearDeviceToken("phone", "liveactivity", "cd".repeat(32)), true);
    assert.equal(store.device("phone")!.liveActivityToken, null);
    assert.equal(store.liveCard("production"), null);
    const card = { env: "production" as const, channelId: "chan1", startedAt: "2026-12-01T10:00:00.000Z", lastStartAt: "2026-12-01T10:00:20.000Z", lastTimestamp: 1764583220, content: { total: 1, questions: [] }, devices: ["phone"], endedAt: null };
    store.saveLiveCard(card);
    store.saveLiveCard({ ...card, env: "sandbox", channelId: null, devices: [], endedAt: "2026-12-01T09:00:00.000Z" });
    store.close();
    const reopened = new Store(path, clock.now);
    assert.deepEqual(reopened.liveCard("production"), card);
    assert.equal(reopened.liveCard("sandbox")!.endedAt, "2026-12-01T09:00:00.000Z");
    reopened.close();
  });

  test("an older agents table gets the look and archived_at columns on open, keeping its rows; archived agents list newest first", () => {
    const clock = new Clock();
    const path = join(dir, "roster.sqlite");
    const old = new Store(path, clock.now);
    old.ensureAgent("a", "A");
    old.ensureAgent("b", "B");
    old.ensureAgent("c", "C");
    old.updateAgent("a", { alias: "Ann", voice_id: "v1" });
    old.db.exec("ALTER TABLE agents DROP COLUMN look; ALTER TABLE agents DROP COLUMN archived_at;");
    old.close();
    const store = new Store(path, clock.now);
    assert.deepEqual([store.agent("a")!.alias, store.agent("a")!.voice_id, store.agent("a")!.look, store.agent("a")!.archived_at], ["Ann", "v1", null, null]);
    assert.deepEqual(store.archivedAgents(), []);
    store.updateAgent("a", { look: "round-pink-heart", archived_at: "2026-12-01T10:00:00.000Z" });
    store.updateAgent("c", { archived_at: "2026-12-02T10:00:00.000Z" });
    assert.deepEqual(store.archivedAgents().map((row) => [row.id, row.look]), [["c", null], ["a", "round-pink-heart"]]);
    store.close();
  });

  test("an older subagents table learns on open which open sub-agents run where their agent's choice of that moment put them, and which were started elsewhere on purpose", () => {
    const clock = new Clock();
    const path = join(dir, "choice.sqlite");
    const old = new Store(path, clock.now);
    old.ensureAgent("a", "A");
    const add = (id: string, provider: string, pinned: number, state: "active" | "done" = "active", agent = "a") => old.addSub({ thread_id: id, agent_id: agent, title: id, project_root: "/p", branch: null, link: "", model: null, state, provider, pinned });
    add("before", "claudeMicro1", 1);
    clock.advance(1000);
    old.addEvent("sub-provider", "a", { provider: "claudeMicro1" });
    clock.advance(1000);
    add("chosen", "claudeMicro1", 1);
    add("named", "claudeSub", 1);
    add("free", "claudeMicro1", 0);
    add("closed", "claudeMicro1", 1, "done");
    add("other", "claudeMicro1", 1, "active", "b");
    clock.advance(1000);
    old.addEvent("sub-provider", "a", { provider: "claudeSub" });
    clock.advance(1000);
    add("later", "claudeSub", 1);
    clock.advance(1000);
    old.addEvent("sub-provider", "a", { provider: null });
    clock.advance(1000);
    add("after", "claudeSub", 1);
    old.db.exec("ALTER TABLE subagents DROP COLUMN by_choice");
    old.close();
    const store = new Store(path, clock.now);
    assert.deepEqual(["before", "chosen", "named", "free", "closed", "other", "later", "after"].filter((id) => store.sub(id)!.by_choice === 1), ["chosen", "later"]);
    store.close();
  });

  test("agenda: one open item per task, removal by agent or Andrei, ids scoped to the agent; profile and pin columns; last message time", () => {
    const clock = new Clock();
    const store = new Store(join(dir, "agenda.sqlite"), clock.now);
    store.ensureAgent("a", "A");
    store.ensureAgent("b", "B");
    assert.deepEqual([store.agent("a")!.alias, store.agent("a")!.persona, store.agent("a")!.pinned_at], [null, null, null]);
    store.updateAgent("a", { alias: "Кеша", persona: "Шутит", pinned_at: clock.now().toISOString() });
    assert.deepEqual([store.agent("a")!.alias, store.agent("a")!.persona], ["Кеша", "Шутит"]);
    const first = store.addAgenda("a", "Оплата готова", "pay");
    assert.equal(first.updated, false);
    clock.advance(1000);
    const again = store.addAgenda("a", "Оплата: два варианта", "pay");
    assert.deepEqual([again.updated, again.item.id, again.item.text, again.item.createdAt === first.item.createdAt, again.item.updatedAt === clock.now().toISOString()], [true, first.item.id, "Оплата: два варианта", true, true]);
    const loose = store.addAgenda("a", "Релиз", null);
    const other = store.addAgenda("a", "Без задачи", null);
    assert.notEqual(loose.item.id, other.item.id);
    assert.deepEqual(store.agenda("a").map((item) => item.text), ["Оплата: два варианта", "Релиз", "Без задачи"]);
    assert.equal(store.doneAgenda("b", first.item.id, "agent"), "unknown");
    assert.equal(store.doneAgenda("a", first.item.id, "andrei"), "done");
    assert.equal(store.doneAgenda("a", first.item.id, "agent"), "already");
    assert.equal(store.agendaItem("a", first.item.id)!.doneBy, "andrei");
    assert.equal(store.addAgenda("a", "Оплата снова", "pay").updated, false);
    assert.deepEqual(store.agenda("a").map((item) => item.text), ["Релиз", "Без задачи", "Оплата снова"]);
    assert.equal(store.lastMessageAt("a"), null);
    store.addMessage("a", "andrei", "text", { text: "hi" });
    const andreiAt = clock.now().toISOString();
    clock.advance(1000);
    store.addMessage("a", "system", "notice", { text: "n" });
    assert.equal(store.lastMessageAt("a"), andreiAt);
    store.addMessage("a", "agent", "call", { callId: "c1" });
    assert.equal(store.lastMessageAt("a"), clock.now().toISOString());
    store.enqueue("a", "old", "profile", null, {});
    store.enqueue("a", "words", "andrei-text", null, {});
    assert.equal(store.dropOutbox("a", "profile"), 1);
    assert.deepEqual(store.outbox("a").map((item) => item.text), ["words"]);
    store.close();
  });

  test("todos: an older database gets the table; open by id, then the 20 most recently done; titles folded and refused when empty or over 200; each change an event and one broadcast", () => {
    const clock = new Clock();
    const path = join(dir, "todos.sqlite");
    const old = new Store(path, clock.now);
    old.db.exec("DROP TABLE todos");
    old.close();
    const store = new Store(path, clock.now);
    const frames: { t: string; items: TodoItem[] }[] = [];
    const todos = new Todos({ store, broadcast: (msg) => frames.push(msg as { t: string; items: TodoItem[] }) });
    assert.deepEqual(todos.items(), []);
    const milk = todos.add("  Купить\n\tмолоко  ", null);
    const at = clock.now().toISOString();
    assert.deepEqual(milk, { id: "t1", title: "Купить молоко", done: false, createdAt: at, updatedAt: at, doneAt: null });
    assert.deepEqual(frames, [{ t: "todos", items: [milk] }]);
    assert.throws(() => todos.add(" \n ", null), { message: "the title is empty; give one line of at most 200 characters" });
    assert.throws(() => todos.add("x".repeat(201), "alpha"), { message: "the title is 201 characters; keep it to one line of at most 200" });
    assert.equal(frames.length, 1);
    const long = todos.add(` ${"y".repeat(200)} `, "alpha");
    assert.equal(long.title, "y".repeat(200));
    assert.equal(store.todo(2)!.createdBy, "alpha");
    assert.equal(store.todo(1)!.createdBy, "andrei");
    frames.length = 0;
    clock.advance(1000);
    assert.equal(todos.setDone("1", true, null), "changed");
    assert.deepEqual(frames.at(-1)!.items.map((item) => [item.id, item.done, item.doneAt]), [["t2", false, null], ["t1", true, clock.now().toISOString()]]);
    assert.equal(todos.setDone("t1", true, "alpha"), "same");
    assert.equal(todos.setDone("t99", true, null), "unknown");
    assert.equal(todos.setDone("x1", true, null), "unknown");
    assert.equal(todos.rename("t2", `${"y".repeat(200)}\n`, null), "same");
    assert.equal(frames.length, 1);
    assert.throws(() => todos.rename("t2", "", null), { message: "the title is empty; give one line of at most 200 characters" });
    clock.advance(1000);
    assert.equal(todos.rename("t2", "Позвонить   маме", "alpha"), "changed");
    assert.equal(todos.update("t2", { title: "Позвонить маме", done: false }, null), "same");
    assert.equal(frames.length, 2);
    assert.deepEqual(store.todo(2), { id: 2, title: "Позвонить маме", createdAt: at, updatedAt: clock.now().toISOString(), doneAt: null, createdBy: "alpha" });
    assert.equal(todos.update("t1", { title: "Купить кефир", done: false }, null), "changed");
    assert.equal(frames.length, 3);
    assert.deepEqual(todos.items().map((item) => [item.id, item.title, item.done]), [["t1", "Купить кефир", false], ["t2", "Позвонить маме", false]]);
    assert.equal(todos.remove("t2", null), "changed");
    assert.equal(todos.remove("t2", null), "unknown");
    assert.equal(store.todo(2), null);
    assert.deepEqual(frames.at(-1), { t: "todos", items: todos.items() });
    assert.equal(frames.length, 4);
    const kinds = ["todo-add", "todo-done", "todo-undone", "todo-rename", "todo-remove"];
    const events = store.events().filter((e) => kinds.includes(e.kind)).reverse();
    assert.deepEqual(
      events.map((e) => [e.kind, e.agentId, e.detail]),
      [
        ["todo-add", null, { itemId: "t1", title: "Купить молоко", by: "andrei" }],
        ["todo-add", "alpha", { itemId: "t2", title: "y".repeat(200), by: "alpha" }],
        ["todo-done", null, { itemId: "t1", title: "Купить молоко", by: "andrei" }],
        ["todo-rename", "alpha", { itemId: "t2", title: "Позвонить маме", by: "alpha" }],
        ["todo-rename", null, { itemId: "t1", title: "Купить кефир", by: "andrei" }],
        ["todo-undone", null, { itemId: "t1", title: "Купить кефир", by: "andrei" }],
        ["todo-remove", null, { itemId: "t2", title: "Позвонить маме", by: "andrei" }],
      ],
    );
    for (let i = 0; i < 24; i += 1) todos.add(`Задача ${i}`, null);
    const ids = todos.items().map((item) => item.id);
    assert.deepEqual(ids, ["t1", ...Array.from({ length: 24 }, (_, i) => `t${i + 3}`)]);
    for (const id of ids.slice(0, 22)) {
      clock.advance(1000);
      todos.setDone(id, true, null);
    }
    const shown = todos.items();
    assert.deepEqual(shown.map((item) => item.id), [...ids.slice(22), ...ids.slice(2, 22).reverse()]);
    assert.equal(shown.filter((item) => item.done).length, 20);
    assert.deepEqual([store.todo(1)!.doneAt !== null, store.todo(3)!.doneAt !== null], [true, true]);
    clock.advance(1000);
    assert.equal(todos.setDone("t1", false, null), "changed");
    assert.equal(todos.setDone("t3", false, null), "changed");
    clock.advance(1000);
    assert.equal(todos.setDone("t3", true, null), "changed");
    assert.deepEqual(todos.items().map((item) => item.id).slice(0, 6), ["t1", "t24", "t25", "t26", "t3", "t23"]);
    assert.equal(todos.items().length, 24);
    store.close();
  });
});

describe("fake T3 auto reply", () => {
  test("silent for control messages, includes the header for routing otherwise", () => {
    setOwnerName("Andrei");
    assert.equal(fakeReply("[Crew · new context · Tue 2026-12-01 10:00]\n# rules\n\nNow handle this message in this same turn:\n\n[Crew · keepalive]\nx"), "[[topic: general]]\n(silent)");
    assert.match(fakeReply("[Crew · new context · Tue 2026-12-01 10:00]\n# rules\n\nNow handle this message in this same turn:\n\n[Andrei · text · Tue 2026-12-01 10:00]\nпривет")!, /^\[\[topic: general\]\]\nПонял: «привет»/);
    for (const control of ["[Crew · prepare for context refresh]", "[Crew · checkpoint]", "[Crew · keepalive]", "[Andrei · call ended · Tue 2026-12-01 10:00]"]) assert.equal(fakeReply(`${control}\n...`), "[[topic: general]]\n(silent)");
    assert.match(fakeReply("[Andrei · text · Tue 2026-12-01 10:00]\nпривет")!, /«привет».*\(получено: \[Andrei · text\]\)$/s);
    assert.equal(fakeReply("[Crew · reminder r1 · task «pay» · Tue 2026-12-01 10:00]\nОплата\n(…)"), "[[topic: general]]\nНапоминаю: Оплата");
    assert.equal(fakeReply("[Crew · watch w2 · condition met · Tue 2026-12-01 10:00]\nСборка\n(…)"), "[[topic: general]]\nДождался: Сборка");
    assert.equal(fakeReply("[Crew · watch w2 · expired · Tue 2026-12-01 10:00]\nСборка\n(…)"), "[[topic: general]]\nНе дождался: Сборка");
    assert.equal(fakeReply("[Crew · watch w2 · check failing · Tue 2026-12-01 10:00]\nСборка\n(…)"), "[[topic: general]]\nПроверка сломана, чиню: Сборка");
    assert.equal(fakeReply("[Crew · reminder r1 · removed by Andrei · Tue 2026-12-01 10:00]\nОплата\n(…)"), "[[topic: general]]\n(silent)");
    assert.match(fakeReply("[Andrei · answer · question q3 · task «X»]\nДа")!, /\(получено: \[Andrei · answer · question q3 · task «X»\]\)$/);
    assert.match(fakeReply("[Sub-agent t1 «T» · turn ended · completed]\nготово")!, /получено: \[Sub-agent t1/);
    assert.doesNotMatch(fakeReply("[Andrei · call · Tue 2026-12-01 10:00]\n(he just called you)\nкак дела\n(Live call. ...)")!, /получено/);
    assert.match(fakeReply("[Andrei · call · Tue 2026-12-01 10:00]\n(he just called you)\nкак дела\n(Live call. ...)")!, /Понял: как дела/);
    assert.equal(fakeReply("[Andrei · call · Tue 2026-12-01 10:00]\nа что дальше?"), "[[topic: general]]\nПонял: а что дальше?. Сейчас всё идёт по плану.");
    assert.equal(fakeReply("[Crew · new context · Tue 2026-12-01 10:00]\n# rules\n\nNow handle this message in this same turn:\n\n[Crew · created · Tue 2026-12-01 10:00]\nAndrei just created you in Crew. Your name: Маркетинг.\nYour area, in his words: Ведёт соцсети.\nGreet Andrei now."), "[[topic: general]]\nПривет! Я Маркетинг. Понял свою область так: Ведёт соцсети. Расскажи, с чего начать и где лежит то, что мне нужно.");
  });
});
