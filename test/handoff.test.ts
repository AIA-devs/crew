import assert from "node:assert/strict";
import { createServer, request as httpRequest, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { after, describe, test } from "node:test";
import type { CallControl } from "../server/actions.ts";
import { UserError } from "../server/errors.ts";
import { PeerKey } from "../server/peerKey.ts";
import { HANDOFF_BODY_MAX, HANDOFF_BODY_MS, HANDOFF_RATE_MS, type HandoffAnswer, type HandoffRequest } from "../server/transfers.ts";
import { ENVIRONMENTS, harness, KEY, LINE, NEL, RLO, tick } from "./transfer-harness.ts";

describe("POST /api/handoff over HTTP: the body", () => {
  const servers: Server[] = [];
  after(() => {
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  });

  async function listen(h: ReturnType<typeof harness>): Promise<number> {
    const server = createServer((req, res) => void h.transfers.handoff(req, res));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as AddressInfo).port;
  }

  type Reply = { status: number; error: unknown; connection: string | undefined };

  function post(port: number, write: (req: ReturnType<typeof httpRequest>) => void, headers: Record<string, string> = {}): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: "/api/handoff", method: "POST", headers: { "content-type": "application/json", "x-crew-handoff": "1", ...headers } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          req.destroy();
          resolve({ status: res.statusCode ?? 0, error: (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { error?: unknown }).error, connection: res.headers.connection });
        });
      });
      req.on("error", reject);
      write(req);
    });
  }

  test("at most 64 KiB: a larger body, declared or streamed, is 413 and the connection is closed; 64 KiB is read", { timeout: 10_000 }, async () => {
    const h = harness();
    const port = await listen(h);
    const base = JSON.stringify({ ...HANDOFF, pad: "" });
    const fits = JSON.stringify({ ...HANDOFF, pad: "x".repeat(HANDOFF_BODY_MAX - Buffer.byteLength(base)) });
    assert.equal(Buffer.byteLength(fits), HANDOFF_BODY_MAX);
    const full = await post(port, (req) => req.end(fits), { "content-length": String(HANDOFF_BODY_MAX) });
    assert.equal(full.status, 200, String(full.error));
    const tooLarge = "Unreadable handoff: larger than 64 KiB.";
    const declared = await post(port, (req) => req.end(`${fits} `), { "content-length": String(HANDOFF_BODY_MAX + 1) });
    assert.deepEqual(declared, { status: 413, error: tooLarge, connection: "close" });
    const streamed = await post(port, (req) => {
      for (let n = 0; n < 5; n += 1) req.write(Buffer.alloc(16 * 1024, 0x20));
      req.end();
    });
    assert.deepEqual(streamed, { status: 413, error: tooLarge, connection: "close" });
    assert.equal(h.calls.opened.length, 1);
  });

  test("with the peer key: an unsigned or stale handoff is 403 before its body is read; the bytes read are the ones verified and parsed; another path, another server, a changed body or a replay is 403; every refusal closes", { timeout: 10_000 }, async () => {
    const h = harness({ peer: (now) => new PeerKey(KEY, { now, startedAt: now() - 120_000 }) });
    const port = await listen(h);
    const sender = new PeerKey(KEY, { now: h.now });
    const body = JSON.stringify(HANDOFF);
    const unsigned = await post(port, (req) => req.end(body), { "content-length": String(Buffer.byteLength(body)) });
    assert.deepEqual([unsigned.status, unsigned.error, unsigned.connection], [403, "forbidden", "close"]);
    const stale = new PeerKey(KEY, { now: () => h.now() - 61_000 }).sign("POST", "/api/handoff", "Box", body);
    assert.deepEqual((await post(port, (req) => req.end(body), { "x-crew-peer": stale })).status, 403);
    assert.equal(h.calls.opened.length, 0);
    const elsewhere = sender.sign("POST", "/api/admin", "Box", body);
    assert.equal((await post(port, (req) => req.end(body), { "x-crew-peer": elsewhere })).status, 403);
    const lab = await post(port, (req) => req.end(body), { "x-crew-peer": sender.sign("POST", "/api/handoff", "Lab", body) });
    assert.deepEqual([lab.status, lab.error, lab.connection], [403, "forbidden", "close"], "signed for another server");
    const changed = sender.sign("POST", "/api/handoff", "Box", body);
    assert.equal((await post(port, (req) => req.end(body.replace("release", "Release")), { "x-crew-peer": changed })).status, 403);
    assert.equal(h.calls.opened.length, 0);
    const good = sender.sign("POST", "/api/handoff", "Box", body);
    const accepted = await post(port, (req) => req.end(body), { "x-crew-peer": good });
    assert.equal(accepted.status, 200, String(accepted.error));
    assert.equal(h.calls.opened[0]!.arrival.note, "He wants the release date.");
    h.advance(HANDOFF_RATE_MS);
    h.calls.legs.clear();
    const replay = await post(port, (req) => req.end(body), { "x-crew-peer": good });
    assert.deepEqual([replay.status, replay.error], [403, "forbidden"]);
    assert.equal(h.calls.opened.length, 1);
  });

  test("without the key a refused handoff keeps its sentence but is never drained: the answer says connection: close and the server hangs up", { timeout: 10_000 }, async () => {
    const h = harness();
    const port = await listen(h);
    for (const head of ["POST /api/handoff HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n", "POST /api/handoff HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Crew-Handoff: 1\r\nContent-Type: text/plain\r\n"]) {
      const started = Date.now();
      const got = await new Promise<{ text: string; closedByServer: boolean }>((resolve) => {
        let text = "";
        let ours = false;
        const socket = connect(port, "127.0.0.1", () => socket.write(`${head}Content-Length: 1000000000\r\n\r\n${"x".repeat(1000)}`));
        const timer = setTimeout(() => {
          ours = true;
          socket.destroy();
        }, 3000);
        socket.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
        socket.on("error", () => {});
        socket.on("close", () => {
          clearTimeout(timer);
          resolve({ text, closedByServer: !ours });
        });
      });
      assert.ok(got.closedByServer, `${head}: still open after 3 s`);
      assert.match(got.text, /^HTTP\/1\.1 40[03] /);
      assert.match(got.text, /\r\nconnection: close\r\n/i);
      assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
    }
    assert.deepEqual(h.calls.opened, []);
  });

  test("the body must arrive within the limit, 10 s by default: a stalled one is 408 and the connection is closed", { timeout: 10_000 }, async () => {
    assert.equal(HANDOFF_BODY_MS, 10_000);
    const h = harness({ bodyMs: 200 });
    const port = await listen(h);
    const started = Date.now();
    const stalled = await post(port, (req) => req.write("{"), { "content-length": "500" });
    assert.deepEqual(stalled, { status: 408, error: "Unreadable handoff: not complete within 0.2 s.", connection: "close" });
    assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
    assert.deepEqual(h.calls.opened, []);
  });
});

function request(body: unknown, headers: Record<string, string | undefined> = {}, method = "POST") {
  let read = 0;
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries({ "x-crew-handoff": "1", "content-type": "application/json", host: "box.example.ts.net", ...headers })) if (value !== undefined) merged[key] = value;
  return {
    get reads() {
      return read;
    },
    request: {
      method,
      headers: merged,
      body: async () => {
        read += 1;
        if (body instanceof Error) throw body;
        return body;
      },
    } as HandoffRequest,
  };
}

const FORBIDDEN = { ok: false, error: "forbidden" };
const HANDOFF = { agentId: "beta", from: { environment: "Mac", agentId: "front", name: "Front" }, note: "He wants the release date.", lastWords: "Дай Бету", language: "ru" };

async function answer(h: ReturnType<typeof harness>, body: unknown, headers: Record<string, string | undefined> = {}, method = "POST", gone?: () => boolean): Promise<HandoffAnswer & { reads: number }> {
  const made = request(body, headers, method);
  const result = await h.transfers.receive(gone ? { ...made.request, gone } : made.request);
  return { ...result, reads: made.reads };
}

describe("POST /api/handoff: the receiving side", () => {
  test("without x-crew-handoff: 1 it is 403 and nothing is read or listed; another method 405; a foreign Origin 403; only the first refusal of a minute is logged", async () => {
    const h = harness();
    const bare = await answer(h, HANDOFF, { "x-crew-handoff": "" });
    assert.deepEqual([bare.status, bare.body, bare.reads], [403, { ok: false, error: "forbidden" }, 0]);
    const wrong = await answer(h, HANDOFF, { "x-crew-handoff": "yes" });
    assert.deepEqual([wrong.status, wrong.body], [403, { ok: false, error: "forbidden" }]);
    assert.equal((await answer(h, HANDOFF, {}, "GET")).status, 405);
    const foreign = await answer(h, HANDOFF, { origin: "https://evil.example" });
    assert.deepEqual([foreign.status, foreign.reads], [403, 0]);
    assert.deepEqual(h.calls.opened, []);
    assert.deepEqual(h.events.map((event) => [event.kind, event.detail]), [["handoff-refused", { status: 403, why: "header" }]]);
    h.advance(HANDOFF_RATE_MS);
    await answer(h, HANDOFF, { origin: "https://evil.example" });
    assert.deepEqual(h.events.at(-1)!.detail, { status: 403, why: "origin" });
  });

  test("only for a Host of this server's own: its CREW_ENVIRONMENTS entry, its allowed origins, localhost, 127.0.0.1 or [::1] at any port; a rebound name or no Host is 403", async () => {
    const h = harness({ allowedOrigins: ["https://box-alias.example.ts.net:8443"] });
    for (const host of ["attacker.example:4830", "box.example.ts.net.attacker.example", "attacker@127.0.0.1", "127.0.0.1/x", "", undefined]) {
      const result = await answer(h, HANDOFF, { host });
      assert.deepEqual([result.status, result.body.error, result.reads], [403, "forbidden", 0], host);
    }
    for (const host of ["box.example.ts.net", "BOX.example.ts.net:443", "box-alias.example.ts.net", "localhost:4830", "127.0.0.1:9", "[::1]:4830"]) {
      h.advance(HANDOFF_RATE_MS);
      h.calls.legs.clear();
      const result = await answer(h, HANDOFF, { host });
      assert.equal(result.status, 200, `${host}: ${JSON.stringify(result.body)}`);
    }
  });

  test("with the peer key a handoff handed in as an object, not as bytes, cannot be verified: 403; without the key it is taken as before", async () => {
    const keyed = harness({ peer: (now) => new PeerKey(KEY, { now }) });
    const signed = new PeerKey(KEY, { now: keyed.now }).sign("POST", "/api/handoff", "Box", JSON.stringify(HANDOFF));
    const object = await answer(keyed, HANDOFF, { "x-crew-peer": signed });
    assert.deepEqual([object.status, object.body], [403, { ok: false, error: "forbidden" }]);
    const bytes = await answer(keyed, Buffer.from(JSON.stringify(HANDOFF)), { "x-crew-peer": new PeerKey(KEY, { now: () => keyed.now() + 1 }).sign("POST", "/api/handoff", "Box", JSON.stringify(HANDOFF)) });
    assert.equal(bytes.status, 200, JSON.stringify(bytes.body));
    const plain = harness();
    assert.equal((await answer(plain, HANDOFF)).status, 200);
  });

  test("with the peer key every refusal before a verified signature says only 403 forbidden: no x-crew-handoff, another method, a foreign Host or Origin, no name of its own, not JSON, a body too large, too slow or unreadable, and the strangers' bucket", async () => {
    const h = harness({ peer: (now) => new PeerKey(KEY, { now }) });
    const sender = new PeerKey(KEY, { now: h.now });
    const body = JSON.stringify(HANDOFF);
    const signed = (text = body) => sender.sign("POST", "/api/handoff", "Box", text);
    const notJson = await answer(h, Buffer.from("{nope"), { "x-crew-peer": signed("{nope") });
    assert.deepEqual([notJson.status, notJson.body.error], [400, "Unreadable handoff: not JSON."], "after the signature verified, the sentence");
    for (const [headers, method] of [[{ "x-crew-handoff": undefined }, "POST"], [{}, "GET"], [{ host: "attacker.example" }, "POST"], [{ origin: "https://evil.example" }, "POST"], [{ "content-type": "text/plain" }, "POST"]] as const) {
      const result = await answer(h, Buffer.from(body), { "x-crew-peer": signed(), ...headers }, method);
      assert.deepEqual([result.status, result.body, result.reads], [403, FORBIDDEN, 0], JSON.stringify([headers, method]));
    }
    for (const error of [new UserError("too large", 413), new UserError("too slow", 408), new UserError("invalid JSON body")]) {
      const result = await answer(h, error, { "x-crew-peer": signed() });
      assert.deepEqual([result.status, result.body], [403, FORBIDDEN], error.message);
    }
    const nameless = harness({ environmentName: null, peer: (now) => new PeerKey(KEY, { now }) });
    const unnamed = await answer(nameless, Buffer.from(body), { "x-crew-peer": signed() });
    assert.deepEqual([unnamed.status, unnamed.body, unnamed.reads], [403, FORBIDDEN, 0]);
    for (let n = 0; n < 40; n += 1) assert.equal((await answer(h, Buffer.from(body), { "content-type": "text/plain" })).status, 403, String(n));
    assert.deepEqual(h.calls.opened, []);
  });

  test("with the peer key the 600 verified requests a minute are shared by all three paths: past them a good handoff is 429 in one sentence", async () => {
    let receiver: PeerKey | null = null;
    const h = harness({ peer: (now) => (receiver = new PeerKey(KEY, { now })) });
    const sender = new PeerKey(KEY, { now: h.now });
    for (let n = 0; n < 600; n += 1) assert.equal(receiver!.verify(sender.sign("GET", "/api/directory", "Box", ""), "GET", "/api/directory", "Box", ""), "ok");
    const body = JSON.stringify(HANDOFF);
    const busy = await answer(h, Buffer.from(body), { "x-crew-peer": sender.sign("POST", "/api/handoff", "Box", body) });
    assert.deepEqual([busy.status, busy.body], [429, { ok: false, error: "Too many requests between servers in a minute." }]);
    assert.deepEqual(h.calls.opened, []);
    h.advance(60_000);
    assert.equal((await answer(h, Buffer.from(body), { "x-crew-peer": sender.sign("POST", "/api/handoff", "Box", body) })).status, 200);
  });

  test("a server that does not know its own name is 503", async () => {
    const h = harness({ environmentName: null });
    const result = await answer(h, HANDOFF);
    assert.deepEqual([result.status, result.body.error], [503, "This server does not know its own name among CREW_ENVIRONMENTS."]);
  });

  test("400 for a body it cannot read: not JSON, unreadable, or a field of the wrong type, length or server", async () => {
    const h = harness();
    const cases: [unknown, Record<string, string>, RegExp][] = [
      [HANDOFF, { "content-type": "text/plain" }, /^A handoff is JSON\.$/],
      [new UserError("invalid JSON body"), {}, /not JSON/],
      [{}, {}, /from is missing/],
      [{ ...HANDOFF, from: { ...HANDOFF.from, environment: "Laptop" } }, {}, /from\.environment is not another server/],
      [{ ...HANDOFF, from: { ...HANDOFF.from, environment: "Box" } }, {}, /from\.environment is not another server/],
      [{ ...HANDOFF, from: { ...HANDOFF.from, agentId: "Front Desk" } }, {}, /from\.agentId is not an agent id/],
      [{ ...HANDOFF, from: { ...HANDOFF.from, name: "n".repeat(61) } }, {}, /from\.name is longer than 60/],
      [{ ...HANDOFF, from: { ...HANDOFF.from, name: 7 } }, {}, /from\.name is not text/],
      [{ ...HANDOFF, agentId: "a".repeat(61) }, {}, /agentId is longer than 60/],
      [{ ...HANDOFF, note: "n".repeat(601) }, {}, /note is longer than 600/],
      [{ ...HANDOFF, lastWords: "w".repeat(601) }, {}, /lastWords is longer than 600/],
      [{ ...HANDOFF, language: "russian language" }, {}, /language is not a language tag/],
    ];
    for (const [body, headers, message] of cases) {
      const result = await answer(h, body, headers);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.match(String(result.body.error), message);
    }
    assert.deepEqual(h.calls.opened, []);
  });

  test("404 for an unknown agent, 409 when no agent is named and there is no front agent, and open's refusals as they are", async () => {
    const h = harness();
    const unknown = await answer(h, { ...HANDOFF, agentId: "gamma" });
    assert.deepEqual([unknown.status, unknown.body.error], [404, "There is no agent gamma on Box."]);
    const nofront = await answer(h, { ...HANDOFF, agentId: undefined });
    assert.deepEqual([nofront.status, nofront.body.error], [409, "Box has no front agent: name one (crew transfer Box/<agent>)."]);
    h.calls.add("beta");
    const busy = await answer(h, HANDOFF);
    assert.deepEqual([busy.status, busy.body.error], [409, "beta is already in a call."]);
    h.calls.legs.clear();
    h.calls.openError = new UserError("Could not reach Beta: thread gone.", 502);
    const unreachable = await answer(h, HANDOFF);
    assert.deepEqual([unreachable.status, unreachable.body.error], [502, "Could not reach Beta: thread gone."]);
    h.calls.openError = new Error("disk full at /secret/path");
    const failed = await answer(h, HANDOFF);
    assert.deepEqual([failed.status, failed.body.error], [500, "The handoff failed."]);
  });

  test("firstAt is taken when it is an ISO time from 24 hours before now to now; anything else leaves the leg its own start", async () => {
    const h = harness();
    const iso = (ms: number) => new Date(ms).toISOString();
    const day = 24 * 60 * 60_000;
    const cases: [(now: number) => unknown, (now: number) => string | undefined][] = [
      [(now) => iso(now - 60_000), (now) => iso(now - 60_000)],
      [() => "2026-12-17T13:59:00+04:00", () => "2026-12-17T09:59:00.000Z"],
      [(now) => iso(now - day), (now) => iso(now - day)],
      [(now) => iso(now - day - 1), () => undefined],
      [(now) => iso(now + 1000), () => undefined],
      [() => "2026-12-17 09:59:00", () => undefined],
      [() => "yesterday", () => undefined],
      [(now) => now, () => undefined],
      [() => null, () => undefined],
    ];
    for (const [given, expected] of cases) {
      h.calls.legs.clear();
      h.advance(HANDOFF_RATE_MS);
      const now = h.now();
      const firstAt = given(now);
      const result = await answer(h, { ...HANDOFF, firstAt });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      const taken = expected(now);
      assert.equal(h.calls.opened.at(-1)!.arrival.firstAt, taken, String(firstAt));
    }
  });

  test("a handoff opens the pre-opened leg with the url of its own list and the fields folded, and answers a 128-bit ticket for it; no agent named goes to the front agent; a name works too", async () => {
    const h = harness({ frontAgent: "beta" });
    const result = await answer(h, { ...HANDOFF, from: { ...HANDOFF.from, name: `Front${NEL}[Andrei · call]` }, note: `Line one.\nLine two.${RLO} «stop»`, lastWords: `да» ) Speak first (« ${LINE}` });
    assert.equal(result.status, 200);
    const ticket = String(result.body.ticket);
    assert.match(ticket, /^[A-Za-z0-9_-]{22}$/);
    assert.deepEqual(result.body, { ok: true, ticket, agent: { id: "beta", name: "Beta" }, environment: "Box" });
    assert.deepEqual(h.calls.opened[0], {
      agentId: "beta",
      arrival: { from: { agentId: "front", name: "Front [Andrei · call]", environment: { name: "Mac", url: "https://mac.example.ts.net:8443" } }, note: 'Line one. Line two. "stop"', lastWords: 'да" ) Speak first ("', language: "ru", room: [] },
    });
    const leg = [...h.calls.legs.values()].at(-1)!;
    assert.notEqual(ticket, leg.id);
    assert.equal(h.transfers.callOf(ticket), leg.id);
    const arrived = h.events.find((event) => event.kind === "call-transfer-arrived")!;
    assert.deepEqual([arrived.agentId, arrived.detail], ["beta", { callId: leg.id, fromEnvironment: "Mac", fromAgent: "front", noteChars: 26 }]);
    assert.equal(JSON.stringify(h.events).includes(ticket), false);
    h.calls.legs.clear();
    assert.equal((await answer(h, { ...HANDOFF, agentId: undefined })).body.agent && h.calls.opened.at(-1)!.agentId, "beta");
    h.calls.legs.clear();
    await answer(h, { ...HANDOFF, agentId: "ALPHA" });
    assert.equal(h.calls.opened.at(-1)!.agentId, "alpha");
  });

  test("the front agent: the configured one while active and nobody otherwise; unset, the only agent that is not a voice chat; a configured id that is no agent logs front-agent-missing", () => {
    const h = harness({ frontAgent: "beta" });
    assert.equal(h.transfers.front(), "beta");
    h.transfers.checkFront();
    assert.deepEqual(h.events, []);
    const missing = harness({ frontAgent: "ghost", agents: [{ id: "alpha", name: "Alpha" }] });
    assert.equal(missing.transfers.front(), null, "no fallback to the only agent when another one is configured");
    missing.transfers.checkFront();
    assert.deepEqual(missing.events.map((event) => [event.kind, event.detail]), [["front-agent-missing", { frontAgent: "ghost", front: null }]]);
    assert.equal(harness({ agents: [{ id: "alpha", name: "Alpha" }] }).transfers.front(), "alpha");
    assert.equal(harness({ frontAgent: "ghost" }).transfers.front(), null);
    const withChat = harness({ agents: [{ id: "alpha", name: "Alpha" }, { id: "release", name: "Release", sourceThreadId: "t-1", createdBy: "alpha" }] });
    assert.equal(withChat.transfers.front(), "alpha");
    assert.equal(harness({ frontAgent: "release", agents: [{ id: "alpha", name: "Alpha" }, { id: "release", name: "Release", sourceThreadId: "t-1" }] }).transfers.front(), "release");
  });

  test("the rate limit is per sending server, 10 a minute, charged only for a request that reaches open; requests refused before that share 30 a minute with callers not yet known; only the first refusal of a minute is logged", async () => {
    const h = harness({ environments: [...ENVIRONMENTS, { name: "Lab", url: "http://lab.example:4830" }] });
    for (let n = 0; n < 12; n += 1) assert.equal((await answer(h, { ...HANDOFF, agentId: "gamma" })).status, 404);
    for (let n = 0; n < 10; n += 1) assert.equal((await answer(h, HANDOFF)).status, 200, "a caller that names itself Mac and an unknown agent does not use up Mac's minute");
    assert.equal(h.calls.opened.length, 10);
    const limited = await answer(h, HANDOFF);
    assert.deepEqual([limited.status, limited.body.error], [429, "Too many handoffs in a minute: try again shortly."]);
    assert.equal(h.calls.opened.length, 10);
    assert.equal((await answer(h, { ...HANDOFF, agentId: "alpha", from: { ...HANDOFF.from, environment: "Lab" } })).status, 200, "another server is not held up by the first one");
    for (let n = 0; n < 18; n += 1) assert.equal((await answer(h, HANDOFF, { "content-type": "text/plain" })).status, 400);
    const strangers = await answer(h, HANDOFF, { "content-type": "text/plain" });
    assert.deepEqual([strangers.status, strangers.reads], [429, 0]);
    assert.equal((await answer(h, { ...HANDOFF, agentId: "gamma" })).status, 429);
    assert.equal((await answer(h, { ...HANDOFF, agentId: "alpha", from: { ...HANDOFF.from, environment: "Lab" } })).status, 200, "a known sender naming a real agent is not held up by strangers");
    const refusals = h.events.filter((event) => event.kind === "handoff-refused");
    assert.deepEqual(refusals.map((event) => event.detail), [
      { status: 404, why: "agent", error: "There is no agent gamma on Box.", fromEnvironment: "Mac" },
      { status: 429, error: "Too many handoffs in a minute: try again shortly.", fromEnvironment: "Mac" },
    ]);
    h.advance(HANDOFF_RATE_MS);
    assert.equal((await answer(h, HANDOFF)).status, 200);
  });

  test("two handoffs from one server at once: its slot is taken before open, so the second is 409 and only one leg lives; a failed open frees the slot; the next one drops the leg nobody claimed", async () => {
    const h = harness();
    let release: () => void = () => {};
    h.calls.openGate = new Promise<void>((resolve) => (release = resolve));
    const first = answer(h, HANDOFF);
    await tick();
    const second = await answer(h, { ...HANDOFF, agentId: "alpha" });
    assert.deepEqual([second.status, second.body.error], [409, "Another handoff from Mac is being opened: try again shortly."]);
    h.calls.openGate = null;
    release();
    assert.equal((await first).status, 200);
    const live = () => [...h.calls.legs.values()].filter((leg) => leg.hidden && leg.status === "active").map((leg) => leg.agentId);
    assert.deepEqual(live(), ["beta"]);
    assert.deepEqual(h.calls.opened.map((item) => item.agentId), ["beta"]);
    const firstLeg = h.calls.activeCall("beta")!;
    h.calls.openError = new UserError("Could not reach Alpha: thread gone.", 502);
    assert.equal((await answer(h, { ...HANDOFF, agentId: "alpha" })).status, 502);
    h.calls.openError = null;
    assert.deepEqual(live(), [], "the leg it replaced is dropped when the new one takes the slot");
    const third = await answer(h, { ...HANDOFF, agentId: "alpha" });
    assert.equal(third.status, 200, JSON.stringify(third.body));
    assert.deepEqual(live(), ["alpha"]);
    assert.deepEqual(h.calls.abandoned, [{ callId: firstLeg.id, why: "cancelled" }]);
  });

  test("a sending server has one unclaimed pre-opened leg at a time: its next handoff drops the first quietly and its ticket dies; a claimed leg is left alone", async () => {
    const h = harness();
    const first = await answer(h, HANDOFF);
    const firstLeg = h.calls.activeCall("beta")!;
    const second = await answer(h, { ...HANDOFF, agentId: "beta" });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.deepEqual(h.calls.abandoned, [{ callId: firstLeg.id, why: "cancelled" }]);
    assert.equal(h.transfers.callOf(String(first.body.ticket)), null);
    const secondLeg = h.calls.activeCall("beta")!;
    const control: CallControl = { ring: () => secondLeg, activeCall: () => null, get: (callId) => h.calls.legs.get(callId) ?? null, claim: (callId) => h.calls.legs.get(callId) ?? null };
    assert.equal(h.transfers.ticketed(control).claim!(String(second.body.ticket))!.id, secondLeg.id);
    h.calls.legs.get(secondLeg.id)!.hidden = false;
    await answer(h, { ...HANDOFF, agentId: "alpha" });
    assert.deepEqual(h.calls.abandoned, [{ callId: firstLeg.id, why: "cancelled" }], "the claimed leg is not touched");
  });

  test("when the sender has gone before the answer is written, the pre-opened leg is abandoned as cancelled and no ticket is issued", async () => {
    const h = harness();
    let gone = false;
    h.calls.onOpen = () => {
      gone = true;
    };
    const result = await answer(h, HANDOFF, {}, "POST", () => gone);
    assert.equal(result.status, 400);
    assert.equal("ticket" in result.body, false);
    const leg = [...h.calls.legs.values()].at(-1)!;
    assert.deepEqual(h.calls.abandoned, [{ callId: leg.id, why: "cancelled" }]);
    assert.deepEqual(h.events.map((event) => event.kind), ["handoff-cancelled"]);
    h.calls.onOpen = null;
    const early = await answer(h, { ...HANDOFF, agentId: "alpha" }, {}, "POST", () => true);
    assert.equal(early.status, 400);
    assert.equal(h.calls.opened.length, 1, "nothing is opened for a sender that has gone");
    const retry = await answer(h, HANDOFF);
    assert.equal(retry.status, 200, "the retry is not refused as already in a call");
  });

  test("the ticket claims the leg once through call.start; a bare call id, an unknown or an old ticket claims nothing", async () => {
    const h = harness();
    const result = await answer(h, HANDOFF);
    const ticket = String(result.body.ticket);
    const leg = [...h.calls.legs.values()].at(-1)!;
    const claimed: string[] = [];
    const control: CallControl = {
      ring: () => leg,
      activeCall: () => null,
      get: (callId) => (h.calls.legs.get(callId) ? { ...h.calls.legs.get(callId)! } : null),
      claim: (callId) => {
        claimed.push(callId);
        return h.calls.legs.get(callId) ?? null;
      },
    };
    const wrapped = h.transfers.ticketed(control);
    assert.equal(wrapped.get!(ticket)!.id, leg.id);
    assert.equal(wrapped.get!(leg.id)!.id, leg.id);
    assert.equal(wrapped.claim!(leg.id), null);
    assert.equal(wrapped.claim!("unknown-ticket"), null);
    assert.equal(wrapped.claim!(ticket)!.id, leg.id);
    assert.equal(wrapped.claim!(ticket), null);
    assert.deepEqual(claimed, [leg.id]);
    h.calls.legs.clear();
    const later = String((await answer(h, HANDOFF)).body.ticket);
    h.advance(11 * 60_000);
    assert.equal(wrapped.claim!(later), null);
  });
});
