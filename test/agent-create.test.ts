import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { repoRoot } from "../server/config.ts";
import { briefTask, freeLook, insideFolder, threadIdOf } from "../server/roster.ts";
import { setT3Host, T3_CODE, TALIA } from "../server/t3/host.ts";
import { threadLink } from "../server/t3/types.ts";
import { lookKey } from "../web/src/brand/bird.ts";
import { boot, makeApp, sentTo, startSub, type TestApp, waitFor } from "./helpers.ts";

const CLI = join(repoRoot, "cli", "crew.ts");

type Run = { code: number | null; stdout: string; stderr: string };

function crew(args: string[], env: Record<string, string>, input = ""): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--no-warnings", CLI, ...args], { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", CREW_CONFIG_DIR: join(tmpdir(), `crew-cli-no-install-${process.pid}`), ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

function notices(app: TestApp, agentId: string): string[] {
  return app.store.recentMessages(agentId, 50).filter((m) => m.kind === "notice").map((m) => String(m.body.text ?? ""));
}

describe("the pieces of crew agent create", () => {
  test("a thread reference is a bare id, a T3 link or a t3-thread address; anything else is refused", () => {
    assert.deepEqual(threadIdOf(" abc-1 "), { threadId: "abc-1", environmentId: null });
    assert.deepEqual(threadIdOf("https://app.t3.codes/threads/env-1/thr%3A2"), { threadId: "thr:2", environmentId: "env-1" });
    assert.deepEqual(threadIdOf("t3-thread://v1/env-1/thr-3"), { threadId: "thr-3", environmentId: "env-1" });
    assert.equal(threadIdOf("https://example.com/threads/env/thr"), null);
    assert.equal(threadIdOf("two words"), null);
    assert.equal(threadIdOf(""), null);
  });

  test("with Talia a thread's link opens Talia's page, and a link of either is understood; without it Talia's is refused", () => {
    const link = "https://app.talialabs.dev/threads/env-1/thr%3A2";
    assert.equal(threadIdOf(link), null);
    setT3Host(TALIA);
    try {
      assert.equal(threadLink("env-1", "thr:2"), link);
      for (const written of [link, "https://app.t3.codes/threads/env-1/thr%3A2"]) assert.deepEqual(threadIdOf(written), { threadId: "thr:2", environmentId: "env-1" });
    } finally {
      setT3Host(T3_CODE);
    }
    assert.equal(threadLink("env-1", "thr:2"), "https://app.t3.codes/threads/env-1/thr%3A2");
  });

  test("a folder is owned when it is the root or below it, not beside it", () => {
    assert.equal(insideFolder("/a/b", "/a/b"), true);
    assert.equal(insideFolder("/a/b/c/d", "/a/b"), true);
    assert.equal(insideFolder("/a/bc", "/a/b"), false);
    assert.equal(insideFolder("/a", "/a/b"), false);
  });

  test("the look is the same for the same id and avoids the looks already taken", () => {
    const first = freeLook("docs", new Set());
    assert.deepEqual(freeLook("docs", new Set()), first);
    assert.notEqual(lookKey(freeLook("docs", new Set([lookKey(first)]))), lookKey(first));
  });

  test("a brief becomes the open task start, with a State line for the list of open tasks", () => {
    const text = briefTask("Alpha", "alpha", "Tue 2026-12-01 14:00", "Sort the docs.");
    assert.match(text, /^# start: brief from Alpha\n\n## State\n- Brief from Alpha \(`alpha`\), who created this agent on Tue 2026-12-01 14:00: [^\n]+\n/);
    assert.match(text, /\n## Goal\n\nSort the docs\.\n$/);
  });
});

describe("crew agent create", () => {
  let app: TestApp;
  let alpha = "";
  let beta = "";
  let root = "";
  let env: Record<string, string> = {};
  const as = (thread: string) => ({ ...env, T3CODE_THREAD_ID: thread });

  before(async () => {
    app = makeApp();
    root = app.agents.config("alpha").projectRoot;
    mkdirSync(join(root, "docs"), { recursive: true });
    mkdirSync(app.agents.config("beta").projectRoot, { recursive: true });
    ({ alpha, beta } = await boot(app));
    const port = await app.listen();
    env = { CREW_HOME: app.fx.home, CREW_PORT: String(port), T3CODE_THREAD_ID: alpha };
  });

  after(async () => {
    await app.cleanup();
  });

  test("--help lists the command; a missing name or project, an unknown flag and a bad model stop in the CLI", async () => {
    assert.ok((await crew(["--help"], env)).stdout.includes("crew agent create --name <id> --project <path>"));
    for (const args of [["agent"], ["agent", "create"], ["agent", "create", "--name", "x"], ["agent", "create", "--project", root], ["agent", "create", "--name", "x", "--project", root, "extra"]]) {
      const run = await crew(args, env);
      assert.equal(run.code, 1, args.join(" "));
      assert.match(run.stderr, /usage: crew agent create/);
    }
    assert.match((await crew(["agent", "create", "--name", "x", "--project", root, "--colour", "red"], env)).stderr, /unknown option --colour/);
    assert.match((await crew(["agent", "create", "--name", "x", "--project", root, "--model", "sonnet"], env)).stderr, /--model must be opus or fable/);
    assert.match((await crew(["agent", "create", "--name", "x", "--project", root, "--brief"], env, "  ")).stderr, /brief on stdin is empty/);
    assert.equal(app.store.agent("x"), null);
  });

  test("without --thread: a super agent like one from the app, in the creator's folder, with the brief in its memory, and its first context starts in that folder", async () => {
    const run = await crew(["agent", "create", "--name", "docs", "--title", "Docs Writer", "--project", join(root, "docs"), "--description", "Keeps the documentation.", "--model", "fable", "--brief"], env, "Write the install guide.\nAndrei wants it short.");
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^created docs «Docs Writer» in .*docs · its first thread starts now\n/);
    const config = app.agents.config("docs");
    assert.equal(config.name, "Docs Writer");
    assert.equal(config.createdBy, "alpha");
    assert.equal(config.boundThreadId, undefined);
    assert.ok(config.projectRoot.endsWith("/projects/alpha/docs"));
    const saved = JSON.parse(readFileSync(join(app.fx.home, "agents", "docs", "agent.json"), "utf8"));
    assert.equal(saved.createdBy, "alpha");
    assert.equal(app.store.agent("docs")!.model, "claude-fable-5-2");
    assert.ok(app.store.agent("docs")!.look);
    const memory = app.agents.memoryDir("docs");
    assert.match(readFileSync(join(memory, "tasks", "start.md"), "utf8"), /Write the install guide\.\nAndrei wants it short\./);
    assert.match(readFileSync(join(memory, "tasks", "start.md"), "utf8"), /## State\n- Brief from Alpha/);
    assert.match(readFileSync(join(app.fx.home, "agents", "docs", "area.md"), "utf8"), /Keeps the documentation\./);
    const thread = await waitFor(() => app.store.agent("docs")!.current_thread_id);
    assert.notEqual(thread, alpha);
    assert.equal(app.fake.projectRootForThread(thread), config.projectRoot);
    const start = app.fake.calls.find((call) => call.kind === "start" && call.input.projectRoot === config.projectRoot);
    assert.ok(start && start.kind === "start");
    const first = start.kind === "start" ? start.input.message : "";
    assert.ok(first.includes("You are Docs Writer (docs)"));
    assert.ok(first.includes("Alpha, another of Andrei's super agents, just created you in Crew at Andrei's request."));
    assert.ok(first.includes('it is the open task "start" in your memory'));
    assert.match(first, /\n## Your open tasks [^\n]*\n- start · Brief from Alpha \(`alpha`\)/);
    assert.deepEqual(notices(app, "docs").filter((text) => text.startsWith("Created")), ["Created by Alpha."]);
    assert.ok(notices(app, "alpha").includes("Created the agent Docs Writer."));
    assert.ok(app.agents.list.some((agent) => agent.id === "docs"));
    assert.equal(app.agents.agentForThread(thread), "docs");
  });

  test("the new agent is listed for the others, and Andrei's message to it reaches its thread", async () => {
    const thread = app.store.agent("docs")!.current_thread_id!;
    app.fake.reply(thread, "[[topic: general]]\nHello, I keep the docs.");
    await app.supervisor.poll();
    await app.actions.andreiText("docs", "Start with the README.");
    assert.ok(sentTo(app, thread).some((text) => text.includes("Start with the README.")));
    const fresh = app.agents.adoptionText("beta", [], "x");
    assert.match(fresh, /## Other super agents \(crew tell <id>\)\n[^#]*docs · Docs Writer · /);
  });

  test("--thread with the creator's sub-agent: that thread becomes the agent's conversation, keeps its history, learns its rules, and is no longer a sub-agent", async () => {
    const sub = await startSub(app, "alpha", { title: "Importer", brief: "Build the importer.", task: "importer", noWorktree: true });
    app.fake.reply(sub, "The importer reads CSV files.");
    await app.supervisor.poll();
    const history = app.fake.messages(sub).length;
    app.store.enqueueSub("alpha", sub, "send", { text: "[CI]\nThe nightly import failed.", tool: { from: "CI", re: null } });
    const run = await crew(["agent", "create", "--name", "importer", "--project", root, "--thread", app.fake.link(sub)], env);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, new RegExp(`^created importer «importer» in .* · bound to the thread ${sub} \\(no longer your sub-agent`));
    assert.equal(app.store.agent("importer")!.current_thread_id, sub);
    assert.equal(app.store.agent("importer")!.stale, 0);
    assert.equal(app.agents.config("importer").boundThreadId, sub);
    assert.equal(app.agents.agentForThread(sub), "importer");
    assert.equal(app.store.sub(sub)!.state, "done");
    assert.equal(app.store.queuedFor(sub), 0);
    assert.ok(app.store.outbox("alpha").some((item) => item.text === `[CI]\n(This was for your sub-agent ${sub} «Importer», which did not get it: it is now the super agent importer.)\nThe nightly import failed.`), "a tool's message held for it goes to its former super agent");
    await waitFor(() => sentTo(app, sub).some((text) => text.includes("you are now a super agent")));
    const adoption = sentTo(app, sub).find((text) => text.includes("you are now a super agent"))!;
    assert.ok(adoption.includes("From this message on you are importer"));
    assert.ok(adoption.includes("You are importer (importer)"));
    assert.ok(!adoption.includes("new context"));
    assert.ok(!adoption.includes("archive"));
    assert.equal(app.fake.messages(sub).slice(0, history).some((message) => message.text.includes("The importer reads CSV files.")), true);
    assert.deepEqual(notices(app, "importer").filter((text) => text.startsWith("Created")), ["Created by Alpha from the T3 thread “Importer”."]);

    await app.supervisor.poll();
    assert.deepEqual(app.store.recentMessages("importer", 20).filter((m) => m.kind !== "notice"), [], "nothing the thread said or was told before the hand-over lands in the new chat");
    app.fake.reply(sub, "[[topic: general]]\nI am the importer agent now.");
    await app.supervisor.poll();
    assert.ok(app.store.recentMessages("importer", 20).some((m) => m.role === "agent" && String(m.body.text ?? "").includes("I am the importer agent now.")));
    assert.equal(app.store.recentMessages("alpha", 50).some((m) => String(m.body.text ?? "").includes("I am the importer agent now.")), false);
    await app.actions.andreiText("importer", "What formats do you read?");
    assert.ok(sentTo(app, sub).some((text) => text.includes("What formats do you read?")));
    assert.equal(app.store.agent("importer")!.current_thread_id, sub);

    const status = await crew(["status"], as(sub));
    assert.equal(status.code, 0, status.stderr);
  });

  test("--thread with a plain thread of the creator's project binds it too", async () => {
    const plain = app.fake.createThread({ title: "Research", projectRoot: root });
    await app.fake.send(plain, "Compare the three parsers.");
    app.fake.reply(plain, "Parser B is fastest.");
    const run = await crew(["agent", "create", "--name", "research", "--project", root, "--thread", plain], env);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(app.store.agent("research")!.current_thread_id, plain);
    assert.equal(app.store.sub(plain), null);
    await app.supervisor.poll();
    assert.deepEqual(app.store.recentMessages("research", 20).filter((m) => m.kind !== "notice"), [], "the thread's earlier turns stay out of the new chat");
    app.fake.reply(plain, "[[topic: general]]\nI hold the parser research.");
    await app.supervisor.poll();
    assert.deepEqual(app.store.recentMessages("research", 20).filter((m) => m.role === "agent").map((m) => m.body.text), ["I hold the parser research."]);
  });

  test("refused, with nothing created: a taken id, a taken name, a bound thread, a folder or thread that is not the creator's, a missing thread, another agent's sub-agent, a foreign link, a caller that is no super agent", async () => {
    const before = app.agents.list.length;
    const refused = async (args: string[], pattern: RegExp, from = env) => {
      const run = await crew(["agent", "create", ...args], from);
      assert.equal(run.code, 1, args.join(" "));
      assert.match(run.stderr, pattern, args.join(" "));
    };
    await refused(["--name", "docs", "--project", root], /already an agent called docs/);
    await refused(["--name", "beta", "--project", root], /already an agent called beta/);
    await refused(["--name", "docs2", "--title", "docs writer", "--project", root], /already an agent named docs writer \(docs\)/);
    await refused(["--name", "Bad_Name", "--project", root], /--name is the new agent's id/);
    await refused(["--name", "again", "--project", root, "--thread", app.store.agent("importer")!.current_thread_id!], /already a thread of the super agent importer/);
    await refused(["--name", "again", "--project", root, "--thread", alpha], /already a thread of the super agent alpha/);
    await refused(["--name", "again", "--project", app.agents.config("beta").projectRoot], /--project must be your project folder/);
    await refused(["--name", "again", "--project", join(root, "missing")], /--project must be your project folder/);
    await refused(["--name", "again", "--project", join(root, "..")], /--project must be your project folder/);
    await refused(["--name", "again", "--project", root, "--thread", "no-such-thread"], /no-such-thread: .* in T3/);
    const foreign = app.fake.createThread({ title: "Elsewhere", projectRoot: app.agents.config("beta").projectRoot });
    await refused(["--name", "again", "--project", root, "--thread", foreign], /not a thread of your project/);
    const betaSub = await startSub(app, "beta", { title: "Beta job", brief: "Do it.", noWorktree: true });
    await refused(["--name", "again", "--project", root, "--thread", betaSub], /sub-agent or linked thread of beta/);
    const mine = app.fake.createThread({ title: "Mine", projectRoot: root });
    await refused(["--name", "again", "--project", root, "--thread", app.fake.link(mine).replace("fake-env", "other-env")], /another T3 environment/);
    await refused(["--name", "again", "--project", root, "--thread", "https://example.com/x"], /T3 thread id or a T3 thread link/);
    await refused(["--name", "again", "--project", root], /is not a Crew super agent/, as(mine));
    const linked = app.fake.createThread({ title: "Linked elsewhere", projectRoot: app.agents.config("beta").projectRoot });
    app.subs.link("alpha", linked);
    await refused(["--name", "again", "--project", root, "--thread", linked], /not a thread of your project/);
    assert.equal(app.store.sub(linked)!.state, "active");
    assert.equal(app.agents.agentForThread(linked), null);
    assert.equal(app.agents.list.length, before);
    assert.equal(app.store.agent("again"), null);
    assert.equal(existsSync(join(app.fx.home, "agents", "again")), false);
    assert.equal(app.store.sub(betaSub)!.state, "active");
  });

  test("a failure during setup leaves nothing behind, and the same name works afterwards", async () => {
    const thread = app.fake.createThread({ title: "Retry", projectRoot: root });
    const setModel = app.agents.setModel;
    app.agents.setModel = () => {
      throw new Error("boom");
    };
    try {
      await assert.rejects(app.roster.createByAgent("alpha", { name: "retry", project: root, thread, model: "fable" }), /Could not set up the agent: boom/);
    } finally {
      app.agents.setModel = setModel;
    }
    assert.equal(app.store.agent("retry"), null);
    assert.equal(app.agents.has("retry"), false);
    assert.equal(app.agents.agentForThread(thread), null);
    assert.equal(existsSync(join(app.fx.home, "agents", "retry")), false);
    const made = await app.roster.createByAgent("alpha", { name: "retry", project: root, thread, model: "fable" });
    assert.equal(made.threadId, thread);
    assert.equal(app.store.agentThreadRules(thread), app.agents.rulesVersion(app.agents.config("retry")));
  });

  test("every creation and refusal is logged, and a restart keeps the bound agent on its thread", async () => {
    const kinds = (kind: string) => app.store.events(kind).reverse();
    assert.deepEqual(kinds("agent-created-by-agent").map((event) => [event.agentId, (event.detail as { id: string }).id]), [["alpha", "docs"], ["alpha", "importer"], ["alpha", "research"], ["alpha", "retry"]]);
    assert.ok(kinds("agent-refused").length >= 10);
    assert.equal(kinds("subagent-handed-over").length, 1);
    const bound = app.store.agent("importer")!.current_thread_id!;
    await app.stop();
    app = makeApp({ fx: app.fx, fake: app.fake });
    assert.equal(app.agents.config("importer").createdBy, "alpha");
    assert.equal(app.agents.config("importer").boundThreadId, bound);
    assert.equal(app.store.agent("importer")!.current_thread_id, bound);
  });
});
