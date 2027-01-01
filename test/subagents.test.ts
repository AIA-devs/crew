import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { CREW_MESSAGES } from "../server/protocol.ts";
import { DEFAULT_MODEL, MODEL_SLUGS } from "../server/agents.ts";
import { parseInstances } from "../server/t3/types.ts";
import { backgroundLine, backgroundModel, backgroundTitle, branchName, gitHead, modelSlug, randomSuffix, slugify, steeredSubText } from "../server/subagents.ts";
import { type CloseWorktree, closeWorktree } from "../server/worktrees.ts";
import { boot, makeApp, type TestApp, tempDir, sentTo, unstamp, userMessages, startSub } from "./helpers.ts";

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

  test("a background job's title is the first line of its text, cut at a word and kept in its language", () => {
    assert.equal(backgroundTitle("Проверь логи рассылки."), "Проверь логи рассылки");
    assert.equal(backgroundTitle("  Run the e2e tests\nand tell me what failed"), "Run the e2e tests");
    assert.equal(backgroundTitle("Посмотри, почему падает сборка на ветке main после вчерашнего мержа"), "Посмотри, почему падает сборка на ветке main…");
    assert.ok(backgroundTitle("x".repeat(200)).length <= 49);
  });

  test("model names map to slugs", () => {
    assert.equal(modelSlug(undefined), "claude-opus-5-6");
    assert.equal(modelSlug("opus"), "claude-opus-5-6");
    assert.equal(modelSlug("fable"), "claude-fable-5-2");
    assert.throws(() => modelSlug("gpt"), /unknown model/);
  });

  test("background jobs: the configured model and effort by default; sonnet and haiku at that effort, opus and fable at high", () => {
    const defaults = { model: "claude-sonnet-5-6", effort: "low" };
    assert.deepEqual(backgroundModel(null, defaults), { model: "claude-sonnet-5-6", effort: "low" });
    assert.deepEqual(backgroundModel("haiku", defaults), { model: "claude-haiku-5-5", effort: "low" });
    assert.deepEqual(backgroundModel("sonnet", { model: "claude-haiku-5-5", effort: "high" }), { model: "claude-sonnet-5-6", effort: "high" });
    assert.deepEqual(backgroundModel("opus", defaults), { model: "claude-opus-5-6", effort: "high" });
    assert.deepEqual(backgroundModel("fable", defaults), { model: "claude-fable-5-2", effort: "high" });
    assert.deepEqual(backgroundModel(null, { model: "haiku", effort: "low" }), { model: "claude-haiku-5-5", effort: "low" });
    assert.throws(() => backgroundModel("gpt", defaults), /unknown model gpt \(use sonnet, haiku, opus or fable\)/);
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

describe("closeWorktree", () => {
  test("removes a clean worktree whose commits are in the base and keeps its branch; keeps one with uncommitted or unmerged work, the project folder, the main worktree and any other folder, saying why; asked to, it removes an unmerged one, but only when a branch holds its commits", async () => {
    const dir = tempDir();
    const repo = join(dir, "repo");
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });
    try {
      mkdirSync(repo);
      git(repo, "init", "-q", "-b", "main");
      writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", "init");
      const worktree = (name: string) => {
        const path = join(dir, name);
        git(repo, "worktree", "add", "-q", "-b", `crew/alpha/${name}`, path, "main");
        return path;
      };
      const merged = worktree("merged");
      writeFileSync(join(merged, "feature.txt"), "done\n");
      git(merged, "add", ".");
      git(merged, "commit", "-q", "-m", "feature");
      git(repo, "merge", "-q", "--ff-only", "crew/alpha/merged");
      mkdirSync(join(merged, "node_modules"));
      writeFileSync(join(merged, "node_modules/x.js"), "ignored\n");
      const untouched = worktree("untouched");
      const dirty = worktree("dirty");
      writeFileSync(join(dirty, "draft.txt"), "not committed\n");
      const ahead = worktree("ahead");
      writeFileSync(join(ahead, "work.txt"), "unmerged\n");
      git(ahead, "add", ".");
      git(ahead, "commit", "-q", "-m", "work");
      const loose = worktree("loose");
      git(loose, "checkout", "-q", "--detach");
      for (const file of ["l1.txt", "l2.txt"]) {
        writeFileSync(join(loose, file), "on no branch\n");
        git(loose, "add", ".");
        git(loose, "commit", "-q", "-m", file);
      }
      const other = join(dir, "other");
      mkdirSync(other);

      const close = (path: string, bases = ["main"], unmerged?: boolean) => closeWorktree({ projectRoot: repo, path, bases, unmerged });
      assert.deepEqual(await close(merged), { removed: true });
      assert.equal(existsSync(merged), false);
      assert.match(git(repo, "branch", "--list", "crew/alpha/merged"), /crew\/alpha\/merged/, "the branch stays");
      assert.deepEqual(await close(untouched, ["develop", "main"]), { removed: true }, "a branch with nothing beyond its base goes too; any base that holds it will do");
      assert.deepEqual(await close(dirty), { removed: false, reason: "1 uncommitted change (git status in the worktree)" });
      assert.deepEqual(await close(ahead), { removed: false, reason: "1 commit not in main", onlyUnmerged: true });
      assert.deepEqual(await close(ahead, []), { removed: false, reason: "no base branch to check it against", onlyUnmerged: true });
      assert.deepEqual(await close(loose), { removed: false, reason: "2 commits not in main" });
      assert.deepEqual(await close(repo), { removed: false, reason: "it runs in the project folder itself, not in a worktree" });
      assert.deepEqual(await close(other), { removed: false, reason: `it is not a worktree of ${repo}` });
      assert.deepEqual(await close(dirty, ["main"], true), { removed: false, reason: "1 uncommitted change (git status in the worktree)" });
      assert.deepEqual(await close(loose, ["main"], true), { removed: false, reason: "2 commits on no branch, which would be lost (git branch <name> in the worktree keeps them)" });
      assert.deepEqual(await close(repo, ["main"], true), { removed: false, reason: "it runs in the project folder itself, not in a worktree" });
      assert.ok(existsSync(join(dirty, "draft.txt")) && existsSync(join(ahead, "work.txt")) && existsSync(join(loose, "l2.txt")), "nothing of the kept work was touched");

      const work = git(ahead, "rev-parse", "HEAD");
      assert.deepEqual(await close(ahead, ["main"], true), { removed: true });
      assert.equal(existsSync(ahead), false);
      assert.equal(git(repo, "rev-parse", "crew/alpha/ahead"), work, "the branch still holds the unmerged commit");
      git(loose, "branch", "kept");
      assert.deepEqual(await close(loose, [], true), { removed: true });
      assert.equal(git(repo, "log", "-1", "--format=%s", "kept").trim(), "l2.txt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("commits that reached a base by rebase or cherry-pick, under other hashes, count as merged; a missing one, a merge commit, a git error, an uncommitted change or commits on no branch keep the worktree", async () => {
    const dir = tempDir();
    const repo = join(dir, "repo");
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const commit = (cwd: string, file: string, text: string) => {
      writeFileSync(join(cwd, file), text);
      git(cwd, "add", ".");
      git(cwd, "commit", "-q", "-m", `${file}: ${text.trim()}`);
      return git(cwd, "rev-parse", "HEAD").trim();
    };
    try {
      mkdirSync(repo);
      git(repo, "init", "-q", "-b", "main");
      commit(repo, "shared.txt", "start\n");
      const start = git(repo, "rev-parse", "HEAD").trim();
      git(repo, "branch", "release");
      const worktree = (name: string) => {
        const path = join(dir, name);
        git(repo, "worktree", "add", "-q", "-b", `crew/alpha/${name}`, path, start);
        return path;
      };
      const close = (path: string, bases = ["main"]) => closeWorktree({ projectRoot: repo, path, bases });

      const rebased = worktree("rebased");
      commit(rebased, "r1.txt", "one\n");
      const rebasedHead = commit(rebased, "r2.txt", "two\n");
      const picked = worktree("picked");
      const pickedHead = commit(picked, "p.txt", "picked\n");
      const partly = worktree("partly");
      const shipped = commit(partly, "a.txt", "shipped\n");
      commit(partly, "b.txt", "not shipped\n");
      const nothing = worktree("nothing");
      commit(nothing, "n1.txt", "n1\n");
      commit(nothing, "n2.txt", "n2\n");
      const dirty = worktree("dirty");
      const dirtyHead = commit(dirty, "d.txt", "d\n");
      const loose = worktree("loose");
      git(loose, "checkout", "-q", "--detach");
      const looseHead = commit(loose, "l.txt", "l\n");
      const split = worktree("split");
      const splitMain = commit(split, "s1.txt", "s1\n");
      const splitRelease = commit(split, "s2.txt", "s2\n");
      const resolved = worktree("resolved");
      const ours = commit(resolved, "ours.txt", "ours\n");
      git(repo, "checkout", "-q", "-b", "side", start);
      const theirs = commit(repo, "theirs.txt", "theirs\n");
      git(resolved, "merge", "-q", "--no-commit", "side");
      const resolvedHead = commit(resolved, "ours.txt", "ours, settled in the merge\n");
      assert.equal(git(resolved, "rev-list", "--count", "--min-parents=2", "HEAD").trim(), "1");

      git(repo, "checkout", "-q", "main");
      commit(repo, "shared.txt", "main moved on\n");
      git(repo, "checkout", "-q", "-b", "shipping", rebasedHead);
      git(repo, "rebase", "-q", "main");
      git(repo, "checkout", "-q", "main");
      git(repo, "merge", "-q", "--ff-only", "shipping");
      git(repo, "cherry-pick", pickedHead, shipped, dirtyHead, looseHead, splitMain, ours, theirs);
      git(repo, "checkout", "-q", "release");
      git(repo, "cherry-pick", splitRelease);
      writeFileSync(join(dirty, "draft.txt"), "not committed\n");

      assert.deepEqual(await close(rebased), { removed: true });
      assert.deepEqual(await close(picked, ["gone", "main"]), { removed: true }, "a base that is gone does not hide the one that has them");
      assert.deepEqual(await close(split, ["main", "release"]), { removed: true }, "each commit is in one of the bases");
      assert.ok(!existsSync(rebased) && !existsSync(picked) && !existsSync(split));
      for (const [name, head] of [["rebased", rebasedHead], ["picked", pickedHead], ["split", splitRelease]] as const) {
        assert.equal(git(repo, "rev-parse", `crew/alpha/${name}`).trim(), head, `the branch of ${name} still holds its commits`);
      }

      assert.deepEqual(await close(partly, ["main", "release"]), { removed: false, reason: "1 commit not in main or release", onlyUnmerged: true });
      assert.deepEqual(await close(nothing), { removed: false, reason: "2 commits not in main", onlyUnmerged: true });
      assert.deepEqual(await close(nothing, ["gone", "main"]), { removed: false, reason: "2 commits not in main; git cherry gone failed: fatal: unknown commit gone", onlyUnmerged: true });
      assert.deepEqual(await close(nothing, ["gone"]), { removed: false, reason: "git cherry gone failed: fatal: unknown commit gone", onlyUnmerged: true });
      assert.deepEqual(await close(resolved), { removed: false, reason: "1 merge commit not in main, which may hold changes of its own (a resolved conflict); the other commits are there", onlyUnmerged: true });
      assert.deepEqual(await close(dirty), { removed: false, reason: "1 uncommitted change (git status in the worktree)" });
      assert.deepEqual(await close(loose), { removed: false, reason: "its commits are in main only under other hashes, and no branch holds the originals" });
      assert.equal(git(resolved, "rev-parse", "HEAD").trim(), resolvedHead);
      assert.ok([partly, nothing, resolved, dirty, loose].every((path) => existsSync(path)), "the kept worktrees are still there");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Subagents", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  async function projectProviders() {
    app = makeApp({ env: { CREW_SUB_PROVIDER: "main", CREW_SUB_PROVIDER_FALLBACK: "backup,spare" } });
    const { projectId } = await app.fake.addProject(app.agents.config("alpha").projectRoot, "Example");
    const routes = { main: { enabled: false }, backup: { enabled: true }, spare: { enabled: true } };
    const hidden: Record<string, { hiddenModels: string[] }> = {};
    const settings = {
      providerInstances: Object.fromEntries(Object.keys(routes).map(id => [id, {
        driver: "claudeAgent", enabled: id !== "backup", config: { homePath: join(app.fx.dir, id) },
      }])),
      projectSettingsOverrides: { [projectId!]: { providerInstances: routes } },
      providerModelPreferences: hidden,
    };
    app.fake.instances = (id, all) => parseInstances(settings, path => path, id, all);
    await boot(app);
    return { routes, hidden };
  }

  test("sub-agents and background jobs use the first project-enabled provider supporting their model", async () => {
    const { hidden } = await projectProviders();
    hidden.backup = { hiddenModels: ["claude-sonnet-5-6", MODEL_SLUGS.fable] };
    const thread = await startSub(app, "alpha", { title: "Work", brief: "One" });
    const bg = await (await app.subs.background("alpha", "Read")).started;
    const other = await startSub(app, "beta", { title: "Separate", brief: "Two" });
    assert.equal(app.fake.thread(thread)?.selection?.instanceId, "backup");
    assert.equal(app.fake.thread(bg!)?.selection?.instanceId, "spare");
    assert.equal(app.fake.thread(other)?.selection?.instanceId, "main");
    const report = app.subs.instanceReport("alpha");
    assert.equal(report.provider, "backup");
    assert.equal(report.bgProvider, "spare");
    assert.match(report.text, /^New sub-agents start on backup · bg jobs start on spare/);
    const port = await app.listen();
    const status = await fetch(`http://127.0.0.1:${port}/api/cli/status`, {
      headers: { authorization: `Bearer ${app.token}`, "x-crew-thread": app.agents.row("alpha").current_thread_id! },
    });
    assert.match((await status.json() as { text: string }).text, /new ones start on backup · bg jobs start on spare/);
    assert.throws(() => app.subs.setDefaultProvider("alpha", "main"), /disabled/);
    const pinned = app.subs.setDefaultProvider("alpha", "backup");
    assert.deepEqual([pinned.provider, pinned.bgProvider], ["backup", null]);
    assert.match(pinned.text, /new sub-agents start on backup · bg jobs unavailable/);
    const hint = app.subs.instanceReport("alpha").text;
    assert.match(hint, /configured default is main/);
    assert.doesNotMatch(hint, /without it: main|start on main/);
    const reset = app.subs.setDefaultProvider("alpha", null);
    assert.deepEqual([reset.provider, reset.bgProvider], ["backup", "spare"]);
    assert.match(reset.text, /new sub-agents start on backup · bg jobs start on spare/);
    await assert.rejects(app.subs.background("alpha", "Hidden", "fable", "backup"), /unavailable/);
    await assert.rejects(app.subs.start("alpha", { title: "Forbidden", brief: "Three", instance: "main" }), /disabled/);
  });

  test("provider notes distinguish an Opus-only limit from a shared account limit", async () => {
    await projectProviders();
    const resetAt = new Date(app.clock.ms + 3_600_000).toISOString();
    app.fallback.record("backup", DEFAULT_MODEL, { resetAt, message: "You hit your Opus limit" });
    const report = app.subs.instanceReport("alpha");
    assert.deepEqual([report.provider, report.bgProvider], ["spare", "backup"]);
    assert.match(report.text, /backup · .*Opus limit reached until /);
    assert.doesNotMatch(report.text, /Account limit reached|Sonnet limit reached| · limit reached/);
    app.fallback.record("backup", DEFAULT_MODEL, { resetAt, message: "Shared window exhausted" });
    const shared = app.subs.instanceReport("alpha");
    assert.deepEqual([shared.provider, shared.bgProvider], ["spare", "spare"]);
    assert.match(shared.text, /backup · .*Account limit reached until /);
  });

  test("without an eligible route no sub-agent, background job, move or message is dispatched", async () => {
    const { hidden, routes } = await projectProviders();
    const thread = await startSub(app, "alpha", { title: "Existing", brief: "Work" });
    app.fake.reply(thread, "Idle");
    hidden.backup = { hiddenModels: [DEFAULT_MODEL, "claude-sonnet-5-6"] };
    routes.spare.enabled = false;
    const report = app.subs.instanceReport("alpha");
    assert.equal(report.provider, null);
    assert.equal(report.bgProvider, null);
    assert.match(report.text, /^New sub-agents unavailable · bg jobs unavailable/);
    assert.equal(app.subs.startStatus("alpha"), "new ones unavailable · bg jobs unavailable");
    const before = app.fake.calls.length;
    await assert.rejects(app.subs.start("alpha", { title: "No route", brief: "Work" }), /unavailable/);
    await assert.rejects(app.subs.background("alpha", "Read"), /unavailable/);
    await assert.rejects(app.subs.switchInstance("alpha", thread, "main"), /disabled/);
    await assert.rejects(app.subs.switchInstance("alpha", thread, "backup"), /unavailable/);
    assert.equal(await app.subs.moveOnLimit(app.store.sub(thread)!), null);
    await assert.rejects(app.subs.send("alpha", thread, "Next"), /unavailable/);
    assert.equal(app.fake.calls.length, before);
    assert.deepEqual(app.fake.selectionSets, []);
    assert.equal(app.store.subQueue("alpha").length, 0);
  });

  test("automatic switches and returns recheck the project settings of the sub-agent thread", async () => {
    const { hidden, routes } = await projectProviders();
    const thread = await startSub(app, "alpha", { title: "Existing", brief: "Work" });
    app.fake.reply(thread, "Done");
    const sub = () => app.store.sub(thread)!;
    hidden.main = { hiddenModels: [DEFAULT_MODEL] };
    routes.main.enabled = true;
    assert.equal(await app.subs.settleInstance(sub()), false);
    await assert.rejects(app.subs.switchInstance("alpha", thread, "main"), /unavailable/);
    assert.equal((await app.subs.moveOnLimit(sub()))?.to, "spare");
    assert.equal(sub().provider, "spare");
    app.fake.reply(thread, "Done");
    routes.spare.enabled = false;
    await app.subs.send("alpha", thread, "Next");
    assert.equal(sub().provider, "backup");
    assert.deepEqual(app.fake.selectionSets.map(item => item.selection.instanceId), ["spare", "backup"]);
  });

  test("a queued start revalidates the pinned provider before dispatch", async () => {
    const { routes } = await projectProviders();
    let open = () => {};
    app.fake.startGate = new Promise<void>(resolve => { open = resolve; });
    const first = await app.subs.start("alpha", { title: "First", brief: "Go" });
    const second = await app.subs.start("alpha", { title: "Second", brief: "Go", instance: "spare" });
    routes.spare.enabled = false;
    open();
    assert.ok(await first.started);
    assert.equal(await second.started, null);
    assert.equal(app.store.sub(second.threadId)?.state, "stopped");
    assert.equal(app.fake.calls.some(call => call.kind === "start" && call.input.title === "Second"), false);
  });

  test("a removed saved provider cannot start a queued job or receive another one", async () => {
    app = makeApp();
    await boot(app);
    app.fake.instanceList!.push({ id: "local", name: "Local", driver: "claudeAgent", home: null });
    app.subs.setDefaultProvider("alpha", "local");
    let open = () => {};
    app.fake.startGate = new Promise<void>(resolve => { open = resolve; });
    const first = await app.subs.start("alpha", { title: "First", brief: "Hold", instance: "claudeAgent" });
    const queued = await app.subs.background("alpha", "Queued job");
    app.fake.instanceList = app.fake.instanceList!.filter(i => i.id !== "local");
    open();
    assert.ok(await first.started);
    assert.equal(await queued.started, null);
    assert.equal(app.store.sub(queued.threadId)?.state, "stopped");
    await assert.rejects(app.subs.background("alpha", "Later"), /unavailable/);
    assert.equal(app.subs.instanceReport("alpha").bgProvider, null);
    assert.equal(app.fake.calls.some(call => call.kind === "start" && call.input.provider === "local"), false);
  });

  test("without a readable inventory only the implicit built-in default may start", async () => {
    app = makeApp();
    await boot(app);
    app.fake.instanceList = null;
    assert.equal(app.subs.startStatus("alpha"), "new ones and bg jobs start on claudeAgent");
    assert.ok(await (await app.subs.background("alpha", "Default job")).started);
    await assert.rejects(app.subs.background("alpha", "Explicit", null, "claudeAgent"), /verify/);
    app.store.updateAgent("alpha", { sub_provider: "claudeAgent" });
    await assert.rejects(app.subs.background("alpha", "Saved"), /unavailable/);
    assert.equal(app.subs.startStatus("alpha"), "new ones unavailable · bg jobs unavailable");
  });

  for (const running of [true, false]) {
    test(`an unavailable ${running ? "running" : "idle"} thread keeps its messages without blocking other queued jobs`, async () => {
      const { routes } = await projectProviders();
      const thread = await startSub(app, "alpha", { title: "Original", brief: "Hold", instance: "backup" });
      const prompt = app.fake.requestSecret(thread, { label: "Example" });
      assert.equal((await app.subs.send("alpha", thread, "Pending")).delivery, "held");
      app.fake.endPrompt(prompt, "declined");
      if (!running) app.fake.reply(thread, "Idle");
      routes.backup.enabled = false;
      const job = await app.subs.background("alpha", "Independent");
      const id = await job.started;
      assert.ok(id);
      assert.equal(app.fake.thread(id)?.selection?.instanceId, "spare");
      await app.subs.pump("alpha");
      assert.equal(app.store.queuedFor(thread), 1);
      assert.deepEqual(sentTo(app, thread), []);
      routes.backup.enabled = true;
      await app.subs.pump("alpha");
      assert.equal(app.store.queuedFor(thread), 0);
      assert.deepEqual(sentTo(app, thread), [running ? steeredSubText("Pending") : "Pending"]);
    });
  }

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
    const threadId = (await started.started)!;
    const call = app.fake.calls.find((c) => c.kind === "start" && c.input.title === "Новый экран");
    assert.ok(call && call.kind === "start");
    assert.equal(call.input.worktreeBase, "feature/x");
    assert.equal(call.input.branch, "crew/alpha/novyy-ekran-q1w2");
    assert.equal(call.input.model, "claude-opus-5-6");
    assert.equal(call.input.effort, "xhigh");
    assert.equal(call.input.message, "# Sub-agent of Alpha\n\nReport to Alpha only.\n\n## Your brief\n\nСделай экран входа.\n");
    app.agents.setProfile("alpha", "Кеша", "Строгий");
    const named = await app.subs.start("alpha", { title: "Второй экран", brief: "Сделай экран выхода." });
    await named.started;
    const second = app.fake.calls.find((c) => c.kind === "start" && c.input.title === "Второй экран");
    assert.ok(second && second.kind === "start");
    assert.equal(second.input.message, "# Sub-agent of Кеша\n\nReport to Кеша only.\n\n## Your brief\n\nСделай экран выхода.\n");
    assert.deepEqual([second.input.model, second.input.effort], ["claude-opus-5-6", "xhigh"]);
    const row = app.store.sub(threadId)!;
    assert.equal(row.state, "active");
    assert.equal(row.agent_id, "alpha");
    assert.equal(row.link, app.fake.link(threadId));
    assert.ok(app.store.recentMessages("alpha", 20).some((m) => m.kind === "notice" && m.body.text === "Sub-agent “Новый экран” started"));
  });

  test("start answers at once with an id that works in send, show, list and done before and after T3 has started the thread", async () => {
    app = makeApp();
    await boot(app);
    let open = () => {};
    app.fake.startGate = new Promise<void>((resolve) => (open = resolve));
    const started = await Promise.race([app.subs.start("alpha", { title: "Долгий старт", brief: "b" }), new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000))]);
    assert.ok(started, "start did not wait for T3");
    const id = started.threadId;
    assert.match(id, /^pending-[a-z0-9]{8}$/);
    assert.equal(app.fake.calls.filter((c) => c.kind === "start" && c.input.title === "Долгий старт").length, 1, "T3 start is under way");
    assert.equal(app.subs.statusOf(app.store.sub(id)!), "starting");
    assert.match(app.subs.show("alpha", id).text, /\n\(not started yet: starting\)$/);
    assert.equal(app.supervisor.subViews("alpha").find((view) => view.id === id)!.activity, "Starting");
    assert.equal((await app.subs.send("alpha", id, "и ещё")).delivery, "queued");
    const second = await app.subs.start("alpha", { title: "Второй", brief: "b" });
    open();
    await second.started;
    assert.deepEqual(
      app.fake.calls.filter((c) => c.kind === "start" && ["Долгий старт", "Второй"].includes(c.input.title)).map((c) => (c.kind === "start" ? c.input.title : "")),
      ["Долгий старт", "Второй"],
      "starts run one at a time in the order asked",
    );
    const real = (await started.started)!;
    assert.notEqual(real, id);
    assert.equal(app.subs.resolve("alpha", id).thread_id, real);
    assert.equal(app.store.sub(real)!.state, "active");
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, real), [steeredSubText("и ещё")], "a send held until the thread started goes into its first turn");
    assert.deepEqual(app.fake.runs(real).length, 1);
    assert.match(app.subs.show("alpha", id).text, /«Долгий старт»/);
    assert.equal(app.subs.mark("alpha", id, "done").thread_id, real);
  });

  test("a sub-agent stopped while T3 starts it stays stopped once the thread exists", async () => {
    app = makeApp();
    await boot(app);
    let open = () => {};
    app.fake.startGate = new Promise<void>((resolve) => (open = resolve));
    const started = await app.subs.start("alpha", { title: "Отменённый", brief: "b" });
    app.subs.mark("alpha", started.threadId, "stopped");
    open();
    const real = (await started.started)!;
    assert.equal(app.store.sub(real)!.state, "stopped");
    assert.equal(app.store.sub(real)!.link, app.fake.link(real));
  });

  test("start: --base wins, --no-worktree and worktrees:false start without a worktree", async () => {
    app = makeApp({ overrides: { gitHead: async () => assert.fail("must not ask git") } });
    await boot(app);
    await startSub(app, "alpha", { title: "A", brief: "b", base: "release/1" });
    await startSub(app, "alpha", { title: "B", brief: "b", noWorktree: true, model: "fable" });
    await startSub(app, "beta", { title: "C", brief: "b" });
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

  test("a T3 failure on start reaches the super agent as a sub-agent event, marks it stopped and drops what was queued for it", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    let open = () => {};
    app.fake.startGate = new Promise<void>((resolve) => (open = resolve));
    app.fake.failNextStart = "t3 thread start failed (exit 1): project not found";
    const started = await app.subs.start("alpha", { title: "Сломанный", brief: "b" });
    await app.subs.send("alpha", started.threadId, "потом это");
    open();
    assert.equal(await started.started, null);
    assert.equal(app.store.sub(started.threadId)!.state, "stopped");
    assert.equal(app.store.subQueue("alpha").length, 0);
    assert.equal(app.store.events("subagent-start-failed").length, 1);
    await app.agents.kick("alpha");
    assert.equal(
      sentTo(app, alpha).at(-1),
      `[Sub-agent ${started.threadId} «Сломанный» · start failed]\nIt did not start: T3 could not start the sub-agent: t3 thread start failed (exit 1): project not found\nCrew marked it stopped and dropped 1 message(s) queued for it. Start it again when T3 works again.`,
    );
  });

  test("crew bg: no worktree, the background model, a title from the text, the brief plus the background line; its first result is forwarded, then it is done and archived", async () => {
    app = makeApp({ env: { CREW_BG_MODEL: "claude-haiku-5-5" }, overrides: { gitHead: async () => assert.fail("must not ask git") } });
    const { alpha } = await boot(app);
    const job = "Проверь, что сборка на main зелёная, и скажи итог одной фразой.";
    const started = await app.subs.background("alpha", job);
    assert.match(started.threadId, /^pending-/);
    assert.equal(started.title, "Проверь, что сборка на main зелёная, и скажи…");
    const real = (await started.started)!;
    const call = app.fake.calls.find((c) => c.kind === "start" && c.input.title === started.title);
    assert.ok(call && call.kind === "start");
    assert.equal(call.input.worktreeBase, undefined);
    assert.equal(call.input.branch, undefined);
    assert.equal(call.input.model, "claude-haiku-5-5");
    assert.equal(call.input.effort, "high", "a background job starts on the background model at its effort, set explicitly");
    assert.deepEqual(app.store.events("subagent-start").map((e) => [(e.detail as { model: string }).model, (e.detail as { effort: string }).effort]), [["claude-haiku-5-5", "high"]]);
    assert.equal(call.input.message, `# Sub-agent of Alpha\n\nReport to Alpha only.\n\n## Your brief\n\n${job}\n\n${backgroundLine()}\n`);
    assert.equal(app.store.sub(real)!.bg, 1);
    app.fake.reply(real, "Сборка зелёная.");
    await app.supervisor.poll();
    await app.agents.kick("alpha");
    assert.equal(sentTo(app, alpha).at(-1), `[Sub-agent ${real} «${started.title}» · turn ended · completed]\nСборка зелёная.\n(Background job: Crew marked it done and archived its thread.)`);
    assert.equal(app.store.sub(real)!.state, "done");
    assert.ok(app.fake.thread(real)!.archivedAt);
    assert.equal(app.store.events("subagent-archived").length, 1);
    await assert.rejects(app.subs.background("alpha", "   "), /say what to do/);
  });

  test("a background job whose turn holds two answers hands over both and is then done", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const started = await app.subs.background("alpha", "Посчитай строки в server/");
    const real = (await started.started)!;
    app.fake.answer(real, "1200 строк.");
    app.fake.reply(real, "(silent)");
    await app.supervisor.poll();
    await app.agents.kick("alpha");
    assert.equal(sentTo(app, alpha).at(-1), `[Sub-agent ${real} «${started.title}» · turn ended · completed]\n1200 строк.\n(Background job: Crew marked it done and archived its thread.)`);
    assert.equal(app.store.sub(real)!.state, "done");
  });

  test("a background job that was sent more work stays open until its latest turn ends", async () => {
    app = makeApp();
    await boot(app);
    const real = (await (await app.subs.background("alpha", "Посчитай строки в server/")).started)!;
    app.fake.inject(real, "и в test/ тоже", "user");
    app.fake.reply(real, "1200 строк.");
    await app.supervisor.poll();
    assert.equal(app.store.sub(real)!.state, "active");
    assert.equal(app.fake.thread(real)!.archivedAt, null);
    app.fake.reply(real, "И 900 в test/.");
    await app.supervisor.poll();
    assert.equal(app.store.sub(real)!.state, "done");
    assert.ok(app.fake.thread(real)!.archivedAt);
  });

  test("a background job whose turn ends while its own background work still runs stays open until a turn ends without it", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const started = await app.subs.background("alpha", "Прогони e2e и скажи итог");
    const real = (await started.started)!;
    app.fake.reply(real, "Запустил e2e в фоне, жду.");
    app.fake.background.set(real, 1);
    await app.supervisor.poll();
    await app.agents.kick("alpha");
    assert.equal(sentTo(app, alpha).at(-1), `[Sub-agent ${real} «${started.title}» · turn ended · completed]\nЗапустил e2e в фоне, жду.`);
    assert.equal(app.store.sub(real)!.state, "active");
    assert.equal(app.fake.thread(real)!.archivedAt, null, "archiving would stop its Claude Code process and the e2e run with it");
    app.fake.background.set(real, 0);
    await app.fake.send(real, "Background command \"e2e\" completed (exit code 0)");
    app.fake.reply(real, "e2e зелёные.");
    await app.supervisor.poll();
    assert.equal(app.store.sub(real)!.state, "done");
    assert.ok(app.fake.thread(real)!.archivedAt);
  });

  test("a regular sub-agent is neither marked done nor archived when its turn ends", async () => {
    app = makeApp();
    await boot(app);
    const real = await startSub(app, "alpha", { title: "Обычный", brief: "b", noWorktree: true });
    app.fake.reply(real, "готово");
    await app.supervisor.poll();
    assert.equal(app.store.sub(real)!.state, "active");
    assert.equal(app.fake.thread(real)!.archivedAt, null);
  });

  test("resolve by unique prefix, send, show, done, stop", async () => {
    app = makeApp();
    await boot(app);
    const threadId = await startSub(app, "alpha", { title: "Тесты", brief: "b" });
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

  test("a message to a busy sub-agent goes into its running turn at once, marked as sent mid-turn; to an idle one it starts a turn; to one waiting on a T3 prompt Crew holds it and puts it into that turn once the prompt is answered", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const sub = await startSub(app, "alpha", { title: "Рассылка", brief: "b" });
    const first = app.fake.activeRun(sub)!.runId;
    assert.deepEqual(await app.subs.send("alpha", sub, "Поправка: шли по пятницам"), { threadId: sub, runId: first, delivery: "steered" });
    assert.deepEqual(app.fake.steered.map((s) => [s.threadId, s.into]), [[sub, first]]);
    assert.deepEqual(sentTo(app, sub), ["(sent while your turn was running: act on it in this turn, and answer in this turn's final text what it asks; it needs no confirmation. Tool calls just above that read \"The user doesn't want to take this action\" or \"interrupted\" were cut off by this delivery, refused by nobody: check what took effect, then repeat what is still needed)\nПоправка: шли по пятницам"]);
    assert.equal(app.fake.runs(sub).length, 1, "nothing waits behind the running turn");
    assert.deepEqual(app.store.events("subagent-steered").map((event) => event.detail), [{ threadId: sub, into: first }]);
    app.fake.reply(sub, "Сделал: по пятницам.");
    await app.supervisor.poll();
    await app.agents.kick("alpha");
    assert.deepEqual(sentTo(app, alpha).filter((text) => text.startsWith(`[Sub-agent ${sub}`)), [`[Sub-agent ${sub} «Рассылка» · turn ended · completed]\nСделал: по пятницам.`], "one turn, one report");
    const idle = await app.subs.send("alpha", sub, "Теперь тесты");
    assert.equal(idle.delivery, "delivered");
    assert.equal(sentTo(app, sub).at(-1), "Теперь тесты");
    assert.equal(app.fake.runs(sub).length, 2);
    const second = app.fake.activeRun(sub)!.runId;
    const prompt = app.fake.requestSecret(sub, { label: "API key" });
    const held = await app.subs.send("alpha", sub, "Ключ в 1Password");
    assert.deepEqual(held, { threadId: sub, runId: null, delivery: "held", heldFor: "a T3 prompt (secret_request)" });
    assert.equal((await app.subs.send("alpha", sub, "И проверь срок")).delivery, "held", "a later message keeps its place behind the held one");
    assert.equal(sentTo(app, sub).at(-1), "Теперь тесты", "a turn that waits on a T3 prompt takes nothing in, and T3 queues nothing behind it");
    assert.equal(app.fake.runs(sub).length, 2);
    assert.equal(app.subs.statusOf(app.store.sub(sub)!), "running, 2 messages held until its turn can take them");
    await app.supervisor.poll();
    await app.subs.idle("alpha");
    assert.equal(sentTo(app, sub).at(-1), "Теперь тесты", "still held while the prompt waits");
    app.fake.endPrompt(prompt, "saved");
    await app.supervisor.poll();
    await app.subs.idle("alpha");
    assert.equal(sentTo(app, sub).at(-1), `${CREW_MESSAGES.steeredSub}\nКлюч в 1Password\n\nИ проверь срок`);
    assert.deepEqual(app.fake.steered.at(-1)!.into, second, "into the turn that waited, as soon as it can take it");
    assert.equal(app.fake.runs(sub).length, 2);
    app.fake.answersFinish = true;
    await app.subs.send("alpha", sub, "И подпись");
    assert.match(sentTo(app, sub).at(-1)!, /it needs no confirmation\. A final text that stands finished above is delivered together with this turn's: do not repeat it\. Tool calls just above[^\n]*\)\nИ подпись$/, "where T3 lets a final text finish, the super agent gets it too");
    app.fake.answersFinish = false;
    assert.equal(app.store.queuedFor(sub), 0);
    assert.equal(app.subs.statusOf(app.store.sub(sub)!), "running");
    app.fake.requestSecret(sub, { label: "Token" });
    assert.equal((await app.subs.send("alpha", sub, "Отбой, токен не нужен")).delivery, "held");
    app.fake.interrupt(sub, "Stopped by the super agent");
    await app.supervisor.poll();
    await app.subs.idle("alpha");
    assert.equal(sentTo(app, sub).at(-1), "Отбой, токен не нужен", "once the turn has ended, a held message starts a turn of its own");
    assert.equal(app.fake.runs(sub).at(-1)!.status, "running");
    const third = app.fake.activeRun(sub)!.runId;
    const secret = app.fake.requestSecret(sub, { label: "Token 2" });
    assert.equal((await app.subs.send("alpha", sub, "Ещё одно")).delivery, "held");
    app.fake.endPrompt(secret, "saved");
    app.fake.dbError = "database is locked";
    await app.subs.pump("alpha");
    app.fake.dbError = null;
    assert.equal(sentTo(app, sub).at(-1), "Отбой, токен не нужен", "while T3 cannot be read the message stays held instead of going into T3's queue");
    await app.supervisor.poll();
    await app.subs.idle("alpha");
    assert.equal(sentTo(app, sub).at(-1), `${CREW_MESSAGES.steeredSub}\nЕщё одно`);
    assert.equal(app.fake.steered.at(-1)!.into, third);
    app.fake.requestSecret(sub, { label: "Token 3" });
    app.subs.mark("alpha", sub, "stopped");
    assert.equal((await app.subs.send("alpha", sub, "Ключ в 1Password, продолжай")).delivery, "waiting", "a stopped sub-agent's message is not held, where the queue pump would drop it");
    assert.equal(sentTo(app, sub).at(-1), "Ключ в 1Password, продолжай");
    assert.equal(app.store.sub(sub)!.state, "active");
    assert.equal(app.store.queuedFor(sub), 0);
  });

  test("a message to a sub-agent whose running turn has a T3-queued run behind it goes into that turn, and the sub-agent shows that turn's status and activity", async () => {
    app = makeApp();
    await boot(app);
    const sub = await startSub(app, "alpha", { title: "Стратегия", brief: "b" });
    const running = app.fake.activeRun(sub)!.runId;
    app.fake.inject(sub, "Delegated task node:delegated-task:x (offline simulator) [completed]:\nСимулятор готов.");
    const queued = app.fake.runs(sub).at(-1)!;
    assert.equal(queued.status, "queued", "T3 queued the delegated task's result behind the running turn");
    const sent = await app.subs.send("alpha", sub, "FYI: общий симулятор делает другой агент");
    assert.deepEqual(sent, { threadId: sub, runId: running, delivery: "steered" });
    assert.deepEqual(app.fake.steered.map((s) => s.into), [running]);
    assert.equal(sentTo(app, sub).at(-1), `${CREW_MESSAGES.steeredSub}\nFYI: общий симулятор делает другой агент`);
    assert.equal(app.fake.runs(sub).length, 2, "nothing more waits behind the turn");
    assert.deepEqual(app.store.events("subagent-send-waiting"), []);
    app.fake.narrate(sub, "Переписываю выбор цели у центра");
    await app.supervisor.poll();
    const row = app.store.sub(sub)!;
    assert.equal(row.last_run_id, running);
    assert.equal(row.last_run_status, "running");
    assert.equal(row.activity_text, "Переписываю выбор цели у центра", "the running turn's activity, not the queued run's");
    assert.equal(app.subs.statusOf(row), "running");
  });

  test("T3's placeholder for a message steered while a sub-agent's turn starts is closed quietly: the sub-agent still shows running and reports its turn once", async () => {
    app = makeApp();
    app.fake.steerPlaceholder = true;
    const { alpha } = await boot(app);
    const sub = await startSub(app, "alpha", { title: "Старт", brief: "b" });
    const first = app.fake.activeRun(sub)!.runId;
    assert.equal((await app.subs.send("alpha", sub, "и ещё")).delivery, "steered");
    assert.equal(app.fake.runs(sub).at(-1)!.status, "cancelled");
    await app.supervisor.poll();
    await app.agents.kick("alpha");
    assert.equal(app.subs.statusOf(app.store.sub(sub)!), "running");
    assert.equal(app.store.sub(sub)!.last_run_id, first);
    assert.deepEqual(sentTo(app, alpha).filter((text) => text.startsWith(`[Sub-agent ${sub}`)), [], "the placeholder is no turn of its own");
    app.fake.reply(sub, "Готово.");
    await app.supervisor.poll();
    await app.agents.kick("alpha");
    assert.deepEqual(sentTo(app, alpha).filter((text) => text.startsWith(`[Sub-agent ${sub}`)), [`[Sub-agent ${sub} «Старт» · turn ended · completed]\nГотово.`]);
  });

  test("a send to a sub-agent over the context limit is refused with advice to start a fresh one; --force sends it, and at the limit it goes", async () => {
    app = makeApp();
    await boot(app);
    const threadId = await startSub(app, "alpha", { title: "Звонки", brief: "b", task: "calls" });
    app.fake.reply(threadId, "Готово.");
    app.fake.setTokens(threadId, 864_000);
    await assert.rejects(
      app.subs.send("alpha", threadId, "Новая задача: паузы режут фразу"),
      (error: Error) => {
        assert.match(error.message, new RegExp(`^Not sent: ${threadId} «Звонки» holds 864k tokens of context \\(over 400k\\)`));
        assert.match(error.message, /start a fresh sub-agent: crew sub start --title "<title>" --task calls/);
        assert.match(error.message, new RegExp(`send it again with --force: crew sub send --force ${threadId}`));
        return true;
      },
    );
    assert.deepEqual(sentTo(app, threadId), [], "nothing reached the sub-agent");
    assert.deepEqual(app.store.events("subagent-send-refused").map((event) => event.detail), [{ threadId, tokens: 864_000, max: 400_000 }]);
    assert.equal((await app.subs.send("alpha", threadId, "Ответ на твой вопрос: да", true)).delivery, "delivered");
    app.fake.reply(threadId, "Принято.");
    app.fake.setTokens(threadId, 400_000);
    assert.equal((await app.subs.send("alpha", threadId, "И ещё мелочь")).delivery, "delivered");
    assert.deepEqual(sentTo(app, threadId), ["Ответ на твой вопрос: да", "И ещё мелочь"]);
  });

  describe("a local tool's message to a sub-agent (crew notify --sub)", () => {
    const CI = { from: "build watcher", re: "job-7" };
    const HEAD = "(From local tools, handed to you by Crew: the header of each names the tool. These are not the words of Alpha or Andrei, and no tool reads an answer.)";
    const block = (text: string, tool: { from: string; re: string | null } = CI) => `[${tool.from}${tool.re ? ` · re ${tool.re}` : ""}]\n${text}`;
    const tell = (id: string, text: string, tool: { from: string; re: string | null } = CI) => app.subs.notify("alpha", id, tool, text);
    const poll = async () => {
      await app.supervisor.poll();
      await app.subs.idle("alpha");
      await app.agents.kick("alpha");
    };
    const events = (thread: string) => sentTo(app, thread).flatMap((text) => text.split(/\n\n(?=\[)/)).filter((text) => text.includes("\n(This was for "));

    test("it starts an idle sub-agent's turn and goes into a running one, marked as a tool's words; a burst is one delivery, and the next waits until a minute after the last; the super agent hears nothing", async () => {
      app = makeApp();
      const { alpha } = await boot(app);
      const sub = await startSub(app, "alpha", { title: "Конвейер", brief: "b" });
      app.fake.reply(sub, "Жду событий.");
      await poll();
      app.fake.reply(alpha, "(silent)");
      await poll();
      const before = sentTo(app, alpha).length;
      assert.deepEqual(await tell(sub, "Сборка упала"), { to: "sub", threadId: sub, delivery: "delivered" });
      assert.equal(sentTo(app, sub).at(-1), `${HEAD}\n${block("Сборка упала")}`);
      const turn = app.fake.activeRun(sub)!.runId;
      for (const [text, tool] of [["раз", CI], ["два", { from: "deploy", re: null }], ["три", CI]] as const) assert.deepEqual(await tell(sub, text, tool), { to: "sub", threadId: sub, delivery: "held", heldFor: "its running turn", hold: "collecting" });
      await poll();
      assert.equal(app.fake.steered.length, 0, "the burst is still being collected");
      app.clock.advance(5_000);
      await poll();
      assert.deepEqual(app.fake.steered, [{ threadId: sub, message: `${CREW_MESSAGES.steeredTools}\n${HEAD}\n${block("раз")}\n\n${block("два", { from: "deploy", re: null })}\n\n${block("три")}`, into: turn }], "one delivery cuts tool calls off once");
      app.clock.advance(10_000);
      await tell(sub, "четыре");
      app.clock.advance(20_000);
      await tell(sub, "пять");
      await poll();
      assert.equal(app.fake.steered.length, 1);
      app.clock.advance(30_000);
      await poll();
      assert.deepEqual(app.fake.steered.slice(1).map((s) => s.message), [`${CREW_MESSAGES.steeredTools}\n${HEAD}\n${block("четыре")}\n\n${block("пять")}`]);
      assert.equal(app.store.queuedFor(sub), 0);
      assert.equal(app.fake.activeRun(sub)!.runId, turn);
      assert.equal(sentTo(app, alpha).length, before);
    });

    test("held ones go with the super agent's next message, after its words; a turn that waits on a T3 prompt gets them once it is answered; a turn's end starts a new one with them", async () => {
      app = makeApp();
      await boot(app);
      const sub = await startSub(app, "alpha", { title: "Конвейер", brief: "b" });
      await tell(sub, "Сборка упала");
      assert.equal((await app.subs.send("alpha", sub, "Остановись")).delivery, "steered");
      assert.equal(sentTo(app, sub).at(-1), `${steeredSubText("Остановись")}\n\n${HEAD}\n${block("Сборка упала")}`);
      app.clock.advance(60_000);
      const prompt = app.fake.requestSecret(sub, { label: "Token" });
      assert.deepEqual(await tell(sub, "Ключ просрочен"), { to: "sub", threadId: sub, delivery: "held", heldFor: "a T3 prompt (secret_request)" });
      app.clock.advance(60_000);
      await poll();
      assert.equal(app.store.queuedFor(sub), 1);
      app.fake.endPrompt(prompt, "saved");
      await poll();
      assert.equal(sentTo(app, sub).at(-1), `${CREW_MESSAGES.steeredTools}\n${HEAD}\n${block("Ключ просрочен")}`);
      await tell(sub, "Сборка прошла");
      app.fake.reply(sub, "Готово.");
      await poll();
      assert.equal(sentTo(app, sub).at(-1), `${HEAD}\n${block("Сборка прошла")}`);
      assert.equal(app.fake.runs(sub).length, 2);
      app.fake.reply(sub, "Готово.");
      await poll();
      const both = await Promise.all([tell(sub, "раз"), tell(sub, "два")]);
      assert.deepEqual(both.map((sent) => sent.to === "sub" && sent.delivery), ["delivered", "delivered"]);
      assert.equal(sentTo(app, sub).at(-1), `${HEAD}\n${block("раз")}\n\n${block("два")}`, "two at once start one turn");
      assert.equal(app.fake.runs(sub).length, 3);
    });

    test("what a sub-agent cannot take goes to the super agent, with the reason", async () => {
      app = makeApp();
      const { alpha } = await boot(app);
      const start = async (title: string) => {
        const id = await startSub(app, "alpha", { title, brief: "b" });
        app.fake.reply(id, "Готово.");
        return id;
      };
      const [done, stopped, archived, huge, limited] = [await start("Готов"), await start("Стоп"), await start("Архив"), await start("Большой"), await start("Лимит")];
      const foreign = await startSub(app, "beta", { title: "Чужой", brief: "b" });
      const linked = app.fake.createThread({ title: "Чужой тред", projectRoot: app.agents.config("alpha").projectRoot });
      app.subs.link("alpha", linked);
      await poll();
      app.subs.mark("alpha", done, "done");
      app.subs.mark("alpha", stopped, "stopped");
      await app.fake.archive(archived);
      app.fake.setTokens(huge, 400_001);
      await app.subs.send("alpha", limited, "Продолжай");
      app.fake.hitLimit(limited, "2026-12-01T12:00:00.000Z");
      await poll();
      const alone = await startSub(app, "alpha", { title: "Второй архив", brief: "b" });
      await app.fake.archive(alone);
      const cases: [string, string, string][] = [
        [done, `your sub-agent ${done} «Готов»`, "it is marked done"],
        [stopped, `your sub-agent ${stopped} «Стоп»`, "it is marked stopped"],
        [archived, `your sub-agent ${archived} «Архив»`, "it is marked stopped"],
        [alone, `your sub-agent ${alone} «Второй архив»`, "its T3 thread is archived"],
        [huge, `your sub-agent ${huge} «Большой»`, "its context holds 400k tokens, over the 400k up to which it takes new messages"],
        [linked, `the linked thread ${linked} «Чужой тред»`, "Crew only follows it and never writes to it"],
        [foreign, `sub-agent ${foreign}`, "it belongs to Beta, not to you"],
        ["no-such-id", "sub-agent no-such-id", "you have no sub-agent with this id"],
        ["", "a sub-agent", "no sub-agent id was given"],
      ];
      for (const [id, who, why] of cases) {
        const sent = await tell(id, `для ${who}`);
        assert.equal(sent.to === "agent" && sent.why, why, who);
      }
      const paused = await tell(limited, "после лимита");
      assert.match(paused.to === "agent" ? paused.why : "", /^it is paused by the usage limit until \w{3} 2026-12-01 \d\d:\d\d$/);
      while (app.fake.activeRun(alpha)) {
        app.fake.reply(alpha, "(silent)");
        await poll();
      }
      assert.deepEqual(events(alpha), [...cases.map(([, who, why]) => `[build watcher · re job-7]\n(This was for ${who}, which did not get it: ${why}.)\nдля ${who}`), `[build watcher · re job-7]\n(This was for your sub-agent ${limited} «Лимит», which did not get it: ${paused.to === "agent" ? paused.why : ""}.)\nпосле лимита`]);
      assert.equal(app.store.outboxSize("alpha"), 0);
    });

    test("one already held is not lost either: its sub-agent is marked done, does not start, or is stopped by the usage limit, or T3 keeps refusing it", async () => {
      app = makeApp();
      const { alpha } = await boot(app);
      const quiet = async () => {
        await poll();
        while (app.fake.activeRun(alpha)) {
          app.fake.reply(alpha, "(silent)");
          await poll();
        }
      };
      const closed = await startSub(app, "alpha", { title: "Закрыт", brief: "b" });
      await tell(closed, "раз");
      app.subs.mark("alpha", closed, "done");
      await quiet();
      assert.deepEqual(events(alpha), [`${block(`(This was for your sub-agent ${closed} «Закрыт», which did not get it: it was marked done before Crew could deliver it.)`)}\nраз`]);

      const limited = await startSub(app, "alpha", { title: "Лимит", brief: "b" });
      await tell(limited, "два");
      app.fake.hitLimit(limited, "2026-12-01T12:00:00.000Z");
      assert.deepEqual(await tell(limited, "три"), { to: "sub", threadId: limited, delivery: "held", heldFor: "its last turn, which was just stopped", hold: "stopped" });
      await quiet();
      await quiet();
      assert.deepEqual(events(alpha).slice(1).map((text) => text.split("\n").at(-1)), ["два", "три"]);
      assert.match(events(alpha)[1]!, /did not get it: it is paused by the usage limit until /);
      assert.deepEqual(sentTo(app, limited), [], "nothing was sent into the reached limit");

      app.fake.failNextStart = "worktree exists";
      const unborn = await app.subs.start("alpha", { title: "Не начал", brief: "b" });
      assert.deepEqual(await tell(unborn.threadId, "четыре"), { to: "sub", threadId: unborn.threadId, delivery: "queued" });
      await unborn.started;
      await quiet();
      assert.equal(events(alpha).at(-1), `${block(`(This was for your sub-agent ${unborn.threadId} «Не начал», which did not get it: it did not start.)`)}\nчетыре`);

      const refused = await startSub(app, "alpha", { title: "Отказ", brief: "b" });
      app.fake.reply(refused, "Жду.");
      await quiet();
      const count = events(alpha).length;
      const tries = () => app.store.events("send-failed", 1000).length;
      app.fake.failNextSend = "socket closed";
      assert.deepEqual(await tell(refused, "пять"), { to: "sub", threadId: refused, delivery: "held", heldFor: "T3, which did not accept it", hold: "refused" });
      const failed = tries();
      await poll();
      assert.equal(tries(), failed, "no new try at once");
      app.clock.advance(15_000);
      await poll();
      assert.equal(sentTo(app, refused).at(-1), `${HEAD}\n${block("пять")}`, "a short refusal is tried again");
      app.fake.reply(refused, "Принял.");
      await quiet();
      const stuck = await startSub(app, "alpha", { title: "Занят", brief: "b" });
      const prompt = app.fake.requestSecret(stuck, { label: "Token" });
      await app.subs.send("alpha", stuck, "Ключ в сейфе");
      app.fake.endPrompt(prompt, "saved");
      app.fake.failNextSend = "socket closed";
      assert.deepEqual(await tell(stuck, "семь"), { to: "sub", threadId: stuck, delivery: "held", heldFor: "T3, which did not accept it", hold: "refused" }, "Crew keeps it, so the tool must not be told that it failed");
      await poll();
      assert.equal(sentTo(app, stuck).at(-1), `${steeredSubText("Ключ в сейфе")}\n\n${HEAD}\n${block("семь")}`);
      for (let minute = 0; minute <= 10; minute += 1) {
        app.fake.failNextSend = "socket closed";
        if (minute === 0) await tell(refused, "шесть");
        else await app.subs.pump("alpha");
        app.fake.failNextSend = null;
        app.clock.advance(60_000);
      }
      await quiet();
      assert.deepEqual(events(alpha).slice(count), [`${block(`(This was for your sub-agent ${refused} «Отказ», which did not get it: T3 has not accepted it for 10 minutes (T3 did not accept the message: socket closed).)`)}\nшесть`]);
      assert.equal(app.store.queuedFor(refused), 0);
    });

    test("a paused sub-agent's lost login sends it to the super agent; a held message survives a restart of Crew", async () => {
      app = makeApp();
      await boot(app);
      const sub = await startSub(app, "alpha", { title: "Конвейер", brief: "b" });
      await tell(sub, "Сборка упала");
      const { fx, fake, clock } = app;
      await app.stop();
      app = makeApp({ fx, fake, clock });
      clock.advance(5_000);
      await poll();
      assert.equal(sentTo(app, sub).at(-1), `${CREW_MESSAGES.steeredTools}\n${HEAD}\n${block("Сборка упала")}`);
      const run = app.fake.latestRun(sub)!;
      app.fake.reply(sub, "Готово.");
      await poll();
      app.limits.pauseLogin({ agentId: "alpha", threadId: sub, kind: "sub", run, login: "/home/x" });
      const sent = await tell(sub, "Сборка прошла");
      assert.equal(sent.to === "agent" && sent.why, "it is paused, as its Claude login is lost");
    });
  });

  test("crew sub done and stop remove a finished sub-agent's worktree through git when it is safe, report what was kept and why, and a sub-agent whose worktree is gone takes no more work", async () => {
    const calls: { projectRoot: string; path: string; bases: string[]; unmerged?: boolean }[] = [];
    const outcomes = new Map<string, Awaited<ReturnType<CloseWorktree>>>();
    const closer: CloseWorktree = async (input) => {
      calls.push(input);
      return outcomes.get(input.path) ?? { removed: true };
    };
    app = makeApp({ overrides: { closeWorktree: closer } });
    const { alpha } = await boot(app);
    const port = await app.listen();
    const cli = async (command: string, body: object) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/cli/${command}`, {
        method: "POST",
        headers: { authorization: `Bearer ${app.token}`, "x-crew-thread": alpha, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return ((await response.json()) as { text?: string; error?: string }).text ?? "";
    };
    const done = await startSub(app, "alpha", { title: "Готовый", brief: "b" });
    const path = app.fake.thread(done)!.worktreePath!;
    const branch = app.store.sub(done)!.branch!;
    assert.equal(app.store.sub(done)!.base, "main", "the base is kept with the sub-agent");
    assert.equal(await cli("sub/done", { id: done }), `${done} marked done\nworktree kept: ${path}: its thread is still running in T3. Run crew sub done ${done} again once it has stopped.`);
    assert.equal(calls.length, 0, "a running thread's worktree is not touched");
    app.fake.reply(done, "Готово.");
    assert.equal(await cli("sub/done", { id: done }), `${done} marked done\nworktree removed: ${path} (branch ${branch} kept)`);
    assert.deepEqual(calls, [{ projectRoot: app.store.sub(done)!.project_root, path, bases: ["main", "main"] }]);
    assert.ok(app.store.sub(done)!.worktree_removed_at);
    assert.deepEqual(app.store.events("worktree-removed").map((event) => event.detail), [{ threadId: done, path, branch }]);
    await assert.rejects(app.subs.send("alpha", done, "ещё одно", true), /is closed and its worktree was removed, so it cannot work again\. Start a fresh sub-agent/);
    assert.deepEqual(sentTo(app, done), []);
    assert.equal(await cli("sub/done", { id: done }), `${done} marked done`, "nothing more to remove");

    const kept = await startSub(app, "alpha", { title: "Недоделанный", brief: "b" });
    const keptPath = app.fake.thread(kept)!.worktreePath!;
    outcomes.set(keptPath, { removed: false, reason: "2 commits not in main" });
    app.fake.reply(kept, "Остановился.");
    assert.equal(await cli("sub/stop", { id: kept }), `${kept} marked stopped\nworktree kept, nothing deleted: ${keptPath}: 2 commits not in main. Merge or drop that work first if it is not needed, then run crew sub stop ${kept} again to remove it.`);
    assert.equal(app.store.sub(kept)!.worktree_removed_at, null);
    assert.deepEqual(app.store.events("worktree-kept").map((event) => (event.detail as { reason: string }).reason).sort(), ["2 commits not in main", "still running"]);
    assert.equal((await app.subs.send("alpha", kept, "доделай")).delivery, "delivered", "a kept worktree can still take work");
    assert.match(await cli("sub/stop", { id: kept, unmerged: true }), /its thread is still running in T3\. Run crew sub stop \S+ --unmerged again once it has stopped\.$/);
    assert.equal(calls.length, 2, "a running thread's worktree is not touched, whatever was asked");
    app.fake.reply(kept, "Доделал.");
    outcomes.set(keptPath, { removed: false, reason: "2 commits not in main", onlyUnmerged: true });
    assert.equal(
      await cli("sub/stop", { id: kept }),
      `${kept} marked stopped\nworktree kept, nothing deleted: ${keptPath}: 2 commits not in main. Merge that work and run crew sub stop ${kept} again, or, once Andrei has agreed to leave it unmerged, run crew sub stop ${kept} --unmerged: the worktree goes, the branch stays.`,
    );
    assert.equal(calls.at(-1)!.unmerged, undefined);
    outcomes.delete(keptPath);
    assert.equal(await cli("sub/stop", { id: kept, unmerged: true }), `${kept} marked stopped\nworktree removed: ${keptPath} (branch ${app.store.sub(kept)!.branch} kept)`);
    assert.equal(calls.at(-1)!.unmerged, true);
    assert.equal((app.store.events("worktree-removed").find((event) => (event.detail as { threadId: string }).threadId === kept)!.detail as { unmerged?: boolean }).unmerged, true);

    const plain = await startSub(app, "alpha", { title: "Без worktree", brief: "b", noWorktree: true });
    app.fake.reply(plain, "Готово.");
    assert.equal(await cli("sub/done", { id: plain }), `${plain} marked done`);
    assert.equal(calls.length, 4);
  });

  test("show cuts long messages at 1500 characters", async () => {
    app = makeApp();
    await boot(app);
    const threadId = await startSub(app, "alpha", { title: "Длинный", brief: "b" });
    app.fake.reply(threadId, "я".repeat(3000));
    const shown = app.subs.show("alpha", threadId, 1);
    assert.equal(shown.text.split("\n")[2]!.length, 1501);
  });

  test("listed shows active first and at most 10 finished", async () => {
    app = makeApp();
    await boot(app);
    for (let i = 0; i < 12; i += 1) {
      const threadId = await startSub(app, "alpha", { title: `old ${i}`, brief: "b" });
      app.subs.mark("alpha", threadId, "done");
    }
    await startSub(app, "alpha", { title: "live", brief: "b" });
    const listed = app.subs.listed("alpha");
    assert.equal(listed[0]!.title, "live");
    assert.equal(listed.length, 11);
  });
});
