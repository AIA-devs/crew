import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { repoRoot } from "../server/config.ts";
import { boot, makeApp, type TestApp } from "./helpers.ts";

const CLI = join(repoRoot, "cli", "crew.ts");
const USAGE = "crew: usage: crew transfer <agent>|back|<Server>[/<agent>] [--note <text>], or crew transfer --thread <id> [--note <text>]\n";

type Run = { code: number | null; stdout: string; stderr: string };

function crew(args: string[], env: Record<string, string>): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--no-warnings", CLI, ...args], { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", CREW_CONFIG_DIR: join(tmpdir(), `crew-cli-no-install-${process.pid}`), ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end("");
  });
}

const MAC = {
  ok: true,
  environment: "Mac",
  front: "front",
  agents: [{ id: "front", name: "Front", about: "Routes calls.", status: "idle", inCall: false, subagents: [{ id: "t-mac-1", title: "Nightly import", task: "import", status: "running" }] }],
};

describe("crew transfer and crew directory", () => {
  let app: TestApp;
  let env: Record<string, string> = {};

  before(async () => {
    const fetcher = (async (url: string | URL | Request) => {
      if (String(url) === "http://mac.test/api/directory") return new Response(JSON.stringify(MAC), { status: 200 });
      throw Object.assign(new TypeError("fetch failed"), { cause: new Error("connect ECONNREFUSED") });
    }) as typeof fetch;
    app = makeApp({ env: { CREW_ENVIRONMENTS: "Box=http://box.test,Mac=http://mac.test,Lab=http://lab.test", CREW_ENVIRONMENT: "Box" }, overrides: { fetch: fetcher } });
    const { alpha } = await boot(app);
    const port = await app.listen();
    env = { CREW_HOME: app.fx.home, CREW_PORT: String(port), T3CODE_THREAD_ID: alpha };
  });

  after(async () => {
    await app.cleanup();
  });

  test("--help lists both commands", async () => {
    const run = await crew(["--help"], {});
    for (const line of ["crew transfer <agent>|back [--note <text>]", "crew transfer --thread <id> [--note <text>]", "crew transfer <Server>[/<agent>] [--note <text>]", "crew directory [<Server>]"]) assert.ok(run.stdout.includes(line), line);
  });

  test("transfer: the usage for a missing, an extra or an unknown argument; refusals come back as one line", async () => {
    for (const args of [["transfer"], ["transfer", "beta", "gamma"], ["transfer", "beta", "--force"], ["transfer", "--thread", "t1", "beta"], ["transfer", "--note", "x"]]) {
      const run = await crew(args, env);
      assert.deepEqual([run.code, run.stderr], [1, args.includes("--force") ? "crew: unknown option --force (crew transfer --help)\n" : USAGE], args.join(" "));
    }
    assert.equal((await crew(["transfer", "--thread"], env)).stderr, "crew: --thread needs a value\n");
    assert.equal((await crew(["transfer", "beta"], env)).stderr, "crew: You are not in a live call: crew transfer moves a live call.\n");
    const call = app.stub.start("alpha");
    assert.equal((await crew(["transfer", "beta", "--note", "x".repeat(601)], env)).stderr, "crew: The note is too long: 600 characters at most.\n");
    assert.equal((await crew(["transfer", "Laptop/front"], env)).stderr, 'crew: Unknown server "Laptop"; the servers: Mac, Lab.\n');
    assert.equal((await crew(["transfer", "gamma"], env)).stderr, 'crew: unknown agent "gamma"; the other super agents: beta (Beta)\n');
    const run = await crew(["transfer", "beta", "--note", "Он хочет обсудить релиз."], env);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.stdout, "transferred to Beta. He hears them now, not you: nothing more you write in this call is spoken. Write what matters from this call into memory, then end this turn with (silent).\n");
    assert.ok(app.stub.log.includes(`transfer ${call.id} beta`));
    app.stub.end(call.id);
  });

  test("directory: this server first, then the others; a server named adds its sub-agents; an unknown one is refused", async () => {
    const all = await crew(["directory"], env);
    assert.equal(all.code, 0, all.stderr);
    const lines = all.stdout.trimEnd().split("\n");
    assert.match(lines[0]!, /^Box\/alpha «Alpha» · \S.* · Alpha lives in .+\.$/);
    assert.match(lines[1]!, /^Box\/beta «Beta» · /);
    assert.deepEqual(lines.slice(2, 5), ["Box · server Box · orchestrator Several possible orchestrators", "Box · project alpha · orchestrator alpha", "Box · project beta · orchestrator beta"]);
    assert.deepEqual(lines.slice(5), ["Mac/front «Front» (front) · idle · Routes calls.", "Lab: unreachable (connect ECONNREFUSED)"]);
    assert.equal((await crew(["directory", "mac"], env)).stdout, "Mac/front «Front» (front) · idle · Routes calls.\n  t-mac-1 · running · «Nightly import»\n");
    assert.equal((await crew(["directory", "Laptop"], env)).stderr, 'crew: Unknown server "Laptop"; the servers: Box, Mac, Lab.\n');
    assert.equal((await crew(["directory", "a", "b"], env)).stderr, "crew: usage: crew directory [<Server>]\n");
  });
});
