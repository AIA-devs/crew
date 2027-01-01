import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { PeerKey } from "../server/peerKey.ts";
import { boot, makeApp, type TestApp, tempDir } from "./helpers.ts";

const LIST = "A=http://a.test,B=http://b.test,C=http://c.test";
const KEY = randomBytes(32);

const apps: TestApp[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.cleanup();
});

type Sent = { url: string; headers: Record<string, string>; body: string };

function keyFile(key: Buffer = KEY): string {
  const file = join(tempDir(), "peer.key");
  writeFileSync(file, key.toString("base64"), { mode: 0o600 });
  return file;
}

function network(ports: Record<string, number>, sent: Sent[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const target = new URL(String(url));
    sent.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) }, body: String(init?.body ?? "") });
    const port = ports[target.host];
    if (!port) throw Object.assign(new TypeError("fetch failed"), { cause: new Error(`getaddrinfo ENOTFOUND ${target.hostname}`) });
    return fetch(`http://127.0.0.1:${port}${target.pathname}${target.search}`, init);
  }) as typeof fetch;
}

function server(name: string, env: Record<string, string>, fetcher: typeof fetch): TestApp {
  const app = makeApp({ env: { CREW_ENVIRONMENTS: LIST, CREW_ENVIRONMENT: name, ...env }, overrides: { fetch: fetcher } });
  apps.push(app);
  return app;
}

async function cli(app: TestApp, port: number, threadId: string, body: object): Promise<{ status: number; ok: boolean; text?: string; error?: string }> {
  const response = await fetch(`http://127.0.0.1:${port}/api/cli/project`, { method: "POST", headers: { authorization: `Bearer ${app.token}`, "x-crew-thread": threadId, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, ...((await response.json()) as { ok: boolean; text?: string; error?: string }) };
}

function bare(port: number, text: string): Promise<{ status: number; head: string; body: string }> {
  return new Promise((resolve, reject) => {
    let got = "";
    const socket = connect(port, "127.0.0.1", () => socket.write(text));
    socket.on("data", (chunk: Buffer) => (got += chunk.toString("utf8")));
    socket.on("close", () => resolve({ status: Number(got.split(" ")[1]), head: got.slice(0, got.indexOf("\r\n\r\n")), body: got.slice(got.indexOf("\r\n\r\n") + 4) }));
    socket.on("error", reject);
  });
}

function notices(app: TestApp, agentId: string): string[] {
  return app.store
    .recentMessages(agentId, 50)
    .filter((message) => message.kind === "notice")
    .map((message) => String((message.body as { text?: unknown }).text));
}

async function pair(b: Record<string, string> = {}, a: Record<string, string> = {}) {
  const ports: Record<string, number> = {};
  const sent: Sent[] = [];
  const left = server("A", { CREW_FRONT_AGENT: "alpha", CREW_PEER_KEY_FILE: keyFile(), CREW_ADMIN_FROM: "B", ...a }, network(ports, sent));
  const right = server("B", { CREW_FRONT_AGENT: "beta", CREW_PEER_KEY_FILE: keyFile(), CREW_ADMIN_FROM: "A", ...b }, network(ports, sent));
  ports["a.test"] = await left.listen();
  ports["b.test"] = await right.listen();
  const { alpha } = await boot(left);
  await boot(right);
  return { a: left, b: right, ports, sent, alpha, run: (body: object) => cli(left, ports["a.test"]!, alpha, body) };
}

describe("crew project --on <Server> between two real Crew servers", () => {
  test("create --on B makes the project on B, in B's projects folder, signed; remove --on B puts it into B's trash and tells B's front agent; restore --on B and list --all", async () => {
    const { a, b, sent, run } = await pair();
    const root = join(b.fx.dir, "new-projects", "shop");
    const created = await run({ command: "create", id: "shop", title: "Shop", about: "Sells boats.", on: "B" });
    assert.deepEqual([created.status, created.text], [200, `created shop «Shop» on B in ${root}`]);
    assert.deepEqual(readdirSync(root).sort(), [".git", "README.md"]);
    assert.ok(b.agents.has("shop"));
    assert.ok(!existsSync(join(a.fx.dir, "new-projects", "shop")));
    const saved = JSON.parse(readFileSync(join(b.fx.home, "agents", "shop", "agent.json"), "utf8")) as Record<string, unknown>;
    assert.deepEqual([saved.madeFolder, saved.createdBy], [true, "A/alpha"]);
    const request = sent.find((item) => item.url === "http://b.test/api/admin")!;
    assert.equal(request.headers["x-crew-admin"], "1");
    assert.match(request.headers["x-crew-peer"]!, /^\d+\.[0-9a-f]{16}\.[0-9a-f]{64}$/);
    assert.deepEqual(JSON.parse(request.body), { from: { environment: "A", agentId: "alpha", name: "Alpha" }, command: "create", id: "shop", title: "Shop", about: "Sells boats." });
    assert.deepEqual(b.store.events("project-remote")[0]!.detail, { from: "A", agentId: "alpha", command: "create", id: "shop", outcome: "ok" });

    const early = await run({ command: "remove", id: "shop", on: "B" });
    assert.deepEqual([early.status, early.ok, early.error], [409, false, "Archive Shop first."]);
    assert.equal((await run({ command: "archive", id: "shop", on: "b" })).text, "archived shop «Shop» on B");
    const trash = join(b.fx.dir, "new-projects", ".trash", "shop-20261201-100000");
    const removed = await run({ command: "remove", id: "shop", on: "B" });
    assert.equal(removed.text, `removed shop «Shop» on B: its folder is in ${trash}; crew project restore shop brings it back`);
    assert.ok(!existsSync(root));
    assert.ok(existsSync(join(trash, "README.md")));
    assert.equal(notices(b, "beta").at(-1), `Removed Shop: its folder is in ${trash}. crew project restore shop brings it back.`);
    assert.deepEqual(notices(a, "alpha").filter((text) => text.startsWith("Removed")), []);
    assert.ok(String((await run({ command: "list", on: "B" })).text).split("\n").includes(`shop «Shop» · removed · ${trash}`));
    assert.equal((await run({ command: "restore", id: "shop", on: "B" })).text, `restored shop «Shop» on B in ${root}`);
    assert.ok(existsSync(join(root, "README.md")));

    const all = String((await run({ command: "list", all: true })).text).split("\n");
    assert.equal(all[0], "A:");
    assert.ok(all.includes(`  alpha «Alpha» · active · ${join(a.fx.dir, "projects/alpha")}`), all.join("\n"));
    assert.ok(all.includes("B:"));
    assert.ok(all.includes(`  shop «Shop» · active · ${root}`), all.join("\n"));
    assert.equal(all.at(-1), "C: did not answer (getaddrinfo ENOTFOUND c.test)");
  });

  test("B takes nothing from a server that is not in its CREW_ADMIN_FROM; A without the key sends nothing", async () => {
    const closed = await pair({ CREW_ADMIN_FROM: "" });
    const refused = await closed.run({ command: "create", id: "shop", on: "B" });
    assert.deepEqual([refused.status, refused.error], [403, "B refused the request: check that both servers hold the same peer key, that their clocks agree within a minute, that they name each other alike in CREW_ENVIRONMENTS, and that A is in its CREW_ADMIN_FROM."]);
    assert.ok(!existsSync(join(closed.b.fx.dir, "new-projects", "shop")));
    assert.deepEqual(closed.a.store.events("project-refused")[0]!.detail, { command: "create", id: "shop", on: "B", error: refused.error, by: { agentId: "alpha" } });

    const keyless = await pair({}, { CREW_PEER_KEY_FILE: join(tempDir(), "none.key") });
    const off = await keyless.run({ command: "create", id: "shop", on: "B" });
    assert.deepEqual([off.status, off.error], [403, "This server has no peer key: project commands for other servers are off."]);
    assert.deepEqual(keyless.sent.filter((item) => item.url.endsWith("/api/admin")), []);

    const other = await pair({ CREW_PEER_KEY_FILE: keyFile(randomBytes(32)) });
    const wrong = await other.run({ command: "list", on: "B" });
    assert.deepEqual([wrong.status, wrong.error], [403, "B refused the request: check that both servers hold the same peer key, that their clocks agree within a minute, that they name each other alike in CREW_ENVIRONMENTS, and that A is in its CREW_ADMIN_FROM."]);
  });

  test("B's /api/admin over the wire: a captured request replayed, a request signed for another path, a body changed after signing, one over 16 KiB, no Host: all refused", async () => {
    const { b, sent, ports, run } = await pair();
    assert.equal((await run({ command: "list", on: "B" })).status, 200);
    const captured = sent.find((item) => item.url === "http://b.test/api/admin")!;
    const post = (headers: Record<string, string>, body: string) => fetch(`http://127.0.0.1:${ports["b.test"]}/api/admin`, { method: "POST", headers, body });
    const replay = await post(captured.headers, captured.body);
    assert.deepEqual([replay.status, await replay.json()], [403, { ok: false, error: "forbidden" }]);

    const signer = new PeerKey(KEY, { now: () => b.clock.ms + 5 });
    const body = JSON.stringify({ from: { environment: "A", agentId: "alpha", name: "Alpha" }, command: "create", id: "evil" });
    const base = { "content-type": "application/json", "x-crew-admin": "1" };
    const elsewhere = await post({ ...base, "x-crew-peer": signer.sign("POST", "/api/handoff", "B", body) }, body);
    assert.equal(elsewhere.status, 403);
    const changed = await post({ ...base, "x-crew-peer": signer.sign("POST", "/api/admin", "B", body) }, body.replace("evil", "evim"));
    assert.equal(changed.status, 403);
    assert.ok(!existsSync(join(b.fx.dir, "new-projects", "evil")) && !existsSync(join(b.fx.dir, "new-projects", "evim")));

    const big = JSON.stringify({ from: { environment: "A", agentId: "alpha", name: "Alpha" }, command: "list", about: "x".repeat(17 * 1024) });
    const large = await bare(ports["b.test"]!, `POST /api/admin HTTP/1.0\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nX-Crew-Admin: 1\r\nX-Crew-Peer: ${signer.sign("POST", "/api/admin", "B", big)}\r\nContent-Length: ${big.length}\r\n\r\n${big}`);
    assert.deepEqual([large.status, JSON.parse(large.body), /connection: close/i.test(large.head)], [403, { ok: false, error: "forbidden" }, true], "before its signature is checked a keyed server says nothing more");
    const hostless = await bare(ports["b.test"]!, `POST /api/admin HTTP/1.0\r\nContent-Type: application/json\r\nX-Crew-Admin: 1\r\nX-Crew-Peer: ${signer.sign("POST", "/api/admin", "B", body)}\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
    assert.deepEqual([hostless.status, JSON.parse(hostless.body)], [403, { ok: false, error: "forbidden" }]);
    assert.ok(!existsSync(join(b.fx.dir, "new-projects", "evil")));
  });
});
