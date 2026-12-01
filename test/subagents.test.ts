import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { branchName, gitHead, modelSlug, randomSuffix, slugify } from "../server/subagents.ts";
import { boot, makeApp, type TestApp, tempDir, sentTo, unstamp, userMessages } from "./helpers.ts";

describe("sub-agent naming", () => {
  test("slugify transliterates Russian and keeps it short", () => {
    assert.equal(slugify("Сделать рассылку по пятницам"), "sdelat-rassylku-po-pyatnitsam");
    assert.equal(slugify("Fix: the API (v2)!"), "fix-the-api-v2");
    assert.equal(slugify("!!!"), "task");
    assert.ok(slugify("a".repeat(100)).length <= 40);
  });

  test("branch name is crew/<agent>/<slug>-<4 random chars>", () => {
    assert.equal(branchName("heartbit", "Новый экран", "x9k2"), "crew/heartbit/novyy-ekran-x9k2");
    assert.match(branchName("rvn", "Task"), /^crew\/rvn\/task-[a-z0-9]{4}$/);
    assert.match(randomSuffix(), /^[a-z0-9]{4}$/);
  });

  test("model names map to slugs", () => {
    assert.equal(modelSlug(undefined), "claude-opus-5-5");
    assert.equal(modelSlug("opus"), "claude-opus-5-5");
    assert.equal(modelSlug("fable"), "claude-fable-5-2");
    assert.throws(() => modelSlug("gpt"), /unknown model/);
  });

  test("gitHead reads the branch checked out in a repository", () => {
    const repo = tempDir();
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { stdio: "ignore" });
    git("init", "-q", "-b", "develop");
    git("commit", "-q", "--allow-empty", "-m", "init");
    return gitHead(repo)
      .then(async (ref) => {
        assert.equal(ref, "develop");
        await assert.rejects(gitHead(join(repo, "missing")));
      })
      .finally(() => rmSync(repo, { recursive: true, force: true }));
  });
});

describe("Subagents", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("start: worktree from the current branch, SUBAGENT.md + brief, row and notice", async () => {
    let asked = "";
    app = makeApp({
      overrides: {
        gitHead: async (root) => {
          asked = root;
          return "feature/x";
        },
        randomSuffix: () => "q1w2",
      },
    });
    await boot(app);
    const started = await app.subs.start("alpha", { title: "Новый экран", brief: "Сделай экран входа." });
    assert.equal(asked, join(app.fx.dir, "projects/alpha"));
    assert.equal(started.base, "feature/x");
    assert.equal(started.branch, "crew/alpha/novyy-ekran-q1w2");
    const call = app.fake.calls.find((c) => c.kind === "start" && c.input.title === "Новый экран");
    assert.ok(call && call.kind === "start");
    assert.equal(call.input.worktreeBase, "feature/x");
    assert.equal(call.input.branch, "crew/alpha/novyy-ekran-q1w2");
    assert.equal(call.input.model, "claude-opus-5-5");
    assert.equal(call.input.effort, "xhigh");
    assert.equal(call.input.message, "# Sub-agent of Alpha\n\nReport to Alpha only.\n\n## Your brief\n\nСделай экран входа.\n");
    const row = app.store.sub(started.threadId)!;
    assert.equal(row.state, "active");
    assert.equal(row.agent_id, "alpha");
    assert.equal(row.link, app.fake.link(started.threadId));
    assert.ok(app.store.recentMessages("alpha", 20).some((m) => m.kind === "notice" && m.body.text === "Sub-agent “Новый экран” started"));
  });

  test("start: --base wins, --no-worktree and worktrees:false start without a worktree", async () => {
    app = makeApp({ overrides: { gitHead: async () => assert.fail("must not ask git") } });
    await boot(app);
    await app.subs.start("alpha", { title: "A", brief: "b", base: "release/1" });
    await app.subs.start("alpha", { title: "B", brief: "b", noWorktree: true, model: "fable" });
    await app.subs.start("beta", { title: "C", brief: "b" });
    const starts = app.fake.calls.filter((c) => c.kind === "start" && ["A", "B", "C"].includes(c.input.title));
    const [a, b, c] = starts.map((s) => (s.kind === "start" ? s.input : null));
    assert.equal(a!.worktreeBase, "release/1");
    assert.equal(b!.worktreeBase, undefined);
    assert.equal(b!.model, "claude-fable-5-2");
    assert.equal(c!.worktreeBase, undefined);
    assert.equal(c!.branch, undefined);
  });

  test("start validates title and brief and reports a git failure clearly", async () => {
    app = makeApp({ overrides: { gitHead: async () => Promise.reject(new Error("not a git repository")) } });
    await boot(app);
    await assert.rejects(app.subs.start("alpha", { title: "", brief: "b" }), /--title is required/);
    await assert.rejects(app.subs.start("alpha", { title: "t", brief: "  " }), /brief is empty/);
    await assert.rejects(app.subs.start("alpha", { title: "t", brief: "b" }), /cannot read the current branch .*not a git repository; pass --base <ref> or --no-worktree/);
  });

  test("a T3 failure on start is a 502 user error and a banner", async () => {
    app = makeApp();
    await boot(app);
    app.fake.failNextStart = "t3 thread start failed (exit 1): project not found";
    await assert.rejects(app.subs.start("alpha", { title: "t", brief: "b" }), (error: Error & { status?: number }) => error.status === 502 && /project not found/.test(error.message));
    assert.equal(app.hub.bannerFrame().text, "T3 isn’t starting new threads right now.");
  });

  test("resolve by unique prefix, send, show, done, stop", async () => {
    app = makeApp();
    await boot(app);
    const { threadId } = await app.subs.start("alpha", { title: "Тесты", brief: "b" });
    assert.equal(app.subs.resolve("alpha", threadId.slice(0, 8)).thread_id, threadId);
    assert.throws(() => app.subs.resolve("alpha", "zzzzzzzz"), /no sub-agent zzzzzzzz/);
    assert.throws(() => app.subs.resolve("beta", threadId), /no sub-agent/);
    app.fake.reply(threadId, "Первый отчёт");
    const sent = await app.subs.send("alpha", threadId, "Продолжай");
    assert.equal(sent.delivery, "delivered");
    assert.deepEqual(sentTo(app, threadId), ["Продолжай"]);
    const shown = app.subs.show("alpha", threadId, 2);
    assert.match(shown.text, /^.* · active · .* · «Тесты»\n--- assistant · .*\nПервый отчёт\n--- user · .*\nПродолжай$/);
    app.subs.mark("alpha", threadId, "done");
    assert.equal(app.store.sub(threadId)!.state, "done");
    await app.subs.send("alpha", threadId, "ещё одно");
    assert.equal(app.store.sub(threadId)!.state, "active", "sending to a finished sub-agent reactivates it");
    app.subs.mark("alpha", threadId, "stopped");
    assert.equal(app.store.sub(threadId)!.state, "stopped");
  });

  test("show cuts long messages at 1500 characters", async () => {
    app = makeApp();
    await boot(app);
    const { threadId } = await app.subs.start("alpha", { title: "Длинный", brief: "b" });
    app.fake.reply(threadId, "я".repeat(3000));
    const shown = app.subs.show("alpha", threadId, 1);
    assert.equal(shown.text.split("\n")[2]!.length, 1501);
  });

  test("listed shows active first and at most 10 finished", async () => {
    app = makeApp();
    await boot(app);
    for (let i = 0; i < 12; i += 1) {
      const { threadId } = await app.subs.start("alpha", { title: `old ${i}`, brief: "b" });
      app.subs.mark("alpha", threadId, "done");
    }
    await app.subs.start("alpha", { title: "live", brief: "b" });
    const listed = app.subs.listed("alpha");
    assert.equal(listed[0]!.title, "live");
    assert.equal(listed.length, 11);
  });
});
