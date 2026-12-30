import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { loadConfig, repoRoot } from "../server/config.ts";
import { UserError } from "../server/errors.ts";
import { boot, fixture, makeApp, type TestApp, tempDir, userMessages, waitFor } from "./helpers.ts";

const LIST = "Box=http://box.test,Mac=http://mac.test,Lab=http://lab.test";
const CLI = join(repoRoot, "cli", "crew.ts");
const BAD_ID = "A project id is lowercase letters, digits and dashes, up to 40 characters, starting with a letter or a digit and not ending in a dash.";
const STAMP = "20261201-100000";

let app: TestApp | undefined;

afterEach(async () => {
  await app?.cleanup();
  app = undefined;
});

function front(env: Record<string, string> = {}): TestApp {
  app = makeApp({ env: { CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Box", CREW_FRONT_AGENT: "alpha", ...env } });
  return app;
}

async function refused(promise: Promise<unknown>, status: number, message: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof UserError, String(error));
    assert.deepEqual([error.status, error.message], [status, message]);
    return true;
  });
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
}

function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string, prefix: string) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      out.push(`${prefix}${name}`);
      if (lstatSync(path).isDirectory() && name !== ".git") walk(path, `${prefix}${name}/`);
    }
  };
  if (existsSync(dir)) walk(dir, "");
  return out;
}

function saved(a: TestApp, id: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(a.fx.home, "agents", id, "agent.json"), "utf8")) as Record<string, unknown>;
}

function noticesOf(a: TestApp, agentId: string): string[] {
  return a.store
    .recentMessages(agentId, 50)
    .filter((message) => message.kind === "notice")
    .map((message) => String((message.body as { text?: unknown }).text));
}

async function made(a: TestApp, id = "shop", extra: Record<string, unknown> = {}): Promise<string> {
  const done = await a.projects.run("alpha", { command: "create", id, title: "Shop", about: "Sells boats at the show.", ...extra });
  return done.text;
}

describe("crew project: who may", () => {
  test("only the front agent: another agent is refused with the front agent's name, nothing is made, and the refusal is an event", async () => {
    const a = front();
    for (const command of ["create", "list", "archive", "restore", "remove"]) await refused(a.projects.run("beta", { command, id: "shop" }), 403, "Only the front agent manages projects: ask Alpha.");
    assert.deepEqual(listing(join(a.fx.dir, "new-projects")), []);
    const events = a.store.events("project-refused");
    assert.equal(events.length, 5);
    assert.deepEqual(events.at(-1)!.detail, { command: "create", id: "shop", error: "Only the front agent manages projects: ask Alpha.", by: { agentId: "beta" } });
  });

  test("a server with no front agent: nobody may", async () => {
    app = makeApp({ env: { CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Box" } });
    await refused(app.projects.run("alpha", { command: "list" }), 403, "Projects are managed by the front agent, and this server has none configured: set CREW_FRONT_AGENT.");
  });

  test("a voice chat never may, even when it is the configured front agent", async () => {
    const fx = fixture({ CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Box", CREW_FRONT_AGENT: "chat" });
    mkdirSync(join(fx.home, "agents", "chat"), { recursive: true });
    writeFileSync(join(fx.home, "agents", "chat", "agent.json"), JSON.stringify({ id: "chat", name: "Chat", projectRoot: join(fx.dir, "projects/alpha"), worktrees: false, sourceThreadId: "t-source", forkThreadId: "t-fork" }));
    writeFileSync(join(fx.home, "agents", "chat", "area.md"), "## Your area: {{name}}\n\nTalk.\n");
    app = makeApp({ fx });
    assert.ok(app.agents.has("chat"));
    await refused(app.projects.run("chat", { command: "list" }), 403, "A voice chat does not manage projects.");
  });
});

describe("crew project create", () => {
  test("what «New agent» does, in CREW_PROJECTS_DIR/<id>: a git repository with a README and one commit, the T3 project, a look nobody has, its greeting; agent.json gets madeFolder and createdBy", async () => {
    const a = front();
    await boot(a);
    const root = join(a.fx.dir, "new-projects", "shop");
    assert.equal(await made(a), `created shop «Shop» on Box in ${root}`);
    assert.deepEqual(readdirSync(root).sort(), [".git", "README.md"]);
    assert.equal(git(root, "rev-list", "--count", "HEAD"), "1");
    assert.equal(readFileSync(join(root, "README.md"), "utf8"), "# Shop\n\nSells boats at the show.\n");
    assert.equal(a.fake.projectTitles.get(a.fake.projectIdForRoot(root)!), "Shop");
    assert.ok(a.agents.has("shop"));
    const looks = a.agents.list.map((agent) => a.store.agent(agent.id)?.look ?? "").filter(Boolean);
    assert.ok(looks.length >= 1);
    assert.equal(new Set(looks).size, looks.length, looks.join(" "));
    assert.deepEqual(saved(a, "shop"), { id: "shop", name: "Shop", projectRoot: root, worktrees: true, createdAt: "2026-12-01T10:00:00.000Z", madeFolder: true, createdBy: "alpha" });
    const thread = await waitFor(() => a.store.agent("shop")?.current_thread_id);
    assert.match(userMessages(a, thread)[0]!, /\n\[Crew · created\]\n.*Your name: Shop\./);
    assert.deepEqual(a.store.events("project-created")[0]!.detail, { id: "shop", name: "Shop", folder: root, by: { agentId: "alpha" } });
  });

  test("without --title the name is the id, without --about a default area; a taken id or folder is refused with the roster's own sentence", async () => {
    const a = front();
    assert.equal(await a.projects.run("alpha", { command: "create", id: "notes" }).then((done) => done.text), `created notes «notes» on Box in ${join(a.fx.dir, "new-projects", "notes")}`);
    await refused(a.projects.run("alpha", { command: "create", id: "beta" }), 409, "There is already an agent called beta: pick another name.");
    mkdirSync(join(a.fx.dir, "new-projects", "taken"));
    await refused(a.projects.run("alpha", { command: "create", id: "taken" }), 409, `The folder ${join(a.fx.dir, "new-projects", "taken")} already exists: pick another name.`);
    await refused(a.projects.run("alpha", { command: "create", id: "long", title: "x".repeat(33) }), 400, "--title: Name: 1 to 32 characters.");
    await refused(a.projects.run("alpha", { command: "create", id: "long", about: "y".repeat(301) }), 400, "--about is one line of at most 300 characters.");
  });

  test("ids follow the roster's rule: a path, an absolute path, NUL, a trailing dot or dash, upper case, 41 or 200 characters are refused and nothing is made", async () => {
    const a = front();
    for (const id of ["../x", "/etc", "a/b", "shop\u0000x", "shop.", "shop-", "-shop", "Shop", "SHOP", ".trash", "", " ", "x".repeat(41), "x".repeat(200), "шоп"]) {
      await refused(a.projects.run("alpha", { command: "create", id }), 400, BAD_ID);
      for (const command of ["archive", "restore", "remove"]) await refused(a.projects.run("alpha", { command, id }), 400, BAD_ID);
    }
    await refused(a.projects.run("alpha", { command: "create", id: 7 }), 400, BAD_ID);
    assert.deepEqual(listing(join(a.fx.dir, "new-projects")), []);
    assert.ok(!existsSync(join(a.fx.dir, "x")));
    assert.equal(a.agents.list.length, 2);
  });

  test("an unknown command or server is refused in one sentence; --on this server's own name or here runs here", async () => {
    const a = front();
    await refused(a.projects.run("alpha", { command: "delete", id: "shop" }), 400, "usage: crew project create <id> [--title <name>] [--about <one line>] [--on <Server>] | list [--on <Server>] [--all] | archive|restore|remove <id> [--on <Server>]");
    await refused(a.projects.run("alpha", { command: "list", on: "Laptop" }), 404, 'Unknown server "Laptop"; the servers: Box, Mac, Lab.');
    assert.match((await a.projects.run("alpha", { command: "list", on: "box" })).text, /^alpha «Alpha» · active · /);
    assert.match((await a.projects.run("alpha", { command: "list", on: "here" })).text, /^alpha «Alpha» · active · /);
  });
});

describe("crew project archive, restore and remove", () => {
  test("archive takes it out of the apps and deletes nothing; during a call with it the roster's sentence; list shows each agent's state and folder", async () => {
    const a = front();
    await made(a);
    const root = join(a.fx.dir, "new-projects", "shop");
    const call = a.stub.start("shop");
    await refused(a.projects.run("alpha", { command: "archive", id: "shop" }), 409, "End the call with Shop first.");
    a.stub.end(call.id);
    assert.equal((await a.projects.run("alpha", { command: "archive", id: "shop" })).text, "archived shop «Shop» on Box");
    assert.ok(!a.agents.has("shop"));
    assert.deepEqual(readdirSync(root).sort(), [".git", "README.md"]);
    assert.deepEqual((await a.projects.run("alpha", { command: "list" })).text.split("\n"), [
      `alpha «Alpha» · active · ${join(a.fx.dir, "projects/alpha")}`,
      `beta «Beta» · active · ${join(a.fx.dir, "projects/beta")}`,
      `shop «Shop» · archived · ${root}`,
    ]);
    assert.deepEqual(a.store.events("project-archived")[0]!.detail, { id: "shop", name: "Shop", by: { agentId: "alpha" } });
    await refused(a.projects.run("alpha", { command: "archive", id: "ghost" }), 404, "There is no agent ghost.");
  });

  test("remove is only for an archived agent whose folder Crew made: it is renamed into .trash, nothing is deleted, the front agent's chat is told, and restore brings it back", async () => {
    const a = front();
    await made(a);
    const projects = join(a.fx.dir, "new-projects");
    const root = join(projects, "shop");
    writeFileSync(join(root, "notes.md"), "keep me\n");
    await refused(a.projects.run("alpha", { command: "remove", id: "shop" }), 409, "Archive Shop first.");
    await a.projects.run("alpha", { command: "archive", id: "shop" });
    const before = listing(root);
    const trash = join(projects, ".trash", `shop-${STAMP}`);
    assert.equal((await a.projects.run("alpha", { command: "remove", id: "shop" })).text, `removed shop «Shop» on Box: its folder is in ${trash}; crew project restore shop brings it back`);
    assert.ok(!existsSync(root));
    assert.deepEqual(listing(trash), before);
    assert.equal(readFileSync(join(trash, "notes.md"), "utf8"), "keep me\n");
    assert.deepEqual(saved(a, "shop"), { id: "shop", name: "Shop", projectRoot: root, worktrees: true, createdAt: "2026-12-01T10:00:00.000Z", madeFolder: true, createdBy: "alpha", removedAt: "2026-12-01T10:00:00.000Z", trash });
    assert.deepEqual(noticesOf(a, "alpha").at(-1), `Removed Shop: its folder is in ${trash}. crew project restore shop brings it back.`);
    assert.ok((await a.projects.run("alpha", { command: "list" })).text.split("\n").includes(`shop «Shop» · removed · ${trash}`));
    assert.deepEqual(a.store.events("project-removed")[0]!.detail, { id: "shop", name: "Shop", folder: root, trash, by: { agentId: "alpha" } });
    await refused(a.projects.run("alpha", { command: "remove", id: "shop" }), 409, `Shop is already removed: its folder is in ${trash}.`);

    assert.equal((await a.projects.run("alpha", { command: "restore", id: "shop" })).text, `restored shop «Shop» on Box in ${root}`);
    assert.ok(a.agents.has("shop"));
    assert.deepEqual(listing(root), before);
    assert.ok(!existsSync(trash));
    assert.deepEqual(saved(a, "shop"), { id: "shop", name: "Shop", projectRoot: root, worktrees: true, createdAt: "2026-12-01T10:00:00.000Z", madeFolder: true, createdBy: "alpha" });
    assert.deepEqual(a.store.events("project-restored")[0]!.detail, { id: "shop", name: "Shop", folder: root, by: { agentId: "alpha" } });

    await a.projects.run("alpha", { command: "archive", id: "shop" });
    await a.projects.run("alpha", { command: "remove", id: "shop" });
    await a.projects.run("alpha", { command: "restore", id: "shop" });
    await a.projects.run("alpha", { command: "archive", id: "shop" });
    mkdirSync(trash);
    assert.match((await a.projects.run("alpha", { command: "remove", id: "shop" })).text, new RegExp(`its folder is in ${join(projects, ".trash", `shop-${STAMP}-2`)};`));
    assert.deepEqual(readdirSync(trash), []);
  });

  test("restore of a removed agent is refused when its place is taken again, and when what is in the trash is not its plain folder; nothing moves", async () => {
    const a = front();
    await made(a);
    const projects = join(a.fx.dir, "new-projects");
    const root = join(projects, "shop");
    const trash = join(projects, ".trash", `shop-${STAMP}`);
    await a.projects.run("alpha", { command: "archive", id: "shop" });
    await a.projects.run("alpha", { command: "remove", id: "shop" });
    mkdirSync(root);
    writeFileSync(join(root, "new.md"), "new\n");
    await refused(a.projects.run("alpha", { command: "restore", id: "shop" }), 409, `${root} exists again: move it away first.`);
    assert.deepEqual([listing(root), existsSync(join(trash, "README.md"))], [["new.md"], true]);
    renameSync(root, join(a.fx.dir, "moved-away"));
    symlinkSync(join(a.fx.dir, "elsewhere"), root);
    await refused(a.projects.run("alpha", { command: "restore", id: "shop" }), 409, `${root} exists again: move it away first.`);
    renameSync(root, join(a.fx.dir, "dangling"));

    const outside = join(a.fx.dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.md"), "outside\n");
    renameSync(trash, join(a.fx.dir, "parked"));
    symlinkSync(outside, trash);
    await refused(a.projects.run("alpha", { command: "restore", id: "shop" }), 409, `Shop's folder is no longer in the trash at ${trash}.`);
    assert.ok(!existsSync(root));
    assert.ok(lstatSync(trash).isSymbolicLink());
    assert.deepEqual(listing(outside), ["secret.md"]);
    assert.ok(!a.agents.has("shop"));

    writeFileSync(join(a.fx.home, "agents", "shop", "agent.json"), JSON.stringify({ ...saved(a, "shop"), trash: outside }));
    await refused(a.projects.run("alpha", { command: "restore", id: "shop" }), 409, `Shop's folder is no longer in the trash at ${outside}.`);
    assert.deepEqual(listing(outside), ["secret.md"]);
  });

  test("the front agent stays: archive and remove of this server's own front agent are refused in one sentence; the apps' archive is unchanged", async () => {
    const a = front();
    for (const command of ["archive", "remove"]) await refused(a.projects.run("alpha", { command, id: "alpha" }), 409, "Alpha is the front agent of Box: it stays.");
    assert.ok(a.agents.has("alpha"));
    assert.deepEqual(
      a.store.events("project-refused").map((event) => event.detail),
      ["remove", "archive"].map((command) => ({ command, id: "alpha", error: "Alpha is the front agent of Box: it stays.", by: { agentId: "alpha" } })),
    );
    assert.equal((await a.projects.run("alpha", { command: "archive", id: "beta" })).text, "archived beta «Beta» on Box");
    assert.deepEqual(await a.roster.run({ t: "agent.archive", nonce: "n", agentId: "alpha" }), { ok: true, agentId: "alpha" });
    assert.ok(!a.agents.has("alpha"));
  });

  test("the apps' restore of a removed agent also brings its folder back from the trash", async () => {
    const a = front();
    await made(a);
    const root = join(a.fx.dir, "new-projects", "shop");
    await a.projects.run("alpha", { command: "archive", id: "shop" });
    await a.projects.run("alpha", { command: "remove", id: "shop" });
    assert.deepEqual(await a.roster.run({ t: "agent.restore", nonce: "n", agentId: "shop" }), { ok: true, agentId: "shop" });
    assert.ok(existsSync(join(root, "README.md")));
    assert.equal(saved(a, "shop").trash, undefined);
  });

  test("remove refuses an agents-file agent, an agent whose folder Crew did not make, a symlinked folder, a folder outside CREW_PROJECTS_DIR and a symlinked trash, and moves nothing", async () => {
    const fx = fixture({ CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Box", CREW_FRONT_AGENT: "alpha" }, (defaults) => [...defaults, { id: "gamma", name: "Gamma", projectRoot: join(String(defaults[0]!.projectRoot), "..", "..", "new-projects", "gamma"), worktrees: false }]);
    const projects = join(fx.dir, "new-projects");
    mkdirSync(join(projects, "gamma"), { recursive: true });
    writeFileSync(join(projects, "gamma", "plan.md"), "gamma\n");
    app = makeApp({ fx });
    const a = app;
    await a.projects.run("alpha", { command: "archive", id: "gamma" });
    await refused(a.projects.run("alpha", { command: "remove", id: "gamma" }), 409, "Gamma's folder was not made by Crew: it stays where it is.");
    await a.projects.run("alpha", { command: "archive", id: "beta" });
    await refused(a.projects.run("alpha", { command: "remove", id: "beta" }), 409, "Beta's folder was not made by Crew: it stays where it is.");

    await made(a, "plain", { title: "Plain" });
    await a.projects.run("alpha", { command: "archive", id: "plain" });
    const plain = saved(a, "plain");
    writeFileSync(join(a.fx.home, "agents", "plain", "agent.json"), JSON.stringify({ ...plain, madeFolder: false }));
    await refused(a.projects.run("alpha", { command: "remove", id: "plain" }), 409, "Plain's folder was not made by Crew: it stays where it is.");
    writeFileSync(join(a.fx.home, "agents", "plain", "agent.json"), JSON.stringify(plain));

    const outside = join(fx.dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.md"), "outside\n");
    const root = join(projects, "plain");
    renameSync(root, join(fx.dir, "plain-real"));
    symlinkSync(outside, root);
    await refused(a.projects.run("alpha", { command: "remove", id: "plain" }), 409, "Plain's folder was not made by Crew: it stays where it is.");
    assert.ok(lstatSync(root).isSymbolicLink());
    assert.deepEqual(listing(outside), ["secret.md"]);
    renameSync(root, join(fx.dir, "link-parked"));
    mkdirSync(join(projects, "inside"));
    symlinkSync(join(projects, "inside"), root);
    await refused(a.projects.run("alpha", { command: "remove", id: "plain" }), 409, "Plain's folder was not made by Crew: it stays where it is.");
    renameSync(root, join(fx.dir, "link-parked-2"));
    renameSync(join(fx.dir, "plain-real"), root);

    writeFileSync(join(a.fx.home, "agents", "plain", "agent.json"), JSON.stringify({ ...plain, projectRoot: outside }));
    await refused(a.projects.run("alpha", { command: "remove", id: "plain" }), 409, "Plain's folder was not made by Crew: it stays where it is.");
    assert.deepEqual(listing(outside), ["secret.md"]);
    writeFileSync(join(a.fx.home, "agents", "plain", "agent.json"), JSON.stringify(plain));

    symlinkSync(outside, join(projects, ".trash"));
    await refused(a.projects.run("alpha", { command: "remove", id: "plain" }), 409, `${join(projects, ".trash")} is not a plain folder inside the projects folder: Crew moves nothing there.`);
    assert.deepEqual([listing(outside), existsSync(join(root, "README.md"))], [["secret.md"], true]);
    assert.deepEqual(listing(join(projects, "gamma")), ["plan.md"]);
  });
});

describe("the settings: CREW_ADMIN_FROM and CREW_PEER_KEY_FILE", () => {
  test("CREW_ADMIN_FROM names servers of CREW_ENVIRONMENTS, case ignored, default nobody; an unknown name stops the start in one line", () => {
    assert.deepEqual(loadConfig({ CREW_ENVIRONMENTS: LIST }).adminFrom, []);
    assert.deepEqual(loadConfig({ CREW_ENVIRONMENTS: LIST, CREW_ADMIN_FROM: " mac, LAB ,," }).adminFrom, ["Mac", "Lab"]);
    assert.throws(() => loadConfig({ CREW_ENVIRONMENTS: LIST, CREW_ADMIN_FROM: "Mac,Laptop" }), { message: 'CREW_ADMIN_FROM "Laptop" is not one of CREW_ENVIRONMENTS (Box, Mac, Lab)' });
    assert.throws(() => loadConfig({ CREW_ADMIN_FROM: "Mac" }), { message: 'CREW_ADMIN_FROM "Mac" is not one of CREW_ENVIRONMENTS (none)' });
  });

  test("CREW_PEER_KEY_FILE defaults to keys/peer.key in the config folder", () => {
    const dir = tempDir();
    assert.equal(loadConfig({ CREW_CONFIG_DIR: dir }).peerKeyFile, join(dir, "keys", "peer.key"));
    assert.equal(loadConfig({ CREW_CONFIG_DIR: dir, CREW_PEER_KEY_FILE: join(dir, "other.key") }).peerKeyFile, join(dir, "other.key"));
  });

  test("a key file that is missing, empty, too short or unreadable: the server starts, says so once in the log without the content, and --on is off", async () => {
    const dir = tempDir();
    const short = join(dir, "short.key");
    writeFileSync(short, "c2VjcmV0LXNob3J0");
    const folder = join(dir, "folder.key");
    mkdirSync(folder);
    const empty = join(dir, "empty.key");
    writeFileSync(empty, "");
    for (const [file, reason] of [[join(dir, "none.key"), "missing"], [empty, "empty"], [short, "too short"], [folder, "unreadable"]] as const) {
      const a = front({ CREW_PEER_KEY_FILE: file, CREW_ADMIN_FROM: "Mac" });
      assert.equal(a.peerKeyOff, reason);
      const events = a.store.events("peer-key-off");
      assert.deepEqual(events.map((event) => event.detail), [{ reason, file }]);
      assert.ok(!JSON.stringify(a.store.events()).includes("c2VjcmV0"));
      await refused(a.projects.run("alpha", { command: "list", on: "Mac" }), 403, "This server has no peer key: project commands for other servers are off.");
      await a.cleanup();
      app = undefined;
    }
  });
});

type Run = { code: number | null; stdout: string; stderr: string };

function crew(args: string[], env: Record<string, string>): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--no-warnings", CLI, ...args], { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", CREW_CONFIG_DIR: join(tmpdir(), `crew-cli-no-install-${process.pid}`), ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end("");
  });
}

describe("crew project on the command line", () => {
  test("--help lists the five commands; a wrong form is the usage; a refusal is one line and exit 1; a success prints the line", async () => {
    const a = front();
    const { alpha, beta } = await boot(a);
    const port = await a.listen();
    const env = { CREW_HOME: a.fx.home, CREW_PORT: String(port), T3CODE_THREAD_ID: alpha };
    const help = await crew(["--help"], {});
    for (const line of ["crew project create <id> [--title <name>] [--about <one line>] [--on <Server>]", "crew project list [--on <Server>] [--all]", "crew project archive|restore|remove <id> [--on <Server>]"]) assert.ok(help.stdout.includes(line), line);
    const usage = "crew: usage: crew project create <id> [--title <name>] [--about <one line>] [--on <Server>] | list [--on <Server>] [--all] | archive|restore|remove <id> [--on <Server>]\n";
    for (const args of [["project"], ["project", "delete", "shop"], ["project", "create"], ["project", "create", "a", "b"], ["project", "archive"], ["project", "list", "extra"], ["project", "remove", "shop", "--all"], ["project", "create", "shop", "--force"], ["project", "list", "--title", "x"]]) {
      const run = await crew(args, env);
      assert.deepEqual([run.code, run.stderr], [1, args.includes("--force") ? "crew: unknown option --force (crew project --help)\n" : usage], args.join(" "));
    }
    assert.equal((await crew(["project", "create", "shop", "--on"], env)).stderr, "crew: --on needs a value\n");
    const other = await crew(["project", "list"], { ...env, T3CODE_THREAD_ID: beta });
    assert.deepEqual([other.code, other.stderr], [1, "crew: Only the front agent manages projects: ask Alpha.\n"]);
    const bad = await crew(["project", "create", "../x"], env);
    assert.deepEqual([bad.code, bad.stderr], [1, `crew: ${BAD_ID}\n`]);
    const done = await crew(["project", "create", "shop", "--title", "Shop", "--about", "Sells boats."], env);
    assert.deepEqual([done.code, done.stdout], [0, `created shop «Shop» on Box in ${join(a.fx.dir, "new-projects", "shop")}\n`]);
    const archived = await crew(["project", "archive", "shop"], env);
    assert.deepEqual([archived.code, archived.stdout], [0, "archived shop «Shop» on Box\n"]);
    const noKey = await crew(["project", "list", "--on", "Mac"], env);
    assert.deepEqual([noKey.code, noKey.stderr], [1, "crew: This server has no peer key: project commands for other servers are off.\n"]);
  });
});
