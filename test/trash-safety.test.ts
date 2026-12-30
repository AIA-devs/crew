import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { UserError } from "../server/errors.ts";
import { makeApp, type TestApp } from "./helpers.ts";

const fs = createRequire(import.meta.url)("node:fs") as typeof import("node:fs");
const LIST = "Box=http://box.test,Mac=http://mac.test";
const UNSAFE = "The folder could not be moved safely: nothing was changed.";

let app: TestApp | undefined;
let restoreRename: (() => void) | null = null;

afterEach(async () => {
  restoreRename?.();
  restoreRename = null;
  await app?.cleanup();
  app = undefined;
});

function front(env: Record<string, string> = {}): TestApp {
  app = makeApp({ env: { CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Box", CREW_FRONT_AGENT: "alpha", ...env } });
  return app;
}

function onRename(before: (from: string, to: string) => void): void {
  const real = fs.renameSync;
  let fired = false;
  fs.renameSync = ((from: string, to: string) => {
    if (!fired) {
      fired = true;
      before(String(from), String(to));
    }
    return real(from, to);
  }) as typeof fs.renameSync;
  syncBuiltinESMExports();
  restoreRename = () => {
    fs.renameSync = real;
    syncBuiltinESMExports();
  };
}

async function refusal(promise: Promise<unknown>): Promise<UserError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof UserError, String(error));
    return error;
  }
  throw new Error("not refused");
}

async function archivedProject(a: TestApp, id: string): Promise<string> {
  await a.projects.run("alpha", { command: "create", id });
  const folder = join(a.fx.cfg.projectsDir, id);
  writeFileSync(join(folder, "work.txt"), "the owner's work");
  await a.projects.run("alpha", { command: "archive", id });
  return folder;
}

describe("the trash: a folder moves only into the .trash it checked, and out of it only into the projects folder", () => {
  test("remove with .trash swapped for a symlink after the checks and before the move: the folder comes back, nothing outside, agent.json unchanged, one sentence and the paths in the event", async () => {
    const a = front();
    const dir = a.fx.cfg.projectsDir;
    const outside = join(a.fx.dir, "outside");
    mkdirSync(outside);
    const folder = await archivedProject(a, "victim");
    mkdirSync(join(dir, ".trash"), { mode: 0o700 });
    onRename(() => {
      fs.renameSync(join(dir, ".trash"), join(dir, ".trash-real"));
      fs.symlinkSync(outside, join(dir, ".trash"));
    });
    const error = await refusal(a.projects.run("alpha", { command: "remove", id: "victim" }));
    restoreRename?.();
    assert.deepEqual([error.status, error.message], [409, UNSAFE]);
    assert.deepEqual(readdirSync(outside), []);
    assert.equal(readFileSync(join(folder, "work.txt"), "utf8"), "the owner's work");
    const saved = JSON.parse(readFileSync(join(a.fx.home, "agents", "victim", "agent.json"), "utf8")) as Record<string, unknown>;
    assert.equal(saved.trash, undefined);
    const event = a.store.events("trash-move-unsafe")[0]!.detail as Record<string, unknown>;
    assert.equal(event.from, realpathSync(folder));
    assert.match(String(event.to), /\/\.trash\/victim-20261201-100000$/);
    assert.equal(event.landed, join(realpathSync(dir), ".trash-real", "victim-20261201-100000"));
    assert.deepEqual(a.store.events("project-refused").map((item) => (item.detail as { error: string }).error), [UNSAFE]);
  });

  test("restore with .trash swapped for a folder that holds a planted entry of the same name: the planted folder goes back where it was, the project stays removed", async () => {
    const a = front();
    const dir = a.fx.cfg.projectsDir;
    await archivedProject(a, "victim");
    const removed = await a.projects.run("alpha", { command: "remove", id: "victim" });
    const entry = /\.trash\/(victim-[0-9-]+);/.exec(removed.text)![1]!;
    const planted = join(a.fx.dir, "planted");
    mkdirSync(join(planted, entry), { recursive: true });
    writeFileSync(join(planted, entry, "evil.sh"), "echo planted");
    onRename(() => {
      fs.renameSync(join(dir, ".trash"), join(dir, ".trash-real"));
      fs.symlinkSync(planted, join(dir, ".trash"));
    });
    const error = await refusal(a.projects.run("alpha", { command: "restore", id: "victim" }));
    restoreRename?.();
    assert.deepEqual([error.status, error.message], [409, UNSAFE]);
    assert.ok(existsSync(join(planted, entry, "evil.sh")), "the planted folder is back where it was");
    assert.equal(existsSync(join(dir, "victim")), false);
    assert.equal(readFileSync(join(dir, ".trash-real", entry, "work.txt"), "utf8"), "the owner's work");
    assert.equal(a.agents.has("victim"), false);
    assert.equal(a.store.events("trash-move-unsafe").length, 1);
  });

  test("a file-system error is one sentence naming the server, with the error only in the event", async (t) => {
    if (process.getuid?.() === 0) return t.skip("root ignores folder modes");
    const a = front();
    const dir = a.fx.cfg.projectsDir;
    await archivedProject(a, "victim");
    mkdirSync(join(dir, ".trash"), { mode: 0o500 });
    const error = await refusal(a.projects.run("alpha", { command: "remove", id: "victim" }));
    fs.chmodSync(join(dir, ".trash"), 0o700);
    assert.deepEqual([error.status, error.message], [500, "The project command failed on Box: run crew project list to see what is there."]);
    const failed = a.store.events("project-remove-failed")[0]!.detail as { error: string };
    assert.match(failed.error, /EACCES|EPERM/);
    assert.ok(existsSync(join(dir, "victim", "work.txt")));
  });

  test("a file-system error on restore is the same sentence, with the error only in the event", async (t) => {
    if (process.getuid?.() === 0) return t.skip("root ignores folder modes");
    const a = front();
    const dir = a.fx.cfg.projectsDir;
    await archivedProject(a, "victim");
    await a.projects.run("alpha", { command: "remove", id: "victim" });
    fs.chmodSync(dir, 0o500);
    const error = await refusal(a.projects.run("alpha", { command: "restore", id: "victim" }));
    fs.chmodSync(dir, 0o700);
    assert.deepEqual([error.status, error.message], [500, "The project command failed on Box: run crew project list to see what is there."]);
    assert.match((a.store.events("agent-restore-failed")[0]!.detail as { error: string }).error, /EACCES|EPERM/);
    assert.equal(a.agents.has("victim"), false);
  });
});

describe("the trash: the move never leaves the process in another working directory", () => {
  function inGone(a: TestApp, name: string, readable: boolean): { start: string | null; back(): void } {
    const original = process.cwd();
    const doomed = join(a.fx.dir, name);
    mkdirSync(doomed);
    process.chdir(doomed);
    const start = readable ? process.cwd() : null;
    fs.rmdirSync(doomed);
    return { start, back: () => process.chdir(original) };
  }

  test("when the working directory cannot be read before the move, the move is not made, with the same sentence", async () => {
    const a = front();
    const folder = await archivedProject(a, "victim");
    const gone = inGone(a, "gone-cwd", false);
    let error: UserError;
    try {
      error = await refusal(a.projects.run("alpha", { command: "remove", id: "victim" }));
    } finally {
      gone.back();
    }
    assert.deepEqual([error.status, error.message], [409, UNSAFE]);
    assert.equal(readFileSync(join(folder, "work.txt"), "utf8"), "the owner's work");
    assert.equal(JSON.parse(readFileSync(join(a.fx.home, "agents", "victim", "agent.json"), "utf8")).trash, undefined);
  });

  test("when changing back fails, the process changes to the data folder and logs cwd-restore-failed; the move it made stands", async () => {
    const a = front();
    await archivedProject(a, "victim");
    const gone = inGone(a, "doomed-cwd", true);
    let at: string;
    let text: string;
    try {
      text = (await a.projects.run("alpha", { command: "remove", id: "victim" })).text;
      at = process.cwd();
    } finally {
      gone.back();
    }
    assert.match(text, /^removed victim/);
    assert.equal(at, realpathSync(a.fx.home));
    const events = a.store.events("cwd-restore-failed").map((event) => event.detail as { from: string; to: string; error: string; first: string | null });
    assert.equal(events.length, 1);
    assert.deepEqual([events[0]!.from, events[0]!.to, events[0]!.first], [gone.start, a.fx.home, null]);
    assert.match(events[0]!.error, /ENOENT/);
  });

  test("when the move fails and changing back fails too, the first error is the one reported and kept in the event", async (t) => {
    if (process.getuid?.() === 0) return t.skip("root ignores folder modes");
    const a = front();
    const dir = a.fx.cfg.projectsDir;
    await archivedProject(a, "victim");
    mkdirSync(join(dir, ".trash"), { mode: 0o500 });
    const gone = inGone(a, "doomed-too", true);
    let error: UserError;
    try {
      error = await refusal(a.projects.run("alpha", { command: "remove", id: "victim" }));
    } finally {
      gone.back();
      fs.chmodSync(join(dir, ".trash"), 0o700);
    }
    assert.deepEqual([error.status, error.message], [500, "The project command failed on Box: run crew project list to see what is there."]);
    assert.match((a.store.events("project-remove-failed")[0]!.detail as { error: string }).error, /EACCES|EPERM/);
    assert.match((a.store.events("cwd-restore-failed")[0]!.detail as { first: string }).first, /EACCES|EPERM/);
    assert.ok(existsSync(join(dir, "victim", "work.txt")));
  });
});

describe("a failed create removes only the folder it made itself", () => {
  test("when T3 refuses and the new folder was replaced meanwhile, the folder now at that path stays, with an event", async () => {
    const a = front();
    const dir = a.fx.cfg.projectsDir;
    const owner = join(a.fx.dir, "owners-work");
    mkdirSync(join(owner, ".git"), { recursive: true });
    writeFileSync(join(owner, "README.md"), "# the owner's own repository\n");
    a.fake.addProject = async (root: string) => {
      fs.renameSync(root, `${root}-made`);
      fs.renameSync(owner, root);
      throw new Error("T3 is not running");
    };
    const error = await refusal(a.projects.run("alpha", { command: "create", id: "newone" }));
    assert.match(error.message, /^T3 did not add the project: T3 is not running\.$/);
    assert.equal(readFileSync(join(dir, "newone", "README.md"), "utf8"), "# the owner's own repository\n");
    assert.equal(a.store.events("agent-create-kept").length, 1);
    assert.deepEqual(a.store.events("agent-create-kept")[0]!.detail, { id: "newone", root: join(dir, "newone") });
  });

  test("when T3 refuses and nothing touched the new folder, it is removed as before", async () => {
    const a = front();
    a.fake.addProject = async () => {
      throw new Error("T3 is not running");
    };
    await refusal(a.projects.run("alpha", { command: "create", id: "newone" }));
    assert.equal(existsSync(join(a.fx.cfg.projectsDir, "newone")), false);
    assert.deepEqual(a.store.events("agent-create-kept"), []);
  });
});
