import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { claudeTempRoot, TEMP_KEEP_MS, tempFolderName } from "../server/tempFolders.ts";
import { boot, makeApp, startSub, type TestApp, tempDir } from "./helpers.ts";

const HOUR = 60 * 60 * 1000;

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
});
