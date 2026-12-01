import assert from "node:assert/strict";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { T3Cli, T3CliError } from "../server/t3/cli.ts";
import { RealT3 } from "../server/t3/real.ts";
import { tempDir } from "./helpers.ts";

const dir = tempDir();
const log = join(dir, "calls.jsonl");
const bin = join(dir, "t3");

writeFileSync(
  bin,
  `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input }) + "\\n");
  const mode = process.env.FAKE_T3_MODE || "ok";
  if (mode === "fail") { process.stderr.write("Error: thread not found\\n"); process.exit(1); }
  if (mode === "garbage") { process.stdout.write("not json\\n"); return; }
  if (mode === "hang") { setTimeout(() => {}, 60000); return; }
  if (args[0] === "thread" && args[1] === "start") {
    process.stdout.write("starting...\\n" + JSON.stringify({ threadId: "th-1", runId: "run:thread:th-1:ordinal:1", status: "running" }) + "\\n");
  } else if (args[0] === "thread" && args[1] === "send") {
    process.stdout.write(JSON.stringify({ threadId: args[args.length - 2], link: "https://app.t3.codes/threads/e/x", messageId: "m1", runId: "run:thread:x:ordinal:2", status: "queued", delivery: "queued" }));
  }
});
`,
);
chmodSync(bin, 0o755);
writeFileSync(join(dir, "environment-id"), "env-9\n");

function calls(): { args: string[]; input: string }[] {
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

  test("RealT3 fills the link from the environment id when start does not return one", async () => {
    const t3 = new RealT3({ db: join(dir, "none.sqlite"), bin, environmentIdFile: join(dir, "environment-id") });
    const result = await t3.startThread({ projectRoot: "/p", message: "m", title: "t" });
    assert.equal(result.link, "https://app.t3.codes/threads/env-9/th-1");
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

  test("a missing binary is an error, not a crash", async () => {
    await assert.rejects(new T3Cli(join(dir, "no-such-t3")).send("x", "m"), (error: Error) => error instanceof T3CliError && /ENOENT/.test(error.message));
  });
});
