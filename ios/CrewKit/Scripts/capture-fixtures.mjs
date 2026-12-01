import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const out = resolve(here, "../Tests/CrewKitTests/Fixtures");
const serveOnly = process.argv.includes("--serve");

function freePort() {
  return new Promise((ok, fail) => {
    const srv = createServer();
    srv.once("error", fail);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => ok(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealthy(base) {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.ok) return;
    } catch {}
    await sleep(200);
  }
  throw new Error("server did not start");
}

async function dev(base, command, body) {
  const res = await fetch(`${base}/api/dev/${command}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json();
  if (!json.ok) throw new Error(`${command}: ${json.error}`);
  return json;
}

function wav(seconds) {
  const rate = 16000;
  const samples = Math.round(rate * seconds);
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buf.writeInt16LE(Math.round(Math.sin(i / 8) * 8000), 44 + i * 2);
  return buf;
}

class Recorder {
  constructor(url) {
    this.frames = [];
    this.waiters = [];
    this.ws = new WebSocket(url);
    this.ws.on("message", (data, isBinary) => {
      const entry = isBinary ? { binary: data.length } : { raw: data.toString(), json: JSON.parse(data.toString()) };
      this.frames.push(entry);
      for (const w of this.waiters.slice()) {
        if (!isBinary && w.pred(entry.json)) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          w.ok(entry.json);
        }
      }
    });
  }
  opened() {
    return new Promise((ok, fail) => {
      this.ws.once("open", ok);
      this.ws.once("error", fail);
    });
  }
  waitFor(pred, ms = 15000, label = "frame") {
    const seen = this.frames.find((f) => f.json && pred(f.json));
    if (seen) return Promise.resolve(seen.json);
    return new Promise((ok, fail) => {
      const w = { pred, ok };
      this.waiters.push(w);
      setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) {
          this.waiters.splice(i, 1);
          fail(new Error(`timeout waiting for ${label}`));
        }
      }, ms);
    });
  }
  send(frame) {
    this.ws.send(JSON.stringify(frame));
  }
}

const port = await freePort();
const home = mkdtempSync(join(tmpdir(), "crew-fixtures-"));
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["--no-warnings", "server/main.ts"], {
  cwd: repo,
  env: { ...process.env, CREW_T3: "fake", CREW_VOICE: "fake", CREW_HOME: home, CREW_PORT: String(port), CREW_HOST: "127.0.0.1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

function stop() {
  server.kill("SIGTERM");
  rmSync(home, { recursive: true, force: true });
}

try {
  await waitHealthy(base);
  if (serveOnly) {
    console.log(`ws://127.0.0.1:${port}/ws`);
    await new Promise((r) => {
      process.on("SIGINT", r);
      process.on("SIGTERM", r);
    });
  } else {
    await capture();
  }
} catch (error) {
  console.error(error);
  console.error(serverLog.slice(-4000));
  process.exitCode = 1;
} finally {
  stop();
}

async function capture() {
  const agentId = "rvn";
  const rec = new Recorder(`ws://127.0.0.1:${port}/ws`);
  await rec.opened();
  const snapshotEmpty = await rec.waitFor((f) => f.t === "snapshot", 5000, "snapshot");
  const voices = await rec.waitFor((f) => f.t === "voices", 5000, "voices");

  rec.send({ t: "device.register", deviceId: "fixture-device", platform: "ios", env: "sandbox", bundleId: "dev.aiadevs.crew", appVersion: "0.1" });
  rec.send({ t: "presence", visible: true, agentId });

  const sendId = "fixture-send-1";
  rec.send({ t: "send", agentId, text: "Привет! Как дела с **выгрузкой**?", clientId: sendId });
  const ackSend = await rec.waitFor((f) => f.t === "ack" && f.clientId === sendId, 5000, "ack send");
  const andreiText = await rec.waitFor((f) => f.t === "message" && f.message.body?.clientId === sendId, 5000, "andrei message");
  rec.send({ t: "send", agentId, text: "Привет! Как дела с **выгрузкой**?", clientId: sendId });
  const ackDuplicate = await rec.waitFor((f) => f.t === "ack" && f.clientId === sendId && f !== ackSend, 5000, "duplicate ack");
  const agentText = await rec.waitFor((f) => f.t === "message" && f.message.role === "agent" && f.message.kind === "text", 20000, "agent reply");
  const agentFrame = await rec.waitFor((f) => f.t === "agent" && f.agent.id === agentId, 5000, "agent");

  const q = await dev(base, "question", { agentId, task: "Миграция отчётов", question: "Выкатывать сегодня вечером?", options: ["Подождать сверки", "Только для меня"], recommendation: "Выкатить в 19:00", ifNoAnswer: "Выкачу завтра в 10:00", urgent: false });
  const questionOpen = await rec.waitFor((f) => f.t === "message" && f.message.kind === "question" && f.message.body?.questionId === q.questionId, 5000, "question");
  const answerId = "fixture-answer-1";
  rec.send({ t: "answer", agentId, questionId: q.questionId, value: "yes", clientId: answerId });
  const ackAnswer = await rec.waitFor((f) => f.t === "ack" && f.clientId === answerId, 5000, "ack answer");
  const questionAnswered = await rec.waitFor((f) => f.t === "message" && f.message.kind === "question" && f.message.body?.status === "answered", 5000, "answered question");

  const voiceId = "fixture-voice-1";
  rec.send({ t: "voice.message", agentId, mime: "audio/wav", clientId: voiceId });
  rec.ws.send(wav(0.6));
  const ackVoice = await rec.waitFor((f) => f.t === "ack" && f.clientId === voiceId, 10000, "ack voice");
  const voiceResult = await rec.waitFor((f) => f.t === "message" && f.message.body?.clientId === voiceId, 15000, "voice transcript").catch(() => null);

  const ring = await dev(base, "ring", { agentId, reason: "Нужно решение по выгрузке" });
  const callRinging = await rec.waitFor((f) => f.t === "call" && f.call.id === ring.callId && f.call.status === "ringing", 5000, "ringing call");
  const callMessage = await rec.waitFor((f) => f.t === "message" && f.message.kind === "call", 5000, "call message");
  rec.send({ t: "call.decline", callId: ring.callId });
  const callDeclined = await rec.waitFor((f) => f.t === "call" && f.call.id === ring.callId && f.call.status === "declined", 5000, "declined call");
  const notice = await rec.waitFor((f) => f.t === "message" && f.message.kind === "notice", 3000, "notice").catch(() => null);

  rec.send({ t: "read", agentId });
  const readAgent = await rec.waitFor((f) => f.t === "agent" && f.agent.id === agentId && f.agent.unread === 0, 5000, "read agent").catch(() => null);

  const ping = await rec.waitFor((f) => f.t === "ping", 30000, "ping");
  rec.send({ t: "pong" });

  const second = new Recorder(`ws://127.0.0.1:${port}/ws`);
  await second.opened();
  const snapshotFull = await second.waitFor((f) => f.t === "snapshot", 5000, "snapshot full");
  second.ws.close();
  rec.ws.close();

  const extra = new Recorder(`ws://127.0.0.1:${port}/ws`);
  await extra.opened();
  await extra.waitFor((f) => f.t === "snapshot", 5000, "extra snapshot");
  const markdownText = "**Готово.** Что сделал:\n\n- перенёс `exports` на новый API\n- сверил ноябрь\n  - кроме двух строк с НДС\n\n1. выкатить\n2. проверить\n\nПодробности: [отчёт](https://example.com/report) и _завтра_ ~~сегодня~~.";
  const said = await dev(base, "agent-message", { agentId, text: markdownText });
  const agentMarkdown = await extra.waitFor((f) => f.t === "message" && f.message.id === said.messageId, 5000, "agent markdown");
  const replyId = "fixture-reply-1";
  extra.send({ t: "send", agentId, text: "Да, выкатывай", clientId: replyId, replyTo: said.messageId });
  const ackReply = await extra.waitFor((f) => f.t === "ack" && f.clientId === replyId, 5000, "ack reply");
  const andreiReply = await extra.waitFor((f) => f.t === "message" && f.message.body?.clientId === replyId, 5000, "andrei reply");
  const voiceReplyId = "fixture-voice-reply-1";
  extra.send({ t: "voice.message", agentId, mime: "audio/wav", clientId: voiceReplyId, replyTo: andreiText.message.id });
  extra.ws.send(wav(0.6));
  await extra.waitFor((f) => f.t === "ack" && f.clientId === voiceReplyId, 10000, "ack voice reply");
  const voiceReply = await extra.waitFor((f) => f.t === "message" && f.message.body?.clientId === voiceReplyId, 15000, "voice reply").catch(() => null);
  await dev(base, "subagent", { agentId, title: "Миграция отчётов", activity: "Переносит эндпоинты", status: "running" });
  await dev(base, "subagent", { agentId, title: "Письмо клиенту", status: "completed", state: "done" });
  const panelQuestion = await dev(base, "question", { agentId, task: "Миграция отчётов", question: "Выкатывать новую выгрузку?", options: ["Да", "Подождать сверки"], recommendation: "Выкатить в 19:00", ifNoAnswer: "Выкачу завтра", urgent: true });
  await extra.waitFor((f) => f.t === "message" && f.message.body?.questionId === panelQuestion.questionId, 5000, "panel question");
  extra.ws.close();
  const third = new Recorder(`ws://127.0.0.1:${port}/ws`);
  await third.opened();
  const snapshotExtra = await third.waitFor((f) => f.t === "snapshot", 5000, "snapshot extra");
  third.ws.close();

  mkdirSync(out, { recursive: true });
  const write = (name, frame) => {
    if (frame) writeFileSync(join(out, name), JSON.stringify(frame, null, 2) + "\n");
  };
  write("snapshot-empty.json", snapshotEmpty);
  write("snapshot-full.json", snapshotFull);
  write("voices.json", voices);
  write("ack-send.json", ackSend);
  write("ack-duplicate.json", ackDuplicate);
  write("ack-answer.json", ackAnswer);
  write("ack-voice.json", ackVoice);
  write("message-andrei-text.json", andreiText);
  write("message-agent-text.json", agentText);
  write("message-voice-result.json", voiceResult);
  write("agent.json", agentFrame);
  write("agent-read.json", readAgent);
  write("message-question-open.json", questionOpen);
  write("message-question-answered.json", questionAnswered);
  write("call-ringing.json", callRinging);
  write("call-declined.json", callDeclined);
  write("message-call.json", callMessage);
  write("message-notice.json", notice);
  write("ping.json", ping);
  write("message-agent-markdown.json", agentMarkdown);
  write("ack-reply.json", ackReply);
  write("message-andrei-reply.json", andreiReply);
  write("message-voice-reply.json", voiceReply);
  write("snapshot-extra.json", snapshotExtra);
  const session = rec.frames.map((f) => (f.binary !== undefined ? JSON.stringify({ binary: f.binary }) : f.raw)).join("\n") + "\n";
  writeFileSync(join(out, "session.jsonl"), session);
  console.log(`captured ${rec.frames.length} frames into ${out}`);
}
