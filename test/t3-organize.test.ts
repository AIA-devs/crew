import assert from "node:assert/strict";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { WebSocketServer } from "ws";
import { T3Cli } from "../server/t3/cli.ts";
import { T3NotSentError, T3Organizer, T3RefusedError } from "../server/t3/organize.ts";
import { tempDir, waitFor } from "./helpers.ts";

const dir = tempDir();
const log = join(dir, "calls.jsonl");
const bin = join(dir, "t3");
const runtimeFile = join(dir, "server-runtime.json");

writeFileSync(
  bin,
  `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const n = fs.readFileSync(${JSON.stringify(log)}, "utf8").trim().split("\\n").length;
if (args[0] === "auth" && args[2] === "issue") {
  const expiresAt = new Date(Number(process.env.FAKE_NOW || Date.now()) + 86400000).toISOString();
  process.stdout.write(JSON.stringify({ sessionId: "s" + n, method: "bearer-access-token", token: "tok" + n, expiresAt }));
}
`,
);
chmodSync(bin, 0o755);

function cliCalls(): string[][] {
  try {
    return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

type Seen = { bearer: string | null; query: Record<string, string>; request: any };

let server: Server;
let wss: WebSocketServer;
let seen: Seen[] = [];
let valid = new Set<string>();
let settleDelayMs = 0;
let ticketHangs = false;
let answer: (request: any) => object | null = () => ({ _tag: "Exit", requestId: "1", exit: { _tag: "Success", value: { sequence: 7 } } });

before(async () => {
  wss = new WebSocketServer({ noServer: true });
  server = createServer((req, res) => {
    const bearer = req.headers.authorization?.replace(/^Bearer /, "") ?? null;
    if (req.method === "POST" && req.url === "/api/auth/websocket-ticket/rpc" && ticketHangs) return;
    if (req.method === "POST" && req.url === "/api/auth/websocket-ticket/rpc") {
      if (!bearer || !valid.has(bearer)) {
        res.writeHead(401).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ticket: `ticket-for-${bearer}`, expiresAt: "x" }));
      return;
    }
    res.writeHead(404).end();
  });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== "/ws" || !url.searchParams.get("wsTicket")?.startsWith("ticket-for-")) {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (data) => {
        const request = JSON.parse(data.toString());
        seen.push({ bearer: url.searchParams.get("wsTicket")!.slice("ticket-for-".length), query: Object.fromEntries(url.searchParams), request });
        ws.send(JSON.stringify({ _tag: "Chunk", requestId: "0", values: [] }));
        const reply = answer(request);
        const delay = request.payload?.type === "thread.settle" ? settleDelayMs : 0;
        if (reply) setTimeout(() => ws.send(JSON.stringify(reply)), delay);
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  writeFileSync(runtimeFile, JSON.stringify({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
});

after(async () => {
  wss.close();
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

async function warm(organizer: T3Organizer): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await organizer.settle("warm-up", "r");
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

beforeEach(() => {
  rmSync(log, { force: true });
  seen = [];
  valid = new Set(["tok1", "tok2", "tok3"]);
  answer = () => ({ _tag: "Exit", requestId: "1", exit: { _tag: "Success", value: { sequence: 7 } } });
});

describe("T3Organizer settles a thread through T3's own command API", () => {
  test("it issues one Crew session, then dispatches thread.settle with the expected run over the WebSocket", async () => {
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile });
    await organizer.settle("mcp:abc", "run:thread:mcp%3Aabc:ordinal:4");
    await organizer.settle("mcp:def", "run:thread:mcp%3Adef:ordinal:1");
    assert.deepEqual(cliCalls(), [["auth", "session", "issue", "--ttl=1d", "--label=Crew", "--scope=orchestration:read", "--scope=orchestration:operate", "--json"]]);
    assert.equal(seen.length, 2);
    assert.equal(seen[0]!.bearer, "tok1");
    assert.equal(seen[0]!.query.orchestrationProtocol, "2");
    assert.equal(seen[0]!.request._tag, "Request");
    assert.equal(seen[0]!.request.tag, "orchestration.dispatchCommand");
    const { commandId, ...command } = seen[0]!.request.payload;
    assert.match(commandId, /^crew:settle:/);
    assert.deepEqual(command, { type: "thread.settle", threadId: "mcp:abc", expectedLatestRunId: "run:thread:mcp%3Aabc:ordinal:4" });
    assert.notEqual(seen[1]!.request.payload.commandId, commandId);
  });

  test("T3's refusal comes back as the error message", async () => {
    answer = () => ({
      _tag: "Exit",
      requestId: "1",
      exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: { _tag: "OrchestrationV2DispatchCommandError", message: "Thread x is still running. Stop it before settling." } }] },
    });
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile });
    await assert.rejects(organizer.settle("x", "r"), /thread\.settle: Thread x is still running/);
  });

  test("a session T3 no longer accepts is replaced", async () => {
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile });
    await organizer.settle("a", "r");
    valid.delete("tok1");
    await organizer.settle("b", "r");
    assert.equal(seen[1]!.bearer, "tok2");
    assert.equal(cliCalls().filter((args) => args[2] === "issue").length, 2);
  });

  test("a session near its expiry is renewed and the old one revoked", async () => {
    let now = Date.now();
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile, now: () => now });
    await organizer.settle("a", "r");
    now += 23.5 * 3_600_000;
    await organizer.settle("b", "r");
    assert.deepEqual(cliCalls().map((args) => args.slice(0, 3).concat(args[2] === "revoke" ? [args[3]!] : [])), [
      ["auth", "session", "issue"],
      ["auth", "session", "issue"],
      ["auth", "session", "revoke", "s1"],
    ]);
    assert.equal(seen[1]!.bearer, "tok2");
  });

  test("closing revokes the session it holds, waits for one still being issued, and does nothing without one", async () => {
    const idle = new T3Organizer({ cli: new T3Cli(bin), runtimeFile });
    await idle.close();
    assert.deepEqual(cliCalls(), [], "no session, no CLI call");
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile });
    await organizer.settle("a", "r");
    await organizer.close();
    await organizer.close();
    assert.deepEqual(cliCalls().map((args) => args.slice(0, 4)), [
      ["auth", "session", "issue", "--ttl=1d"],
      ["auth", "session", "revoke", "s1"],
    ]);
    rmSync(log, { force: true });
    const warming = new T3Organizer({ cli: new T3Cli(bin), runtimeFile });
    const answering = warming.answerSecret("mcp:abc", "turn-item:secret-request:mcp%3Aabc:x", { type: "decline" }).catch(() => {});
    await warming.close();
    await answering;
    assert.deepEqual(cliCalls().map((args) => args.slice(0, 4)), [
      ["auth", "session", "issue", "--ttl=1d"],
      ["auth", "session", "revoke", "s1"],
    ], "a session issued while closing is revoked too");
  });

  test("it sends a message with a dispatch mode, steers into a running turn, restarts one, stops a thread, archives it and lets its held messages go on, as T3's own app does", async () => {
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile });
    await organizer.sendMessage({ threadId: "crew:t1", messageId: "crew:m1", text: "привет", mode: { type: "queue_after_active" } });
    await organizer.sendMessage({ threadId: "crew:t1", messageId: "crew:m2", text: "и ещё", mode: { type: "steer" } });
    await organizer.sendMessage({ threadId: "crew:t1", messageId: "crew:m3", text: "нет, стоп", mode: { type: "restart_active", targetRunId: "run-1" } });
    await organizer.stop("crew:t1", "Andrei interrupted");
    await organizer.archive("crew:t1");
    await organizer.releaseHeld("crew:t1");
    const payloads = seen.map(({ request }) => {
      const { commandId, ...rest } = request.payload;
      assert.match(commandId, /^crew:(send|stop|archive|resume):/);
      return rest;
    });
    const base = { threadId: "crew:t1", attachments: [], createdBy: "user", creationSource: "server" };
    assert.deepEqual(payloads, [
      { type: "message.dispatch", ...base, messageId: "crew:m1", text: "привет", dispatchMode: { type: "queue_after_active" } },
      { type: "message.dispatch", ...base, messageId: "crew:m2", text: "и ещё", dispatchMode: { type: "start_immediately" }, deliveryIntent: "steer" },
      { type: "message.dispatch", ...base, messageId: "crew:m3", text: "нет, стоп", dispatchMode: { type: "restart_active", targetRunId: "run-1" }, deliveryIntent: "restart" },
      { type: "thread.stop", threadId: "crew:t1", reason: "Andrei interrupted" },
      { type: "thread.archive", threadId: "crew:t1" },
      { type: "queue.resume", threadId: "crew:t1" },
    ]);
    assert.equal(organizer.healthy, true);
  });

  test("images are stored through assets.persistChatAttachments on the same connection first, then the message carries T3's stored attachments; a refused store still sends the text", async () => {
    let refuseStore = false;
    answer = (request) => {
      if (request.tag !== "assets.persistChatAttachments") return { _tag: "Exit", requestId: "1", exit: { _tag: "Success", value: { sequence: 7 } } };
      if (refuseStore) return { _tag: "Exit", requestId: request.id, exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: { message: "Attachment shot.png has an invalid image payload." } }] } };
      const stored = request.payload.attachments.map((image: any, index: number) => ({ type: "image", id: `crew-t1-${index}`, name: image.name, mimeType: image.mimeType, sizeBytes: image.sizeBytes }));
      return { _tag: "Exit", requestId: request.id, exit: { _tag: "Success", value: { attachments: stored } } };
    };
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile });
    const image = { type: "image" as const, name: "shot.png", mimeType: "image/png", sizeBytes: 3, dataUrl: "data:image/png;base64,AAAA" };
    const sent = await organizer.sendMessage({ threadId: "crew:t1", messageId: "crew:m1", text: "смотри", mode: { type: "queue_after_active" }, images: [image] });
    assert.deepEqual(sent, { attached: 1 });
    assert.deepEqual(
      seen.map((entry) => entry.request.tag),
      ["assets.persistChatAttachments", "orchestration.dispatchCommand"],
    );
    assert.deepEqual(seen[0]!.request.payload, { threadId: "crew:t1", messageId: "crew:m1", attachments: [image] });
    assert.deepEqual(seen[1]!.request.payload.attachments, [{ type: "image", id: "crew-t1-0", name: "shot.png", mimeType: "image/png", sizeBytes: 3 }]);
    assert.equal(seen[1]!.request.payload.text, "смотри");
    seen = [];
    refuseStore = true;
    const refused = await organizer.sendMessage({ threadId: "crew:t1", messageId: "crew:m2", text: "ещё", mode: { type: "queue_after_active" }, images: [image] });
    assert.deepEqual(refused, { attached: 0, attachError: "Attachment shot.png has an invalid image payload." });
    assert.deepEqual(seen[1]!.request.payload.attachments, []);
    assert.equal(seen[1]!.request.payload.text, "ещё");
    assert.equal(organizer.healthy, true);
  });

  test("a transport failure marks the channel unhealthy until a command succeeds; a refusal by T3 does not", async () => {
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile, timeoutMs: 300 });
    await warm(organizer);
    answer = () => ({ _tag: "Exit", requestId: "1", exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: { message: "no" } }] } });
    await assert.rejects(organizer.stop("x", "r"), /thread\.stop: no/);
    assert.equal(organizer.healthy, true);
    answer = () => null;
    await assert.rejects(organizer.settle("x", "r"), /did not answer/);
    assert.equal(organizer.healthy, false);
    answer = () => ({ _tag: "Exit", requestId: "1", exit: { _tag: "Success", value: {} } });
    await organizer.settle("x", "r");
    assert.equal(organizer.healthy, true);
  });

  test("a send does not wait behind slow settles, and gives up in the send limit with a clear 'not sent' or 'no answer'", async () => {
    settleDelayMs = 1500;
    try {
      const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile, sendTimeoutMs: 400 });
      await organizer.settle("warm-up", "r");
      const settles = [organizer.settle("a", "r"), organizer.settle("b", "r"), organizer.settle("c", "r")];
      const started = Date.now();
      await organizer.sendMessage({ threadId: "t", messageId: "m", text: "срочно", mode: { type: "queue_after_active" } });
      assert.ok(Date.now() - started < 1000, `the send took ${Date.now() - started} ms behind three slow settles`);
      await Promise.all(settles);
      answer = () => null;
      const silent = Date.now();
      await assert.rejects(organizer.sendMessage({ threadId: "t", messageId: "m2", text: "x", mode: { type: "queue_after_active" } }), (error: Error) => !(error instanceof T3NotSentError) && /did not answer in 0\.4 s/.test(error.message));
      assert.ok(Date.now() - silent < 1500);
      ticketHangs = true;
      await assert.rejects(organizer.sendMessage({ threadId: "t", messageId: "m3", text: "x", mode: { type: "queue_after_active" } }), (error: Error) => error instanceof T3NotSentError);
      assert.equal(organizer.failedWithin(30_000), true);
    } finally {
      settleDelayMs = 0;
      ticketHangs = false;
    }
  });

  test("a secret answer goes to secrets.answerRequest as T3's own card sends it, without waiting behind slow settles", async () => {
    settleDelayMs = 1500;
    try {
      const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile });
      await organizer.settle("warm-up", "r");
      const settles = [organizer.settle("a", "r"), organizer.settle("b", "r")];
      const started = Date.now();
      await organizer.answerSecret("mcp:abc", "turn-item:secret-request:mcp%3Aabc:apns", { type: "save", secret: "test-secret-123" });
      assert.ok(Date.now() - started < 1000, `the answer took ${Date.now() - started} ms behind two slow settles`);
      await Promise.all(settles);
      await organizer.answerSecret("mcp:abc", "turn-item:secret-request:mcp%3Aabc:other", { type: "decline" });
      const sent = seen.filter((s) => s.request.tag === "secrets.answerRequest").map((s) => s.request.payload);
      assert.deepEqual(sent, [
        { threadId: "mcp:abc", turnItemId: "turn-item:secret-request:mcp%3Aabc:apns", answer: { type: "save", secret: "test-secret-123" } },
        { threadId: "mcp:abc", turnItemId: "turn-item:secret-request:mcp%3Aabc:other", answer: { type: "decline" } },
      ]);
    } finally {
      settleDelayMs = 0;
    }
  });

  test("warming up issues the session ahead of the answer, once, and the answer then reuses it", async () => {
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile });
    organizer.warm();
    organizer.warm();
    await waitFor(() => cliCalls().length === 1 && (organizer as unknown as { session: unknown }).session !== null, 20_000);
    await organizer.answerSecret("t", "i", { type: "decline" });
    assert.equal(cliCalls().length, 1);
    assert.equal(seen.at(-1)!.bearer, "tok1");
  });

  test("T3's refusal of a secret answer comes back in T3's words, and an unknown one never echoes what T3 sent back", async () => {
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile });
    answer = () => ({ _tag: "Exit", requestId: "1", exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: { _tag: "SecretRequestError", reason: "already_answered" } }] } });
    await assert.rejects(organizer.answerSecret("t", "i", { type: "save", secret: "test-secret-123" }), (error: Error) => error instanceof T3RefusedError && error.message === "secrets.answerRequest: This secret request was already answered.");
    answer = () => ({ _tag: "Exit", requestId: "1", exit: { _tag: "Failure", cause: [{ _tag: "Fail", error: { _tag: "SchemaError", message: 'Expected a string, actual "test-secret-123"' } }] } });
    await assert.rejects(organizer.answerSecret("t", "i", { type: "save", secret: "test-secret-123" }), (error: Error) => error.message === "secrets.answerRequest: T3 refused the answer." && !error.message.includes("test-secret-123"));
    assert.equal(organizer.healthy, true);
  });

  test("no answer times out instead of hanging Crew", async () => {
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile, timeoutMs: 300 });
    await warm(organizer);
    answer = () => null;
    await assert.rejects(organizer.settle("a", "r"), /did not answer/);
  });

  test("T3 not running is a clear error", async () => {
    const organizer = new T3Organizer({ cli: new T3Cli(bin), runtimeFile: join(dir, "missing.json") });
    await assert.rejects(organizer.settle("a", "r"), /T3 server is not running/);
  });
});
