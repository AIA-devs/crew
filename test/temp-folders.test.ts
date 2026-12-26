import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { unsavedGit } from "../server/gitCopies.ts";
import { claudeTempRoot, TEMP_KEEP_MS, tempFolderName } from "../server/tempFolders.ts";
import { boot, makeApp, startSub, type TestApp, tempDir } from "./helpers.ts";

const HOUR = 60 * 60 * 1000;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

function commit(cwd: string, file: string, text = `${file}\n`): string {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "-m", file);
  return git(cwd, "rev-parse", "HEAD");
}

function repository(path: string): string {
  mkdirSync(path);
  git(path, "init", "-q", "-b", "main");
  commit(path, "a.txt");
  return path;
}

describe("Claude Code's temporary folder of a path", () => {
  test("every character that is not a letter or a digit becomes a dash; a path whose name Claude Code would shorten, and one that is not plain, has none", () => {
    assert.equal(tempFolderName("/home/o/.t3/worktrees/heartbit/crew-heartbit-Экран-0a1b"), "-home-o--t3-worktrees-heartbit-crew-heartbit-------0a1b");
    assert.equal(tempFolderName(`/${"a".repeat(199)}`), `-${"a".repeat(199)}`);
    assert.equal(tempFolderName(`/${"a".repeat(200)}`), null);
    for (const path of ["relative/path", "", "/a/../b", "/a/"]) assert.equal(tempFolderName(path), null, path);
  });

  test("the root is claude-<uid> in CLAUDE_CODE_TMPDIR, else in the system's temp folder", () => {
    const own = `claude-${process.getuid!()}`;
    assert.equal(claudeTempRoot({}), join(tmpdir(), own));
    assert.equal(claudeTempRoot({ CLAUDE_CODE_TMPDIR: "/data/tmp" }), `/data/tmp/${own}`);
    assert.equal(claudeTempRoot({ CLAUDE_CODE_TMPDIR: "tmp" }), null);
  });
});

describe("TempFolders", () => {
  let app: TestApp;
  let dir: string;
  let root: string;
  const processes: ChildProcess[] = [];

  afterEach(async () => {
    for (const child of processes.splice(0)) child.kill("SIGKILL");
    await app?.cleanup();
  });

  async function open(): Promise<void> {
    dir = realpathSync(tempDir());
    root = join(dir, "claude-tmp");
    mkdirSync(root);
    app = makeApp({ overrides: { tempRoot: root, closeWorktree: async () => ({ removed: true }) } });
    await boot(app);
  }

  function fill(path: string): string {
    const folder = join(root, tempFolderName(path)!);
    mkdirSync(join(folder, "session/scratchpad"), { recursive: true });
    writeFileSync(join(folder, "session/scratchpad/shot.png"), Buffer.alloc(100_000, 1));
    return folder;
  }

  async function closed(name: string): Promise<{ id: string; worktree: string; folder: string }> {
    const id = await startSub(app, "alpha", { title: name, brief: "b" });
    const worktree = join(dir, "worktrees", name);
    mkdirSync(join(dir, "worktrees"), { recursive: true });
    app.fake.threads.get(id)!.worktreePath = worktree;
    app.fake.reply(id, "Готово.");
    await app.subs.closeWorktree(app.subs.mark("alpha", id, "done"));
    return { id, worktree, folder: fill(worktree) };
  }

  const events = (kind: string) => app.store.events(kind).map((event) => event.detail as Record<string, unknown>);

  async function keptBecause(folder: string, reason: RegExp): Promise<void> {
    await app.tempFolders.kick();
    assert.ok(existsSync(join(folder, "session/scratchpad/shot.png")), `kept: ${reason}`);
    const told = events("temp-folder-kept").filter((detail) => detail.path === folder && reason.test(String(detail.reason)));
    assert.equal(told.length, 1, `one event for ${reason}: ${JSON.stringify(events("temp-folder-kept"))}`);
  }

  async function goes(folder: string): Promise<void> {
    await app.tempFolders.kick();
    assert.equal(existsSync(folder), false, `removed once nothing speaks against it: ${JSON.stringify(events("temp-folder-kept"))}`);
  }

  function hold(command: string, args: string[], cwd: string): Promise<ChildProcess> {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "ignore"] });
    processes.push(child);
    return new Promise((done, fail) => {
      child.once("error", fail);
      child.stdout!.once("data", () => done(child));
    });
  }

  async function end(child: ChildProcess): Promise<void> {
    const gone = new Promise((done) => child.once("exit", done));
    child.kill("SIGKILL");
    await gone;
  }

  test("goes three days after the worktree went, not before, also after a restart of Crew, with its path and size in the log; everything beside it stays", async () => {
    await open();
    const { id, worktree, folder } = await closed("wt-1");
    const outside = join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    symlinkSync(outside, join(folder, "session/link"));
    const beside = [`${worktree}-2`, `${worktree}/ios`, "/home/o/.t3/worktrees/alpha/crew-alpha-other-0a1b"].map(fill);
    app.clock.advance(TEMP_KEEP_MS - HOUR);
    await app.tempFolders.kick();
    assert.ok(existsSync(folder));
    assert.deepEqual([events("temp-folder-removed"), events("temp-folder-kept")], [[], []]);

    await app.stop();
    app.clock.advance(HOUR);
    app = makeApp({ fx: app.fx, clock: app.clock, fake: app.fake, overrides: { tempRoot: root } });
    await goes(folder);
    const [removed, ...more] = events("temp-folder-removed");
    assert.deepEqual(more, []);
    assert.deepEqual({ ...removed, bytes: 0 }, { threadId: id, path: folder, worktree, bytes: 0 });
    assert.ok(Number(removed!.bytes) >= 100_000 && Number(removed!.bytes) < 200_000, String(removed!.bytes));
    assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "keep");
    assert.deepEqual(readdirSync(root).sort(), beside.map((path) => basename(path)).sort());
  });

  test("stays while the worktree exists again, a process uses it, or its thread, a sub-agent of it or another thread works there", async () => {
    await open();
    const { id, worktree, folder } = await closed("wt-2");
    app.clock.advance(TEMP_KEEP_MS);

    mkdirSync(worktree);
    await keptBecause(folder, /worktree exists again/);
    await keptBecause(folder, /worktree exists again/);
    rmSync(worktree, { recursive: true });

    const inside = await hold("sh", ["-c", "echo ready; exec sleep 60"], join(folder, "session"));
    await keptBecause(folder, new RegExp(`process ${inside.pid} uses it`));
    await end(inside);
    const reader = await hold("sh", ["-c", `exec 3<'${join(folder, "session/scratchpad/shot.png")}'; cd /; echo ready; exec sleep 60`], dir);
    await keptBecause(folder, new RegExp(`process ${reader.pid} uses it`));
    await end(reader);

    app.fake.inject(id, "ещё вопрос");
    await keptBecause(folder, new RegExp(`T3 thread ${id} is still running`));
    app.fake.reply(id, "Ответ.");

    const child = app.fake.createThread({ title: "helper", worktreePath: worktree, parentThreadId: id, rootThreadId: id });
    app.fake.inject(child, "work");
    await keptBecause(folder, new RegExp(`T3 thread ${child} is still running`));
    app.fake.reply(child, "done");

    const other = app.fake.createThread({ title: "by hand", worktreePath: worktree });
    await keptBecause(folder, new RegExp(`T3 thread ${other} works in the same folder`));
    app.fake.forget(other);

    app.fake.dbError = "locked";
    await keptBecause(folder, /could not be checked: T3 database: locked/);
    app.fake.dbError = null;

    await goes(folder);
  });

  test("stays when the sub-agent is active, linked, had no worktree or kept it, and when the folder is a project's", async () => {
    await open();
    const { id, worktree, folder } = await closed("wt-3");
    const plain = await startSub(app, "alpha", { title: "Без worktree", brief: "b", noWorktree: true });
    app.fake.reply(plain, "Готово.");
    await app.subs.closeWorktree(app.subs.mark("alpha", plain, "done"));
    const project = fill(app.store.sub(plain)!.project_root);
    const open2 = await closed("wt-4");
    app.store.updateSub(open2.id, { worktree_removed_at: null });
    app.clock.advance(TEMP_KEEP_MS);

    app.store.updateSub(id, { state: "active" });
    await app.tempFolders.kick();
    assert.ok(existsSync(folder));
    app.store.updateSub(id, { state: "done", linked: 1 });
    await app.tempFolders.kick();
    assert.ok(existsSync(folder));
    app.store.updateSub(id, { linked: 0, project_root: worktree });
    await keptBecause(folder, /belongs to a project folder/);
    app.store.updateSub(id, { project_root: app.fx.dir });

    await goes(folder);
    assert.ok(existsSync(project) && existsSync(open2.folder));
  });

  test("never goes through a symlink, neither the folder nor the root, and a missing root is no error", async () => {
    await open();
    const { folder } = await closed("wt-5");
    app.clock.advance(TEMP_KEEP_MS);
    const real = join(dir, "real");
    renameSync(folder, real);
    symlinkSync(real, folder);
    await app.tempFolders.kick();
    assert.ok(existsSync(join(real, "session/scratchpad/shot.png")));
    assert.match(String(events("temp-folder-kept")[0]!.reason), /not a folder of this user/);
    rmSync(folder);
    renameSync(real, folder);

    const moved = join(dir, "moved");
    renameSync(root, moved);
    await app.tempFolders.kick();
    symlinkSync(moved, root);
    await app.tempFolders.kick();
    assert.ok(existsSync(join(moved, basename(folder), "session/scratchpad/shot.png")));
    assert.deepEqual([events("temp-folder-removed"), events("temp-folders-failed")], [[], []]);
    rmSync(root);
    renameSync(moved, root);
    await goes(folder);
  });

  test("a linked worktree keeps it while it has an uncommitted change or commits no branch holds; one that is clean and on a branch does not, and the repository forgets the worktrees that went with the folder, and only those", async () => {
    await open();
    const { folder } = await closed("wt-6");
    app.clock.advance(TEMP_KEEP_MS);
    const repo = repository(join(dir, "repo"));
    const scratch = join(folder, "session/scratchpad");
    const work = join(scratch, "work");
    const loose = join(scratch, "loose");
    git(repo, "worktree", "add", "-q", "-b", "topic", work);
    git(repo, "worktree", "add", "-q", "--detach", loose);
    git(repo, "worktree", "add", "-q", "-b", "elsewhere", join(dir, "elsewhere"));
    rmSync(join(dir, "elsewhere"), { recursive: true });
    commit(work, "b.txt");

    writeFileSync(join(work, "draft.txt"), "draft\n");
    await keptBecause(folder, /saved nowhere else: session\/scratchpad\/work \(1 uncommitted change\)$/);
    rmSync(join(work, "draft.txt"));
    rmSync(join(work, "a.txt"));
    await keptBecause(folder, /work \(1 uncommitted change\)$/);
    git(work, "checkout", "-q", "a.txt");

    commit(loose, "c.txt");
    commit(loose, "d.txt");
    writeFileSync(join(loose, "a.txt"), "changed\n");
    await keptBecause(folder, /saved nowhere else: session\/scratchpad\/loose \(1 uncommitted change, 2 commits on no branch\)$/);
    git(loose, "checkout", "-q", "a.txt");
    await keptBecause(folder, /loose \(2 commits on no branch\)$/);
    git(loose, "branch", "saved");

    await goes(folder);
    assert.deepEqual(git(repo, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")), [`worktree ${repo}`, `worktree ${join(dir, "elsewhere")}`]);
    git(repo, "branch", "-D", "topic");
    assert.match(git(repo, "log", "-1", "--format=%s", "saved"), /^d\.txt$/);
  });

  test("a clone keeps it only for what was made in it: a commit on a branch or a tag, a stash; a repository of its own always; clones of others with nothing of ours do not, however they were fetched", async () => {
    await open();
    const { folder } = await closed("wt-7");
    app.clock.advance(TEMP_KEEP_MS);
    const theirs = repository(join(dir, "theirs"));
    git(theirs, "checkout", "-q", "-b", "side");
    commit(theirs, "side.txt");
    git(theirs, "tag", "v1");
    git(theirs, "update-ref", "refs/pull/1/head", "side");
    git(theirs, "checkout", "-q", "main");
    git(theirs, "branch", "-q", "-D", "side");
    const url = `file://${theirs}`;
    const scratch = join(folder, "session/scratchpad");
    const clone = (name: string, ...args: string[]) => {
      git(scratch, "clone", "-q", ...args, url, name);
      return join(scratch, name);
    };
    clone("plain");
    clone("tagged", "--depth", "1", "--branch", "v1");
    clone("unchecked", "--no-checkout");
    git(clone("pull"), "fetch", "-q", "origin", "refs/pull/1/head:pr-1");
    git(join(scratch, "pull"), "checkout", "-q", "pr-1");
    const pinned = join(scratch, "pinned");
    mkdirSync(pinned);
    git(pinned, "init", "-q");
    git(pinned, "fetch", "-q", "--depth", "1", url, "refs/pull/1/head");
    git(pinned, "checkout", "-q", "FETCH_HEAD");
    git(clone("trees"), "worktree", "add", "-q", "--detach", join(scratch, "tree-v1"), "v1");
    const fixture = join(clone("fixtures"), "ignored");
    git(theirs, "clone", "-q", "--bare", url, fixture);
    writeFileSync(join(scratch, "fixtures/.git/info/exclude"), "ignored\n");

    const ours = clone("ours");
    commit(ours, "ours.txt");
    await keptBecause(folder, /saved nowhere else: session\/scratchpad\/ours \(1 commit or stash in no remote branch\)$/);
    git(ours, "tag", "mine");
    git(ours, "checkout", "-q", "--detach");
    git(ours, "branch", "-f", "main", "origin/main");
    git(ours, "checkout", "-q", "main");
    writeFileSync(join(ours, "a.txt"), "stashed\n");
    git(ours, "stash");
    writeFileSync(join(ours, "draft.txt"), "draft\n");
    await keptBecause(folder, /ours \(1 uncommitted change, 2 commits or stashes in no remote branch\)$/);
    rmSync(join(ours, "draft.txt"));
    git(ours, "stash", "drop");
    git(ours, "update-ref", "refs/heads/built", git(ours, "commit-tree", "-m", "built", "-p", "HEAD", "HEAD^{tree}"));
    await keptBecause(folder, /ours \(2 commits or stashes in no remote branch\)$/);
    git(ours, "branch", "-D", "built");
    git(ours, "push", "-q", "origin", "mine:refs/heads/ours");
    git(ours, "fetch", "-q");

    const own = repository(join(scratch, "own"));
    await keptBecause(folder, /saved nowhere else: session\/scratchpad\/own \(1 commit or stash in no remote branch\)$/);
    rmSync(own, { recursive: true });
    git(scratch, "clone", "-q", "--bare", url, "bare");
    await keptBecause(folder, /saved nowhere else: session\/scratchpad\/bare \(3 commits or stashes in no remote branch\)$/);
    rmSync(join(scratch, "bare"), { recursive: true });

    await goes(folder);
  });

  test("a git copy that cannot be read keeps it, also inside another repository, and so does one that is not read in time", async () => {
    await open();
    const { folder } = await closed("wt-8");
    app.clock.advance(TEMP_KEEP_MS);
    repository(join(dir, "around"));
    renameSync(join(dir, "around/.git"), join(dir, ".git"));
    const broken = join(folder, "session/scratchpad/broken");
    mkdirSync(join(broken, ".git"), { recursive: true });
    await keptBecause(folder, /could not be checked: session\/scratchpad\/broken \(fatal: not a git repository/);
    rmSync(join(broken, ".git"), { recursive: true });
    writeFileSync(join(broken, ".git"), `gitdir: ${join(dir, "gone/.git/worktrees/broken")}\n`);
    await keptBecause(folder, /could not be checked: session\/scratchpad\/broken \(fatal: not a git repository: .*gone/);
    rmSync(broken, { recursive: true });

    const slow = repository(join(folder, "session/scratchpad/slow"));
    execFileSync("mkfifo", [join(slow, "never")]);
    git(slow, "config", "include.path", join(slow, "never"));
    const copies = [{ path: slow, gitDir: join(slow, ".git"), bare: false, linked: false }];
    const started = Date.now();
    for (const limits of [{ copyMs: 300, folderMs: 60_000 }, { copyMs: 60_000, folderMs: 300 }]) {
      assert.deepEqual(await unsavedGit(folder, copies, limits), { reason: "git work in it could not be checked: session/scratchpad/slow (not finished in time)", worktrees: [] });
    }
    assert.ok(Date.now() - started < 30_000);
    rmSync(slow, { recursive: true });
    await goes(folder);
  });

  test("the check writes nothing and starts nothing that a copy's config names: monitor, hooks, filters, external diff, signatures, a remote for missing objects", async () => {
    await open();
    const { folder } = await closed("wt-9");
    app.clock.advance(TEMP_KEEP_MS);
    const fired = join(dir, "fired");
    mkdirSync(fired);
    const trap = (name: string, rest = "cat") => {
      const path = join(dir, `trap-${name}`);
      writeFileSync(path, `#!/bin/sh\ntouch '${join(fired, name)}'\n${rest}\n`, { mode: 0o755 });
      return path;
    };
    const theirs = repository(join(dir, "theirs"));
    commit(theirs, ".gitattributes", "*.txt filter=odd.name=x diff=odd\n");
    const signed = git(theirs, "cat-file", "commit", "HEAD").replace("\n\n", "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\nsigned: ");
    git(theirs, "tag", "signed", execFileSync("git", ["-C", theirs, "hash-object", "-t", "commit", "-w", "--stdin"], { input: `${signed}\n`, encoding: "utf8" }).trim());
    const copy = join(folder, "session/scratchpad/copy");
    git(dir, "clone", "-q", theirs, copy);
    git(copy, "checkout", "-q", "signed");
    const hooks = join(dir, "hooks");
    mkdirSync(hooks);
    renameSync(trap("hook"), join(hooks, "post-index-change"));
    const settings: [string, string][] = [
      ["core.fsmonitor", trap("monitor", "exit 1")],
      ["core.hooksPath", hooks],
      ["filter.odd.name=x.clean", trap("clean")],
      ["filter.odd.name=x.required", "true"],
      ["diff.external", trap("external")],
      ["diff.odd.textconv", trap("textconv")],
      ["log.showSignature", "true"],
      ["gpg.program", trap("signature")],
    ];
    for (const [key, value] of settings) git(copy, "config", key, value);
    const touch = (seconds: number) => utimesSync(join(copy, "a.txt"), seconds, seconds);
    touch(1_000_000_000);
    git(copy, "status");
    git(copy, "log", "-g", "--all", "--format=%H");
    assert.deepEqual(readdirSync(fired).sort(), ["clean", "hook", "monitor", "signature"], "the traps work");
    for (const name of readdirSync(fired)) rmSync(join(fired, name));
    touch(1_100_000_000);
    const index = readFileSync(join(copy, ".git/index"));

    writeFileSync(join(copy, "draft"), "draft\n");
    await keptBecause(folder, /copy \(1 uncommitted change\)$/);
    assert.deepEqual(readFileSync(join(copy, ".git/index")), index);
    rmSync(join(copy, "draft"));

    const tree = git(copy, "rev-parse", "HEAD^{tree}");
    const object = join(copy, ".git/objects", tree.slice(0, 2), tree.slice(2));
    const store = readFileSync(object);
    rmSync(object, { force: true });
    git(copy, "config", "remote.origin.url", `ext::${trap("remote", "exit 1")}`);
    git(copy, "config", "remote.origin.promisor", "true");
    git(copy, "config", "protocol.ext.allow", "always");
    git(copy, "config", "extensions.partialClone", "origin");
    git(copy, "config", "core.repositoryFormatVersion", "1");
    assert.throws(() => git(copy, "-c", "core.fsmonitor=false", "cat-file", "-p", tree));
    assert.deepEqual(readdirSync(fired), ["remote"], "the trap of the missing object works");
    rmSync(join(fired, "remote"));
    await keptBecause(folder, /could not be checked: session\/scratchpad\/copy \(/);
    writeFileSync(object, store);

    assert.deepEqual(readdirSync(fired), []);
    await goes(folder);
    assert.deepEqual(readdirSync(fired), []);
  });

  test("crew sub done and stop say what becomes of it: when it goes, that it stays and why, or that it waits for the worktree; nothing when there is none", async () => {
    await open();
    const port = await app.listen();
    const alpha = app.agents.row("alpha").current_thread_id!;
    const cli = async (command: string, id: string) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/cli/${command}`, {
        method: "POST",
        headers: { authorization: `Bearer ${app.token}`, "x-crew-thread": alpha, "content-type": "application/json" },
        body: JSON.stringify({ id }),
      });
      return ((await response.json()) as { text: string }).text.split("\n");
    };
    const { id, worktree, folder } = await closed("wt-10");
    const due = app.agents.stamp(new Date(app.clock.now().getTime() + TEMP_KEEP_MS));
    app.store.updateSub(id, { worktree_removed_at: null });
    const branch = app.store.sub(id)!.branch;
    assert.deepEqual(await cli("sub/done", id), [`${id} marked done`, `worktree removed: ${worktree} (branch ${branch} kept)`, `temporary folder goes by itself after ${due}: ${folder}`]);

    const own = repository(join(folder, "session/scratchpad/own"));
    writeFileSync(join(own, "draft.txt"), "draft\n");
    assert.deepEqual(await cli("sub/stop", id), [
      `${id} marked stopped`,
      `temporary folder stays: ${folder}: git work in it is saved nowhere else: session/scratchpad/own (1 uncommitted change, 1 commit or stash in no remote branch). Save or drop it soon: the system may clear its temp folder. Then Crew removes the folder by itself.`,
    ]);
    rmSync(own, { recursive: true });
    app.clock.advance(TEMP_KEEP_MS);
    assert.deepEqual(await cli("sub/done", id), [`${id} marked done`, `temporary folder goes by itself within the hour: ${folder}`]);
    await goes(folder);
    assert.deepEqual(await cli("sub/done", id), [`${id} marked done`]);

    const running = await startSub(app, "alpha", { title: "wt-11", brief: "b" });
    const path = join(dir, "worktrees/wt-11");
    app.fake.threads.get(running)!.worktreePath = path;
    const waits = fill(path);
    assert.deepEqual((await cli("sub/stop", running)).slice(2), [`temporary folder stays until three days after the worktree is removed: ${waits}`]);
  });
});
