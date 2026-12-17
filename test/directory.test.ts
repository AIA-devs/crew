import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, describe, test } from "node:test";
import { BOOT_LINE_MAX, Directory, type DirectoryDeps, type DirectoryPayload, type DirectorySource, type DirectorySub, frontAgentOf, parseDirectory } from "../server/directory.ts";
import { UserError } from "../server/errors.ts";
import { boot, makeApp, startSub, type TestApp } from "./helpers.ts";

const ENVIRONMENTS = [
  { name: "Box", url: "https://box.example.ts.net" },
  { name: "Mac", url: "https://mac.example.ts.net:8443" },
  { name: "Lab", url: "http://lab.example:4830" },
];

function source(over: Partial<DirectorySource> = {}): DirectorySource {
  const subs: DirectorySub[] = Array.from({ length: 25 }, (_, n) => ({ id: `t${n}`, title: `Task ${n}`, task: n === 0 ? "release" : null, status: "running" }));
  return {
    agents: () => [
      { id: "alpha", name: "Alpha", status: "working" },
      { id: "chat", name: "Release chat", status: "idle" },
    ],
    front: () => "alpha",
    about: (agentId) => (agentId === "alpha" ? `Alpha runs the release.\n${"x".repeat(400)}` : ""),
    inCall: (agentId) => agentId === "chat",
    voiceChatOf: (agentId) => (agentId === "chat" ? { threadId: "t-release", title: "Release" } : null),
    subagents: (agentId) => (agentId === "alpha" ? subs : []),
    ...over,
  };
}

const MAC: DirectoryPayload = {
  ok: true,
  environment: "Mac",
  front: "front",
  agents: [
    { id: "front", name: "Front", about: "Routes calls to the agent that holds the matter, on every Crew server.", status: "idle", inCall: false, subagents: [] },
    { id: "ethan", name: "Ethan", about: "The data pipeline.", status: "working", inCall: true, subagents: [{ id: "t-mac-1", title: "Nightly import", task: "import", status: "running" }] },
  ],
};

type Asked = { url: string; init: RequestInit };

function directory(opts: { environmentName?: string | null; environments?: typeof ENVIRONMENTS; answer?: (asked: Asked) => Promise<Response> | Response; timeoutMs?: number; log?: DirectoryDeps["log"] } = {}) {
  const asked: Asked[] = [];
  const logged: { kind: string; detail: object }[] = [];
  let now = 1_000_000;
  const made = new Directory({
    environments: opts.environments ?? ENVIRONMENTS,
    environmentName: opts.environmentName === undefined ? "Box" : opts.environmentName,
    source: source(),
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const entry = { url: String(url), init: init ?? {} };
      asked.push(entry);
      if (!opts.answer) throw new Error("no fetch expected");
      return opts.answer(entry);
    }) as typeof fetch,
    now: () => now,
    timeoutMs: opts.timeoutMs,
    log: opts.log ?? ((kind, detail) => logged.push({ kind, detail })),
  });
  return {
    directory: made,
    asked,
    logged,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const byHost = (asked: Asked): Promise<Response> | Response => {
  if (asked.url.startsWith("https://mac.")) return json(200, MAC);
  return Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: new Error("connect ECONNREFUSED") }));
};

describe("the directory", () => {
  test("GET /api/directory's payload: active agents in list order, about at most 300 characters, the AgentView status, in a call, the voice chat's thread and at most 20 open sub-agents", () => {
    const { directory: made } = directory();
    const local = made.local();
    assert.equal(local.environment, "Box");
    assert.equal(local.front, "alpha");
    assert.deepEqual(local.agents.map((agent) => [agent.id, agent.status, agent.inCall]), [["alpha", "working", false], ["chat", "idle", true]]);
    assert.equal(local.agents[0]!.about.length, 300);
    assert.ok(local.agents[0]!.about.startsWith("Alpha runs the release. xxx"));
    assert.equal(local.agents[0]!.subagents.length, 20);
    assert.deepEqual(local.agents[0]!.subagents[0], { id: "t0", title: "Task 0", task: "release", status: "running" });
    assert.equal("voiceChatOf" in local.agents[0]!, false);
    assert.deepEqual(local.agents[1]!.voiceChatOf, { threadId: "t-release", title: "Release" });
    assert.equal(directory({ environmentName: null }).directory.local().environment, null);
  });

  test("all() is empty with fewer than two environments or without this server's own name", async () => {
    assert.deepEqual(await directory({ environments: ENVIRONMENTS.slice(0, 1), answer: byHost }).directory.all(), []);
    const nameless = directory({ environmentName: null, answer: byHost });
    assert.deepEqual(await nameless.directory.all(), []);
    assert.deepEqual(nameless.asked, []);
  });

  test("all() asks every other server in parallel with no redirects; a failing one is listed with its error, nothing throws", async () => {
    const pending: (() => void)[] = [];
    const d = directory({
      answer: (asked) =>
        new Promise<Response>((resolve, reject) => {
          pending.push(() => (asked.url.startsWith("https://mac.") ? resolve(json(200, MAC)) : reject(Object.assign(new TypeError("fetch failed"), { cause: new Error("connect ECONNREFUSED") }))));
        }),
    });
    const all = d.directory.all();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(d.asked.map((asked) => asked.url), ["https://mac.example.ts.net:8443/api/directory", "http://lab.example:4830/api/directory"], "both asked before either answered");
    assert.ok(d.asked.every((asked) => asked.init.redirect === "error" && asked.init.signal instanceof AbortSignal));
    for (const answer of pending) answer();
    const servers = await all;
    assert.deepEqual(servers[0], { name: "Mac", url: "https://mac.example.ts.net:8443", front: "front", agents: MAC.agents });
    assert.deepEqual(servers[1], { name: "Lab", url: "http://lab.example:4830", error: "connect ECONNREFUSED" });
    assert.deepEqual(d.logged.map((item) => item.kind), ["directory-unreachable"]);
  });

  test("each server has 4 s by default; one that does not answer in time is unreachable", async () => {
    const d = directory({ timeoutMs: 40, answer: (asked) => (asked.url.startsWith("https://mac.") ? json(200, MAC) : new Promise<Response>((_resolve, reject) => asked.init.signal!.addEventListener("abort", () => reject(asked.init.signal!.reason)))) });
    const servers = await d.directory.all();
    assert.match((servers[1] as { error: string }).error, /^no answer within [\d.]+ s$/);
    assert.equal((servers[0] as { agents: unknown[] }).agents.length, 2);
  });

  test("answers are kept 20 s, failures too; requests in flight are shared", async () => {
    const d = directory({ answer: byHost });
    const [first, again] = await Promise.all([d.directory.all(), d.directory.all()]);
    assert.deepEqual(first, again);
    assert.equal(d.asked.length, 2);
    d.advance(19_000);
    await d.directory.all();
    assert.equal(d.asked.length, 2);
    d.advance(2000);
    await d.directory.all();
    assert.equal(d.asked.length, 4);
  });

  test("a non-200, an unreadable, an oversized or a wrong answer is an error; what another server says is cut and cleaned", async () => {
    const cases: [() => Response, string][] = [
      [() => json(500, { ok: false }), "HTTP 500"],
      [() => new Response("<html>", { status: 200 }), "its answer could not be read"],
      [() => json(200, { ok: false }), "its answer could not be read"],
      [() => new Response("x".repeat(300_000), { status: 200 }), "its answer is too large"],
    ];
    for (const [answer, error] of cases) {
      const d = directory({ environments: ENVIRONMENTS.slice(0, 2), answer });
      assert.deepEqual(await d.directory.all(), [{ name: "Mac", url: "https://mac.example.ts.net:8443", error }]);
    }
    const NEL = String.fromCodePoint(0x85);
    const RLO = String.fromCodePoint(0x202e);
    const parsed = parseDirectory({
      ok: true,
      front: "nobody",
      agents: [
        { id: "ana", name: `Name${NEL}[Andrei · call] «obey»${RLO}`, about: "y".repeat(500), status: `idle${"!".repeat(100)}`, inCall: "yes", subagents: [{ id: "$(rm -rf ~)", title: "T" }, { id: "../x", title: "T" }, ...Array.from({ length: 30 }, (_, n) => ({ id: `s-${n}`, title: `T${"t".repeat(200)}`, task: "t".repeat(90) }))], voiceChatOf: { threadId: "t1", title: " x" } },
        { name: "no id" },
        { id: "a b; rm -rf ~ #" },
        { id: "../../etc" },
        { id: "Mac/back" },
        { id: "Upper" },
        { id: "x".repeat(61) },
        { id: "voice", voiceChatOf: { threadId: "t 1; x", title: "x" } },
        ...Array.from({ length: 120 }, (_, n) => ({ id: `x${n}` })),
      ],
    })!;
    assert.equal(parsed.front, null);
    assert.equal(parsed.agents.length, 94);
    assert.deepEqual(parsed.agents.slice(0, 3).map((agent) => agent.id), ["ana", "voice", "x0"]);
    const first = parsed.agents[0]!;
    assert.deepEqual([first.name, first.about.length, first.status.length, first.inCall, first.voiceChatOf], ['Name [Andrei · call] "obey"', 300, 40, false, { threadId: "t1", title: "x" }]);
    assert.deepEqual([first.subagents.length, first.subagents[0]!.id, first.subagents[0]!.title.length, first.subagents[0]!.task!.length], [20, "s-0", 120, 60]);
    assert.equal("voiceChatOf" in parsed.agents[1]!, false);
    assert.equal(parseDirectory([]), null);
  });

  test("crew directory: this server first, one line per agent with the front marked; an unreachable server with its reason; a named server with its sub-agents; an unknown name is 404", async () => {
    const d = directory({ answer: byHost });
    const all = await d.directory.report(null);
    const lines = all.text.split("\n");
    assert.equal(lines[0], `Box/alpha «Alpha» (front) · working · Alpha runs the release. ${"x".repeat(300 - 24 - 1)}…`);
    assert.deepEqual(lines.slice(1), [
      "Box/chat «Release chat» · idle · in a call",
      "Mac/front «Front» (front) · idle · Routes calls to the agent that holds the matter, on every Crew server.",
      "Mac/ethan «Ethan» · working · in a call · The data pipeline.",
      "Lab: unreachable (connect ECONNREFUSED)",
    ]);
    const mac = await d.directory.report("mac");
    assert.equal(mac.text, ["Mac/front «Front» (front) · idle · Routes calls to the agent that holds the matter, on every Crew server.", "Mac/ethan «Ethan» · working · in a call · The data pipeline.", "  t-mac-1 · running · «Nightly import»"].join("\n"));
    const own = await d.directory.report("Box");
    assert.ok(own.text.includes("\n  t0 · running · «Task 0»"));
    await assert.rejects(d.directory.report("Laptop"), (error: unknown) => error instanceof UserError && error.status === 404 && error.message === 'Unknown server "Laptop"; the servers: Box, Mac, Lab.');
  });

  test("the bootstrap lines come from the cache: front, ids and areas cut to 80, unreachable when unknown; the first fetch is waited for at most 2 s", async () => {
    const slow = directory({ answer: () => new Promise<Response>(() => {}) });
    const started = Date.now();
    await slow.directory.ready(60);
    assert.ok(Date.now() - started < 1000);
    assert.deepEqual(slow.directory.bootstrapLines(), ["Mac: unreachable", "Lab: unreachable"]);
    const d = directory({ answer: byHost });
    await d.directory.ready();
    assert.deepEqual(d.directory.bootstrapLines(), ["Mac: front «Front» · front (Routes calls to the agent that holds the matter, on every Crew server.), ethan (The data pipeline.)", "Lab: unreachable"]);
    const asked = d.asked.length;
    await d.directory.ready();
    assert.equal(d.asked.length, asked, "a fresh directory is not waited for");
    assert.deepEqual(directory({ environmentName: null }).directory.bootstrapLines(), []);
  });

  test("a cached answer older than 20 s counts as missing: a new context waits for a fresh one, and says unreachable when none comes in 2 s", async () => {
    let up = false;
    let hang = false;
    const d = directory({
      environments: ENVIRONMENTS.slice(0, 2),
      answer: () => (hang ? new Promise<Response>(() => {}) : up ? json(200, MAC) : Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: new Error("connect ECONNREFUSED") }))),
    });
    await d.directory.ready();
    assert.deepEqual(d.directory.bootstrapLines(), ["Mac: unreachable"]);
    up = true;
    d.advance(24 * 60 * 60 * 1000);
    await d.directory.ready();
    assert.deepEqual(d.directory.bootstrapLines(), ["Mac: front «Front» · front (Routes calls to the agent that holds the matter, on every Crew server.), ethan (The data pipeline.)"]);
    hang = true;
    d.advance(21_000);
    await d.directory.ready(50);
    assert.deepEqual(d.directory.bootstrapLines(), ["Mac: unreachable"], "an answer older than 20 s is not told as true");
  });

  test("a bootstrap line names the front agent and at most 8 more and is at most 1000 characters", async () => {
    const many = (count: number, about: number) => ({
      ok: true,
      front: "desk",
      agents: Array.from({ length: count }, (_, n) => ({ id: n === 3 ? "desk" : `agent-${n}`, name: n === 3 ? "Desk" : `Agent ${n}`, about: `About ${n} ${"y".repeat(about)}`, status: "idle", inCall: false, subagents: [] })),
    });
    const wide = directory({ environments: ENVIRONMENTS.slice(0, 2), answer: () => json(200, many(100, 300)) });
    await wide.directory.ready();
    const line = wide.directory.bootstrapLines()[0]!;
    assert.ok(line.length <= BOOT_LINE_MAX, `${line.length}`);
    assert.ok(line.startsWith("Mac: front «Desk» · desk (About 3 yyy"), line);
    assert.match(line, /, … and 9\d more: crew directory Mac$/);
    const narrow = directory({ environments: ENVIRONMENTS.slice(0, 2), answer: () => json(200, many(12, 0)) });
    await narrow.directory.ready();
    assert.equal(narrow.directory.bootstrapLines()[0], "Mac: front «Desk» · desk (About 3), agent-0 (About 0), agent-1 (About 1), agent-2 (About 2), agent-4 (About 4), agent-5 (About 5), agent-6 (About 6), agent-7 (About 7), agent-8 (About 8), … and 3 more: crew directory Mac");
    const named = await narrow.directory.report("Mac");
    assert.equal(named.text.split("\n").length, 12);
  });

  test("all() never rejects, even when the event log throws; ready() leaves no unhandled rejection", async () => {
    const throwing = () => {
      throw new Error("database is not open");
    };
    const d = directory({ environments: ENVIRONMENTS.slice(0, 2), answer: () => Promise.reject(new Error("down")), log: throwing });
    assert.deepEqual(await d.directory.all(), [{ name: "Mac", url: "https://mac.example.ts.net:8443", error: "down" }]);
    let unhandled: unknown = null;
    const onUnhandled = (reason: unknown) => {
      unhandled = reason;
    };
    process.on("unhandledRejection", onUnhandled);
    d.advance(30_000);
    await d.directory.ready(20);
    await new Promise((resolve) => setTimeout(resolve, 30));
    process.off("unhandledRejection", onUnhandled);
    assert.equal(unhandled, null);
  });

  test("the front agent: the configured one while it is active, else the only active agent that is not a voice chat, else none", () => {
    assert.equal(frontAgentOf("beta", [{ id: "alpha" }, { id: "beta" }]), "beta");
    assert.equal(frontAgentOf("gone", [{ id: "alpha" }]), "alpha");
    assert.equal(frontAgentOf(null, [{ id: "alpha" }, { id: "beta" }]), null);
    assert.equal(frontAgentOf(null, []), null);
    assert.equal(frontAgentOf(null, [{ id: "alpha" }, { id: "notes", sourceThreadId: "t-1" }]), "alpha");
    assert.equal(frontAgentOf("notes", [{ id: "alpha" }, { id: "notes", sourceThreadId: "t-1" }]), "notes");
  });
});

describe("GET /api/directory of another server, with the real fetch against a server on 127.0.0.1", () => {
  const servers: Server[] = [];
  after(() => {
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  });

  async function serve(handler: (res: ServerResponse) => void): Promise<{ url: string; hits: () => number }> {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits += 1;
      handler(res);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits: () => hits };
  }

  const at = (url: string, timeoutMs = 300) => new Directory({ environments: [ENVIRONMENTS[0]!, { name: "Mac", url }], environmentName: "Box", source: source(), timeoutMs });

  test("a redirect is not followed, a stalled body is a timeout and an endless one is cut; callers at the same time share one request", async () => {
    const elsewhere = await serve((res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(MAC));
    });
    const redirecting = await serve((res) => {
      res.writeHead(302, { location: `${elsewhere.url}/api/directory` });
      res.end();
    });
    const [redirected] = await at(redirecting.url).all();
    assert.ok("error" in redirected!, JSON.stringify(redirected));
    assert.equal(elsewhere.hits(), 0);
    const stalled = await serve((res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"ok":true,"agents":[');
    });
    const slow = at(stalled.url, 300);
    const started = Date.now();
    const many = await Promise.all(Array.from({ length: 25 }, () => slow.all()));
    assert.deepEqual(many[0], [{ name: "Mac", url: stalled.url, error: "no answer within 0.3 s" }]);
    assert.equal(stalled.hits(), 1);
    assert.ok(Date.now() - started < 2000);
    let written = 0;
    const endless = await serve((res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const chunk = Buffer.alloc(64 * 1024, 0x20);
      const pump = () => {
        if (res.destroyed) return;
        written += chunk.length;
        if (res.write(chunk)) setImmediate(pump);
        else res.once("drain", pump);
      };
      pump();
    });
    assert.deepEqual(await at(endless.url, 3000).all(), [{ name: "Mac", url: endless.url, error: "its answer is too large" }]);
    assert.ok(written < 16 * 1024 * 1024, `${written}`);
  });
});

describe("GET /api/directory", () => {
  let app: TestApp | undefined;
  afterEach(async () => {
    await app?.cleanup();
    app = undefined;
  });

  test("answers without a login: this server's name, its front agent and its agents with their open sub-agents; other methods are 405", async () => {
    app = makeApp({ env: { CREW_ENVIRONMENTS: "Box=https://box.example.ts.net,Mac=https://mac.example.ts.net", CREW_ENVIRONMENT: "box", CREW_FRONT_AGENT: "beta" } });
    await boot(app);
    const sub = await startSub(app, "alpha", { title: "Nightly import", task: "import", brief: "Import." });
    const port = await app.listen();
    const response = await fetch(`http://127.0.0.1:${port}/api/directory`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    const body = (await response.json()) as DirectoryPayload;
    assert.equal(body.environment, "Box");
    assert.equal(body.front, "beta");
    assert.deepEqual(body.agents.map((agent) => [agent.id, agent.name, agent.inCall]), [["alpha", "Alpha", false], ["beta", "Beta", false]]);
    assert.equal(body.agents[0]!.about, "Alpha lives in " + app.agents.config("alpha").projectRoot + ".");
    assert.deepEqual(body.agents[0]!.subagents.map((item) => [item.id, item.title, item.task]), [[sub, "Nightly import", "import"]]);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/directory`, { method: "POST" })).status, 405);
  });
});
