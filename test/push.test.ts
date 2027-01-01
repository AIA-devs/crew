import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync, type KeyObject, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Http2Server, type ServerHttp2Session } from "node:http2";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { repoRoot } from "../server/config.ts";
import { ApnsClient, APNS_HOSTS, deadToken, JWT_REFRESH_MS } from "../server/push/apns.ts";
import { CARD_BURST_MS, CARD_PAYLOAD_MAX, CARD_RESTART_MS, type CardQuestion, cardDeck, endPayload, nextTimestamp, planCard, startPayload, updatePayload } from "../server/push/cards.ts";
import {
  agentBadge,
  ALERT_SOUND,
  badgeTotal,
  bystanders,
  type ClientState,
  hushed,
  JUST_LEFT_MS,
  justLeft,
  messageAlert,
  missedCallAlert,
  parseDeviceFrame,
  parsePresence,
  planFrame,
  plainText,
  preview,
  type PlanContext,
  parseJustLeft,
  PRESENCE_FRESH_MS,
  suppressors,
  ringPush,
} from "../server/push/policy.ts";
import type { Message } from "../server/store.ts";
import type { CallView } from "../server/voice/call.ts";
import { CHIRP_PATH, chirpWav } from "../scripts/make-chirp.ts";
import { CHIRP_FILE, CHIRP_SAMPLE_RATE } from "../web/src/audio/chirp.ts";
import { boot, Clock, fixture, makeApp, type TestApp, tempDir, waitFor } from "./helpers.ts";

type Seen = { path: string; headers: Record<string, string>; body: any };

type Answer = { status: number; reason?: string; channelId?: string };

class FakeApns {
  readonly seen: Seen[] = [];
  readonly server: Http2Server;
  readonly sessions = new Set<ServerHttp2Session>();
  respond: (seen: Seen) => Answer = (seen) => this.standard(seen);
  channels = 0;
  port = 0;

  standard(seen: Seen): Answer {
    if (!seen.path.endsWith("/channels")) return { status: 200 };
    if (seen.headers[":method"] === "DELETE") return { status: 204 };
    this.channels += 1;
    return { status: 201, channelId: `chan${String(this.channels).padStart(6, "0")}` };
  }

  constructor() {
    this.server = createServer();
    this.server.on("session", (session) => {
      this.sessions.add(session);
      session.on("close", () => this.sessions.delete(session));
    });
    this.server.on("stream", (stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        const flat: Record<string, string> = {};
        for (const [key, value] of Object.entries(headers)) if (typeof value === "string") flat[key] = value;
        const seen: Seen = { path: String(headers[":path"]), headers: flat, body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "null") };
        this.seen.push(seen);
        const answer = this.respond(seen);
        const empty = answer.status === 204;
        stream.respond({ ":status": answer.status, "apns-id": `id-${this.seen.length}`, ...(answer.channelId ? { "apns-channel-id": answer.channelId } : {}) }, { endStream: empty });
        if (!empty) stream.end(answer.reason ? JSON.stringify({ reason: answer.reason }) : "");
      });
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", () => resolve()));
    this.port = (this.server.address() as AddressInfo).port;
    return `http://127.0.0.1:${this.port}`;
  }

  async stop(): Promise<void> {
    for (const session of this.sessions) session.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

function keyPair(): { file: string; publicKey: KeyObject } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const file = join(tempDir("crew-apns-"), "AuthKey_TEST123456.p8");
  writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }));
  return { file, publicKey };
}

function decodeJwt(token: string, publicKey: KeyObject): { header: any; claims: any } {
  const [header, claims, signature] = token.split(".");
  assert.ok(header && claims && signature, "three parts");
  const valid = verify("sha256", Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  assert.equal(valid, true, "the JWT verifies with the public key");
  return { header: JSON.parse(Buffer.from(header, "base64url").toString()), claims: JSON.parse(Buffer.from(claims, "base64url").toString()) };
}

function bearer(seen: Seen): string {
  const auth = seen.headers.authorization ?? "";
  assert.match(auth, /^bearer /);
  return auth.slice(7);
}

function msg(fields: Partial<Message> & { body: any }): Message {
  return { id: 10, agentId: "alpha", role: "agent", kind: "text", createdAt: "2026-12-01T10:00:00.000Z", ...fields };
}

function call(fields: Partial<CallView>): CallView {
  return { id: "c1", agentId: "alpha", direction: "out", status: "ringing", reason: "Deploy is stuck", startedAt: "2026-12-01T10:00:00.000Z", firstAt: "2026-12-01T10:00:00.000Z", endedAt: null, transcript: [], ...fields };
}

type Run = { code: number | null; stdout: string; stderr: string };

function crewCli(args: string[], env: Record<string, string>): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--no-warnings", join(repoRoot, "cli", "crew.ts"), ...args], { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end("");
  });
}

const APNS = "ab12".repeat(16);
const VOIP = "cd34".repeat(16);
const OTHER = "ef56".repeat(16);
const BUNDLE = "dev.aiadevs.crew";
const LIVE = "9a8b".repeat(16);
const LIVE2 = "7c6d".repeat(16);
const DEAD = "5e4f".repeat(16);

const isChannel = (seen: Seen) => seen.path.endsWith("/channels");
const isBroadcast = (seen: Seen) => seen.path.startsWith("/4/broadcasts/");
const isStart = (seen: Seen) => seen.path.startsWith("/3/device/") && seen.headers["apns-push-type"] === "liveactivity";
const isAlert = (seen: Seen) => seen.headers["apns-push-type"] === "alert" && Boolean(seen.body?.aps?.alert);

function step(seen: Seen): string {
  if (isChannel(seen)) return seen.headers[":method"] === "DELETE" ? `delete ${seen.headers["apns-channel-id"]}` : "create";
  if (isBroadcast(seen)) return `${seen.body.aps.event} ${seen.headers["apns-channel-id"]}${seen.body.aps.alert ? " alert" : ""}`;
  if (isStart(seen)) return `start …${seen.path.slice(-6)}`;
  return `${isAlert(seen) ? "alert" : "badge"} …${seen.path.slice(-6)}`;
}

function question(id: number, fields: Record<string, unknown> = {}, extra: Partial<Message> = {}): Message {
  return msg({ id, kind: "question", createdAt: `2026-12-01T10:00:${String(id).padStart(2, "0")}.000Z`, body: { questionId: `q${id}`, task: "T", question: `Q${id}?`, recommendation: "R", options: [], status: "open", ...fields }, ...extra });
}

describe("push policy (pure)", () => {
  test("plain text drops Markdown markers and the preview is cut at 180 characters with an ellipsis", () => {
    assert.equal(plainText("## Done\n\n**Tests** are _green_, see [the PR](https://x.y/1) and `npm test`.\n- one\n- two"), "Done Tests are green, see the PR and npm test. one two");
    assert.equal(preview("short"), "short");
    const long = preview("word ".repeat(100));
    assert.equal(long.length <= 180, true);
    assert.equal(long.endsWith("…"), true);
  });

  test("agent texts alert with the MESSAGE category and questions with QUESTION; call texts, event texts, Andrei's and notices do not", () => {
    const text = messageAlert(msg({ body: { text: "**Готово.** Тесты зелёные.", via: "text" } }), "Alpha");
    assert.ok(text && text.type === "alert");
    assert.deepEqual(text.payload, { aps: { alert: { title: "Alpha", body: "Готово. Тесты зелёные." }, sound: "chirp.wav", "thread-id": "alpha", category: "MESSAGE" }, agentId: "alpha", messageId: 10 });
    assert.equal(text.suppressible, true);
    const question = messageAlert(msg({ id: 11, kind: "question", body: { questionId: "q11", task: "Release", question: "Ship it on Friday?", status: "open", options: [] } }), "Alpha");
    assert.ok(question && question.type === "alert");
    assert.deepEqual(question.payload, {
      aps: { alert: { title: "Alpha", subtitle: "Question · Release", body: "Ship it on Friday?" }, sound: "chirp.wav", "thread-id": "alpha", category: "QUESTION" },
      agentId: "alpha",
      messageId: 11,
      questionId: "q11",
      options: [],
      recommendation: "",
    });
    const urgent = messageAlert(msg({ id: 12, kind: "question", body: { questionId: "q12", task: "Доступ подрядчика к проду", question: "Отозвать сейчас?", status: "open", urgent: true, options: [] } }), "Alpha");
    assert.ok(urgent && urgent.type === "alert");
    assert.equal(urgent.payload.aps.alert.subtitle, "Urgent · Доступ подрядчика к проду");
    const bare = messageAlert(msg({ id: 13, kind: "question", body: { questionId: "q13", question: "Ок?", status: "open", options: [] } }), "Alpha");
    assert.ok(bare && bare.type === "alert");
    assert.equal(bare.payload.aps.alert.subtitle, "Question");
    assert.equal(messageAlert(msg({ body: { text: "в звонке", via: "call" } }), "Alpha"), null);
    assert.equal(messageAlert(msg({ body: { text: "Missed call. Reason: x", via: "event", urgent: true } }), "Alpha"), null);
    assert.equal(messageAlert(msg({ role: "andrei", body: { text: "hi", via: "text" } }), "Alpha"), null);
    assert.equal(messageAlert(msg({ role: "system", kind: "notice", body: { text: "Context refreshed" } }), "Alpha"), null);
    assert.equal(messageAlert(msg({ kind: "call", body: { callId: "c1", status: "ringing" } }), "Alpha"), null);
  });

  test("a question alert carries its options and recommendation as plain text: at most 6 options of 64, empty ones dropped, the recommendation cut at 120", () => {
    const plan = messageAlert(
      question(14, { recommendation: "_Отозвать_ **сейчас** ".repeat(10), options: ["`Да`, отозвать", "  ", "**Отложить** на неделю", "x".repeat(70), "d", "e", "f", "g"] }),
      "Alpha",
    );
    assert.ok(plan && plan.type === "alert");
    assert.deepEqual(plan.payload.options, ["Да, отозвать", "Отложить на неделю", `${"x".repeat(63)}…`, "d", "e", "f"]);
    assert.equal(plan.payload.recommendation?.length, 120);
    assert.ok(plan.payload.recommendation?.startsWith("Отозвать сейчас Отозвать"), plan.payload.recommendation);
    assert.ok(plan.payload.recommendation?.endsWith("…"), plan.payload.recommendation);
    const plain = messageAlert(question(15, { recommendation: "Ship it", options: ["Ship it", "Wait"] }), "Alpha");
    assert.ok(plain && plain.type === "alert");
    assert.deepEqual([plain.payload.options, plain.payload.recommendation], [["Ship it", "Wait"], "Ship it"]);
    const quiet = hushed(plain);
    assert.ok(quiet.type === "alert");
    assert.deepEqual([quiet.payload.options, quiet.payload.recommendation], [["Ship it", "Wait"], "Ship it"]);
  });

  test("a pending secret card alerts without a category, naming the sub-agent that asks; an answered one does not", () => {
    const own = messageAlert(msg({ id: 12, kind: "secret", body: { requestId: "r", label: "APNs key", status: "pending", from: { kind: "agent" }, text: "Needs a secret: APNs key." } }), "Alpha");
    assert.ok(own && own.type === "alert");
    assert.equal(own.purpose, "secret");
    assert.equal(own.suppressible, true);
    assert.deepEqual(own.payload, { aps: { alert: { title: "Alpha", body: "Needs a secret: APNs key" }, sound: "chirp.wav", "thread-id": "alpha" }, agentId: "alpha", messageId: 12 });
    const sub = messageAlert(msg({ id: 13, kind: "secret", body: { requestId: "r", label: "ASC key", status: "pending", from: { kind: "sub-agent", title: "iOS build" } } }), "Alpha");
    assert.equal(sub?.type === "alert" ? sub.payload.aps.alert.body : null, "“iOS build” needs a secret: ASC key");
    assert.equal(messageAlert(msg({ kind: "secret", body: { requestId: "r", label: "APNs key", status: "saved", from: { kind: "agent" } } }), "Alpha"), null);
  });

  test("frames: only new messages alert; a ring makes one VoIP push; a missed outgoing call alerts and is not suppressible", () => {
    const statuses = new Map<string, CallView["status"]>();
    let last = 5;
    const ctx: PlanContext = {
      agentName: (id) => (id === "alpha" ? "Alpha" : id),
      isNewMessage: (id) => (id > last ? ((last = id), true) : false),
      previousCallStatus: (id) => statuses.get(id) ?? null,
      callMessageId: () => 42,
    };
    const fresh = { t: "message", message: msg({ id: 6, body: { text: "hi", via: "text" } }) };
    assert.equal(planFrame(fresh, ctx).length, 1);
    assert.equal(planFrame(fresh, ctx).length, 0, "an update of the same message does not alert again");
    const ring = planFrame({ t: "call", call: call({}) }, ctx);
    assert.deepEqual(ring, [{ type: "voip", purpose: "ring", agentId: "alpha", payload: { callId: "c1", agentId: "alpha", agentName: "Alpha", reason: "Deploy is stuck" } }]);
    statuses.set("c1", "ringing");
    assert.deepEqual(planFrame({ t: "call", call: call({}) }, ctx), [], "a repeated ringing frame does not ring again");
    const missed = planFrame({ t: "call", call: call({ status: "missed" }) }, ctx);
    assert.equal(missed.length, 1);
    const plan = missed[0]!;
    assert.ok(plan.type === "alert");
    assert.equal(plan.suppressible, false);
    assert.equal(plan.collapseId, "call-c1");
    assert.deepEqual(plan.payload, { aps: { alert: { title: "Alpha", body: "Missed call. Reason: Deploy is stuck" }, sound: "chirp.wav", "thread-id": "alpha" }, agentId: "alpha", messageId: 42, callId: "c1" });
    assert.deepEqual(planFrame({ t: "call", call: call({ id: "c2", direction: "in", status: "missed" }) }, ctx), []);
    assert.deepEqual(planFrame({ t: "call", call: call({ id: "c3", status: "declined" }) }, ctx), []);
    assert.deepEqual(planFrame({ t: "agent", agent: {} }, ctx), []);
  });

  test("alerts ring with the chirp the iOS app bundles: a short 16-bit mono WAV that the generator makes from the notes the web page plays", () => {
    assert.equal(ALERT_SOUND, "chirp.wav");
    assert.equal(CHIRP_FILE, ALERT_SOUND);
    assert.ok(CHIRP_PATH.endsWith(`/ios/App/Sounds/${ALERT_SOUND}`));
    const file = readFileSync(CHIRP_PATH);
    assert.equal(file.toString("ascii", 0, 4), "RIFF");
    assert.equal(file.toString("ascii", 8, 16), "WAVEfmt ");
    assert.deepEqual([file.readUInt16LE(20), file.readUInt16LE(22), file.readUInt32LE(24), file.readUInt16LE(34)], [1, 1, CHIRP_SAMPLE_RATE, 16]);
    assert.equal(file.toString("ascii", 36, 40), "data");
    assert.equal(file.readUInt32LE(40), file.length - 44);
    const seconds = (file.length - 44) / 2 / CHIRP_SAMPLE_RATE;
    assert.ok(seconds > 0.2 && seconds < 1, `${seconds} s`);
    const made = Buffer.from(chirpWav());
    assert.equal(made.length, file.length, "run node --no-warnings scripts/make-chirp.ts");
    assert.ok(made.subarray(0, 44).equals(file.subarray(0, 44)));
    let drift = 0;
    for (let at = 44; at < file.length; at += 2) drift = Math.max(drift, Math.abs(made.readInt16LE(at) - file.readInt16LE(at)));
    assert.ok(drift <= 1, `the committed chirp differs from the generator by ${drift}: run node --no-warnings scripts/make-chirp.ts`);
  });

  test("sleep mode: message and card alerts lose the sound and become passive; missed calls and rings are unchanged", () => {
    const text = messageAlert(msg({ body: { text: "Готово.", via: "text" } }), "Кеша")!;
    const quiet = hushed(text);
    assert.ok(quiet.type === "alert");
    assert.deepEqual(quiet.payload.aps, { alert: { title: "Кеша", body: "Готово." }, "interruption-level": "passive", "thread-id": "alpha", category: "MESSAGE" });
    assert.ok(text.type === "alert" && text.payload.aps.sound === "chirp.wav", "the original plan is not changed");
    const card = hushed(messageAlert(msg({ id: 11, kind: "question", body: { questionId: "q11", task: "Release", question: "Ship?", status: "open", options: [] } }), "Кеша")!);
    assert.ok(card.type === "alert");
    assert.equal(card.payload.aps.sound, undefined);
    assert.equal(card.payload.aps["interruption-level"], "passive");
    const secret = hushed(messageAlert(msg({ id: 12, kind: "secret", body: { requestId: "r", label: "APNs key", status: "pending", from: { kind: "agent" } } }), "Кеша")!);
    assert.ok(secret.type === "alert");
    assert.equal(secret.payload.aps.sound, undefined);
    assert.equal(secret.payload.aps["interruption-level"], "passive");
    const missed = missedCallAlert(call({ status: "missed" }), 42, "Кеша");
    assert.equal(hushed(missed), missed);
    const ring = ringPush(call({}), "Кеша");
    assert.equal(hushed(ring), ring);
  });

  test("suppression: the active web page (any chat) or the app on this agent's chat, heard from within 30 s, suppresses message alerts and names its client, never calls; the app on another chat or the list, or an older presence, is ignored", () => {
    const alert = messageAlert(msg({ body: { text: "hi", via: "text" } }), "Alpha")!;
    const missed = missedCallAlert(call({ status: "missed" }), 1, "Alpha");
    const ring = planFrame({ t: "call", call: call({}) }, { agentName: () => "Alpha", isNewMessage: () => true, previousCallStatus: () => null, callMessageId: () => null })[0]!;
    const now = 1_000_000;
    const looking: ClientState[] = [
      { kind: "web", heardAt: now - 1000, presence: { visible: false, agentId: null } },
      { kind: "ios", heardAt: now - 2500, presence: { visible: true, agentId: "alpha" } },
    ];
    assert.equal(PRESENCE_FRESH_MS, 30_000);
    assert.deepEqual(suppressors(alert, looking, now), [{ kind: "ios", agentId: "alpha", ageMs: 2500 }]);
    assert.deepEqual(suppressors(alert, [{ kind: "web", heardAt: now - 30_000, presence: { visible: true, agentId: "alpha" } }], now), [{ kind: "web", agentId: "alpha", ageMs: 30_000 }]);
    assert.deepEqual(suppressors(alert, [{ kind: "web", heardAt: now - 1000, presence: { visible: true, agentId: "beta" } }], now), [{ kind: "web", agentId: "beta", ageMs: 1000 }]);
    assert.deepEqual(suppressors(alert, [{ kind: "web", heardAt: now - 1000, presence: { visible: true, agentId: null } }], now), [{ kind: "web", agentId: null, ageMs: 1000 }]);
    assert.deepEqual(suppressors(alert, [{ kind: "ios", heardAt: now - 1000, presence: { visible: true, agentId: "beta" } }], now), []);
    assert.deepEqual(suppressors(alert, [{ kind: "ios", heardAt: now - 1000, presence: { visible: true, agentId: null } }], now), []);
    assert.deepEqual(suppressors(alert, [{ kind: "ios", heardAt: now - 30_001, presence: { visible: true, agentId: "alpha" } }], now), []);
    assert.deepEqual(suppressors(alert, [{ kind: "ios", heardAt: now - 61_000, presence: { visible: true, agentId: "alpha" } }, ...looking.slice(0, 1)], now), []);
    assert.deepEqual(suppressors(alert, [{ kind: "web", heardAt: now, presence: null }], now), []);
    assert.deepEqual(suppressors(alert, [{ kind: "web", heardAt: now, presence: { visible: false, agentId: "alpha" } }], now), []);
    assert.deepEqual(suppressors(alert, [], now), []);
    assert.deepEqual(suppressors(missed, looking, now), []);
    assert.deepEqual(suppressors(ring, looking, now), []);
  });

  test("each client that does not hold an alert back is named with the reason: its own (hidden, idle), not visible, stale, another chat or the list of the app, no presence", () => {
    const alert = messageAlert(msg({ body: { text: "hi", via: "text" } }), "Alpha")!;
    const missed = missedCallAlert(call({ status: "missed" }), 1, "Alpha");
    const now = 1_000_000;
    const clients: ClientState[] = [
      { kind: "web", heardAt: now - 1000, presence: { visible: false, agentId: "alpha", why: "hidden" } },
      { kind: "web", heardAt: now - 2000, presence: { visible: false, agentId: "beta", why: "idle" } },
      { kind: "ios", heardAt: now - 3000, presence: { visible: false, agentId: null } },
      { kind: "web", heardAt: now - 31_000, presence: { visible: true, agentId: "alpha" } },
      { kind: "ios", heardAt: now - 4000, presence: { visible: true, agentId: "beta" } },
      { kind: "ios", heardAt: now - 5000, presence: { visible: true, agentId: null } },
      { kind: "web", heardAt: now, presence: null },
      { kind: "ios", heardAt: now - 500, presence: { visible: true, agentId: "alpha" } },
    ];
    assert.deepEqual(bystanders(alert, clients, now), [
      { kind: "web", agentId: "alpha", ageMs: 1000, why: "hidden" },
      { kind: "web", agentId: "beta", ageMs: 2000, why: "idle" },
      { kind: "ios", agentId: null, ageMs: 3000, why: "not visible" },
      { kind: "web", agentId: "alpha", ageMs: 31_000, why: "stale" },
      { kind: "ios", agentId: "beta", ageMs: 4000, why: "other chat" },
      { kind: "ios", agentId: null, ageMs: 5000, why: "list" },
      { kind: "web", agentId: null, ageMs: 0, why: "no presence" },
    ]);
    assert.deepEqual(suppressors(alert, clients, now), [{ kind: "ios", agentId: "alpha", ageMs: 500 }]);
    assert.deepEqual(bystanders(missed, clients, now), []);
  });

  test("just left: with nobody looking, an alert within the window after the last look follows the setting (push, quiet or hold); someone looking, an older look, a missed call or the default push it as usual", () => {
    const alert = messageAlert(msg({ body: { text: "hi", via: "text" } }), "Alpha")!;
    const missed = missedCallAlert(call({ status: "missed" }), 1, "Alpha");
    const now = 1_000_000;
    const gone: ClientState[] = [{ kind: "web", heardAt: now - 1000, presence: { visible: false, agentId: "alpha", why: "hidden" } }];
    assert.equal(JUST_LEFT_MS, 120_000);
    assert.deepEqual(justLeft(alert, gone, now - 40_000, now, "push", JUST_LEFT_MS), { mode: "push", agoMs: 40_000 });
    assert.deepEqual(justLeft(alert, gone, now - 40_000, now, "quiet", JUST_LEFT_MS), { mode: "quiet", agoMs: 40_000 });
    assert.deepEqual(justLeft(alert, gone, now - 40_000, now, "hold", JUST_LEFT_MS), { mode: "hold", agoMs: 40_000 });
    assert.deepEqual(justLeft(alert, gone, now - 120_001, now, "quiet", JUST_LEFT_MS), { mode: "push", agoMs: 120_001 });
    assert.deepEqual(justLeft(alert, gone, null, now, "quiet", JUST_LEFT_MS), { mode: "push", agoMs: null });
    assert.deepEqual(justLeft(alert, [], null, now, "hold", JUST_LEFT_MS), { mode: "push", agoMs: null });
    assert.deepEqual(justLeft(missed, gone, now - 1000, now, "hold", JUST_LEFT_MS), { mode: "push", agoMs: null });
    const appOnOtherChat: ClientState[] = [{ kind: "ios", heardAt: now - 1000, presence: { visible: true, agentId: "beta" } }];
    assert.deepEqual(justLeft(alert, appOnOtherChat, now - 1000, now, "hold", JUST_LEFT_MS), { mode: "push", agoMs: null }, "the app open on another chat still shows the banner");
    const silent: ClientState[] = [{ kind: "ios", heardAt: now - 45_000, presence: { visible: true, agentId: "alpha" } }];
    assert.deepEqual(justLeft(alert, silent, null, now, "quiet", JUST_LEFT_MS), { mode: "quiet", agoMs: 45_000 }, "a visible client gone silent counts as a look at its last frame");
    assert.deepEqual(justLeft(alert, silent, now - 10_000, now, "quiet", JUST_LEFT_MS), { mode: "quiet", agoMs: 10_000 });
    assert.equal(parseJustLeft(undefined), "quiet");
    assert.equal(parseJustLeft(""), "quiet");
    assert.equal(parseJustLeft(" Push "), "push");
    assert.equal(parseJustLeft("hold"), "hold");
    assert.equal(parseJustLeft("loud"), "quiet");
  });

  test("badge = attention + unread - the unread items already in attention, summed over agents", () => {
    assert.equal(agentBadge({ unread: 0, attention: 0, overlap: 0 }), 0);
    assert.equal(agentBadge({ unread: 3, attention: 0, overlap: 0 }), 3);
    assert.equal(agentBadge({ unread: 4, attention: 1, overlap: 1 }), 4, "an unread question card counts once");
    assert.equal(agentBadge({ unread: 0, attention: 1, overlap: 0 }), 1, "a read but open card still counts");
    assert.equal(agentBadge({ unread: 2, attention: 1, overlap: 2 }), 1, "a missed call and its reason text count once");
    assert.equal(badgeTotal([{ unread: 2, attention: 1, overlap: 1 }, { unread: 1, attention: 0, overlap: 0 }]), 3);
  });

  test("device and presence frames are validated", () => {
    const good = { t: "device.register", deviceId: "d1", platform: "ios", env: "production", bundleId: BUNDLE };
    assert.deepEqual(parseDeviceFrame({ ...good, apnsToken: APNS.toUpperCase(), appVersion: "1.2" }), { deviceId: "d1", platform: "ios", env: "production", bundleId: BUNDLE, apnsToken: APNS, appVersion: "1.2" });
    assert.deepEqual(parseDeviceFrame(good), { deviceId: "d1", platform: "ios", env: "production", bundleId: BUNDLE });
    assert.equal(parseDeviceFrame({ ...good, env: "dev" }), null);
    assert.equal(parseDeviceFrame({ ...good, platform: "android" }), null);
    assert.equal(parseDeviceFrame({ ...good, voipToken: "xyz" }), null);
    assert.equal(parseDeviceFrame({ ...good, deviceId: undefined }), null);
    assert.deepEqual(parsePresence({ visible: true, agentId: "alpha" }), { visible: true, agentId: "alpha" });
    assert.deepEqual(parsePresence({ visible: false, agentId: null }), { visible: false, agentId: null });
    assert.deepEqual(parsePresence({ visible: false, agentId: "alpha", why: "hidden" }), { visible: false, agentId: "alpha", why: "hidden" });
    assert.deepEqual(parsePresence({ visible: true, agentId: "alpha", why: "hidden" }), { visible: true, agentId: "alpha" });
    assert.deepEqual(parsePresence({ visible: false, agentId: null, why: "<b>" }), { visible: false, agentId: null });
    assert.deepEqual(parsePresence({ visible: false, agentId: null, why: "x".repeat(30) }), { visible: false, agentId: null });
    assert.equal(parsePresence({ visible: 1, agentId: null }), null);
    assert.equal(parsePresence({ visible: true, agentId: 3 }), null);
  });
});

describe("question cards (pure)", () => {
  test("the card lists open agent questions urgent first, then oldest, at most 3 with the total of all open ones", () => {
    const deck = cardDeck(
      [question(21), question(22, { urgent: true }), question(23, { status: "answered" }), question(24, {}, { agentId: "beta" }), question(25, { urgent: true }), question(26, {}, { role: "andrei" })],
      (agentId) => (agentId === "alpha" ? "Alpha" : "Beta"),
    );
    assert.equal(deck.total, 4);
    assert.deepEqual(deck.questions.map((q) => q.messageId), [22, 25, 21]);
    assert.deepEqual(deck.questions[2], { agentId: "alpha", agentName: "Alpha", questionId: "q21", messageId: 21, task: "T", question: "Q21?", recommendation: "R", options: [], urgent: false, askedAt: Date.parse("2026-12-01T10:00:21.000Z") / 1000 });
    assert.deepEqual(cardDeck([question(30, { status: "answered" })], () => "Alpha"), { total: 0, questions: [] });
  });

  test("card texts are plain and cut with an ellipsis: name 32, task 60, question 160, recommendation 120, at most 6 options of 64", () => {
    const [card] = cardDeck(
      [question(31, { task: "**Аудит** прав ".repeat(10), question: "Отозвать `доступ` сейчас? ".repeat(10), recommendation: "_Отозвать_ сейчас ".repeat(10), options: ["a".repeat(70), "**b**", "`c`", "d", "e", "f", "g"] })],
      () => "Очень длинное имя агента для карточки",
    ).questions;
    assert.ok(card);
    assert.deepEqual([card.agentName.length, card.task.length, card.question.length, card.recommendation.length], [32, 60, 160, 120]);
    for (const text of [card.agentName, card.task, card.question, card.recommendation]) assert.ok(text.endsWith("…"), text);
    assert.doesNotMatch(`${card.task}${card.question}${card.recommendation}`, /[*`_]/);
    assert.deepEqual(card.options, [`${"a".repeat(63)}…`, "b", "c", "d", "e", "f"]);
    assert.equal("test" in card, false);
  });

  test("a card payload over 3800 bytes drops questions from the end until it fits and keeps the total; update and end payloads", () => {
    const big = (id: number) => question(id, { task: "Ж".repeat(80), question: "Щ".repeat(200), recommendation: "Ю".repeat(150), options: ["Э", "Я", "Ё", "Ы", "Ъ", "Ь"].map((letter) => letter.repeat(70)) });
    const deck = cardDeck([big(1), big(2), big(3), big(4)], () => "Ф".repeat(40));
    assert.equal(deck.questions.length, 3);
    const start = startPayload(deck, { title: "A", body: "B", sound: "chirp.wav" }, "chan", 1);
    assert.ok(Buffer.byteLength(JSON.stringify(start)) <= CARD_PAYLOAD_MAX);
    assert.equal(Buffer.byteLength(JSON.stringify({ aps: { ...start.aps, "content-state": deck } })) > CARD_PAYLOAD_MAX, true);
    assert.equal(start.aps["content-state"].total, 4);
    assert.deepEqual(start.aps["content-state"].questions.map((q) => q.messageId), [1, 2]);
    const small = cardDeck([question(5)], () => "A");
    assert.deepEqual(updatePayload(small, 7, null), { aps: { timestamp: 7, event: "update", "content-state": small } });
    assert.deepEqual(updatePayload(small, 7, { title: "A", body: "Q5?" }), { aps: { timestamp: 7, event: "update", "content-state": small, alert: { title: "A", body: "Q5?" } } });
    assert.deepEqual(endPayload(9, 8_500), { aps: { timestamp: 9, event: "end", "content-state": { total: 0, questions: [] }, "dismissal-date": 8 } });
  });

  test("card plan: start; within 15 s of the last start a question updates with an alert, later it restarts; other changes update only on a difference; an empty queue ends it; at 7.5 h it restarts", () => {
    const deck = { total: 1, questions: [] as CardQuestion[] };
    const empty = { total: 0, questions: [] as CardQuestion[] };
    const now = 1_000_000_000;
    assert.equal(CARD_BURST_MS, 15_000);
    assert.equal(CARD_RESTART_MS, 7.5 * 60 * 60 * 1000);
    assert.deepEqual(planCard({ active: null, deck, now, trigger: "question" }), { kind: "start", restart: false });
    assert.deepEqual(planCard({ active: { lastStartAt: now - CARD_BURST_MS + 1, content: empty }, deck, now, trigger: "question" }), { kind: "update", alert: true });
    assert.deepEqual(planCard({ active: { lastStartAt: now - CARD_BURST_MS, content: empty }, deck, now, trigger: "question" }), { kind: "start", restart: true });
    assert.deepEqual(planCard({ active: null, deck: empty, now, trigger: "question" }), { kind: "none" });
    assert.deepEqual(planCard({ active: null, deck, now, trigger: "change" }), { kind: "none" });
    assert.deepEqual(planCard({ active: { lastStartAt: now, content: { ...deck } }, deck, now, trigger: "change" }), { kind: "none" });
    assert.deepEqual(planCard({ active: { lastStartAt: now, content: { total: 2, questions: [] } }, deck, now, trigger: "change" }), { kind: "update", alert: false });
    assert.deepEqual(planCard({ active: { lastStartAt: now, content: deck }, deck: empty, now, trigger: "change" }), { kind: "end" });
    assert.deepEqual(planCard({ active: { lastStartAt: now - CARD_RESTART_MS + 1, content: deck }, deck, now, trigger: "age" }), { kind: "none" });
    assert.deepEqual(planCard({ active: { lastStartAt: now - CARD_RESTART_MS, content: deck }, deck, now, trigger: "age" }), { kind: "start", restart: true });
    assert.deepEqual(planCard({ active: { lastStartAt: now - CARD_RESTART_MS, content: deck }, deck: empty, now, trigger: "age" }), { kind: "end" });
    assert.deepEqual([nextTimestamp(5_000, 0), nextTimestamp(5_999, 5), nextTimestamp(9_000, 3)], [5, 6, 9]);
  });

  test("device.register carries the Live Activity start token (hex, stored lower case) and whether Live Activities are on", () => {
    const good = { t: "device.register", deviceId: "d1", platform: "ios", env: "production", bundleId: BUNDLE };
    assert.deepEqual(parseDeviceFrame({ ...good, liveActivityToken: LIVE.toUpperCase(), liveActivities: false }), { deviceId: "d1", platform: "ios", env: "production", bundleId: BUNDLE, liveActivityToken: LIVE, liveActivities: false });
    assert.deepEqual(parseDeviceFrame({ ...good, liveActivityToken: null, liveActivities: true }), { deviceId: "d1", platform: "ios", env: "production", bundleId: BUNDLE, liveActivities: true });
    assert.equal(parseDeviceFrame({ ...good, liveActivityToken: "not-hex" }), null);
    assert.equal(parseDeviceFrame({ ...good, liveActivities: "yes" }), null);
  });
});

describe("APNs client", () => {
  let apns: FakeApns | null = null;
  afterEach(async () => {
    await apns?.stop();
    apns = null;
  });

  test("production and sandbox hosts are picked by env unless overridden", () => {
    const client = new ApnsClient({ keyFile: "/nonexistent", keyId: "K", teamId: "T", host: null });
    assert.equal(client.origin("sandbox"), "https://api.sandbox.push.apple.com");
    assert.equal(client.origin("production"), "https://api.push.apple.com");
    assert.deepEqual(APNS_HOSTS, { sandbox: "https://api.sandbox.push.apple.com", production: "https://api.push.apple.com" });
    assert.equal(new ApnsClient({ keyFile: "/x", keyId: "K", teamId: "T", host: "http://127.0.0.1:1" }).origin("production"), "http://127.0.0.1:1");
  });

  test("Live Activity channels are made and deleted on the broadcast management hosts, broadcasts go to the push host, all with the JWT; the host override serves every request", async () => {
    const remote = new ApnsClient({ keyFile: "/nonexistent", keyId: "K", teamId: "T", host: null });
    assert.equal(remote.manageOrigin("production"), "https://api-manage-broadcast.push.apple.com:2196");
    assert.equal(remote.manageOrigin("sandbox"), "https://api-manage-broadcast.sandbox.push.apple.com:2195");
    apns = new FakeApns();
    const host = await apns.start();
    const { file, publicKey } = keyPair();
    const client = new ApnsClient({ keyFile: file, keyId: "K", teamId: "T", host });
    assert.equal(client.manageOrigin("production"), host);
    assert.deepEqual(await client.createChannel("production", BUNDLE), { status: 201, reason: null, apnsId: "id-1", channelId: "chan000001" });
    assert.deepEqual(await client.broadcast({ env: "production", bundleId: BUNDLE, channelId: "chan000001", priority: 10, expiration: 77, payload: { aps: { event: "update" } } }), { status: 200, reason: null, apnsId: "id-2" });
    assert.deepEqual(await client.deleteChannel("production", BUNDLE, "chan000001"), { status: 204, reason: null, apnsId: "id-3" });
    const [create, broadcast, remove] = apns.seen;
    assert.ok(create && broadcast && remove);
    assert.deepEqual([create.headers[":method"], create.path, create.headers["content-type"]], ["POST", `/1/apps/${BUNDLE}/channels`, "application/json"]);
    assert.deepEqual(create.body, { "message-storage-policy": 1, "push-type": "LiveActivity" });
    assert.deepEqual(
      [broadcast.headers[":method"], broadcast.path, broadcast.headers["apns-push-type"], broadcast.headers["apns-channel-id"], broadcast.headers["apns-priority"], broadcast.headers["apns-expiration"], broadcast.headers["apns-topic"]],
      ["POST", `/4/broadcasts/apps/${BUNDLE}`, "liveactivity", "chan000001", "10", "77", undefined],
    );
    assert.deepEqual(broadcast.body, { aps: { event: "update" } });
    assert.deepEqual([remove.headers[":method"], remove.path, remove.headers["apns-channel-id"], remove.body], ["DELETE", `/1/apps/${BUNDLE}/channels`, "chan000001", null]);
    for (const seen of apns.seen) assert.deepEqual(decodeJwt(bearer(seen), publicKey).header, { alg: "ES256", kid: "K" });
    client.close();
  });

  test("one JWT is reused until 40 minutes pass, over one HTTP/2 session; dead token reasons are recognised", async () => {
    apns = new FakeApns();
    const host = await apns.start();
    const { file, publicKey } = keyPair();
    let now = Date.parse("2026-12-01T10:00:00.000Z");
    const client = new ApnsClient({ keyFile: file, keyId: "KEY1234567", teamId: "TEAM123456", host }, { now: () => now });
    const request = { token: APNS, env: "sandbox" as const, topic: BUNDLE, pushType: "alert" as const, priority: 10 as const, expiration: 0, payload: { aps: { badge: 1 } } };
    assert.deepEqual(await client.send(request), { status: 200, reason: null, apnsId: "id-1" });
    now += 60_000;
    await client.send(request);
    now += JWT_REFRESH_MS;
    await client.send(request);
    const tokens = apns.seen.map(bearer);
    assert.equal(tokens[0], tokens[1]);
    assert.notEqual(tokens[1], tokens[2]);
    const first = decodeJwt(tokens[0]!, publicKey);
    assert.deepEqual(first.header, { alg: "ES256", kid: "KEY1234567" });
    assert.deepEqual(first.claims, { iss: "TEAM123456", iat: Date.parse("2026-12-01T10:00:00.000Z") / 1000 });
    assert.equal(decodeJwt(tokens[2]!, publicKey).claims.iat, Math.floor(now / 1000));
    apns.respond = () => ({ status: 400, reason: "BadDeviceToken" });
    const bad = await client.send(request);
    assert.deepEqual(bad, { status: 400, reason: "BadDeviceToken", apnsId: "id-4" });
    assert.equal(deadToken(bad), true);
    assert.equal(deadToken({ status: 410, reason: null, apnsId: null }), true);
    assert.equal(deadToken({ status: 400, reason: "DeviceTokenNotForTopic", apnsId: null }), true);
    assert.equal(deadToken({ status: 429, reason: "TooManyRequests", apnsId: null }), false);
    client.close();
  });

  test("reconnects after the server drops the session", async () => {
    apns = new FakeApns();
    const host = await apns.start();
    const { file } = keyPair();
    const client = new ApnsClient({ keyFile: file, keyId: "K", teamId: "T", host });
    const request = { token: APNS, env: "production" as const, topic: BUNDLE, pushType: "alert" as const, priority: 5 as const, expiration: 0, payload: {} };
    assert.equal((await client.send(request)).status, 200);
    const port = apns.port;
    await apns.stop();
    assert.equal((await client.send(request)).status, null);
    apns = new FakeApns();
    await new Promise<void>((resolve) => apns!.server.listen(port, "127.0.0.1", () => resolve()));
    assert.equal((await client.send(request)).status, 200);
    client.close();
  });
});

describe("push to the iPhone app", () => {
  let app: TestApp | null = null;
  let apns: FakeApns | null = null;
  const sockets: WebSocket[] = [];
  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.close();
    await app?.cleanup();
    app = null;
    await apns?.stop();
    apns = null;
  });

  async function start(opts: { env?: Record<string, string>; badgeDelayMs?: number; testCardMs?: number } = {}): Promise<{ app: TestApp; apns: FakeApns; publicKey: KeyObject }> {
    apns = new FakeApns();
    const host = await apns.start();
    const { file, publicKey } = keyPair();
    const env = { CREW_APNS_KEY_FILE: file, CREW_APNS_KEY_ID: "KEY1234567", CREW_APNS_TEAM_ID: "TEAM123456", CREW_APNS_HOST: host, ...opts.env };
    app = makeApp({ fx: fixture(env), clock: new Clock(), overrides: { push: { badgeDelayMs: opts.badgeDelayMs ?? 150, testCardMs: opts.testCardMs } } });
    return { app, apns, publicKey };
  }

  function register(target: TestApp, deviceId: string, fields: Record<string, unknown>): void {
    target.store.registerDevice({ deviceId, platform: "ios", env: "sandbox", bundleId: BUNDLE, ...fields });
  }

  async function socket(target: TestApp): Promise<WebSocket> {
    const port = target.server.listening ? (target.server.address() as AddressInfo).port : await target.listen();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    sockets.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("ws error")));
    });
    return ws;
  }

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  async function cliEnv(target: TestApp): Promise<Record<string, string>> {
    const port = target.server.listening ? (target.server.address() as AddressInfo).port : await target.listen();
    return { CREW_HOME: target.fx.home, CREW_PORT: String(port) };
  }

  const PHONE = "1A2B3C4D-0000-4000-8000-00000000AAAA";
  const PAD = "5E6F7A8B-0000-4000-8000-00000000BBBB";

  test("crew push-test alerts every iPhone with an APNs token even while Andrei looks, one line per device, with the token tail only", async () => {
    const { app, apns, publicKey } = await start({ badgeDelayMs: 60_000 });
    register(app, PHONE, { apnsToken: APNS, voipToken: VOIP, appVersion: "0.1" });
    register(app, PAD, { apnsToken: OTHER });
    register(app, "no-token", {});
    register(app, "free-build", { bundleId: "com.example.crew", apnsToken: "9876".repeat(16) });
    apns.respond = (seen) => (seen.path.endsWith(OTHER) ? { status: 410, reason: "Unregistered" } : { status: 200 });
    const ws = await socket(app);
    ws.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible));
    const env = await cliEnv(app);
    const run = await crewCli(["push-test"], env);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(run.stdout.trimEnd().split("\n").sort(), [
      `1A2B3C4D · sandbox · apns …${APNS.slice(-6)} · 200 OK`,
      `5E6F7A8B · sandbox · apns …${OTHER.slice(-6)} · 410 Unregistered · token cleared`,
      `free-bui · sandbox · apns …${"9876".repeat(16).slice(-6)} · skipped: bundle id com.example.crew is not dev.aiadevs.crew`,
      "no-token · sandbox · apns none · skipped: no APNs token",
    ].sort());
    assert.equal(apns.seen.length, 2);
    for (const seen of apns.seen) {
      assert.equal(seen.headers["apns-topic"], BUNDLE);
      assert.equal(seen.headers["apns-push-type"], "alert");
      assert.equal(seen.headers["apns-priority"], "10");
      assert.deepEqual(seen.body, { aps: { alert: { title: "Crew", body: "Test notification from Crew" }, sound: "chirp.wav", badge: 0 }, test: true });
      assert.deepEqual(decodeJwt(bearer(seen), publicKey).header, { alg: "ES256", kid: "KEY1234567" });
    }
    assert.equal(app.store.device(PAD)!.apnsToken, null);
    const events = app.store.events("push").map((e) => e.detail as Record<string, unknown>);
    assert.deepEqual(events.map((e) => e.purpose), ["test", "test"]);
    assert.equal(JSON.stringify(app.store.events()).includes(APNS), false);
    assert.equal(run.stdout.includes(APNS), false);
    const custom = await crewCli(["push-test", "Привет", "с", "сервера"], env);
    assert.equal(custom.code, 0, custom.stderr);
    assert.equal(apns.seen.at(-1)!.body.aps.alert.body, "Привет с сервера");
  });

  test("crew devices lists every registered device with token tails and says whether push is on", async () => {
    const { app } = await start({ badgeDelayMs: 60_000 });
    const env = await cliEnv(app);
    const empty = await crewCli(["devices"], env);
    assert.equal(empty.code, 0, empty.stderr);
    assert.equal(empty.stdout, "push on (bundle dev.aiadevs.crew)\nno devices registered yet: open Crew on the iPhone\nno clients connected\n");
    const none = await crewCli(["push-test"], env);
    assert.deepEqual([none.code, none.stderr], [1, "crew: no devices registered yet: open Crew on the iPhone\n"]);
    register(app, "free-build", { bundleId: "com.example.crew" });
    const nobody = await crewCli(["push-test"], env);
    assert.deepEqual([nobody.code, nobody.stderr], [1, "crew: no device can get a push: free-bui bundle id com.example.crew is not dev.aiadevs.crew\n"]);
    register(app, PHONE, { apnsToken: APNS, voipToken: VOIP, appVersion: "0.1" });
    const run = await crewCli(["devices"], env);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(
      run.stdout,
      [
        "push on (bundle dev.aiadevs.crew)",
        `1A2B3C4D · sandbox · dev.aiadevs.crew · app 0.1 · apns …${APNS.slice(-6)} · voip …${VOIP.slice(-6)} · card none · updated Tue 2026-12-01 10:00 (just now)`,
        "free-bui · sandbox · com.example.crew · app - · apns none · voip none · card none · updated Tue 2026-12-01 10:00 (just now) · no pushes: bundle id com.example.crew is not dev.aiadevs.crew",
        "no clients connected",
        "",
      ].join("\n"),
    );
    assert.equal(run.stdout.includes(APNS) || run.stdout.includes(VOIP), false);
  });

  test("crew devices and crew push-test say which key setting is missing, or that the key file cannot be read", async () => {
    app = makeApp({ fx: fixture({ CREW_APNS_KEY_ID: "KEY1234567" }), overrides: { push: { badgeDelayMs: 60_000 } } });
    register(app, PHONE, { apnsToken: APNS });
    const env = await cliEnv(app);
    const off = "push is off: missing key file (CREW_APNS_KEY_FILE), team id (CREW_APNS_TEAM_ID)";
    const devices = await crewCli(["devices"], env);
    assert.equal(devices.code, 0, devices.stderr);
    assert.equal(devices.stdout.split("\n")[0], off);
    const refused = await crewCli(["push-test"], env);
    assert.deepEqual([refused.code, refused.stdout, refused.stderr], [1, "", `crew: ${off}\n`]);
    await app.cleanup();
    const missing = join(tempDir(), "AuthKey_MISSING.p8");
    ({ app } = await start({ env: { CREW_APNS_KEY_FILE: missing } }));
    register(app, PHONE, { apnsToken: APNS });
    const env2 = await cliEnv(app);
    const unreadable = await crewCli(["push-test"], env2);
    assert.deepEqual([unreadable.code, unreadable.stderr], [1, `crew: push is on, but the key file ${missing} cannot be read\n`]);
    assert.equal(apns!.seen.length, 0);
    const listed = await crewCli(["devices"], env2);
    assert.equal(listed.stdout.split("\n")[0], `push on (bundle dev.aiadevs.crew), but the key file ${missing} cannot be read`);
    const rsa = join(tempDir(), "AuthKey_RSA.p8");
    writeFileSync(rsa, generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }));
    await app.cleanup();
    await apns!.stop();
    ({ app } = await start({ env: { CREW_APNS_KEY_FILE: rsa } }));
    register(app, PHONE, { apnsToken: APNS });
    const wrongKey = await crewCli(["push-test"], await cliEnv(app));
    assert.deepEqual([wrongKey.code, wrongKey.stderr], [1, `crew: push is on, but the key file ${rsa} is not usable: the key is not an EC P-256 private key\n`]);
  });

  test("an agent message becomes an alert with a verified JWT, the right headers, payload and badge; the event keeps only the token tail", async () => {
    const { app, apns, publicKey } = await start();
    register(app, "phone", { apnsToken: APNS, voipToken: VOIP });
    const message = app.actions.say("alpha", "**Готово.** Тесты зелёные, PR открыт.");
    await waitFor(() => apns.seen.length === 1);
    await app.push.idle();
    const seen = apns.seen[0]!;
    assert.equal(seen.path, `/3/device/${APNS}`);
    assert.equal(seen.headers[":method"], "POST");
    assert.equal(seen.headers["apns-topic"], BUNDLE);
    assert.equal(seen.headers["apns-push-type"], "alert");
    assert.equal(seen.headers["apns-priority"], "10");
    assert.equal(seen.headers["apns-expiration"], String(Math.floor(app.clock.ms / 1000) + 86400));
    const jwt = decodeJwt(bearer(seen), publicKey);
    assert.deepEqual(jwt.header, { alg: "ES256", kid: "KEY1234567" });
    assert.deepEqual(jwt.claims, { iss: "TEAM123456", iat: Math.floor(app.clock.ms / 1000) });
    assert.deepEqual(seen.body, {
      aps: { alert: { title: "Alpha", body: "Готово. Тесты зелёные, PR открыт." }, sound: "chirp.wav", "thread-id": "alpha", category: "MESSAGE", badge: 1 },
      agentId: "alpha",
      messageId: message.id,
    });
    const event = app.store.events("push")[0]!;
    assert.equal(event.agentId, "alpha");
    assert.deepEqual(event.detail, { purpose: "message", badge: 1, messageId: message.id, clients: [], pushType: "alert", device: "phone", env: "sandbox", token: `…${APNS.slice(-6)}`, status: 200, reason: null });
    assert.equal(JSON.stringify(app.store.events()).includes(APNS), false);
    assert.equal(app.store.device("phone")!.lastBadge, 1);
  });

  test("a question card alerts with the QUESTION category, its id, options and recommendation; an update of the card does not alert again", async () => {
    const { app, apns } = await start();
    register(app, "phone", { apnsToken: APNS });
    const question = app.actions.ask("alpha", { task: "Release", question: "Ship it on Friday?", recommendation: "Yes", options: ["Yes", "No"] });
    await waitFor(() => apns.seen.length === 1);
    assert.deepEqual(apns.seen[0]!.body, {
      aps: { alert: { title: "Alpha", subtitle: "Question · Release", body: "Ship it on Friday?" }, sound: "chirp.wav", "thread-id": "alpha", category: "QUESTION", badge: 1 },
      agentId: "alpha",
      messageId: question.id,
      questionId: question.body.questionId,
      options: ["Yes", "No"],
      recommendation: "Yes",
    });
    app.actions.closeQuestion("alpha", question.body.questionId, "done");
    await pause(400);
    assert.equal(apns.seen.filter((s) => s.body.aps.alert).length, 1);
  });

  test("a secret request alerts the iPhone once with the badge counting the card once; its answer does not alert", async () => {
    const { app, apns } = await start();
    register(app, "phone", { apnsToken: APNS });
    const { alpha } = await boot(app);
    await app.agents.sendToAgent("alpha", "[Andrei · text]\nподключи пуши", "andrei-text");
    app.fake.requestSecret(alpha, { label: "APNs key" });
    await app.supervisor.poll();
    await waitFor(() => apns.seen.find((s) => s.body.aps.alert));
    const card = app.store.recentMessages("alpha", 20).find((m) => m.kind === "secret")!;
    assert.deepEqual(apns.seen.find((s) => s.body.aps.alert)!.body, { aps: { alert: { title: "Alpha", body: "Needs a secret: APNs key" }, sound: "chirp.wav", "thread-id": "alpha", badge: 1 }, agentId: "alpha", messageId: card.id });
    assert.deepEqual(await app.prompts.answer({ agentId: "alpha", messageId: card.id, answer: "decline" }), { ok: true });
    await pause(400);
    assert.equal(apns.seen.filter((s) => s.body.aps.alert).length, 1);
  });

  test("the active web page holds alerts back on any chat; the app holds back only its own chat; a hidden page or a closed socket let them through", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    register(app, "phone", { apnsToken: APNS });
    const ws = await socket(app);
    ws.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible && p.agentId === "alpha"));
    const first = app.actions.say("alpha", "first");
    await pause(300);
    assert.equal(apns.seen.length, 0);
    const held = app.store.events("push-suppressed");
    assert.equal(held.length, 1);
    assert.equal(held[0]!.agentId, "alpha");
    assert.deepEqual(held[0]!.detail, { purpose: "message", messageId: first.id, by: [{ kind: "web", agentId: "alpha", ageMs: 0 }] });
    ws.send(JSON.stringify({ t: "presence", visible: true, agentId: "beta" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible && p.agentId === "beta"));
    app.actions.say("alpha", "second");
    await waitFor(() => app.store.events("push-suppressed").length === 2);
    assert.equal(apns.seen.length, 0);
    ws.send(JSON.stringify({ t: "presence", visible: false, agentId: "beta", why: "hidden" }));
    await waitFor(() => app.hub.presences().every((p) => !p.visible));
    const third = app.actions.say("alpha", "third");
    await waitFor(() => apns.seen.length === 1);
    assert.equal(apns.seen[0]!.body.aps.alert.body, "third");
    assert.equal(apns.seen[0]!.body.aps["interruption-level"], "passive", "the page was hidden a moment ago: quiet");
    await app.push.idle();
    const sent = app.store.events("push").find((event) => (event.detail as { messageId?: number }).messageId === third.id)!;
    assert.deepEqual((sent.detail as { clients: unknown }).clients, [{ kind: "web", agentId: "beta", ageMs: 0, why: "hidden" }]);
    ws.close();
    await waitFor(() => app.hub.presences().length === 0);
    const phone = await socket(app);
    phone.send(JSON.stringify({ t: "device.register", deviceId: "phone", platform: "ios", env: "sandbox", bundleId: BUNDLE, apnsToken: APNS }));
    phone.send(JSON.stringify({ t: "presence", visible: true, agentId: "beta" }));
    await waitFor(() => app.hub.clientStates().some((c) => c.kind === "ios" && c.presence?.agentId === "beta"));
    app.actions.say("alpha", "fourth");
    await waitFor(() => apns.seen.some((s) => s.body.aps.alert?.body === "fourth"));
    phone.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.clientStates().some((c) => c.kind === "ios" && c.presence?.agentId === "alpha"));
    app.actions.say("alpha", "fifth");
    await waitFor(() => app.store.events("push-suppressed").length === 3);
    assert.ok(!apns.seen.some((s) => s.body.aps.alert?.body === "fifth"));
    assert.deepEqual((app.store.events("push-suppressed")[0]!.detail as { by: unknown }).by, [{ kind: "ios", agentId: "alpha", ageMs: 0 }]);
  });

  test("by default an alert within 2 min after Andrei left (the page hidden, the phone locked in the chat) comes without sound, after the window loud again", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    assert.equal(app.fx.cfg.pushJustLeft, "quiet");
    register(app, "phone", { apnsToken: APNS });
    assert.equal(app.fx.cfg.pushJustLeftMs, 120_000);
    const mac = await socket(app);
    mac.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible));
    app.actions.say("alpha", "seen");
    await waitFor(() => app.store.events("push-suppressed").length === 1);
    app.clock.advance(5_000);
    mac.send(JSON.stringify({ t: "presence", visible: false, agentId: "alpha", why: "hidden" }));
    await waitFor(() => app.hub.leftAt === app.clock.ms);
    app.clock.advance(40_000);
    mac.send(JSON.stringify({ t: "pong" }));
    await waitFor(() => app.hub.clientStates()[0]!.heardAt === app.clock.ms);
    const soft = app.actions.say("alpha", "soft");
    await waitFor(() => apns.seen.length === 1);
    assert.equal(apns.seen[0]!.body.aps.sound, undefined);
    assert.equal(apns.seen[0]!.body.aps["interruption-level"], "passive");
    await app.push.idle();
    const quiet = app.store.events("push").find((event) => (event.detail as { messageId?: number }).messageId === soft.id)!;
    assert.deepEqual(quiet.detail, {
      purpose: "message",
      badge: 2,
      messageId: soft.id,
      quiet: true,
      clients: [{ kind: "web", agentId: "alpha", ageMs: 0, why: "hidden" }],
      leftAgoMs: 40_000,
      pushType: "alert",
      device: "phone",
      env: "sandbox",
      token: `…${APNS.slice(-6)}`,
      status: 200,
      reason: null,
    });
    const log = await crewCli(["push-log", "1"], await cliEnv(app));
    assert.match(log.stdout, / · push · alpha · message · 200 OK · phone sandbox · quiet: Andrei left 40\.0 s ago · nobody looks: web hidden, last frame 0\.0 s ago\n$/);
    app.clock.advance(81_000);
    app.actions.say("alpha", "loud");
    await waitFor(() => apns.seen.length === 2);
    assert.equal(apns.seen[1]!.body.aps.sound, "chirp.wav");
    const phone = await socket(app);
    phone.send(JSON.stringify({ t: "device.register", deviceId: "phone", platform: "ios", env: "sandbox", bundleId: BUNDLE, apnsToken: APNS }));
    phone.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.clientStates().some((c) => c.kind === "ios" && c.presence?.visible));
    app.clock.advance(3_000);
    phone.send(JSON.stringify({ t: "presence", visible: false, agentId: null }));
    await waitFor(() => app.hub.leftAt === app.clock.ms);
    phone.close();
    await waitFor(() => app.hub.clients.size === 1);
    app.clock.advance(25_000);
    app.actions.say("alpha", "reply while the phone is locked");
    await waitFor(() => apns.seen.length === 3);
    assert.equal(apns.seen[2]!.body.aps.sound, undefined);
    assert.equal(apns.seen[2]!.body.aps["interruption-level"], "passive");
    assert.equal(apns.seen[2]!.body.aps.alert.body, "reply while the phone is locked");
  });

  test("CREW_PUSH_JUST_LEFT=push sends an alert right after Andrei left with sound as before", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000, env: { CREW_PUSH_JUST_LEFT: "push" } });
    register(app, "phone", { apnsToken: APNS });
    const mac = await socket(app);
    mac.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible));
    mac.send(JSON.stringify({ t: "presence", visible: false, agentId: "alpha", why: "hidden" }));
    await waitFor(() => app.hub.leftAt !== null);
    app.actions.say("alpha", "loud at once");
    await waitFor(() => apns.seen.length === 1);
    assert.equal(apns.seen[0]!.body.aps.sound, "chirp.wav");
  });

  test("CREW_PUSH_JUST_LEFT=hold: an alert right after the app left the chat is held back with how long ago he left; after the window it is sent", async () => {
    const held = await start({ badgeDelayMs: 60_000, env: { CREW_PUSH_JUST_LEFT: "hold", CREW_PUSH_JUST_LEFT_S: "60" } });
    register(held.app, "phone", { apnsToken: APNS });
    const phone = await socket(held.app);
    phone.send(JSON.stringify({ t: "device.register", deviceId: "phone", platform: "ios", env: "sandbox", bundleId: BUNDLE, apnsToken: APNS }));
    phone.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => held.app.hub.clientStates().some((c) => c.kind === "ios" && c.presence?.visible));
    held.app.clock.advance(2_000);
    phone.send(JSON.stringify({ t: "presence", visible: false, agentId: null }));
    await waitFor(() => held.app.hub.leftAt === held.app.clock.ms);
    phone.close();
    await waitFor(() => held.app.hub.clients.size === 0);
    held.app.clock.advance(30_000);
    const kept = held.app.actions.say("alpha", "kept");
    await waitFor(() => held.app.store.events("push-suppressed").length === 1);
    assert.deepEqual(held.app.store.events("push-suppressed")[0]!.detail, { purpose: "message", messageId: kept.id, by: [], leftAgoMs: 30_000, clients: [] });
    const log = await crewCli(["push-log", "1"], await cliEnv(held.app));
    assert.match(log.stdout, / · push-suppressed · alpha · message · held back: Andrei left 30\.0 s ago · nobody looks: no client connected\n$/);
    held.app.clock.advance(31_000);
    held.app.actions.say("alpha", "later");
    await waitFor(() => held.apns.seen.length === 1);
    assert.equal(held.apns.seen[0]!.body.aps.alert.body, "later");
  });

  test("a page that goes idle does not count as just left; a socket closed while visible counts from its last frame", async () => {
    const { app } = await start({ badgeDelayMs: 60_000 });
    const mac = await socket(app);
    mac.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible));
    app.clock.advance(3_000);
    mac.send(JSON.stringify({ t: "presence", visible: false, agentId: "alpha", why: "idle" }));
    await waitFor(() => app.hub.presences().every((p) => !p.visible));
    assert.equal(app.hub.leftAt, null);
    mac.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible));
    const at = app.clock.ms;
    app.clock.advance(7_000);
    mac.close();
    await waitFor(() => app.hub.clients.size === 0);
    assert.equal(app.hub.leftAt, at);
  });

  test("a visible presence from a socket silent for over 30 s does not hold an alert back; any frame from it makes it count again", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    const ws = await socket(app);
    ws.send(JSON.stringify({ t: "device.register", deviceId: PHONE, platform: "ios", env: "production", bundleId: BUNDLE, apnsToken: APNS }));
    ws.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible) && app.store.device(PHONE));
    assert.deepEqual(app.hub.clientStates(), [{ kind: "ios", heardAt: app.clock.ms, presence: { visible: true, agentId: "alpha" } }]);
    app.clock.advance(31_000);
    const card = app.actions.ask("alpha", { task: "Release", question: "Ship it tonight?", recommendation: "Yes", options: ["Yes", "No"] });
    await waitFor(() => apns.seen.length === 1);
    assert.equal(apns.seen[0]!.body.questionId, card.body.questionId);
    assert.equal(app.store.events("push-suppressed").length, 0);
    ws.send(JSON.stringify({ t: "pong" }));
    await waitFor(() => app.hub.clientStates()[0]!.heardAt === app.clock.ms);
    app.clock.advance(4_000);
    const text = app.actions.say("alpha", "back on screen");
    await pause(300);
    assert.equal(apns.seen.length, 1);
    const held = app.store.events("push-suppressed");
    assert.equal(held.length, 1);
    assert.deepEqual(held[0]!.detail, { purpose: "message", messageId: text.id, by: [{ kind: "ios", agentId: "alpha", ageMs: 4000 }] });
  });

  test("crew devices lists the connected clients with kind, presence, chat and last frame age", async () => {
    const { app } = await start({ badgeDelayMs: 60_000 });
    const env = await cliEnv(app);
    const mac = await socket(app);
    mac.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().length === 1);
    const phone = await socket(app);
    phone.send(JSON.stringify({ t: "device.register", deviceId: PHONE, platform: "ios", env: "production", bundleId: BUNDLE, apnsToken: APNS }));
    phone.send(JSON.stringify({ t: "presence", visible: false, agentId: null }));
    await waitFor(() => app.hub.presences().length === 2 && app.store.device(PHONE));
    const tab = await socket(app);
    tab.send(JSON.stringify({ t: "presence", visible: false, agentId: "beta", why: "hidden" }));
    await waitFor(() => app.hub.presences().length === 3);
    await socket(app);
    await waitFor(() => app.hub.clients.size === 4);
    app.clock.advance(31_000);
    phone.send(JSON.stringify({ t: "pong" }));
    await waitFor(() => app.hub.clientStates()[1]!.heardAt === app.clock.ms);
    app.clock.advance(1_500);
    const run = await crewCli(["devices"], env);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(run.stdout.trimEnd().split("\n").slice(2), [
      "client web · visible but stale, ignored · chat alpha · last frame 32.5 s ago",
      "client ios · not visible · list · last frame 1.5 s ago",
      "client web · not visible (hidden) · chat beta · last frame 32.5 s ago",
      "client web · no presence yet · last frame 32.5 s ago",
    ]);
    mac.send(JSON.stringify({ t: "pong" }));
    await waitFor(() => app.hub.clientStates()[0]!.heardAt === app.clock.ms);
    const again = await crewCli(["devices"], env);
    assert.equal(again.stdout.trimEnd().split("\n")[2], "client web · visible · chat alpha · last frame 0.0 s ago");
  });

  test("crew push-log prints the last push, push-suppressed, push-skipped, push-config and client-diag events in Tbilisi time, one line each", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000, env: { CREW_TZ: "Asia/Tbilisi" } });
    const env = await cliEnv(app);
    const empty = makeApp({ fx: fixture({ CREW_TZ: "Asia/Tbilisi" }), overrides: { push: { badgeDelayMs: 60_000 } } });
    empty.store.db.prepare("DELETE FROM events").run();
    const none = await crewCli(["push-log"], await cliEnv(empty));
    await empty.cleanup();
    assert.deepEqual([none.code, none.stdout], [0, "no push events yet\n"]);
    register(app, PHONE, { apnsToken: APNS });
    apns.respond = () => ({ status: 200 });
    app.clock.advance(5_000);
    app.actions.say("alpha", "Готово");
    await waitFor(() => apns.seen.length === 1);
    await app.push.idle();
    const ws = await socket(app);
    ws.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible));
    app.clock.advance(2_500);
    app.actions.ask("alpha", { task: "Release", question: "Ship it?", recommendation: "Yes", options: ["Yes", "No"] });
    await waitFor(() => app.store.events("push-suppressed").length === 1);
    app.clock.advance(1_000);
    ws.send(JSON.stringify({ t: "diag", agentId: "alpha", event: "paste-missing", detail: "keys=Meta+v" }));
    await waitFor(() => app.store.events("client-diag").length === 1);
    ws.send(JSON.stringify({ t: "presence", visible: false, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().every((p) => !p.visible));
    app.clock.advance(1_500);
    apns.respond = () => ({ status: 410, reason: "Unregistered" });
    app.actions.say("beta", "Ещё одно");
    await waitFor(() => app.store.events("push").length === 2);
    const run = await crewCli(["push-log"], env);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(
      run.stdout,
      [
        "Tue 2026-12-01 14:00:00 · push-config · push on",
        `Tue 2026-12-01 14:00:05 · push · alpha · message · 200 OK · ${PHONE.slice(0, 8)} sandbox · nobody looks: no client connected`,
        "Tue 2026-12-01 14:00:07 · push-suppressed · alpha · question · Andrei looks: web chat alpha, last frame 2.5 s ago",
        "Tue 2026-12-01 14:00:08 · client-diag · alpha · paste-missing: keys=Meta+v",
        `Tue 2026-12-01 14:00:10 · push · beta · message · 410 Unregistered · ${PHONE.slice(0, 8)} sandbox · token cleared · quiet: Andrei left 1.5 s ago · nobody looks: web not visible, last frame 1.5 s ago`,
        "",
      ].join("\n"),
    );
    assert.equal(run.stdout.includes(APNS), false);
    const last = await crewCli(["push-log", "2"], env);
    assert.deepEqual(last.stdout.trimEnd().split("\n").map((line) => line.split(" · ")[1]), ["client-diag", "push"]);
    const bad = await crewCli(["push-log", "two"], env);
    assert.deepEqual([bad.code, bad.stderr], [1, "crew: usage: crew push-log [N]\n"]);
  });

  test("badge-only pushes are debounced, carry only the badge at priority 5, and skip devices that already show it", async () => {
    const { app, apns } = await start({ badgeDelayMs: 300 });
    register(app, "phone", { apnsToken: APNS });
    register(app, "pad", { apnsToken: OTHER });
    const ws = await socket(app);
    ws.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible));
    app.actions.say("alpha", "one");
    app.actions.say("alpha", "two");
    app.actions.say("alpha", "three");
    await waitFor(() => apns.seen.length === 2);
    await pause(500);
    assert.equal(apns.seen.length, 2, "one badge push per device for the burst");
    for (const seen of apns.seen) {
      assert.deepEqual(seen.body, { aps: { badge: 3 } });
      assert.equal(seen.headers["apns-push-type"], "alert");
      assert.equal(seen.headers["apns-priority"], "5");
      assert.equal(seen.headers["apns-collapse-id"], "badge");
    }
    assert.deepEqual(apns.seen.map((s) => s.path).sort(), [`/3/device/${APNS}`, `/3/device/${OTHER}`].sort());
    app.store.setDeviceBadge("pad", 0);
    app.actions.markRead("alpha");
    await waitFor(() => apns.seen.length === 3);
    await pause(500);
    assert.equal(apns.seen.length, 3, "the pad already shows the new badge");
    assert.equal(apns.seen[2]!.path, `/3/device/${APNS}`);
    assert.deepEqual(apns.seen[2]!.body, { aps: { badge: 0 } });
    assert.equal(app.store.device("pad")!.lastBadge, 0);
    assert.equal(app.store.device("phone")!.lastBadge, 0);
  });

  test("a VoIP ring identifies only its configured origin, with no credentials, path or query", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000, env: {
      CREW_ENVIRONMENTS: "Lab=https://user:pass@lab.example.test:8443/private?secret=3",
      CREW_ENVIRONMENT: "Lab",
    } });
    register(app, "phone", { voipToken: VOIP });
    const ring = app.actions.ring("alpha", "Ready");
    await waitFor(() => apns.seen.length === 1);
    assert.deepEqual(apns.seen[0]!.body, {
      callId: ring.id, agentId: "alpha", agentName: "Alpha", reason: "Ready", serverOrigin: "https://lab.example.test:8443",
    });
  });

  test("a ring sends a VoIP push to devices with a VoIP token even while Andrei is looking and logs each device it skips; a missed ring alerts once", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    register(app, "phone", { apnsToken: APNS, voipToken: VOIP });
    register(app, "old", { apnsToken: OTHER });
    register(app, "free-build", { bundleId: "com.example.crew", voipToken: "9876".repeat(16) });
    const ws = await socket(app);
    ws.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible));
    const ringing = app.actions.ring("alpha", "Deploy is stuck");
    await waitFor(() => apns.seen.length === 1);
    const voip = apns.seen[0]!;
    assert.equal(voip.path, `/3/device/${VOIP}`);
    assert.equal(voip.headers["apns-topic"], `${BUNDLE}.voip`);
    assert.equal(voip.headers["apns-push-type"], "voip");
    assert.equal(voip.headers["apns-priority"], "10");
    assert.equal(voip.headers["apns-expiration"], String(Math.floor(app.clock.ms / 1000) + 60));
    assert.deepEqual(voip.body, { callId: ringing.id, agentId: "alpha", agentName: "Alpha", reason: "Deploy is stuck" });
    assert.deepEqual(
      app.store.events("push-skipped").map((event) => ({ agentId: event.agentId, ...(event.detail as Record<string, unknown>) })),
      [{ agentId: "alpha", purpose: "ring", callId: ringing.id, device: "old", env: "sandbox", why: "no VoIP token" }],
    );
    const log = await crewCli(["push-log", "2"], await cliEnv(app));
    assert.match(log.stdout, / · push-skipped · alpha · ring · no VoIP token · old sandbox\n.* · push · alpha · ring · 200 OK · phone sandbox\n$/);
    const missed = { ...app.stub.calls.get(ringing.id)!, status: "missed" as const, endedAt: new Date(app.clock.ms).toISOString() };
    app.stub.calls.set(ringing.id, missed);
    app.stub.deps.saveCall({ ...missed });
    app.stub.deps.postMissedReason("alpha", "Deploy is stuck");
    await waitFor(() => apns.seen.length === 3);
    await pause(300);
    assert.equal(apns.seen.length, 3, "the missed reason text does not alert a second time");
    const alerts = apns.seen.slice(1);
    assert.deepEqual(alerts.map((s) => s.path).sort(), [`/3/device/${APNS}`, `/3/device/${OTHER}`].sort());
    const callMessage = app.store.findCall(ringing.id)!;
    for (const seen of alerts) {
      assert.equal(seen.headers["apns-collapse-id"], `call-${ringing.id}`);
      assert.deepEqual(seen.body, {
        aps: { alert: { title: "Alpha", body: "Missed call. Reason: Deploy is stuck" }, sound: "chirp.wav", "thread-id": "alpha", badge: 1 },
        agentId: "alpha",
        messageId: callMessage.id,
        callId: ringing.id,
      });
    }
    app.stub.deps.saveCall({ ...missed });
    await pause(300);
    assert.equal(apns.seen.length, 3);
    assert.equal(app.store.events("push-skipped").length, 1, "a missed call is an alert, not a ring");
  });

  test("a ring that reaches no iPhone is logged: no device that gets pushes, or push off", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    register(app, "free-build", { bundleId: "com.example.crew", voipToken: VOIP });
    const ringing = app.actions.ring("alpha", "Deploy is stuck");
    await waitFor(() => app.store.events("push-skipped").length === 1);
    assert.deepEqual(app.store.events("push-skipped")[0]!.detail, { purpose: "ring", callId: ringing.id, device: null, why: "no device gets pushes" });
    const log = await crewCli(["push-log", "1"], await cliEnv(app));
    assert.match(log.stdout, / · push-skipped · alpha · ring · no device gets pushes\n$/);
    assert.equal(apns.seen.length, 0);
    const off = makeApp({ fx: fixture({}), overrides: { push: { badgeDelayMs: 60_000 } } });
    try {
      off.store.registerDevice({ deviceId: "phone", platform: "ios", env: "production", bundleId: BUNDLE, voipToken: VOIP });
      const call = off.actions.ring("alpha", "Prod is down");
      await waitFor(() => off.store.events("push-skipped").length === 1);
      assert.deepEqual(off.store.events("push-skipped")[0]!.detail, { purpose: "ring", callId: call.id, device: null, why: "push is off" });
    } finally {
      await off.cleanup();
    }
  });

  test("while Andrei sleeps message and card alerts arrive quietly under the agent's display name; a ring and a missed call still sound", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    register(app, "phone", { apnsToken: APNS, voipToken: VOIP });
    app.agents.setProfile("alpha", "Кеша", null);
    app.sleep.set(true, "alpha", "agent");
    const message = app.actions.say("alpha", "Готово.");
    await waitFor(() => apns.seen.length === 1);
    assert.deepEqual(apns.seen[0]!.body, { aps: { alert: { title: "Кеша", body: "Готово." }, "interruption-level": "passive", "thread-id": "alpha", category: "MESSAGE", badge: 1 }, agentId: "alpha", messageId: message.id });
    app.actions.ask("alpha", { task: "Release", question: "Ship?", recommendation: "Ship", ifNoAnswer: "Waits" });
    await waitFor(() => apns.seen.length === 2);
    assert.equal(apns.seen[1]!.body.aps.sound, undefined);
    assert.equal(apns.seen[1]!.body.aps["interruption-level"], "passive");
    await app.push.idle();
    assert.deepEqual(app.store.events("push").map((e) => (e.detail as { quiet?: boolean }).quiet ?? false), [true, true]);
    const ringing = app.actions.ring("alpha", "Prod is down");
    await waitFor(() => apns.seen.length === 3);
    assert.deepEqual(apns.seen[2]!.body, { callId: ringing.id, agentId: "alpha", agentName: "Кеша", reason: "Prod is down" });
    const missed = { ...app.stub.calls.get(ringing.id)!, status: "missed" as const, endedAt: new Date(app.clock.ms).toISOString() };
    app.stub.calls.set(ringing.id, missed);
    app.stub.deps.saveCall({ ...missed });
    await waitFor(() => apns.seen.length === 4);
    assert.equal(apns.seen[3]!.body.aps.sound, "chirp.wav");
    assert.equal(apns.seen[3]!.body.aps["interruption-level"], undefined);
    assert.equal(apns.seen[3]!.body.aps.alert.title, "Кеша");
    app.sleep.set(false, null, "client");
    app.actions.say("alpha", "Доброе утро.");
    await waitFor(() => apns.seen.length === 5);
    assert.equal(apns.seen[4]!.body.aps.sound, "chirp.wav");
    assert.equal(apns.seen[4]!.body.aps["interruption-level"], undefined);
  });

  const events = (target: TestApp): Record<string, unknown>[] => target.store.events("push").reverse().map((event) => ({ agentId: event.agentId, ...(event.detail as Record<string, unknown>) }));

  test("a question reaches a phone that can show the card as one Live Activity started through a new broadcast channel instead of the notification; a phone without a start token still gets the notification", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    register(app, PHONE, { apnsToken: APNS, liveActivityToken: LIVE, liveActivities: true });
    register(app, PAD, { apnsToken: OTHER });
    const card = app.actions.ask("alpha", { task: "Аудит прав доступа", question: "Отозвать доступ прямо сейчас?", recommendation: "Отозвать сейчас", options: ["Отложить на неделю", "Оставить"] });
    await waitFor(() => apns.seen.some(isStart) && apns.seen.some(isAlert));
    await app.push.idle();
    const now = Math.floor(app.clock.ms / 1000);
    assert.deepEqual(apns.seen.map(step).sort(), [`alert …${OTHER.slice(-6)}`, "create", `start …${LIVE.slice(-6)}`].sort());
    const create = apns.seen.find(isChannel)!;
    assert.deepEqual([create.headers[":method"], create.path, create.body], ["POST", `/1/apps/${BUNDLE}/channels`, { "message-storage-policy": 1, "push-type": "LiveActivity" }]);
    const started = apns.seen.find(isStart)!;
    assert.equal(started.path, `/3/device/${LIVE}`);
    assert.equal(started.headers["apns-topic"], `${BUNDLE}.push-type.liveactivity`);
    assert.equal(started.headers["apns-push-type"], "liveactivity");
    assert.equal(started.headers["apns-priority"], "10");
    assert.equal(started.headers["apns-expiration"], String(now + 3600));
    assert.deepEqual(started.body, {
      aps: {
        timestamp: now,
        event: "start",
        "content-state": {
          total: 1,
          questions: [
            { agentId: "alpha", agentName: "Alpha", questionId: card.body.questionId, messageId: card.id, task: "Аудит прав доступа", question: "Отозвать доступ прямо сейчас?", recommendation: "Отозвать сейчас", options: ["Отложить на неделю", "Оставить"], urgent: false, askedAt: now },
          ],
        },
        "attributes-type": "CrewCardAttributes",
        attributes: { kind: "questions" },
        alert: { title: "Alpha", body: "Отозвать доступ прямо сейчас?", sound: "chirp.wav" },
        "input-push-channel": "chan000001",
      },
    });
    const notification = apns.seen.find(isAlert)!;
    assert.equal(notification.path, `/3/device/${OTHER}`);
    assert.equal(notification.body.aps.category, "QUESTION");
    assert.equal(apns.seen.some((seen) => seen.path.endsWith(APNS)), false);
    const logged = events(app);
    assert.deepEqual(logged.find((event) => event.purpose === "card-channel"), { agentId: null, purpose: "card-channel", action: "create", env: "sandbox", channel: "…000001", status: 201, reason: null });
    assert.deepEqual(logged.find((event) => event.purpose === "card-start"), {
      agentId: "alpha",
      purpose: "card-start",
      channel: "…000001",
      total: 1,
      messageId: card.id,
      clients: [],
      pushType: "liveactivity",
      device: PHONE,
      env: "sandbox",
      token: `…${LIVE.slice(-6)}`,
      status: 200,
      reason: null,
    });
    assert.equal(JSON.stringify(app.store.events()).includes(LIVE), false);
    const saved = app.store.liveCard("sandbox")!;
    assert.deepEqual([saved.channelId, saved.devices, saved.endedAt, saved.lastTimestamp, saved.content], ["chan000001", [PHONE], null, now, started.body.aps["content-state"]]);
    const log = await crewCli(["push-log", "3"], await cliEnv(app));
    assert.ok(log.stdout.includes(` · push · alpha · card-start · 200 OK · ${PHONE.slice(0, 8)} sandbox · channel …000001 · nobody looks: no client connected\n`), log.stdout);
  });

  test("a question within 15 s of the start updates the card with an alert; a later one restarts it on a new channel; answers and closes update it quietly; the last one ends it and deletes the channel; timestamps only grow", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    await boot(app);
    register(app, PHONE, { apnsToken: APNS, liveActivityToken: LIVE });
    const first = app.actions.ask("alpha", { task: "Release", question: "Ship it on Friday?", recommendation: "Yes", options: ["Monday"] });
    await waitFor(() => apns.seen.some(isStart));
    await app.push.idle();
    app.clock.advance(5_000);
    const second = app.actions.ask("beta", { task: "Prod", question: "Roll back now?", recommendation: "Roll back", urgent: true });
    await waitFor(() => apns.seen.some(isBroadcast));
    await app.push.idle();
    const burst = apns.seen.find(isBroadcast)!;
    assert.deepEqual(
      [burst.path, burst.headers["apns-push-type"], burst.headers["apns-channel-id"], burst.headers["apns-priority"], burst.headers["apns-expiration"], burst.headers["apns-topic"]],
      [`/4/broadcasts/apps/${BUNDLE}`, "liveactivity", "chan000001", "10", String(Math.floor(app.clock.ms / 1000) + 8 * 3600), undefined],
    );
    assert.deepEqual(Object.keys(burst.body.aps).sort(), ["alert", "content-state", "event", "timestamp"]);
    assert.equal(burst.body.aps.event, "update");
    assert.deepEqual(burst.body.aps.alert, { title: "Beta", body: "Roll back now?", sound: "chirp.wav" });
    assert.equal(burst.body.aps["content-state"].total, 2);
    assert.deepEqual(burst.body.aps["content-state"].questions.map((q: CardQuestion) => q.questionId), [second.body.questionId, first.body.questionId]);
    assert.deepEqual(apns.seen.map(step), ["create", `start …${LIVE.slice(-6)}`, "update chan000001 alert"]);
    app.clock.advance(CARD_BURST_MS);
    const third = app.actions.ask("alpha", { task: "Docs", question: "Publish the guide?", recommendation: "Publish" });
    await waitFor(() => apns.seen.filter(isStart).length === 2);
    await app.push.idle();
    assert.deepEqual(apns.seen.slice(3).map(step), ["end chan000001", "delete chan000001", "create", `start …${LIVE.slice(-6)}`]);
    const restarted = apns.seen.at(-1)!;
    assert.equal(restarted.body.aps["input-push-channel"], "chan000002");
    assert.equal(restarted.body.aps["content-state"].total, 3);
    assert.deepEqual(restarted.body.aps.alert, { title: "Alpha", body: "Publish the guide?", sound: "chirp.wav" });
    await app.actions.answer("beta", second.body.questionId, "yes");
    await waitFor(() => apns.seen.length === 8);
    await app.push.idle();
    const answered = apns.seen[7]!;
    assert.equal(step(answered), "update chan000002");
    assert.deepEqual([answered.body.aps["content-state"].total, answered.body.aps["content-state"].questions.map((q: CardQuestion) => q.questionId)], [2, [first.body.questionId, third.body.questionId]]);
    app.actions.closeQuestion("alpha", first.body.questionId, "done in chat");
    await waitFor(() => apns.seen.length === 9);
    await app.push.idle();
    app.actions.closeQuestion("alpha", third.body.questionId, "done");
    await waitFor(() => apns.seen.length === 11);
    await app.push.idle();
    assert.deepEqual(apns.seen.slice(8).map(step), ["update chan000002", "end chan000002", "delete chan000002"]);
    const end = apns.seen[9]!;
    assert.deepEqual(end.body, { aps: { timestamp: end.body.aps.timestamp, event: "end", "content-state": { total: 0, questions: [] }, "dismissal-date": Math.floor(app.clock.ms / 1000) } });
    const stamps = apns.seen.filter((seen) => seen.body?.aps?.timestamp).map((seen) => Number(seen.body.aps.timestamp));
    assert.equal(stamps.length, 7);
    assert.ok(stamps.every((stamp, index) => index === 0 || stamp > stamps[index - 1]!), stamps.join(","));
    assert.equal(apns.seen.some(isAlert), false);
    assert.ok(app.store.liveCard("sandbox")!.endedAt);
  });

  test("when the channel cannot be made the card phone gets the question notification; a phone whose start push fails gets it too and a dead start token is cleared; a failed update falls back for every card phone", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    register(app, PHONE, { apnsToken: APNS, liveActivityToken: LIVE });
    apns.respond = (seen) => (isChannel(seen) ? { status: 403, reason: "Forbidden" } : apns.standard(seen));
    const first = app.actions.ask("alpha", { task: "Release", question: "Ship it?", recommendation: "Yes" });
    await waitFor(() => apns.seen.some(isAlert));
    await app.push.idle();
    assert.deepEqual(apns.seen.map(step), ["create", `alert …${APNS.slice(-6)}`]);
    assert.deepEqual([apns.seen[1]!.body.aps.category, apns.seen[1]!.body.questionId], ["QUESTION", first.body.questionId]);
    assert.deepEqual(events(app)[0], { agentId: null, purpose: "card-channel", action: "create", env: "sandbox", channel: null, status: 403, reason: "Forbidden" });
    assert.equal(app.store.liveCard("sandbox"), null);
    app.actions.closeQuestion("alpha", first.body.questionId, "done");
    register(app, PAD, { apnsToken: OTHER, liveActivityToken: LIVE2 });
    register(app, "old", { apnsToken: "9876".repeat(16), liveActivityToken: DEAD });
    apns.respond = (seen) => {
      if (seen.path.endsWith(LIVE)) return { status: 429, reason: "TooManyRequests" };
      if (seen.path.endsWith(DEAD)) return { status: 410, reason: "Unregistered" };
      return apns.standard(seen);
    };
    apns.seen.splice(0);
    app.clock.advance(60_000);
    app.actions.ask("alpha", { task: "Release", question: "Ship it now?", recommendation: "Yes" });
    await waitFor(() => apns.seen.filter(isAlert).length === 2);
    await app.push.idle();
    assert.deepEqual(apns.seen.map(step).sort(), ["create", `start …${LIVE.slice(-6)}`, `start …${LIVE2.slice(-6)}`, `start …${DEAD.slice(-6)}`, `alert …${APNS.slice(-6)}`, `alert …${"9876".repeat(16).slice(-6)}`].sort());
    assert.equal(app.store.device("old")!.liveActivityToken, null);
    assert.equal(app.store.device(PHONE)!.liveActivityToken, LIVE);
    assert.deepEqual(app.store.liveCard("sandbox")!.devices, [PAD]);
    assert.equal(events(app).find((event) => event.device === "old" && event.purpose === "card-start")!.tokenCleared, true);
    apns.seen.splice(0);
    app.clock.advance(1_000);
    app.actions.ask("beta", { task: "Prod", question: "Roll back?", recommendation: "Yes" });
    await waitFor(() => apns.seen.filter(isAlert).length === 2 && apns.seen.some(isBroadcast));
    await app.push.idle();
    assert.deepEqual(apns.seen.map(step).sort(), [`alert …${APNS.slice(-6)}`, `alert …${"9876".repeat(16).slice(-6)}`, "update chan000001 alert"].sort());
    apns.seen.splice(0);
    apns.respond = (seen) => (isBroadcast(seen) ? { status: 500, reason: "InternalServerError" } : apns.standard(seen));
    app.clock.advance(1_000);
    app.actions.ask("beta", { task: "Prod", question: "Scale up?", recommendation: "Yes" });
    await waitFor(() => apns.seen.filter(isAlert).length === 3);
    await app.push.idle();
    assert.deepEqual(apns.seen.map(step).sort(), [`alert …${APNS.slice(-6)}`, `alert …${OTHER.slice(-6)}`, `alert …${"9876".repeat(16).slice(-6)}`, "update chan000001 alert"].sort());
  });

  test("while Andrei looks a question starts no card; an active card takes a looked-at question as an update without an alert", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    register(app, PHONE, { apnsToken: APNS, liveActivityToken: LIVE });
    const ws = await socket(app);
    ws.send(JSON.stringify({ t: "presence", visible: true, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().some((p) => p.visible));
    app.actions.ask("alpha", { task: "Release", question: "Ship it?", recommendation: "Yes" });
    await waitFor(() => app.store.events("push-suppressed").length === 1);
    await app.push.idle();
    assert.equal(apns.seen.length, 0);
    ws.send(JSON.stringify({ t: "presence", visible: false, agentId: "alpha" }));
    await waitFor(() => app.hub.presences().every((p) => !p.visible));
    app.actions.ask("beta", { task: "Prod", question: "Roll back?", recommendation: "Yes" });
    await waitFor(() => apns.seen.some(isStart));
    await app.push.idle();
    assert.equal(apns.seen.find(isStart)!.body.aps["content-state"].total, 2);
    ws.send(JSON.stringify({ t: "presence", visible: true, agentId: null }));
    await waitFor(() => app.hub.presences().some((p) => p.visible));
    app.actions.ask("alpha", { task: "Docs", question: "Publish?", recommendation: "Yes" });
    await waitFor(() => app.store.events("push-suppressed").length === 2 && apns.seen.some(isBroadcast));
    await app.push.idle();
    const update = apns.seen.find(isBroadcast)!;
    assert.deepEqual([update.body.aps.event, update.body.aps.alert, update.body.aps["content-state"].total], ["update", undefined, 3]);
    assert.deepEqual(apns.seen.map(step), ["create", `start …${LIVE.slice(-6)}`, "update chan000001"]);
  });

  test("in sleep mode the card starts and burst updates come without sound and the start is logged quiet", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    register(app, PHONE, { apnsToken: APNS, liveActivityToken: LIVE });
    app.agents.setProfile("alpha", "Кеша", null);
    app.sleep.set(true, "alpha", "agent");
    app.actions.ask("alpha", { task: "Release", question: "Ship?", recommendation: "Ship" });
    await waitFor(() => apns.seen.some(isStart));
    await app.push.idle();
    assert.deepEqual(apns.seen.find(isStart)!.body.aps.alert, { title: "Кеша", body: "Ship?" });
    assert.equal(apns.seen.find(isStart)!.body.aps["content-state"].questions[0].agentName, "Кеша");
    assert.equal(events(app).find((event) => event.purpose === "card-start")!.quiet, true);
    app.clock.advance(2_000);
    app.actions.ask("beta", { task: "Prod", question: "Roll back?", recommendation: "Yes" });
    await waitFor(() => apns.seen.some(isBroadcast));
    await app.push.idle();
    assert.deepEqual(apns.seen.find(isBroadcast)!.body.aps.alert, { title: "Beta", body: "Roll back?" });
    assert.equal(apns.seen.some(isAlert), false);
  });

  test("CREW_LIVE_CARDS=off: a phone with a start token gets the question notification as before, no card request is made, and crew devices says cards off", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000, env: { CREW_LIVE_CARDS: "off" } });
    register(app, PHONE, { apnsToken: APNS, liveActivityToken: LIVE, liveActivities: true });
    const card = app.actions.ask("alpha", { task: "Release", question: "Ship?", recommendation: "Ship" });
    await waitFor(() => apns.seen.length === 1);
    app.actions.closeQuestion("alpha", card.body.questionId, "done");
    await pause(300);
    await app.push.idle();
    assert.deepEqual(apns.seen.map(step), [`alert …${APNS.slice(-6)}`]);
    assert.equal(apns.seen[0]!.body.aps.category, "QUESTION");
    const env = await cliEnv(app);
    const devices = await crewCli(["devices"], env);
    assert.equal(devices.stdout.split("\n")[1]!.split(" · ")[6], "cards off");
    const test = await crewCli(["push-test", "--card"], env);
    assert.deepEqual([test.code, test.stderr], [1, "crew: no device can show a card: 1A2B3C4D cards off (CREW_LIVE_CARDS=off)\n"]);
    assert.equal(apns.seen.length, 1);
  });

  test("after a restart the persisted card goes on: a queue changed while Crew was down updates it, an emptied queue ends it", async () => {
    const { app: first, apns } = await start({ badgeDelayMs: 60_000 });
    register(first, PHONE, { apnsToken: APNS, liveActivityToken: LIVE });
    const one = first.actions.ask("alpha", { task: "Release", question: "Ship?", recommendation: "Ship" });
    await waitFor(() => apns.seen.some(isStart));
    first.clock.advance(1_000);
    const two = first.actions.ask("beta", { task: "Prod", question: "Roll back?", recommendation: "Yes" });
    await waitFor(() => apns.seen.some(isBroadcast));
    await first.push.idle();
    const before = Number(apns.seen.at(-1)!.body.aps.timestamp);
    await first.stop();
    app = makeApp({ fx: first.fx, clock: first.clock, fake: first.fake, overrides: { push: { badgeDelayMs: 60_000 } } });
    apns.seen.splice(0);
    app.store.updateMessage(one.id, { ...one.body, status: "answered", answer: "yes" });
    app.push.start();
    await waitFor(() => apns.seen.length === 1);
    await app.push.idle();
    assert.equal(step(apns.seen[0]!), "update chan000001");
    assert.deepEqual(apns.seen[0]!.body.aps["content-state"].questions.map((q: CardQuestion) => q.questionId), [two.body.questionId]);
    assert.ok(Number(apns.seen[0]!.body.aps.timestamp) > before);
    app.push.start();
    await app.push.idle();
    assert.equal(apns.seen.length, 1);
    app.store.updateMessage(two.id, { ...two.body, status: "answered", answer: "yes" });
    app.push.start();
    await waitFor(() => apns.seen.length === 3);
    await app.push.idle();
    assert.deepEqual(apns.seen.slice(1).map(step), ["end chan000001", "delete chan000001"]);
    assert.ok(app.store.liveCard("sandbox")!.endedAt);
  });

  test("a card 7.5 h old restarts silently on a new channel; one whose questions were all answered meanwhile ends", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    register(app, PHONE, { apnsToken: APNS, liveActivityToken: LIVE });
    const card = app.actions.ask("alpha", { task: "Release", question: "Ship it?", recommendation: "Ship" });
    await waitFor(() => apns.seen.some(isStart));
    await app.push.idle();
    app.clock.advance(CARD_RESTART_MS - 1_000);
    app.push.ageCards();
    await app.push.idle();
    assert.equal(apns.seen.length, 2);
    app.clock.advance(1_000);
    app.push.ageCards();
    await waitFor(() => apns.seen.filter(isStart).length === 2);
    await app.push.idle();
    assert.deepEqual(apns.seen.slice(2).map(step), ["end chan000001", "delete chan000001", "create", `start …${LIVE.slice(-6)}`]);
    const restarted = apns.seen.at(-1)!;
    assert.deepEqual([restarted.body.aps.alert, restarted.body.aps["input-push-channel"], restarted.body.aps["content-state"].total], [{ title: "Alpha", body: "Ship it?" }, "chan000002", 1]);
    const silent = events(app).filter((event) => event.purpose === "card-start").at(-1)!;
    assert.deepEqual([silent.agentId, silent.silent], [null, true]);
    app.store.updateMessage(card.id, { ...card.body, status: "answered", answer: "yes" });
    app.clock.advance(CARD_RESTART_MS);
    app.push.ageCards();
    await waitFor(() => apns.seen.length === 8);
    await app.push.idle();
    assert.deepEqual(apns.seen.slice(6).map(step), ["end chan000002", "delete chan000002"]);
  });

  test("crew push-test --card starts a test card on every phone that can show one through its own channel and ends it after the wait; crew devices and crew push-log show the cards", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000, testCardMs: 300 });
    register(app, PHONE, { apnsToken: APNS, liveActivityToken: LIVE, appVersion: "0.2" });
    register(app, PAD, { apnsToken: OTHER });
    register(app, "off-phone", { apnsToken: "9876".repeat(16), liveActivityToken: LIVE2, liveActivities: false });
    const env = await cliEnv(app);
    const run = await crewCli(["push-test", "--card", "Ship", "it?"], env);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(run.stdout.trimEnd().split("\n").sort(), [
      `1A2B3C4D · sandbox · card …${LIVE.slice(-6)} · 200 OK`,
      "5E6F7A8B · sandbox · card none · skipped: no Live Activity token",
      `off-phon · sandbox · card …${LIVE2.slice(-6)} · skipped: Live Activities are off on the iPhone`,
    ].sort());
    const now = Math.floor(app.clock.ms / 1000);
    assert.deepEqual(apns.seen.slice(0, 2).map(step), ["create", `start …${LIVE.slice(-6)}`]);
    assert.deepEqual(apns.seen[1]!.body, {
      aps: {
        timestamp: now,
        event: "start",
        "content-state": { total: 1, questions: [{ agentId: "crew", agentName: "Crew", questionId: "test", messageId: 0, task: "Test", question: "Ship it?", recommendation: "Looks good", options: ["Looks good", "Not now", "Let me think it over and ask me again tomorrow morning"], urgent: false, askedAt: now, test: true }] },
        "attributes-type": "CrewCardAttributes",
        attributes: { kind: "questions" },
        alert: { title: "Crew", body: "Ship it?", sound: "chirp.wav" },
        "input-push-channel": "chan000001",
      },
    });
    await waitFor(() => apns.seen.length === 4);
    await app.push.idle();
    assert.deepEqual(apns.seen.slice(2).map(step), ["end chan000001", "delete chan000001"]);
    assert.equal(app.store.liveCard("sandbox"), null);
    const devices = await crewCli(["devices"], env);
    assert.deepEqual(devices.stdout.split("\n").slice(1, 4).map((line) => line.split(" · ")[6]), [`card …${LIVE.slice(-6)}`, "card none", "cards off"]);
    const log = await crewCli(["push-log", "4"], env);
    assert.deepEqual(log.stdout.trimEnd().split("\n").map((line) => line.split(" · ").slice(1).join(" · ")), [
      "push · - · card-channel create · 201 OK · sandbox · channel …000001",
      `push · - · card-test · 200 OK · ${PHONE.slice(0, 8)} sandbox · channel …000001`,
      "push · - · card-end · 200 OK · sandbox · channel …000001",
      "push · - · card-channel delete · 204 OK · sandbox · channel …000001",
    ]);
    register(app, PHONE, { liveActivities: false });
    const none = await crewCli(["push-test", "--card"], env);
    assert.deepEqual([none.code, none.stderr], [1, "crew: no device can show a card: 1A2B3C4D Live Activities are off on the iPhone; 5E6F7A8B no Live Activity token; off-phon Live Activities are off on the iPhone\n"]);
  });

  test("410 and dead-token reasons clear that token from the device; other errors keep it", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    register(app, "gone", { apnsToken: APNS });
    register(app, "bad", { apnsToken: OTHER, voipToken: VOIP });
    register(app, "busy", { apnsToken: "9876".repeat(16) });
    apns.respond = (seen) => {
      if (seen.path.endsWith(APNS)) return { status: 410, reason: "Unregistered" };
      if (seen.path.endsWith(OTHER)) return { status: 400, reason: "BadDeviceToken" };
      if (seen.path.endsWith(VOIP)) return { status: 400, reason: "DeviceTokenNotForTopic" };
      return { status: 429, reason: "TooManyRequests" };
    };
    app.actions.say("alpha", "hello");
    app.actions.ring("alpha", "now");
    await waitFor(() => apns.seen.length === 4);
    await app.push.idle();
    assert.equal(app.store.device("gone")!.apnsToken, null);
    assert.equal(app.store.device("bad")!.apnsToken, null);
    assert.equal(app.store.device("bad")!.voipToken, null);
    assert.equal(app.store.device("busy")!.apnsToken, "9876".repeat(16));
    assert.equal(app.store.device("busy")!.lastBadge, null, "a failed send does not count as shown");
    const events = app.store.events("push").map((e) => e.detail as Record<string, unknown>);
    assert.equal(events.filter((e) => e.tokenCleared === true).length, 3);
    const gone = events.find((e) => e.device === "gone")!;
    assert.deepEqual([gone.pushType, gone.token, gone.status, gone.reason, gone.tokenCleared], ["alert", `…${APNS.slice(-6)}`, 410, "Unregistered", true]);
    app.actions.say("alpha", "again");
    await waitFor(() => apns.seen.length === 5);
    assert.equal(apns.seen[4]!.path.endsWith("9876".repeat(16)), true);
  });

  test("a device with another bundle id gets nothing; a production device uses its env", async () => {
    const { app, apns } = await start({ badgeDelayMs: 60_000 });
    register(app, "free", { bundleId: "com.example.crew", apnsToken: APNS, voipToken: VOIP });
    app.store.registerDevice({ deviceId: "prod", platform: "ios", env: "production", bundleId: BUNDLE, apnsToken: OTHER });
    app.actions.say("alpha", "hi");
    app.actions.ring("beta", "now");
    await waitFor(() => apns.seen.length === 1);
    await pause(300);
    assert.equal(apns.seen.length, 1);
    assert.equal(apns.seen[0]!.path, `/3/device/${OTHER}`);
    assert.equal((app.store.events("push")[0]!.detail as { env: string }).env, "production");
  });

  test("push is off without the key file, key id and team id: nothing is sent and the start says so", async () => {
    apns = new FakeApns();
    const host = await apns.start();
    app = makeApp({ fx: fixture({ CREW_APNS_HOST: host, CREW_APNS_KEY_ID: "KEY1234567" }), overrides: { push: { badgeDelayMs: 50 } } });
    register(app, "phone", { apnsToken: APNS, voipToken: VOIP });
    assert.equal(app.push.enabled, false);
    assert.deepEqual(app.store.events("push-config")[0]!.detail, { enabled: false, missing: ["CREW_APNS_KEY_FILE", "CREW_APNS_TEAM_ID"] });
    app.actions.say("alpha", "hi");
    app.actions.ring("alpha", "now");
    app.actions.markRead("alpha");
    await pause(300);
    assert.equal(apns.seen.length, 0);
    assert.equal(app.store.events("push").length, 0);
  });

  test("an unreadable key file sends nothing and logs the failure without the key", async () => {
    const { app, apns } = await start({ env: { CREW_APNS_KEY_FILE: join(tempDir(), "missing.p8") } });
    register(app, "phone", { apnsToken: APNS });
    assert.equal(app.push.enabled, true);
    app.actions.say("alpha", "hi");
    await waitFor(() => app.store.events("push").length === 1);
    assert.equal(apns.seen.length, 0);
    assert.deepEqual((app.store.events("push")[0]!.detail as { status: unknown; reason: unknown }).reason, "key unreadable");
  });
});
