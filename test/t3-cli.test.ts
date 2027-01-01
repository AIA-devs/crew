import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { T3Cli, T3CliError, t3ErrorReason } from "../server/t3/cli.ts";
import { setT3Host, T3_CODE, TALIA } from "../server/t3/host.ts";
import { RealT3 } from "../server/t3/real.ts";
import { fixture, makeApp, tempDir } from "./helpers.ts";

const dir = tempDir();
const log = join(dir, "calls.jsonl");
const bin = join(dir, "t3");
const started = join(dir, "started.log");

writeFileSync(
  bin,
  `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const spawnedAt = Date.now();
if (process.env.FAKE_T3_MODE === "die") process.exit(3);
fs.appendFileSync(${JSON.stringify(started)}, String(spawnedAt) + "\\n");
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input, spawnedAt, inputAt: Date.now() }) + "\\n");
  const mode = process.env.FAKE_T3_MODE || "ok";
  if (mode === "fail") { process.stderr.write("Error: thread not found\\n"); process.exit(1); }
  if (mode === "garbage") { process.stdout.write("not json\\n"); return; }
  if (mode === "hang") { setTimeout(() => {}, 60000); return; }
  if (args[0] === "thread" && args[1] === "start") {
    process.stdout.write("starting...\\n" + JSON.stringify({ threadId: "th-1", runId: "run:thread:th-1:ordinal:1", status: "running" }) + "\\n");
  } else if (args[0] === "thread" && args[1] === "send") {
    process.stdout.write(JSON.stringify({ threadId: args[args.length - 2], link: "https://app.t3.codes/threads/e/x", messageId: "m1", runId: "run:thread:x:ordinal:2", status: "queued", delivery: "queued" }));
  } else if (args[0] === "project" && args[1] === "add") {
    const root = args[args.length - 1];
    if (root.endsWith("/taken")) {
      process.stdout.write("[19:22:44.315] ERROR (#2): ProjectAlreadyExistsError: An active project already exists for '" + root + "'.\\n    at file:///t3:365971:38\\n");
      process.exit(1);
    }
    if (root.endsWith("/quiet")) { process.stdout.write("done\\n"); return; }
    process.stdout.write("Added project 0b6f2c1e-1111-4222-8333-944455556666 (" + args[2].slice(8) + ") at " + root + ".\\n");
  }
});
`,
);
chmodSync(bin, 0o755);
writeFileSync(join(dir, "environment-id"), "env-9\n");
const runtimeFile = join(dir, "server-runtime.json");
const running = (state: object = {}) => writeFileSync(runtimeFile, JSON.stringify({ version: 1, pid: process.pid, origin: "http://127.0.0.1:1", ...state }));
running();

function calls(): { args: string[]; input: string }[] {
  return timedCalls().map(({ args, input }) => ({ args, input }));
}

function timedCalls(): { args: string[]; input: string; spawnedAt: number; inputAt: number }[] {
  try {
    return readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

after(() => rmSync(dir, { recursive: true, force: true }));

describe("T3 CLI wrapper", () => {
  test("thread start passes flags before positionals and the message on stdin", async () => {
    rmSync(log, { force: true });
    const cli = new T3Cli(bin);
    const result = await cli.startThread({ projectRoot: "/projects/heartbit", message: "[Crew · new context]\nhello", title: "Crew · HeartBit · 2026-12-01 10:00", model: "claude-opus-5-5" });
    assert.deepEqual(result, { threadId: "th-1", runId: "run:thread:th-1:ordinal:1", link: null });
    assert.deepEqual(calls()[0], {
      args: ["thread", "start", "--title=Crew · HeartBit · 2026-12-01 10:00", "--json", "--provider=claudeAgent", "--model=claude-opus-5-5", "/projects/heartbit", "-"],
      input: "[Crew · new context]\nhello",
    });
  });

  test("thread start passes the provider instance it is given", async () => {
    rmSync(log, { force: true });
    await new T3Cli(bin).startThread({ projectRoot: "/p", message: "m", title: "T", model: "claude-opus-5-5", provider: "claudeCrew" });
    assert.deepEqual(calls()[0]!.args, ["thread", "start", "--title=T", "--json", "--provider=claudeCrew", "--model=claude-opus-5-5", "/p", "-"]);
  });

  test("worktree start passes --worktree and --branch", async () => {
    rmSync(log, { force: true });
    await new T3Cli(bin).startThread({ projectRoot: "/p", message: "brief", title: "T", model: "claude-fable-5-2", worktreeBase: "main", branch: "crew/alpha/t-ab12" });
    assert.deepEqual(calls()[0]!.args, ["thread", "start", "--title=T", "--json", "--provider=claudeAgent", "--model=claude-fable-5-2", "--worktree=main", "--branch=crew/alpha/t-ab12", "/p", "-"]);
  });

  test("values that start with a dash stay values", async () => {
    rmSync(log, { force: true });
    await new T3Cli(bin).startThread({ projectRoot: "/p", message: "m", title: "--json is not a flag here" });
    assert.equal(calls()[0]!.args[2], "--title=--json is not a flag here");
  });

  test("thread send uses stdin and returns run id and delivery", async () => {
    rmSync(log, { force: true });
    const result = await new T3Cli(bin).send("th-7", "[Andrei · text]\nпривет");
    assert.deepEqual(result, { runId: "run:thread:x:ordinal:2", delivery: "queued" });
    assert.deepEqual(calls()[0], { args: ["thread", "send", "--json", "th-7", "-"], input: "[Andrei · text]\nпривет" });
  });

  test("RealT3 runs the command line of the T3 version that runs now, not the newest one on disk, and none at all while T3 is down", async () => {
    const versions = join(dir, "home", "runtime", "versions");
    const install = (version: string) => {
      mkdirSync(join(versions, version), { recursive: true });
      writeFileSync(join(versions, version, "t3"), `#!/bin/sh\ncat > /dev/null\necho '{"runId":"by ${version}"}'\n`);
      chmodSync(join(versions, version, "t3"), 0o755);
    };
    for (const version of ["0.1.9", "0.1.10", "0.1.18"]) install(version);
    const t3 = new RealT3({ db: join(dir, "none.sqlite"), bin: null, versionsDir: versions, runtimeFile });
    const by = async () => (await t3.cli.send("th", "m")).runId;
    const down = async (why: string) => assert.rejects(t3.cli.send("th", "m"), (error: Error) => error instanceof T3CliError && error.message === "t3 thread send: T3 is not running", why);
    const dead = execFileSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" });
    try {
      rmSync(runtimeFile);
      await down("T3 has stopped, or Crew came up first");
      assert.match(t3.health().cliError ?? "", /T3 is not running/);
      t3.cli.prewarm("th");
      assert.deepEqual(t3.cli.warmThreads(), []);
      running({ serverVersion: "0.1.10" });
      assert.equal(await by(), "by 0.1.10", "0.1.18 lies on disk but does not run");
      assert.equal(t3.finishesAnswers(), false);
      t3.cli.prewarm("th");
      assert.deepEqual(t3.cli.warmThreads(), ["th"]);
      running({ serverVersion: "0.1.18" });
      assert.equal(await by(), "by 0.1.18", "T3 was updated while Crew stayed up; the process kept warm was of the old version");
      assert.equal(t3.finishesAnswers(), true);
      running({ serverVersion: "0.1.18", pid: Number(dead) });
      await down("a killed T3 leaves its file behind");
      running({});
      assert.equal(await by(), "by 0.1.18", "a T3 that names no version: the newest, in numeric order");
      running({ serverVersion: "0.1.11" });
      assert.equal(await by(), "by 0.1.18", "a version that is not among the folders");
      const chosen = new RealT3({ db: join(dir, "none.sqlite"), bin: join(versions, "0.1.9", "t3"), versionsDir: versions, runtimeFile });
      assert.equal((await chosen.cli.send("th", "m")).runId, "by 0.1.9", "T3_BIN wins");
      rmSync(runtimeFile);
      await assert.rejects(chosen.cli.send("th", "m"), /T3 is not running/);
      chosen.close();
    } finally {
      running();
      t3.close();
    }
  });

  test("with Talia every command names the data folder, as Talia reads no T3CODE_HOME; T3 Code's commands stay as they were", async () => {
    rmSync(log, { force: true });
    const home = join(dir, "talia-home");
    const talia = new RealT3({ db: join(home, "userdata", "statev2.sqlite"), bin, runtimeFile, host: TALIA, home });
    const plain = new RealT3({ db: join(home, "userdata", "statev2.sqlite"), bin, runtimeFile });
    try {
      for (const t3 of [talia, plain]) {
        await t3.cli.send("th", "m");
        await t3.startThread({ projectRoot: "/p", message: "m", title: "t" });
        t3.cli.prewarm("th");
        await t3.cli.send("th", "warm");
      }
      const args = calls().map((call) => call.args);
      const own = args.slice(3);
      assert.equal(own.length, 3);
      assert.deepEqual([talia.finishesAnswers(), plain.finishesAnswers()], [true, false], "Talia behaves like T3 0.1.18 and names 0.1.17");
      assert.ok(own.every((list: string[]) => !list.includes("--base-dir")));
      assert.deepEqual(args.slice(0, 3), own.map((list: string[]) => [...list, "--base-dir", home]));
    } finally {
      talia.close();
      plain.close();
    }
  });

  test("CREW_T3=talia reaches the commands Crew runs and the health answer", async () => {
    rmSync(log, { force: true });
    const home = join(dir, "own-talia");
    mkdirSync(join(home, "userdata"), { recursive: true });
    writeFileSync(join(home, "userdata", "server-runtime.json"), JSON.stringify({ pid: process.pid, serverVersion: "0.1.17" }));
    const app = makeApp({ fx: fixture({ CREW_T3: "talia", T3_HOME: home, T3_BIN: bin, T3_DB: "" }), overrides: { t3: undefined } });
    try {
      const port = await app.listen();
      const health = (await (await fetch(`http://127.0.0.1:${port}/healthz`)).json()) as { t3: { mode: string } };
      assert.equal(health.t3.mode, "talia");
      await (app.t3 as RealT3).cli.send("th", "m");
      assert.deepEqual(calls().find((call) => call.args[1] === "send")!.args, ["thread", "send", "--json", "th", "-", "--base-dir", home]);
    } finally {
      await app.cleanup();
      setT3Host(T3_CODE);
    }
  });

  test("without T3_BIN Talia's own program runs, never a t3 from T3 Code's versions", () => {
    const versions = join(dir, "home", "runtime", "versions");
    assert.match(TALIA.bin(versions, "0.1.10"), /(^|\/)talia$/);
  });

  test("RealT3 fills the link from the environment id when start does not return one", async () => {
    const t3 = new RealT3({ db: join(dir, "none.sqlite"), bin, environmentIdFile: join(dir, "environment-id"), runtimeFile });
    const result = await t3.startThread({ projectRoot: "/p", message: "m", title: "t" });
    assert.equal(result.link, "https://app.t3.codes/threads/env-9/th-1");
    t3.close();
  });

  test("RealT3 pins the account, model and effort on CLI fallback even when the selection matches the default", async () => {
    rmSync(log, { force: true });
    const home = join(dir, "selection");
    mkdirSync(home, { recursive: true });
    const dbPath = join(home, "state.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE IF NOT EXISTS projection_projects (project_id TEXT, workspace_root TEXT, default_model_selection_json TEXT, created_at TEXT, deleted_at TEXT)");
    db.prepare("INSERT INTO projection_projects VALUES ('p1', '/own', ?, '2026-12-01', NULL)").run(JSON.stringify({ instanceId: "claudeAgent", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] }));
    db.prepare("INSERT INTO projection_projects VALUES ('p2', '/plain', NULL, '2026-12-01', NULL)").run();
    db.close();
    writeFileSync(join(home, "settings.json"), JSON.stringify({ defaultModelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5", options: [{ id: "effort", value: "xhigh" }] } }));
    const t3 = new RealT3({ db: dbPath, bin, environmentIdFile: join(dir, "environment-id"), runtimeFile });
    const plain = await t3.startThread({ projectRoot: "/plain", message: "m", title: "t", model: "claude-opus-5-5", effort: "xhigh" });
    await t3.startThread({ projectRoot: "/own", message: "m", title: "t", model: "claude-opus-5-5", effort: "xhigh" });
    await t3.startThread({ projectRoot: "/plain", message: "m", title: "t", model: "claude-fable-5-2", effort: "xhigh" });
    await t3.startThread({ projectRoot: "/plain", message: "m", title: "t", model: "claude-opus-5-5", provider: "claudeCrew" });
    const args = calls().filter((call) => call.args[0] === "thread").map((call) => call.args.filter((arg) => /^--(provider|model|option)=/.test(arg)));
    assert.deepEqual(args, [
      ["--provider=claudeAgent", "--model=claude-opus-5-5", "--option=effort=xhigh"],
      ["--provider=claudeAgent", "--model=claude-opus-5-5", "--option=effort=xhigh"],
      ["--provider=claudeAgent", "--model=claude-fable-5-2", "--option=effort=xhigh"],
      ["--provider=claudeCrew", "--model=claude-opus-5-5"],
    ]);
    assert.match(plain.selectionError ?? "", /thread\.create: .*t3 auth session/);
    t3.close();
  });

  test("RealT3 starts a thread with an effort through thread.create on a worktree it adds itself, and falls back to the CLI, cleaned up, when T3 refuses", async () => {
    rmSync(log, { force: true });
    const home = join(dir, "create");
    const repo = join(home, "repo");
    mkdirSync(repo, { recursive: true });
    const sh = (args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
    sh(["init", "-q", "-b", "main"]);
    sh(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]);
    const dbPath = join(home, "state.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE projection_projects (project_id TEXT, workspace_root TEXT, default_model_selection_json TEXT, created_at TEXT, deleted_at TEXT)");
    db.exec("CREATE TABLE orchestration_v2_projection_runs (run_id TEXT, thread_id TEXT, status TEXT, payload_json TEXT)");
    db.prepare("INSERT INTO projection_projects VALUES ('p1', ?, NULL, '2026-12-01', NULL)").run(repo);
    const t3 = new RealT3({ db: dbPath, bin, environmentIdFile: join(dir, "environment-id"), runtimeFile, worktreesDir: join(home, "worktrees") });
    t3.runWaitMs = 300;
    const created: Record<string, unknown>[] = [];
    let refuse = false;
    t3.organizer.createThread = async (input) => {
      if (refuse) throw new Error("refused");
      created.push(input);
    };
    t3.organizer.sendMessage = async (input) => {
      db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, 'running', ?)").run(`run:${input.threadId}:1`, input.threadId, JSON.stringify({ userMessageId: input.messageId }));
      return { attached: 0 };
    };
    const started = await t3.startThread({ projectRoot: repo, message: "brief", title: "Sub", model: "claude-opus-5-5", effort: "xhigh", worktreeBase: "main", branch: "crew/alpha/sub-ab12" });
    assert.equal(created.length, 1);
    const input = created[0] as { threadId: string; projectId: string; modelSelection: unknown; branch: string; worktreePath: string };
    assert.deepEqual(input.modelSelection, { instanceId: "claudeAgent", model: "claude-opus-5-5", options: [{ id: "effort", value: "xhigh" }] });
    assert.equal(input.projectId, "p1");
    assert.equal(input.branch, "crew/alpha/sub-ab12");
    assert.ok(input.worktreePath.startsWith(join(home, "worktrees", "repo", "crew-alpha-sub-ab12-")));
    assert.equal(execFileSync("git", ["-C", input.worktreePath, "branch", "--show-current"], { encoding: "utf8" }).trim(), "crew/alpha/sub-ab12");
    assert.equal(started.threadId, input.threadId);
    assert.equal(started.runId, `run:${input.threadId}:1`);
    assert.deepEqual(calls(), [], "the CLI is not used");
    refuse = true;
    const fallback = await t3.startThread({ projectRoot: repo, message: "brief", title: "Sub 2", model: "claude-opus-5-5", effort: "xhigh", worktreeBase: "main", branch: "crew/alpha/sub-cd34" });
    assert.equal(fallback.threadId, "th-1");
    assert.match(fallback.selectionError ?? "", /thread\.create: refused/);
    assert.ok(calls()[0]!.args.includes("--branch=crew/alpha/sub-cd34"));
    assert.equal(sh(["branch", "--list", "crew/alpha/sub-cd34"]), "", "the branch Crew made for the refused start is gone");
    assert.equal(sh(["worktree", "list"]).split("\n").length, 2, "only the repo and the first worktree remain");
    db.close();
    t3.close();
  });

  test("a non-zero exit becomes a T3CliError with the last stderr line, recorded for health", async () => {
    process.env.FAKE_T3_MODE = "fail";
    try {
      const cli = new T3Cli(bin);
      await assert.rejects(cli.send("x", "m"), (error: Error) => error instanceof T3CliError && /exit 1\): Error: thread not found/.test(error.message));
      assert.match(cli.lastError ?? "", /thread not found/);
    } finally {
      delete process.env.FAKE_T3_MODE;
    }
  });

  test("project add passes the title as a flag and the folder last, reads the new project id, and turns a named T3 error into a short reason", async () => {
    rmSync(log, { force: true });
    const cli = new T3Cli(bin);
    assert.deepEqual(await cli.addProject("/srv/projects/marketing", "Маркетинг"), { projectId: "0b6f2c1e-1111-4222-8333-944455556666" });
    assert.deepEqual(calls(), [{ args: ["project", "add", "--title=Маркетинг", "/srv/projects/marketing"], input: "" }]);
    assert.deepEqual(await cli.addProject("/srv/projects/quiet", "Quiet"), { projectId: null });
    await assert.rejects(cli.addProject("/srv/projects/taken", "Taken"), (error: Error) => error instanceof T3CliError && error.reason === "An active project already exists for '/srv/projects/taken'" && /exit 1\): An active project already exists for '\/srv\/projects\/taken'$/.test(error.message));
    assert.equal(t3ErrorReason("Error: thread not found"), null);
    assert.equal(t3ErrorReason("x\n[1] ERROR (#2): WorkspaceRootNotExistsError: Workspace root does not exist: /p\n  at y"), "Workspace root does not exist: /p");
  });

  test("output without JSON is an error", async () => {
    process.env.FAKE_T3_MODE = "garbage";
    try {
      await assert.rejects(new T3Cli(bin).send("x", "m"), /printed no JSON: not json/);
    } finally {
      delete process.env.FAKE_T3_MODE;
    }
  });

  test("a hanging CLI is killed after the timeout", async () => {
    process.env.FAKE_T3_MODE = "hang";
    try {
      await assert.rejects(new T3Cli(bin, { timeoutMs: 500 }).send("x", "m"), /timed out/);
    } finally {
      delete process.env.FAKE_T3_MODE;
    }
  });

  test("a prewarmed send process is started ahead and used by the next send to that thread", async () => {
    rmSync(log, { force: true });
    const cli = new T3Cli(bin);
    rmSync(started, { force: true });
    cli.prewarm("th-7");
    cli.prewarm("th-7");
    assert.deepEqual(cli.warmThreads(), ["th-7"]);
    for (let waited = 0; !existsSync(started) && waited < 10_000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    const asked = Date.now();
    const result = await cli.send("th-7", "[Andrei · call]\nпривет");
    assert.deepEqual(result, { runId: "run:thread:x:ordinal:2", delivery: "queued" });
    const logged = timedCalls();
    assert.equal(logged.length, 1, "one process, started once");
    assert.deepEqual([logged[0]!.args, logged[0]!.input], [["thread", "send", "--json", "th-7", "-"], "[Andrei · call]\nпривет"]);
    assert.ok(logged[0]!.spawnedAt <= asked, "it was running before the send was asked for");
    assert.deepEqual(cli.warmThreads(), [], "a used process is gone");
    await cli.send("th-8", "m");
    assert.ok(timedCalls()[1]!.spawnedAt >= asked, "another thread gets a fresh process");
  });

  test("a dropped or idle warm process sends nothing", async () => {
    rmSync(log, { force: true });
    const cli = new T3Cli(bin, { warmIdleMs: 200 });
    cli.prewarm("th-1");
    cli.prewarm("th-2");
    cli.dropWarm("th-1");
    assert.deepEqual(cli.warmThreads(), ["th-2"]);
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.deepEqual(cli.warmThreads(), []);
    assert.deepEqual(calls(), []);
  });

  test("a warm process that died is replaced by a fresh one", async () => {
    rmSync(log, { force: true });
    const cli = new T3Cli(bin);
    process.env.FAKE_T3_MODE = "die";
    try {
      cli.prewarm("th-3");
    } finally {
      delete process.env.FAKE_T3_MODE;
    }
    for (let waited = 0; cli.warmThreads().length > 0 && waited < 10_000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(cli.warmThreads(), []);
    const result = await cli.send("th-3", "m");
    assert.equal(result.runId, "run:thread:x:ordinal:2");
    assert.deepEqual(calls(), [{ args: ["thread", "send", "--json", "th-3", "-"], input: "m" }]);
  });

  test("a missing binary is an error, not a crash", async () => {
    await assert.rejects(new T3Cli(join(dir, "no-such-t3")).send("x", "m"), (error: Error) => error instanceof T3CliError && /ENOENT/.test(error.message));
  });
});
