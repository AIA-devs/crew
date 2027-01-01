import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { UserError } from "../server/errors.ts";
import { PEER_RATE_MAX, PeerKey, peerSignature } from "../server/peerKey.ts";
import { Clock, makeApp, type TestApp, tempDir } from "./helpers.ts";

const LIST = "Box=http://box.test,Mac=http://mac.test,Lab=http://lab.test";
const KEY = randomBytes(32);
const FROM = { environment: "Mac", agentId: "front", name: "Front" };
const FORBIDDEN = { ok: false, error: "forbidden" };
const BAD_ID = "A project id is lowercase letters, digits and dashes, up to 40 characters, starting with a letter or a digit and not ending in a dash.";

let app: TestApp | undefined;
const senders = new WeakMap<TestApp, PeerKey>();

afterEach(async () => {
  await app?.cleanup();
  app = undefined;
});

function keyFile(key: Buffer = KEY): string {
  const file = join(tempDir(), "peer.key");
  writeFileSync(file, `${key.toString("base64")}\n`, { mode: 0o600 });
  return file;
}

function server(env: Record<string, string> = {}): TestApp {
  app = makeApp({ env: { CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Box", CREW_FRONT_AGENT: "alpha", CREW_ADMIN_FROM: "Mac", CREW_PEER_KEY_FILE: keyFile(), ...env } });
  const made = app;
  senders.set(made, new PeerKey(KEY, { now: () => made.clock.ms }));
  return made;
}

type Sign = { method?: string; path?: string; body?: string; key?: Buffer; skewMs?: number; header?: string; receiver?: string };
type Options = { headers?: Record<string, string | undefined>; method?: string; path?: string; sign?: Sign | false; read?: () => Promise<Buffer> };

function request(a: TestApp, body: object | string, opts: Options = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const sign = opts.sign === false ? null : (opts.sign ?? {});
  const signer = sign && (sign.key || sign.skewMs) ? new PeerKey(sign.key ?? KEY, { now: () => a.clock.ms + (sign.skewMs ?? 0) }) : senders.get(a)!;
  const peer = sign ? (sign.header ?? signer.sign(sign.method ?? "POST", sign.path ?? "/api/admin", sign.receiver ?? "Box", sign.body ?? text)) : undefined;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries({ host: "box.test", "content-type": "application/json", "x-crew-admin": "1", "x-crew-peer": peer, ...opts.headers })) if (value !== undefined) headers[name] = value;
  let reads = 0;
  return {
    peer,
    reads: () => reads,
    request: {
      method: opts.method ?? "POST",
      path: opts.path ?? "/api/admin",
      headers,
      body: async () => {
        reads += 1;
        return opts.read ? opts.read() : Buffer.from(text);
      },
    },
  };
}

async function answer(a: TestApp, body: object | string, opts: Options = {}) {
  const made = request(a, body, opts);
  const result = await a.projects.receive(made.request);
  return { status: result.status, body: result.body, reads: made.reads() };
}

describe("POST /api/admin: the receiving side", () => {
  test("a server without the peer key answers every request with 403, reads nothing and makes nothing", async () => {
    app = makeApp({ env: { CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Box", CREW_FRONT_AGENT: "alpha", CREW_ADMIN_FROM: "Mac" } });
    const a = app;
    senders.set(a, new PeerKey(KEY, { now: () => a.clock.ms }));
    const result = await answer(a, { from: FROM, command: "create", id: "shop" });
    assert.deepEqual([result.status, result.body, result.reads], [403, FORBIDDEN, 0]);
    assert.deepEqual(readdirSync(join(a.fx.dir)).includes("new-projects") ? readdirSync(join(a.fx.dir, "new-projects")) : [], []);
  });

  test("x-crew-admin: 1, POST, a Host of this server's own, no foreign Origin and JSON, all checked before anything is read, each refusal only 403 forbidden", async () => {
    const a = server();
    const body = { from: FROM, command: "list" };
    for (const [opts, status, error] of [
      [{ headers: { "x-crew-admin": undefined } }, 403, "forbidden"],
      [{ headers: { "x-crew-admin": "yes" } }, 403, "forbidden"],
      [{ method: "GET" }, 403, "forbidden"],
      [{ headers: { host: "attacker.example" } }, 403, "forbidden"],
      [{ headers: { host: "box.test.attacker.example" } }, 403, "forbidden"],
      [{ headers: { host: undefined } }, 403, "forbidden"],
      [{ headers: { origin: "https://evil.example" } }, 403, "forbidden"],
      [{ headers: { "content-type": "text/plain" } }, 403, "forbidden"],
    ] as const) {
      const result = await answer(a, body, opts as Options);
      assert.deepEqual([result.status, result.body, result.reads], [status, { ok: false, error }, 0], JSON.stringify(opts));
    }
    for (const host of ["box.test", "BOX.test:4830", "localhost:9", "127.0.0.1:4830", "[::1]:4830"]) {
      const result = await answer(a, body, { headers: { host } });
      assert.equal(result.status, 200, host);
    }
  });

  test("the signature: missing, malformed or stale is refused before the body is read; another key, path, method or a body changed after signing after; a replay is refused; nothing is made", async () => {
    const a = server();
    const body = { from: FROM, command: "create", id: "shop" };
    const text = JSON.stringify(body);
    const oldForm = `${a.clock.ms}.${peerSignature(KEY, a.clock.ms, "", "POST", "/api/admin", "box", text).slice(0, 64)}`;
    for (const sign of [false, { header: "" }, { header: "123.abc" }, { header: `${a.clock.ms}.${"0".repeat(64)}`.replace(/^/, "x") }, { header: oldForm }, { skewMs: -61_000 }, { skewMs: 61_000 }, { skewMs: -1 }] as const) {
      const result = await answer(a, body, { sign: sign as Sign | false });
      assert.deepEqual([result.status, result.body, result.reads], [403, FORBIDDEN, 0], JSON.stringify(sign));
    }
    for (const sign of [{ key: randomBytes(32) }, { path: "/api/handoff" }, { path: "/api/admin?x=1" }, { method: "PUT" }, { body: text.replace("shop", "shoq") }, { body: `${text} ` }, { receiver: "Mac" }, { receiver: "Lab" }]) {
      const result = await answer(a, body, { sign });
      assert.deepEqual([result.status, result.body, result.reads], [403, FORBIDDEN, 1], JSON.stringify(sign));
    }
    const signedElsewhere = await answer(a, body, { path: "/api/admin?x=1" });
    assert.deepEqual([signedElsewhere.status, signedElsewhere.body], [403, FORBIDDEN], "signed for /api/admin, sent to /api/admin?x=1");
    assert.ok(!existsSync(join(a.fx.dir, "new-projects", "shop")));
    const good = request(a, { from: FROM, command: "list" });
    assert.equal((await a.projects.receive(good.request)).status, 200);
    const again = await a.projects.receive(good.request);
    assert.deepEqual([again.status, again.body, good.reads()], [403, FORBIDDEN, 1], "the replay is refused before its body is read");
    const refusals = a.store.events("project-remote-refused");
    assert.ok(refusals.length >= 1);
    assert.ok(!JSON.stringify(a.store.events()).includes(good.peer!.split(".")[1]!), "no signature in the event log");
  });

  test("a sender that is not in CREW_ADMIN_FROM, an unknown server or this server itself, with a valid signature: 403 forbidden and nothing more", async () => {
    const a = server();
    for (const environment of ["Lab", "Laptop", "Box", "box"]) {
      const result = await answer(a, { from: { ...FROM, environment }, command: "create", id: "shop" });
      assert.deepEqual([result.status, result.body], [403, FORBIDDEN], environment);
    }
    assert.ok(!existsSync(join(a.fx.dir, "new-projects", "shop")));
    const unreadable = await answer(a, { command: "list" });
    assert.deepEqual([unreadable.status, unreadable.body], [400, { ok: false, error: "Unreadable request: from is missing." }]);
    const notJson = await answer(a, "{nope");
    assert.deepEqual([notJson.status, notJson.body], [400, { ok: false, error: "Unreadable request: not JSON." }]);
    const command = await answer(a, { from: FROM, command: "delete", id: "shop" });
    assert.deepEqual([command.status, command.body], [400, { ok: false, error: "Unreadable request: command is not one of create, list, archive, restore, remove." }]);
  });

  test("a good request runs the command for that server's agent: fields folded and cut, the id held to the roster's rule, createdBy names the server, and event project-remote", async () => {
    const a = server();
    const root = join(a.fx.dir, "new-projects", "shop");
    const created = await answer(a, { from: { environment: "mac", agentId: "front", name: "Front\u0000\u202e" }, command: "create", id: "shop", title: "Sh\u0007op\u2028", about: `Sells boats.\n${"x".repeat(400)}` });
    assert.deepEqual([created.status, created.body], [200, { ok: true, text: `created shop «Sh op» on Box in ${root}` }]);
    const saved = JSON.parse(readFileSync(join(a.fx.home, "agents", "shop", "agent.json"), "utf8")) as Record<string, unknown>;
    assert.deepEqual([saved.name, saved.madeFolder, saved.createdBy], ["Sh op", true, "Mac/front"]);
    const readme = readFileSync(join(root, "README.md"), "utf8");
    assert.equal(readme, `# Sh op\n\nSells boats. ${"x".repeat(286)}…\n`);
    assert.deepEqual(a.store.events("project-created")[0]!.detail, { id: "shop", name: "Sh op", folder: root, by: { agentId: "front", environment: "Mac" } });
    assert.deepEqual(a.store.events("project-remote")[0]!.detail, { from: "Mac", agentId: "front", command: "create", id: "shop", outcome: "ok" });

    const bad = await answer(a, { from: FROM, command: "archive", id: "../x" });
    assert.deepEqual([bad.status, bad.body], [400, { ok: false, error: BAD_ID }]);
    assert.deepEqual(a.store.events("project-remote")[0]!.detail, { from: "Mac", agentId: "front", command: "archive", id: "../x", outcome: BAD_ID });
    const first = await answer(a, { from: FROM, command: "remove", id: "shop" });
    assert.deepEqual([first.status, first.body], [409, { ok: false, error: "Archive Sh op first." }]);
    assert.equal((await answer(a, { from: FROM, command: "archive", id: "shop" })).body.text, "archived shop «Sh op» on Box");
    const removed = await answer(a, { from: FROM, command: "remove", id: "shop" });
    assert.match(String(removed.body.text), /^removed shop «Sh op» on Box: its folder is in .*\/new-projects\/\.trash\/shop-20261201-100000; crew project restore shop brings it back$/);
    assert.match(String((await answer(a, { from: FROM, command: "list" })).body.text), /\nshop «Sh op» · removed · /);
    assert.equal((await answer(a, { from: FROM, command: "restore", id: "shop" })).body.text, `restored shop «Sh op» on Box in ${root}`);
    assert.deepEqual(a.store.events("project-restored")[0]!.detail, { id: "shop", name: "Sh op", folder: root, by: { agentId: "front", environment: "Mac" } });
  });

  test("this server's front agent stays: archive and remove of it from another server are refused in one sentence", async () => {
    const a = server();
    for (const command of ["archive", "remove"]) {
      const result = await answer(a, { from: FROM, command, id: "alpha" });
      assert.deepEqual([result.status, result.body], [409, { ok: false, error: "Alpha is the front agent of Box: it stays." }], command);
    }
    assert.ok(a.agents.has("alpha"));
    assert.deepEqual(
      a.store.events("project-remote").map((event) => event.detail),
      ["remove", "archive"].map((command) => ({ from: "Mac", agentId: "front", command, id: "alpha", outcome: "Alpha is the front agent of Box: it stays." })),
    );
    assert.equal(a.store.events("project-refused").length, 2);
  });

  test("10 requests a minute per sender; the 11th is 429 and a minute later it is taken again", async () => {
    const a = server();
    for (let i = 0; i < 10; i += 1) assert.equal((await answer(a, { from: FROM, command: "list" })).status, 200, String(i));
    const over = await answer(a, { from: FROM, command: "list" });
    assert.deepEqual([over.status, over.body], [429, { ok: false, error: "Too many project requests in a minute: try again shortly." }]);
    a.clock.advance(60_000);
    assert.equal((await answer(a, { from: FROM, command: "list" })).status, 200);
  });

  test("with the key, a body that is too large or too slow, a server that does not know its own name and an overflowing strangers' bucket are all 403 forbidden", async () => {
    const a = server();
    const body = { from: FROM, command: "list" };
    for (const failure of [new UserError("too large", 413), new UserError("too slow", 408), new Error("aborted")]) {
      const result = await answer(a, body, { read: () => Promise.reject(failure) });
      assert.deepEqual([result.status, result.body, result.reads], [403, FORBIDDEN, 1], failure.message);
    }
    await a.cleanup();
    app = makeApp({ env: { CREW_ENVIRONMENTS: LIST, CREW_FRONT_AGENT: "alpha", CREW_ADMIN_FROM: "Mac", CREW_PEER_KEY_FILE: keyFile() } });
    const nameless = app;
    senders.set(nameless, new PeerKey(KEY, { now: () => nameless.clock.ms }));
    const unnamed = await answer(nameless, body);
    assert.deepEqual([unnamed.status, unnamed.body, unnamed.reads], [403, FORBIDDEN, 0]);
    await nameless.cleanup();
    const b = server();
    const statuses = new Set<string>();
    for (let n = 0; n < 40; n += 1) {
      const result = await answer(b, body, { headers: { host: "attacker.example" } });
      statuses.add(`${result.status} ${JSON.stringify(result.body)}`);
    }
    assert.deepEqual([...statuses], [`403 ${JSON.stringify(FORBIDDEN)}`]);
  });

  test("at most 600 verified requests a minute from all servers together: the next is 429 in one sentence, and a minute later it is taken again", async () => {
    const a = server({ CREW_ADMIN_FROM: "Mac,Lab" });
    const lab = { ...FROM, environment: "Lab" };
    const seen = new Map<number, number>();
    for (let n = 0; n < PEER_RATE_MAX; n += 1) {
      const result = await answer(a, { from: n % 2 === 0 ? FROM : lab, command: "list" });
      seen.set(result.status, (seen.get(result.status) ?? 0) + 1);
    }
    assert.deepEqual([...seen], [[200, 20], [429, 580]]);
    const over = await answer(a, { from: lab, command: "list" });
    assert.deepEqual([over.status, over.body, over.reads], [429, { ok: false, error: "Too many requests between servers in a minute." }, 1]);
    a.clock.advance(60_000);
    assert.equal((await answer(a, { from: lab, command: "list" })).status, 200);
  });

  test("one signed request is taken once: not by another server, and not by this server after a restart", async () => {
    const a = server();
    const good = request(a, { from: FROM, command: "list" });
    const mac = server({ CREW_ENVIRONMENT: "Mac", CREW_ADMIN_FROM: "Box" });
    const atMac = await mac.projects.receive({ ...good.request, headers: { ...good.request.headers, host: "mac.test" } });
    assert.deepEqual([atMac.status, atMac.body], [403, FORBIDDEN], "signed for Box, sent to Mac");
    await mac.cleanup();
    app = a;
    assert.equal((await a.projects.receive(good.request)).status, 200);
    const restarted = makeApp({ env: { CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: "Box", CREW_FRONT_AGENT: "alpha", CREW_ADMIN_FROM: "Mac", CREW_PEER_KEY_FILE: keyFile() }, clock: new Clock(new Date(a.clock.ms + 5_000).toISOString()) });
    try {
      const again = await restarted.projects.receive(good.request);
      assert.deepEqual([again.status, again.body, good.reads()], [403, FORBIDDEN, 2], "the same header after a restart, refused before its body is read");
    } finally {
      await restarted.cleanup();
    }
  });
});
