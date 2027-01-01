import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { BIRD_VERSION } from "../web/src/brand/bird.ts";
import { agentSlug } from "../web/src/agentSlug.ts";
import { forgetUnknownFakeThreads } from "../server/main.ts";
import { type AgentCommand, checkCreate, runGit } from "../server/roster.ts";
import { steeredSubText } from "../server/subagents.ts";
import { FakeT3 } from "../server/t3/fake.ts";
import { boot, Clock, makeApp, sentTo, startSub, type TestApp, userMessages, waitFor } from "./helpers.ts";

type Frame = { t: string; [key: string]: any };

const LOOK = { shape: "tri", color: "teal", crest: "antenna" };

class Client {
  readonly frames: Frame[] = [];
  readonly socket: WebSocket;

  constructor(port: number) {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") this.frames.push(JSON.parse(event.data) as Frame);
    });
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.addEventListener("open", () => resolve());
      this.socket.addEventListener("error", () => reject(new Error("ws error")));
    });
  }

  send(frame: object): void {
    this.socket.send(JSON.stringify(frame));
  }

  find(predicate: (frame: Frame) => boolean): Promise<Frame> {
    return waitFor(() => this.frames.find(predicate));
  }

  all(t: string): Frame[] {
    return this.frames.filter((frame) => frame.t === t);
  }

  close(): void {
    this.socket.close();
  }
}

function createCommand(name: unknown, extra: Record<string, unknown> = {}): AgentCommand {
  return { t: "agent.create", nonce: "n", name, look: LOOK, area: "Finds boats for the show.", persona: null, ...extra } as AgentCommand;
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
}

function treeHash(root: string): string {
  const hash = createHash("sha256");
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const stat = statSync(path);
      hash.update(path);
      if (stat.isDirectory()) walk(path);
      else hash.update(readFileSync(path));
    }
  };
  if (existsSync(root)) walk(root);
  return hash.digest("hex");
}

function agentRows(app: TestApp, agentId: string): Record<string, unknown[]> {
  const db = app.store.db;
  const out: Record<string, unknown[]> = {};
  const threads = new Set<string>([
    ...db.prepare("SELECT thread_id FROM agent_threads WHERE agent_id = ?").all(agentId).map((row) => String(row.thread_id)),
    ...db.prepare("SELECT thread_id FROM subagents WHERE agent_id = ?").all(agentId).map((row) => String(row.thread_id)),
  ]);
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]) {
    const columns = db.prepare(`PRAGMA table_info(${name})`).all().map((row) => String(row.name));
    if (name === "events") continue;
    if (name === "agents") {
      out[name] = db.prepare("SELECT * FROM agents WHERE id = ?").all(agentId).map((row) => ({ ...row, archived_at: undefined, updated_at: undefined }));
    } else if (columns.includes("agent_id")) {
      out[name] = db.prepare(`SELECT * FROM ${name} WHERE agent_id = ? ORDER BY rowid`).all(agentId);
    } else if (columns.includes("thread_id")) {
      out[name] = db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all().filter((row) => threads.has(String(row.thread_id)));
    }
  }
  return out;
}

describe("new agent names", () => {
  test("the id is the name's slug: Cyrillic transliterated, every run of other characters a dash, at most 40 characters, no dash at either end", () => {
    const cases: [string, string][] = [
      ["Marketing", "marketing"],
      ["Маркетинг", "marketing"],
      ["Жизнь и Щука", "zhizn-i-shchuka"],
      ["Чат-бот №1!", "chat-bot-1"],
      ["Объявления Юли", "obyavleniya-yuli"],
      ["Хороший Ёж", "khoroshiy-ezh"],
      ["Цех Ыэя", "tsekh-yeya"],
      ["  --Hi there--  ", "hi-there"],
      [`${"a".repeat(39)} b c`, "a".repeat(39)],
      [`${"b".repeat(45)}`, "b".repeat(40)],
      ["!!! ???", ""],
    ];
    for (const [name, id] of cases) assert.equal(agentSlug(name), id, name);
  });

  test("step 1 refuses with the first error that applies", () => {
    const check = (raw: Record<string, unknown>) => {
      const result = checkCreate({ name: "Scout", look: LOOK, area: "Finds boats.", persona: null, ...raw });
      return result.ok ? { id: result.id, ...result.input } : result.error;
    };
    assert.deepEqual(check({ name: "  My   Bot ", persona: "  Calm.  " }), { id: "my-bot", name: "My Bot", look: LOOK, area: "Finds boats.", persona: "Calm." });
    assert.deepEqual(check({ name: "Маркетинг", persona: "   " }), { id: "marketing", name: "Маркетинг", look: LOOK, area: "Finds boats.", persona: null });
    assert.equal(check({ name: "" }), "Name: 1 to 32 characters.");
    assert.equal(check({ name: "   " }), "Name: 1 to 32 characters.");
    assert.equal(check({ name: "x".repeat(33) }), "Name: 1 to 32 characters.");
    assert.equal((check({ name: "я".repeat(32) }) as { id: string }).id, "ya".repeat(20));
    assert.equal(check({ name: 5 }), "Name: 1 to 32 characters.");
    assert.equal(check({ name: "!!!" }), "The name needs a letter or a digit.");
    assert.equal(check({ name: "", look: null, area: "" }), "Name: 1 to 32 characters.");
    assert.equal(check({ look: null }), "Pick a look.");
    assert.equal(check({ look: { shape: "tri", color: "red", crest: "sail" } }), "Pick a look.");
    assert.equal(check({ look: "tri-teal-antenna" }), "Pick a look.");
    assert.equal(check({ area: " \n " }), "Say what it does: up to 4000 characters.");
    assert.equal(check({ area: "x".repeat(4001) }), "Say what it does: up to 4000 characters.");
    assert.equal(check({ area: undefined }), "Say what it does: up to 4000 characters.");
    assert.equal(check({ persona: "x".repeat(1501) }), "Character: up to 1500 characters.");
    assert.equal(check({ persona: 7 }), "Character: up to 1500 characters.");
  });
});

describe("new agents from the apps", () => {
  let app: TestApp;
  const clients: Client[] = [];
  afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    await app?.cleanup();
  });

  async function connect(): Promise<Client> {
    const port = app.server.listening ? (app.server.address() as { port: number }).port : await app.listen();
    const client = new Client(port);
    clients.push(client);
    await client.open();
    await client.find((frame) => frame.t === "snapshot");
    return client;
  }

  async function sendOriginal(threadId: string, text: string): Promise<Response> {
    const port = (app.server.address() as { port: number }).port;
    return fetch(`http://127.0.0.1:${port}/api/cli/original`, {
      method: "POST",
      headers: { authorization: `Bearer ${app.token}`, "x-crew-thread": threadId, "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
  }

  test("a linked voice chat inherits the source history and sends only the requested prompt back", async () => {
    app = makeApp();
    const source = app.fake.createThread({ title: "Design", projectRoot: app.fx.dir, model: "gpt-5" });
    await app.fake.send(source, "The timeout is 30 seconds.");
    app.fake.reply(source, "We agreed to preserve the retry budget.");
    const stable = app.fake.messages(source);
    const working = await app.fake.send(source, "Continue a separate task in the original.");
    const before = app.fake.messages(source);
    const client = await connect();
    const resultFor = (nonce: string) => client.find((frame) => frame.t === "agent.result" && frame.nonce === nonce);
    client.send(createCommand("Foreign", { nonce: "foreign", threadUrl: app.fake.link(source).replace("fake-env", "another-host") }));
    assert.equal((await resultFor("foreign")).ok, false);
    assert.equal(app.store.agent("foreign"), null);
    client.send(createCommand("Review", { nonce: "review", threadUrl: app.fake.link(source) }));
    assert.equal((await resultFor("review")).ok, true);
    const fork = app.store.agent("review")!.current_thread_id!;
    assert.notEqual(fork, source);
    assert.equal(app.fake.thread(fork)?.parentThreadId, source);
    assert.deepEqual(app.fake.messages(fork).slice(0, stable.length).map((message) => message.text), stable.map((message) => message.text));
    assert.equal(app.fake.messages(fork).some((message) => message.runId === null && message.text === before.at(-1)?.text), false);
    assert.equal(app.agents.config("review").sourceThreadId, source);
    assert.equal(existsSync(join(app.cfg.projectsDir, "review")), false);
    await app.actions.andreiVoice("review", Buffer.from("FAKE:Что решили про таймаут?"), "audio/wav");
    assert.ok(sentTo(app, fork).some((text) => text.includes("Что решили про таймаут?")));
    assert.deepEqual(app.fake.messages(source), before);
    assert.ok(app.fake.selections.filter((send) => send.threadId === fork).every((send) => send.modelSelection === null));

    assert.equal((await sendOriginal(source, "Unbound sender")).status, 403);
    assert.equal((await sendOriginal(fork, "   ")).status, 400);
    const prompt = "Set the retry timeout to 30 seconds.";
    const forwarded = await sendOriginal(fork, prompt);
    assert.equal(forwarded.status, 200);
    assert.equal((await forwarded.json()).text, "sent into the original thread's running turn");
    assert.deepEqual(sentTo(app, source), [before[0]!.text, before.at(-1)!.text, steeredSubText(prompt)]);
    assert.equal(app.fake.runs(source).find((run) => run.runId === working.runId)?.status, "running");
    assert.equal(app.fake.runs(source).at(-1)!.runId, working.runId, "the prompt went into the original's running turn, not behind it");

    await app.stop();
    app = makeApp({ fx: app.fx, fake: app.fake });
    assert.equal(app.agents.config("review").sourceThreadId, source);
    assert.equal(app.store.agent("review")!.current_thread_id, fork);
  });

  test("a manually created bird refreshes its context and receives prompts from a linked voice chat in its new thread", async () => {
    app = makeApp();
    const client = await connect();
    client.send(createCommand("Working bird", { nonce: "working" }));
    assert.equal((await client.find((frame) => frame.t === "agent.result" && frame.nonce === "working")).ok, true);
    const original = await waitFor(() => app.store.agent("working-bird")?.current_thread_id);
    app.fake.reply(original, "[[topic: review]]\nThe current draft is ready.");
    await app.supervisor.poll();
    const originalInput = sentTo(app, original);

    client.send(createCommand("Discussion", { nonce: "discussion", threadUrl: app.fake.link(original) }));
    assert.equal((await client.find((frame) => frame.t === "agent.result" && frame.nonce === "discussion")).ok, true);
    const copy = app.store.agent("discussion")!.current_thread_id!;
    await app.agents.kick("discussion");
    app.fake.reply(copy, "(silent)");
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, original), originalInput);
    assert.equal(app.fake.thread(copy)?.parentThreadId, original);

    app.fake.setTokens(original, app.cfg.capTokens + 1);
    app.clock.advance(180_000);
    await app.supervisor.poll();
    const checkpoint = app.store.agent("working-bird")!.prepare_run_id;
    assert.ok(checkpoint);
    const beforeArchive = sentTo(app, original);
    const prompt = "Apply the changes to the draft.";
    const queued = await sendOriginal(copy, prompt);
    assert.equal(queued.status, 200);
    assert.match((await queued.json()).text, /^queued/);
    assert.deepEqual(sentTo(app, original), beforeArchive);
    await app.fake.archive(original);
    app.fake.reply(original, null, "failed");
    await app.supervisor.poll();
    const fresh = await waitFor(() => {
      const thread = app.store.agent("working-bird")?.current_thread_id;
      return thread && thread !== original ? thread : null;
    });
    assert.ok(userMessages(app, fresh)[0]?.endsWith(prompt));
    assert.equal(app.store.agent("discussion")!.current_thread_id, copy);
    assert.equal(app.fake.thread(copy)?.parentThreadId, original);
    assert.deepEqual(sentTo(app, original), beforeArchive);

    app.fake.reply(fresh, "(silent)");
    await app.supervisor.poll();
    const followUp = "Run the tests.";
    assert.equal((await sendOriginal(copy, followUp)).status, 200);
    assert.equal(sentTo(app, fresh).at(-1), followUp);
    assert.equal((await app.roster.run({ t: "agent.archive", nonce: "archive", agentId: "working-bird" })).ok, true);
    assert.equal((await sendOriginal(copy, "Do not wake an archived bird.")).status, 409);
    await app.actions.andreiText("discussion", "Keep discussing the draft.");
    assert.ok(sentTo(app, copy).at(-1)?.endsWith("Keep discussing the draft."));
    assert.equal(sentTo(app, fresh).at(-1), followUp);
  });

  test("agent.create: a git repository with one commit, a T3 project, the agent running with its rules and memory, in the views, the snapshot and the file roots", async () => {
    app = makeApp();
    await app.supervisor.poll();
    const client = await connect();
    const first = client.frames[0]!;
    assert.deepEqual(first.archived, []);
    assert.equal(first.newAgent.projectsDir, join(app.fx.dir, "new-projects"));
    assert.deepEqual(first.newAgent.looks.shapes, [
      { id: "round", label: "Round" },
      { id: "tri", label: "Triangle" },
    ]);
    assert.equal(first.newAgent.looks.colors.length, 8);
    assert.deepEqual(first.newAgent.looks.colors[2], { id: "brown", label: "Brown", base: "#B7794A", deep: "#8F5530", soft: "#F3DCC6" });
    assert.deepEqual(first.newAgent.looks.crests.map((crest: { id: string }) => crest.id), ["heart", "antenna", "sail", "fan", "sprout", "bubble", "gear", "tuft"]);
    assert.equal(first.newAgent.looks.version, BIRD_VERSION);
    client.send({ t: "agent.create", nonce: "n1", name: "Маркетинг", look: LOOK, area: "Ведёт маркетинг лодочной выставки.", persona: "Коротко и по делу." });
    const result = await client.find((frame) => frame.t === "agent.result");
    assert.deepEqual(result, { t: "agent.result", nonce: "n1", ok: true, agentId: "marketing" });
    const view = (await client.find((frame) => frame.t === "agent" && frame.agent.id === "marketing")).agent;
    assert.deepEqual([view.name, view.look, view.baseLook, view.persona, view.alias], ["Маркетинг", LOOK, null, "Коротко и по делу.", null]);
    const root = join(app.fx.dir, "new-projects", "marketing");
    assert.deepEqual(readdirSync(root).sort(), [".git", "README.md"]);
    assert.equal(git(root, "rev-list", "--count", "HEAD"), "1");
    assert.equal(git(root, "log", "--format=%s"), "Start Маркетинг");
    assert.equal(git(root, "rev-parse", "--abbrev-ref", "HEAD"), "main");
    assert.equal(git(root, "status", "--porcelain"), "");
    assert.equal(readFileSync(join(root, "README.md"), "utf8"), "# Маркетинг\n\nВедёт маркетинг лодочной выставки.\n");
    const projectId = app.fake.projectIdForRoot(root);
    assert.ok(projectId);
    assert.equal(app.fake.projectTitles.get(projectId), "Маркетинг");
    const folder = join(app.fx.home, "agents", "marketing");
    assert.deepEqual(JSON.parse(readFileSync(join(folder, "agent.json"), "utf8")), { id: "marketing", name: "Маркетинг", projectRoot: root, worktrees: true, createdAt: "2026-12-01T10:00:00.000Z", madeFolder: true });
    const area = readFileSync(join(folder, "area.md"), "utf8");
    assert.ok(area.startsWith("## Your area: {{name}}\n\nВедёт маркетинг лодочной выставки.\n\nYour project folder `{{projectRoot}}` is a git repository Crew created for you with only a README; T3 has it as a project."), area);
    const rules = readFileSync(join(folder, "RULES.md"), "utf8");
    assert.match(rules, /## Your area: Маркетинг\n\nВедёт маркетинг лодочной выставки\./);
    assert.ok(rules.includes(`Your project folder \`${root}\` is a git repository`));
    assert.match(rules, /## Your character \(set by Andrei\)[\s\S]*Коротко и по делу\./);
    for (const file of ["memory.md", "recent.md", "decisions.md", "log.md"]) assert.ok(existsSync(join(folder, "memory", file)), file);
    const row = app.store.agent("marketing")!;
    assert.deepEqual([row.name, row.look, row.persona, row.archived_at], ["Маркетинг", "tri-teal-antenna", "Коротко и по делу.", null]);
    assert.ok(row.voice_id);
    assert.notEqual(row.voice_id, app.store.agent("alpha")!.voice_id);
    assert.notEqual(row.voice_id, app.store.agent("beta")!.voice_id);
    assert.ok(app.agents.has("marketing"));
    assert.ok(app.supervisor.views().some((agent) => agent.id === "marketing"));
    assert.ok(app.serverFiles!.roots.includes(root));
    const event = app.store.lastEvent("marketing", "agent-created");
    assert.deepEqual(event?.detail, { id: "marketing", name: "Маркетинг", projectRoot: root, look: "tri-teal-antenna" });
    const later = await connect();
    const snapshot = later.frames[0]!;
    assert.ok(snapshot.agents.some((agent: { id: string }) => agent.id === "marketing"));
    assert.ok(Array.isArray(snapshot.messages.marketing));
  });

  test("the greeting starts the new agent's first context on the fake T3 like his first message would, and its answer lands in the chat", async () => {
    app = makeApp();
    await app.supervisor.poll();
    assert.deepEqual(await app.roster.run(createCommand("Scout", { persona: "Dry humour." })), { ok: true, agentId: "scout" });
    const root = join(app.fx.dir, "new-projects", "scout");
    const start = await waitFor(() => app.fake.calls.find((call) => call.kind === "start" && call.input.projectRoot === root));
    assert.equal(start.kind, "start");
    if (start.kind !== "start") return;
    const message = start.input.message;
    assert.equal(start.input.title, "Scout · Crew");
    assert.ok(message.startsWith("[Crew · new context · "), message.slice(0, 80));
    assert.match(message, /\n\[Crew · created · \w{3} \d{4}-\d{2}-\d{2} \d{2}:\d{2}\]\nAndrei just created you in Crew\. Your name: Scout\.\nYour area, in his words: Finds boats for the show\.\nYour character: Dry humour\.\nYour project folder .*\/new-projects\/scout is a new git repository with only a README; T3 has it as a project\.\nGreet Andrei now in your chat: one short message in his language: who you are, how you understood your area in a sentence, and the one or two things you need from him first\. Start no work yet\.$/);
    const threadId = await waitFor(() => app.store.agent("scout")!.current_thread_id);
    assert.equal(app.store.outboxSize("scout"), 0);
    assert.equal(app.store.send(app.fake.latestRun(threadId)!.runId)?.source, "created");
    app.fake.reply(threadId, "[[topic: general]]\nПривет! Я Scout, ищу лодки для выставки.");
    await app.supervisor.poll();
    const said = app.store.recentMessages("scout", 20).filter((m) => m.role === "agent" && m.kind === "text");
    assert.deepEqual(said.map((m) => m.body.text), ["Привет! Я Scout, ищу лодки для выставки."]);
    assert.deepEqual(app.store.recentMessages("scout", 20).filter((m) => m.kind === "notice").map((m) => m.body.text), [], "a freshly created agent's chat starts with its greeting, no notice");
    assert.equal((app.store.lastEvent("scout", "refresh")?.detail as { reason?: string } | undefined)?.reason, "first input");
  });

  test("every refusal of steps 1 and 2 answers its sentence and changes nothing", async () => {
    app = makeApp();
    const projects = join(app.fx.dir, "new-projects");
    mkdirSync(join(app.fx.home, "agents", "gamma"), { recursive: true });
    app.store.ensureAgent("delta", "Delta");
    app.store.updateAgent("delta", { archived_at: "2026-11-30T10:00:00.000Z" });
    mkdirSync(join(projects, "epsilon"), { recursive: true });
    app.fake.projects.set(join(projects, "zeta"), "p-zeta");
    const before = { agents: app.agents.list.map((agent) => agent.id), rows: app.store.db.prepare("SELECT id FROM agents ORDER BY id").all().map((row) => row.id), projects: readdirSync(projects).sort(), homes: readdirSync(join(app.fx.home, "agents")).sort(), t3: [...app.fake.projects.keys()] };
    const refusals: [AgentCommand, string][] = [
      [createCommand("Alpha"), "There is already an agent called alpha: pick another name."],
      [createCommand("Gamma"), "There is already an agent called gamma: pick another name."],
      [createCommand("Delta"), "There is already an agent called delta: pick another name."],
      [createCommand("Epsilon"), `The folder ${join(projects, "epsilon")} already exists: pick another name.`],
      [createCommand("Zeta"), `T3 already has a project on the folder ${join(projects, "zeta")}: pick another name.`],
      [createCommand(""), "Name: 1 to 32 characters."],
      [createCommand("?!"), "The name needs a letter or a digit."],
      [createCommand("Eta", { look: { shape: "round" } }), "Pick a look."],
      [createCommand("Eta", { area: "" }), "Say what it does: up to 4000 characters."],
      [createCommand("Eta", { persona: "x".repeat(1501) }), "Character: up to 1500 characters."],
    ];
    for (const [command, error] of refusals) assert.deepEqual(await app.roster.run(command), { ok: false, error });
    const after = { agents: app.agents.list.map((agent) => agent.id), rows: app.store.db.prepare("SELECT id FROM agents ORDER BY id").all().map((row) => row.id), projects: readdirSync(projects).sort(), homes: readdirSync(join(app.fx.home, "agents")).sort(), t3: [...app.fake.projects.keys()] };
    assert.deepEqual(after, before);
    assert.deepEqual(app.store.events("agent-created"), []);
  });

  test("a folder or T3 failure undoes only what create made, and the same name works afterwards", async () => {
    let failCommit = true;
    app = makeApp({ overrides: { git: (args, cwd) => (failCommit && args.includes("commit") ? Promise.reject(new Error("fatal: cannot commit")) : runGit(args, cwd)) } });
    const root = join(app.fx.dir, "new-projects", "scout");
    assert.deepEqual(await app.roster.run(createCommand("Scout")), { ok: false, error: `Could not create the folder ${root}: fatal: cannot commit.`, failed: true });
    assert.equal(existsSync(root), false);
    failCommit = false;
    app.fake.failNextAddProject = "An active project already exists for '/elsewhere'.";
    assert.deepEqual(await app.roster.run(createCommand("Scout")), { ok: false, error: "T3 did not add the project: An active project already exists for '/elsewhere'." });
    assert.equal(existsSync(root), false);
    assert.equal(app.fake.projectIdForRoot(root), null);
    assert.equal(existsSync(join(app.fx.home, "agents", "scout")), false);
    assert.equal(app.store.agent("scout"), null);
    assert.equal(app.agents.has("scout"), false);
    mkdirSync(join(app.fx.dir, "new-projects"), { recursive: true });
    writeFileSync(join(app.fx.dir, "new-projects", "keep.txt"), "mine");
    assert.deepEqual(await app.roster.run(createCommand("Scout")), { ok: true, agentId: "scout" });
    assert.equal(readFileSync(join(app.fx.dir, "new-projects", "keep.txt"), "utf8"), "mine");
    assert.equal(git(root, "rev-list", "--count", "HEAD"), "1");
  });

  test("without a git identity the first commit is the owner's at crew@localhost, and nothing is written to the repository's config", async () => {
    app = makeApp();
    const globalFile = join(app.fx.dir, "gitconfig-empty");
    writeFileSync(globalFile, "");
    const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM };
    process.env.GIT_CONFIG_GLOBAL = globalFile;
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    try {
      assert.deepEqual(await app.roster.run(createCommand("Scout")), { ok: true, agentId: "scout" });
    } finally {
      if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = saved.global;
      if (saved.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
      else process.env.GIT_CONFIG_NOSYSTEM = saved.system;
    }
    const root = join(app.fx.dir, "new-projects", "scout");
    assert.equal(git(root, "log", "--format=%an <%ae>"), "Andrei <crew@localhost>");
    assert.doesNotMatch(readFileSync(join(root, ".git", "config"), "utf8"), /\[user\]|crew@localhost/);
  });

  test("CREW_GIT_AUTHOR is the first commit's author and the repository's own identity", async () => {
    app = makeApp({ env: { CREW_GIT_AUTHOR: "Alex Doe <alex@example.com>" } });
    const globalFile = join(app.fx.dir, "gitconfig-other");
    writeFileSync(globalFile, "[user]\n\tname = Someone Else\n\temail = else@example.com\n");
    const saved = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = globalFile;
    try {
      assert.deepEqual(await app.roster.run(createCommand("Scout")), { ok: true, agentId: "scout" });
    } finally {
      if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = saved;
    }
    const root = join(app.fx.dir, "new-projects", "scout");
    assert.equal(git(root, "log", "--format=%an <%ae>|%cn <%ce>"), "Alex Doe <alex@example.com>|Alex Doe <alex@example.com>");
    assert.equal(git(root, "config", "--local", "user.name"), "Alex Doe");
    assert.equal(git(root, "config", "--local", "user.email"), "alex@example.com");
  });

  test("a CREW_GIT_AUTHOR that is not \"Name <email>\" stops the start", () => {
    assert.throws(() => makeApp({ env: { CREW_GIT_AUTHOR: "alex@example.com" } }), /CREW_GIT_AUTHOR: expected "Name <email>"/);
  });

  test("two creates with the same name run one at a time: the second is refused", async () => {
    app = makeApp();
    const results = await Promise.all([app.roster.run(createCommand("Scout")), app.roster.run(createCommand("scout!"))]);
    assert.deepEqual(results, [
      { ok: true, agentId: "scout" },
      { ok: false, error: "There is already an agent called scout: pick another name." },
    ]);
  });

  test("agent.look stores the look and broadcasts the agent; the same look changes nothing; a bad look, an unknown agent and a malformed frame are refused", async () => {
    app = makeApp();
    await boot(app);
    const client = await connect();
    const look = { shape: "round", color: "brown", crest: "tuft" };
    client.send({ t: "agent.look", nonce: "l1", agentId: "alpha", look });
    assert.deepEqual(await client.find((frame) => frame.t === "agent.result" && frame.nonce === "l1"), { t: "agent.result", nonce: "l1", ok: true, agentId: "alpha" });
    assert.deepEqual((await client.find((frame) => frame.t === "agent" && frame.agent.id === "alpha" && frame.agent.look !== null)).agent.look, look);
    assert.equal(app.store.agent("alpha")!.look, "round-brown-tuft");
    assert.deepEqual(app.store.lastEvent("alpha", "agent-look")?.detail, { before: null, after: "round-brown-tuft" });
    const frames = client.all("agent").length;
    client.send({ t: "agent.look", nonce: "l2", agentId: "alpha", look });
    assert.deepEqual(await client.find((frame) => frame.nonce === "l2"), { t: "agent.result", nonce: "l2", ok: true, agentId: "alpha" });
    assert.equal(app.store.db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'agent-look'").get()!.n, 1);
    assert.equal(client.all("agent").length, frames);
    client.send({ t: "agent.look", nonce: "l3", agentId: "alpha", look: { shape: "round", color: "brown", crest: "horn" } });
    assert.deepEqual(await client.find((frame) => frame.nonce === "l3"), { t: "agent.result", nonce: "l3", ok: false, error: "Pick a look." });
    client.send({ t: "agent.look", nonce: "l4", agentId: "nobody", look });
    assert.deepEqual(await client.find((frame) => frame.nonce === "l4"), { t: "agent.result", nonce: "l4", ok: false, error: "There is no agent nobody." });
    client.send({ t: "agent.archive", agentId: "alpha" });
    assert.deepEqual(await client.find((frame) => frame.t === "agent.result" && frame.nonce === ""), { t: "agent.result", nonce: "", ok: false, error: "Crew could not read this request." });
    client.send({ t: "agent.restore", nonce: "x".repeat(101), agentId: "alpha" });
    await client.find((frame) => frame.t === "agent.result" && frame.nonce === "x".repeat(100));
    assert.equal(app.store.db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'ws-rejected'").get()!.n, 3);
    assert.equal(app.agents.has("alpha"), true);
    assert.equal(app.store.outboxSize("alpha"), 0);
  });

  test("archive is refused while a call with the agent rings or is active", async () => {
    app = makeApp();
    await boot(app);
    const ringing = app.stub.ring("alpha", "news");
    assert.deepEqual(await app.roster.run({ t: "agent.archive", nonce: "a", agentId: "alpha" }), { ok: false, error: "End the call with Alpha first." });
    app.stub.decline(ringing.id);
    app.stub.start("alpha");
    assert.deepEqual(await app.roster.run({ t: "agent.archive", nonce: "a", agentId: "alpha" }), { ok: false, error: "End the call with Alpha first." });
    assert.equal(app.agents.has("alpha"), true);
    assert.equal(app.store.agent("alpha")!.archived_at, null);
    assert.deepEqual(await app.roster.run({ t: "agent.archive", nonce: "a", agentId: "beta" }), { ok: true, agentId: "beta" });
  });

  test("archive keeps every row and file of the agent and its T3 threads; nothing polls, delivers, watches or fires for it", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.agents.sendToAgent("alpha", "[Andrei · text]\nHello there", "andrei-text");
    app.fake.reply(alpha, "[[topic: general]]\nHi!");
    await app.supervisor.poll();
    const sub = await startSub(app, "alpha", { title: "Survey", brief: "Look around" });
    await app.supervisor.poll();
    app.schedules.addReminder("alpha", { at: "in 10m", text: "Check the survey" });
    app.agents.addAgenda("alpha", "Talk about the survey", null);
    writeFileSync(join(app.agents.memoryDir("alpha"), "memory.md"), "# Memory\n\n## Facts\n\nalpha knows things\n");
    mkdirSync(join(app.fx.dir, "projects", "alpha"), { recursive: true });
    writeFileSync(join(app.fx.dir, "projects", "alpha", "notes.md"), "project notes\n");
    const secret = app.fake.requestSecret(sub, { label: "Survey token" });
    await app.supervisor.poll();
    assert.equal(app.store.pendingSecrets().filter((card) => card.agentId === "alpha").length, 1);
    app.store.enqueue("alpha", "[Andrei · text]\nLater", "andrei-text", null, { text: "[Andrei · text]\nLater" });
    const client = await connect();
    const rows = agentRows(app, "alpha");
    const alphaRuns = app.fake.runs(alpha).length;
    const files = [treeHash(join(app.fx.home, "agents", "alpha")), treeHash(join(app.fx.dir, "projects", "alpha"))];
    client.send({ t: "agent.archive", nonce: "a1", agentId: "alpha" });
    assert.deepEqual(await client.find((frame) => frame.nonce === "a1"), { t: "agent.result", nonce: "a1", ok: true, agentId: "alpha" });
    assert.deepEqual(await client.find((frame) => frame.t === "agent.removed"), { t: "agent.removed", agentId: "alpha" });
    const archived = (await client.find((frame) => frame.t === "archived")).archived;
    assert.deepEqual(archived, [{ id: "alpha", name: "Alpha", archivedAt: "2026-12-01T10:00:00.000Z", look: null, baseLook: null }]);
    assert.equal(app.agents.has("alpha"), false);
    assert.ok(!app.supervisor.views().some((view) => view.id === "alpha"));
    assert.deepEqual(app.store.lastEvent("alpha", "agent-archived")?.detail, { name: "Alpha", at: "2026-12-01T10:00:00.000Z" });
    const later = await connect();
    assert.equal(later.frames[0]!.messages.alpha, undefined);
    assert.deepEqual(later.frames[0]!.archived, archived);
    app.fake.endPrompt(secret);
    app.fake.addPrompt(sub, "approval_request", { requestKind: "command", prompt: "git push" }, { requestId: "rq-archived" });
    app.fake.requestSecret(alpha, { label: "Alpha token" });
    app.fake.reply(sub, "Survey done");
    await app.agents.kick("alpha");
    app.clock.advance(65 * 60 * 1000);
    await app.supervisor.poll();
    await app.schedules.tick();
    await app.watchdog.pass();
    forgetUnknownFakeThreads(app.store, new FakeT3(), app.agents);
    assert.equal(app.fake.runs(alpha).length, alphaRuns);
    assert.equal(app.store.isProcessed(app.fake.latestRun(sub)!.runId), false);
    assert.deepEqual({ ...agentRows(app, "alpha"), schedules: undefined }, { ...rows, schedules: undefined });
    assert.deepEqual(agentRows(app, "alpha").schedules, rows.schedules);
    assert.deepEqual([treeHash(join(app.fx.home, "agents", "alpha")), treeHash(join(app.fx.dir, "projects", "alpha"))], files);
    assert.equal(app.fake.thread(alpha)!.archivedAt, null);
    assert.equal(app.fake.thread(sub)!.archivedAt, null);
    assert.deepEqual(await app.roster.run({ t: "agent.archive", nonce: "a", agentId: "alpha" }), { ok: true, agentId: "alpha" });
  });

  test("restore brings the agent back with its messages, memory, voice and sub-agents; every connected client gets a fresh snapshot", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.chat.post("alpha", "andrei", "text", { text: "Hello there", via: "text" });
    await app.agents.sendToAgent("alpha", "[Andrei · text]\nHello there", "andrei-text");
    app.fake.reply(alpha, "[[topic: general]]\nHi!");
    await app.supervisor.poll();
    const sub = await startSub(app, "alpha", { title: "Survey", brief: "Look around" });
    await app.supervisor.poll();
    writeFileSync(join(app.agents.memoryDir("alpha"), "memory.md"), "# Memory\n\n## Facts\n\nalpha knows things\n");
    const voice = app.store.agent("alpha")!.voice_id;
    const early = await connect();
    assert.deepEqual(await app.roster.run({ t: "agent.archive", nonce: "a", agentId: "alpha" }), { ok: true, agentId: "alpha" });
    const late = await connect();
    assert.equal(late.frames[0]!.messages.alpha, undefined);
    app.fake.reply(sub, "Survey done");
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).some((text) => text.includes("Survey done")), false);
    late.send({ t: "agent.restore", nonce: "r1", agentId: "alpha" });
    assert.deepEqual(await late.find((frame) => frame.nonce === "r1"), { t: "agent.result", nonce: "r1", ok: true, agentId: "alpha" });
    for (const client of [early, late]) {
      const snapshot = await waitFor(() => client.all("snapshot")[1]);
      assert.ok(snapshot.agents.some((agent: { id: string }) => agent.id === "alpha"));
      const texts = snapshot.messages.alpha.map((message: { body: { text?: string } }) => message.body.text);
      assert.ok(texts.includes("Hello there") && texts.includes("Hi!"), JSON.stringify(texts));
      assert.deepEqual(snapshot.archived, []);
      assert.ok(client.frames.some((frame) => frame.t === "agent" && frame.agent.id === "alpha"));
      assert.ok(client.frames.some((frame) => frame.t === "archived" && frame.archived.length === 0));
    }
    assert.equal(app.agents.has("alpha"), true);
    assert.equal(app.store.agent("alpha")!.archived_at, null);
    assert.equal(app.store.agent("alpha")!.voice_id, voice);
    assert.equal(readFileSync(join(app.agents.memoryDir("alpha"), "memory.md"), "utf8"), "# Memory\n\n## Facts\n\nalpha knows things\n");
    assert.ok(app.store.lastEvent("alpha", "agent-restored"));
    await app.supervisor.poll();
    assert.ok(sentTo(app, alpha).some((text) => text.includes("Survey done")), "the turn the sub-agent finished while archived is forwarded after the restore");
    assert.deepEqual(await app.roster.run({ t: "agent.restore", nonce: "r", agentId: "alpha" }), { ok: false, error: "alpha is not archived." });
    assert.deepEqual(await app.roster.run({ t: "agent.restore", nonce: "r", agentId: "nobody" }), { ok: false, error: "There is no agent nobody." });
    assert.deepEqual(await app.roster.run(createCommand("Scout")), { ok: true, agentId: "scout" });
    assert.deepEqual(await app.roster.run({ t: "agent.archive", nonce: "a", agentId: "scout" }), { ok: true, agentId: "scout" });
    rmSync(join(app.fx.home, "agents", "scout", "agent.json"));
    assert.deepEqual(await app.roster.run({ t: "agent.restore", nonce: "r", agentId: "scout" }), { ok: false, error: "scout has no definition any more: it was removed from the agents file." });
  });

  test("a restart loads the agents created in the apps, oldest first, skips archived ones and a duplicate of an agents-file id; both kinds restore after it", async () => {
    const clock = new Clock();
    const first = makeApp({ clock });
    app = first;
    assert.deepEqual(await first.roster.run(createCommand("Pilot")), { ok: true, agentId: "pilot" });
    clock.advance(60_000);
    assert.deepEqual(await first.roster.run(createCommand("Ranger", { look: { shape: "round", color: "pink", crest: "heart" } })), { ok: true, agentId: "ranger" });
    clock.advance(60_000);
    assert.deepEqual(await first.roster.run(createCommand("Scout")), { ok: true, agentId: "scout" });
    clock.advance(60_000);
    assert.deepEqual(await first.roster.run({ t: "agent.archive", nonce: "a", agentId: "ranger" }), { ok: true, agentId: "ranger" });
    clock.advance(60_000);
    assert.deepEqual(await first.roster.run({ t: "agent.archive", nonce: "a", agentId: "alpha" }), { ok: true, agentId: "alpha" });
    const pilot = JSON.parse(readFileSync(join(first.fx.home, "agents", "pilot", "agent.json"), "utf8"));
    writeFileSync(join(first.fx.home, "agents", "pilot", "agent.json"), JSON.stringify({ ...pilot, createdAt: "2026-12-01T10:05:00.000Z" }));
    writeFileSync(join(first.fx.home, "agents", "beta", "agent.json"), JSON.stringify({ id: "beta", name: "Fake Beta", projectRoot: "/tmp/fake-beta", worktrees: true, createdAt: "2026-12-01T09:00:00.000Z" }));
    await first.stop();
    first.fake.close();
    app = makeApp({ fx: first.fx, clock });
    assert.deepEqual(app.agents.list.map((agent) => agent.id), ["beta", "scout", "pilot"]);
    assert.equal(app.agents.config("beta").name, "Beta");
    assert.equal(app.agents.config("scout").identity, join(app.fx.home, "agents", "scout", "area.md"));
    assert.match(readFileSync(join(app.fx.home, "agents", "scout", "RULES.md"), "utf8"), /## Your area: Scout\n\nFinds boats for the show\./);
    assert.ok(app.store.lastEvent("beta", "agent-duplicate"));
    assert.deepEqual(app.roster.archived().map((agent) => [agent.id, agent.look]), [
      ["alpha", null],
      ["ranger", { shape: "round", color: "pink", crest: "heart" }],
    ]);
    const client = await connect();
    assert.deepEqual(client.frames[0]!.archived.map((agent: { id: string }) => agent.id), ["alpha", "ranger"]);
    assert.deepEqual(await app.roster.run({ t: "agent.restore", nonce: "r", agentId: "ranger" }), { ok: true, agentId: "ranger" });
    assert.deepEqual(await app.roster.run({ t: "agent.restore", nonce: "r", agentId: "alpha" }), { ok: true, agentId: "alpha" });
    assert.deepEqual(app.agents.list.map((agent) => agent.id), ["beta", "scout", "pilot", "ranger", "alpha"]);
    assert.equal(app.agents.config("alpha").identity, join(app.fx.rulesDir, "alpha.md"));
    assert.deepEqual(app.roster.archived(), []);
  });
});
