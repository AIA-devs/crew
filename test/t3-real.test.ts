import assert from "node:assert/strict";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { WebSocketServer } from "ws";
import { TALIA } from "../server/t3/host.ts";
import { RealT3 } from "../server/t3/real.ts";
import { tempDir } from "./helpers.ts";

const dir = tempDir();
const dbPath = join(dir, "statev2.sqlite");
const runtimeFile = join(dir, "server-runtime.json");
const log = join(dir, "cli.jsonl");
const bin = join(dir, "t3");
writeFileSync(join(dir, "environment-id"), "env-1\n");

writeFileSync(
  bin,
  `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input }) + "\\n");
  if (args[0] === "auth" && args[2] === "issue") process.stdout.write(JSON.stringify({ sessionId: "s1", token: "tok", expiresAt: new Date(Date.now() + 86400000).toISOString() }));
  else if (args[0] === "thread" && args[1] === "start") process.stdout.write(JSON.stringify({ threadId: "cli-thread", runId: "cli-run-1" }));
  else if (args[0] === "thread" && args[1] === "send") process.stdout.write(JSON.stringify({ runId: "cli-run-2", delivery: "queued" }));
});
`,
);
chmodSync(bin, 0o755);

const db = new DatabaseSync(dbPath);
db.exec(`
  CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT);
  CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, created_at TEXT, archived_at TEXT, deleted_at TEXT, payload_json TEXT);
  CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, role TEXT NOT NULL, streaming INTEGER NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL);
  CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL, completed_at TEXT, payload_json TEXT NOT NULL);
  INSERT INTO projection_projects VALUES ('proj-1', 'Alpha', '/projects/alpha', '2026-12-01T00:00:00Z', NULL);
`);

let server: Server;
let wss: WebSocketServer;
let commands: any[] = [];
let mode: "ok" | "silent-but-recorded" | "silent" | "refuse" | "hang-ticket" | "attach" | "attach-silent" | "placeholder" = "ok";

function recordRun(threadId: string, messageId: string, status: string): void {
  const ordinal = Number((db.prepare("SELECT COUNT(*) AS n FROM orchestration_v2_projection_runs WHERE thread_id = ?").get(threadId) as { n: number }).n) + 1;
  db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?, ?, NULL, ?)").run(`run:${threadId}:${ordinal}`, threadId, ordinal, status, new Date().toISOString(), JSON.stringify({ userMessageId: messageId }));
}

before(async () => {
  wss = new WebSocketServer({ noServer: true });
  server = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/auth/websocket-ticket/rpc") {
      if (mode === "hang-ticket") return;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ticket: "t" }));
      return;
    }
    res.writeHead(404).end();
  });
  server.on("upgrade", (req, socket, head) =>
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (data) => {
        const request = JSON.parse(data.toString());
        const command = request.payload;
        if (request.tag === "assets.persistChatAttachments") {
          commands.push({ type: "persist", ...command });
          const attachments = command.attachments.map((image: any, index: number) => ({ type: "image", id: `${command.threadId}-${index}`, name: image.name, mimeType: image.mimeType, sizeBytes: image.sizeBytes }));
          ws.send(JSON.stringify({ _tag: "Exit", requestId: request.id, exit: { _tag: "Success", value: { attachments } } }));
          return;
        }
        commands.push(command);
        if (mode === "silent") return;
        if (mode === "attach" || mode === "attach-silent") {
          db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, 'user', 0, ?, '{}')").run(command.messageId, command.threadId, `run:${command.threadId}:running`, new Date().toISOString());
          if (mode === "attach") ws.send(JSON.stringify({ _tag: "Exit", requestId: request.id, exit: { _tag: "Success", value: {} } }));
          return;
        }
        if (mode === "placeholder") {
          const ordinal = Number((db.prepare("SELECT COUNT(*) AS n FROM orchestration_v2_projection_runs WHERE thread_id = ?").get(command.threadId) as { n: number }).n) + 1;
          db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, 'cancelled', ?, ?, ?)").run(`run:${command.threadId}:${ordinal}`, command.threadId, ordinal, new Date().toISOString(), new Date().toISOString(), JSON.stringify({ userMessageId: command.messageId, steerWhenReadyRunId: `run:${command.threadId}:running` }));
          ws.send(JSON.stringify({ _tag: "Exit", requestId: request.id, exit: { _tag: "Success", value: {} } }));
          return;
        }
        if (command.type === "message.dispatch") recordRun(command.threadId, command.messageId, command.dispatchMode.type === "queue_after_active" ? "queued" : "running");
        if (mode === "silent-but-recorded") return;
        const exit = mode === "refuse" ? { _tag: "Failure", cause: [{ _tag: "Fail", error: { message: "Thread is archived." } }] } : { _tag: "Success", value: {} };
        ws.send(JSON.stringify({ _tag: "Exit", requestId: request.id, exit }));
      });
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

after(async () => {
  wss.close();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

let t3: RealT3;

function runtime(port: number): void {
  writeFileSync(runtimeFile, JSON.stringify({ pid: process.pid, origin: `http://127.0.0.1:${port}` }));
}

beforeEach(async () => {
  mode = "ok";
  runtime((server.address() as AddressInfo).port);
  t3 = new RealT3({ db: dbPath, bin, runtimeFile, organizeTimeoutMs: 3000 });
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await t3.settle("warm-up", "r");
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  commands = [];
  rmSync(log, { force: true });
});

afterEach(() => t3.close());

function cli(): { args: string[]; input: string }[] {
  try {
    return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

const threadCli = () => cli().filter((call) => call.args[0] === "thread");

describe("RealT3 talks to T3 over its command WebSocket and falls back to the CLI", () => {
  test("a message is sent over the WebSocket and its run is found by the message id", async () => {
    const sent = await t3.send("th-1", "[Andrei · call]\nну что там?");
    assert.deepEqual(commands.map((c) => [c.type, c.threadId, c.text, c.dispatchMode.type]), [["message.dispatch", "th-1", "[Andrei · call]\nну что там?", "queue_after_active"]]);
    assert.deepEqual(sent, { runId: "run:th-1:1", delivery: "queued" });
    assert.deepEqual(threadCli(), []);
  });

  test("with Talia the session of the WebSocket is asked for and ended with the data folder too", async () => {
    const talia = new RealT3({ db: dbPath, bin, runtimeFile, organizeTimeoutMs: 3000, host: TALIA, home: "/talia-home" });
    await talia.settle("th-1", "r");
    await talia.close();
    const auth = cli().filter((call) => call.args[0] === "auth");
    assert.deepEqual(auth.map((call) => call.args[2]), ["issue", "revoke"]);
    for (const call of auth) assert.deepEqual(call.args.slice(-2), ["--base-dir", "/talia-home"]);
  });

  test("without T3's WebSocket a message is sent by the CLI", async () => {
    runtime(1);
    const sent = await t3.send("th-2", "текст");
    assert.deepEqual(sent, { runId: "cli-run-2", delivery: "queued" });
    assert.deepEqual(threadCli().map((call) => call.args.slice(0, 2)), [["thread", "send"]]);
  });

  test("a refusal by T3 falls back to the CLI, which reports T3's own error", async () => {
    mode = "refuse";
    const sent = await t3.send("th-6", "текст");
    assert.deepEqual(sent, { runId: "cli-run-2", delivery: "queued" });
  });

  test("when T3 does not take the request in time the message goes by the CLI at once, and the next sends skip the WebSocket for a while", async () => {
    mode = "hang-ticket";
    const started = Date.now();
    const sent = await t3.send("th-10", "срочно");
    assert.deepEqual(sent, { runId: "cli-run-2", delivery: "queued" });
    const first = Date.now() - started;
    assert.ok(first < 10_000, `the first send took ${first} ms`);
    const again = Date.now();
    await t3.send("th-10", "ещё");
    const second = Date.now() - again;
    assert.ok(second < first - 2000, `the second send took ${second} ms after a first one of ${first} ms: it should skip the 3 s WebSocket wait`);
    assert.equal(threadCli().length, 2);
  });

  test("a request T3 received but did not answer is not sent again by the CLI", async () => {
    mode = "silent";
    await assert.rejects(t3.send("th-11", "один раз"), /did not answer/);
    assert.deepEqual(threadCli(), [], "no second copy by the CLI");
  });

  test("a lost answer does not send the message twice when T3 already has it", async () => {
    mode = "silent-but-recorded";
    const sent = await t3.send("th-3", "один раз");
    assert.equal(sent.runId, "run:th-3:1");
    assert.deepEqual(threadCli(), [], "no CLI resend");
  });

  test("images go to T3 as stored attachments of the message; by the CLI they cannot, and the result says so", async () => {
    const path = join(dir, "shot.png");
    writeFileSync(path, Buffer.from("png-bytes"));
    const image = { path, name: "shot.png", mime: "image/png", size: 9 };
    const sent = await t3.send("th-20", "смотри", { images: [image, { ...image, path: join(dir, "gone.png"), name: "gone.png" }] });
    assert.equal(sent.attached, 1);
    assert.match(sent.attachError ?? "", /^gone\.png: ENOENT/);
    assert.deepEqual(commands.map((c) => c.type), ["persist", "message.dispatch"]);
    assert.deepEqual(commands[0].attachments, [{ type: "image", name: "shot.png", mimeType: "image/png", sizeBytes: 9, dataUrl: `data:image/png;base64,${Buffer.from("png-bytes").toString("base64")}` }]);
    assert.equal(commands[0].messageId, commands[1].messageId);
    assert.deepEqual(commands[1].attachments, [{ type: "image", id: "th-20-0", name: "shot.png", mimeType: "image/png", sizeBytes: 9 }]);
    runtime(1);
    const byCli = await t3.send("th-21", "смотри", { images: [image] });
    assert.deepEqual(byCli, { runId: "cli-run-2", delivery: "queued", attached: 0, attachError: "sent through the T3 CLI, which takes no attachments" });
    assert.deepEqual(await t3.send("th-22", "без картинок"), { runId: "cli-run-2", delivery: "queued" });
  });

  test("a send can carry the turn's model selection", async () => {
    const modelSelection = { instanceId: "claudeAgent", model: "claude-opus-5-5", options: [{ id: "effort", value: "medium" }] };
    await t3.send("th-9", "в звонке", { modelSelection });
    assert.deepEqual(commands.map((c) => [c.type, c.modelSelection]), [["message.dispatch", modelSelection]]);
  });

  test("CLI fallback sends only when T3 already has the requested provider and model", async () => {
    const modelSelection = { instanceId: "claudeAgent", model: "claude-fable-5-2" };
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES ('choice','proj-1','Local','now',NULL,NULL,?)")
      .run(JSON.stringify({ modelSelection }));
    mode = "refuse";
    await assert.rejects(t3.send("choice", "rejected", { modelSelection }), /selected account or model/);
    runtime(1);
    await assert.rejects(t3.send("choice", "new model", { modelSelection: { ...modelSelection, model: "different" } }), /selected account or model/);
    await assert.rejects(t3.send("choice", "new account", { modelSelection: { ...modelSelection, instanceId: "elsewhere" } }), /selected account or model/);
    await assert.rejects(t3.send("missing", "unknown", { modelSelection }), /selected account or model/);
    assert.deepEqual(threadCli(), []);
    assert.equal((await t3.send("choice", "same model", { modelSelection })).runId, "cli-run-2");
    assert.deepEqual(threadCli().map(call => call.input), ["same model"]);
  });

  test("the provider instances come from T3's settings.json with the built-in ones, profiles resolved; a thread moves to another instance by its model selection", async () => {
    const settings = join(dir, "settings.json");
    assert.equal(t3.instances(), null, "no settings file, no list");
    writeFileSync(settings, JSON.stringify({ providerInstances: { claudeSub: { driver: "claudeAgent", displayName: "Claude · Sub-agents", config: { autoCompactWindow: "433000" } }, claudeMicro1: { driver: "claudeAgent", displayName: "Claude · micro1", config: { homePath: "~/.claude-micro1" } }, codexMicro1: { driver: "codex", displayName: "Codex · micro1", config: { homePath: "/srv/codex/../codex-micro1" } }, off: { driver: "claudeAgent", enabled: false }, broken: { displayName: "no driver" } } }));
    try {
      assert.deepEqual(t3.instances(), [
        { id: "claudeAgent", driver: "claudeAgent", name: "Claude", home: null },
        { id: "codex", driver: "codex", name: "Codex", home: null },
        { id: "claudeSub", driver: "claudeAgent", name: "Claude · Sub-agents", home: null },
        { id: "claudeMicro1", driver: "claudeAgent", name: "Claude · micro1", home: join(homedir(), ".claude-micro1") },
        { id: "codexMicro1", driver: "codex", name: "Codex · micro1", home: "/srv/codex-micro1" },
      ]);
      writeFileSync(settings, "{");
      assert.equal(t3.instances(), null, "a broken file is no list");
    } finally {
      rmSync(settings, { force: true });
    }
    const selection = { instanceId: "claudeSub", model: "claude-opus-5-5", options: [{ id: "effort", value: "xhigh" }] };
    await t3.setSelection("th-30", selection);
    assert.deepEqual(commands.map((c) => [c.type, c.threadId, c.modelSelection]), [["thread.model-selection.set", "th-30", selection]]);
  });

  test("steer sends his words into the running turn the way T3's own app does", async () => {
    const steered = await t3.steer("th-5", "[Andrei · call]\nи ещё");
    assert.deepEqual(commands.map((c) => [c.type, c.text, c.dispatchMode, c.deliveryIntent]), [["message.dispatch", "[Andrei · call]\nи ещё", { type: "start_immediately" }, "steer"]]);
    assert.equal(steered.runId, "run:th-5:1");
  });

  test("a steer T3 attaches to the running turn without a run of its own counts as delivered, also when its answer is lost", async () => {
    mode = "attach";
    for (const [how, text] of [["attach", "и ещё"], ["attach-silent", "и ещё раз"]] as const) {
      mode = how;
      const { messageId, ...steered } = await t3.steer("th-12", `[Andrei · call]\n${text}`);
      assert.deepEqual(steered, { runId: null, into: "run:th-12:running" }, "the turn T3 put the words into");
      assert.equal(messageId, commands.at(-1)!.messageId);
    }
    assert.deepEqual(threadCli(), [], "nothing is sent a second time");
  });

  test("a send with steer goes into a busy thread's running turn the way T3's own app does, starts a turn on an idle one, and carries no model selection", async () => {
    const modelSelection = { instanceId: "claudeCrew", model: "claude-opus-5-5", options: [{ id: "effort", value: "medium" }] };
    assert.deepEqual(await t3.send("steer-1", "сделай", { steer: true, modelSelection }), { runId: "run:steer-1:1", delivery: "started" });
    mode = "attach";
    assert.deepEqual(await t3.send("steer-2", "и ещё", { steer: true }), { runId: "run:steer-2:running", delivery: "steered", messageId: commands.at(-1)!.messageId });
    mode = "placeholder";
    assert.deepEqual(await t3.send("steer-3", "пока стартует", { steer: true }), { runId: "run:steer-3:running", delivery: "steered", messageId: commands.at(-1)!.messageId });
    mode = "attach-silent";
    assert.deepEqual(await t3.send("steer-2", "и ещё раз", { steer: true }), { runId: "run:steer-2:running", delivery: "steered", messageId: commands.at(-1)!.messageId });
    assert.deepEqual(
      commands.map((c) => [c.type, c.dispatchMode, c.deliveryIntent, c.modelSelection ?? null]),
      [0, 1, 2, 3].map(() => ["message.dispatch", { type: "start_immediately" }, "steer", null]),
    );
    assert.deepEqual(threadCli(), [], "nothing is sent a second time");
    assert.equal(t3.latestRun("steer-3"), null, "T3's cancelled placeholder of a steer is not the thread's latest run");
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES ('run:steer-4:1', 'steer-4', 1, 'starting', '2026-12-11T10:00:00Z', NULL, '{}')").run();
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES ('run:steer-4:2', 'steer-4', 2, 'queued', '2026-12-11T10:00:01Z', NULL, ?)").run(JSON.stringify({ steerWhenReadyRunId: "run:steer-4:1" }));
    assert.equal(t3.latestRun("steer-4")?.runId, "run:steer-4:1", "nor is one still waiting for the turn to start, so the next message is steered too");
  });

  test("restart replaces the running turn with new words; stop ends the thread's run", async () => {
    const restarted = await t3.restart("th-4", "run:th-4:0", "[Andrei · call]\nнет, подожди");
    await t3.stop("th-4", "Andrei interrupted");
    assert.deepEqual(commands.map((c) => [c.type, c.dispatchMode ?? null, c.deliveryIntent ?? null, c.reason ?? null]), [
      ["message.dispatch", { type: "restart_active", targetRunId: "run:th-4:0" }, "restart", null],
      ["thread.stop", null, null, "Andrei interrupted"],
    ]);
    assert.equal(restarted.runId, "run:th-4:1");
  });
});
