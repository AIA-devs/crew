import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { repoRoot } from "../server/config.ts";
import { Store } from "../server/store.ts";
import { FakeT3 } from "../server/t3/fake.ts";
import { humanError, INTAKE_ERRORS, TEXT } from "../server/texts.ts";
import { boot, Clock, fixture, makeApp, type TestApp, tempDir, waitFor } from "./helpers.ts";

function texts(): string[] {
  const out: string[] = [...Object.values(INTAKE_ERRORS)];
  for (const value of Object.values(TEXT)) {
    if (typeof value === "string") out.push(value);
    else out.push((value as (a: never, b: never) => string)("Name" as never, "user_input" as never));
  }
  out.push(TEXT.resent(true), TEXT.blocked("RVN", "command"), TEXT.missedCall(""), TEXT.startOver("Yourproblemsuka", 74_000, 70_000));
  return out;
}

describe("human texts", () => {
  test("every notice, banner and intake error is short plain English without technical words", () => {
    for (const text of texts()) {
      assert.doesNotMatch(text, /[А-Яа-яЁё]/, text);
      assert.doesNotMatch(text, /exit \d|--|Error|undefined|null|\bthread start\b|\bstderr\b/, text);
      assert.match(text, /[A-Za-z]{3,}/, text);
      assert.ok(text.length <= 90, text);
    }
  });

  test("humanError maps known errors and hides unknown technical ones", () => {
    assert.equal(humanError("no question q999"), INTAKE_ERRORS.noQuestion);
    assert.equal(humanError("unknown agent x"), INTAKE_ERRORS.unknownAgent);
    assert.equal(humanError("t3 thread start failed (exit 1): --provider and --model go together"), TEXT.actionFailed);
    assert.equal(humanError("The message is empty."), "The message is empty.");
    assert.equal(humanError("ElevenLabs key not found: set ELEVENLABS_API_KEY"), TEXT.actionFailed);
  });
});

describe("attention", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("a super agent blocked on a T3 request waits for Andrei, counts in attention and gets a Russian notice with t3Request", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const question = app.fake.addRequest(alpha, "user_input", { questions: ["Какой цвет?"] });
    const command = app.fake.addRequest(alpha, "command", { command: "rm -rf build" });
    await app.supervisor.poll();
    const view = app.supervisor.agentView("alpha");
    assert.equal(view.status, "waiting-for-you");
    assert.equal(view.attention, 2);
    assert.equal(view.openQuestions, 0);
    const blocked = app.store.recentMessages("alpha", 20).filter((m) => m.kind === "notice" && m.body.t3Request);
    assert.deepEqual(
      blocked.map((m) => m.body),
      [
        { text: "Alpha is waiting in T3: a question", t3Request: { kind: "user_input", link: app.fake.link(alpha) } },
        { text: "Alpha is waiting in T3: a command to approve", t3Request: { kind: "command", link: app.fake.link(alpha) } },
      ],
    );
    await app.supervisor.poll();
    assert.equal(app.store.recentMessages("alpha", 20).filter((m) => m.body.t3Request).length, 2, "one notice per request");
    app.fake.resolveRequest(question);
    app.fake.resolveRequest(command);
    await app.supervisor.poll();
    assert.equal(app.supervisor.agentView("alpha").attention, 0);
    assert.equal(app.supervisor.agentView("alpha").status, "idle");
  });

  test("attention adds open cards, a ringing call and unseen missed calls", async () => {
    app = makeApp();
    await boot(app);
    app.actions.ask("alpha", { task: "T", context: "", question: "Q?", recommendation: "R", ifNoAnswer: "" });
    app.actions.ring("alpha", "Срочно");
    assert.equal(app.supervisor.agentView("alpha").attention, 2);
    app.store.addMessage("beta", "agent", "call", { callId: "cm", direction: "out", status: "missed", reason: "r", startedAt: "", transcript: [] });
    assert.equal(app.supervisor.agentView("beta").attention, 1);
    app.actions.markRead("beta");
    assert.equal(app.supervisor.agentView("beta").attention, 0);
  });

  test("unread skips call texts and notices", async () => {
    app = makeApp();
    await boot(app);
    app.actions.markRead("alpha");
    app.chat.post("alpha", "agent", "text", { text: "в звонке", via: "call" });
    app.chat.post("alpha", "andrei", "text", { text: "я в звонке", via: "call" });
    app.chat.notice("alpha", "служебное");
    assert.equal(app.supervisor.agentView("alpha").unread, 0);
    app.actions.say("alpha", "в чате");
    assert.equal(app.supervisor.agentView("alpha").unread, 1);
  });
});

describe("stale calls reach the browser", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("a client connecting after a restart gets the closed calls after the snapshot, for 15 minutes", async () => {
    const fx = fixture();
    const clock = new Clock();
    const fake = new FakeT3({ now: clock.now });
    const first = makeApp({ fx, clock, fake });
    await boot(first);
    first.store.addMessage("alpha", "agent", "call", { callId: "cR", direction: "out", status: "ringing", reason: "Нужен логин", startedAt: clock.now().toISOString(), endedAt: null, transcript: [] });
    first.store.addMessage("alpha", "andrei", "call", { callId: "cA", direction: "in", status: "active", reason: null, startedAt: clock.now().toISOString(), endedAt: null, transcript: [{ who: "andrei", text: "алло", at: "" }] });
    await first.stop();
    app = makeApp({ fx, clock, fake });
    const port = await app.listen();
    const frames: { t: string; [key: string]: any }[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket.addEventListener("message", (event) => frames.push(JSON.parse(String(event.data))));
    await waitFor(() => frames.filter((f) => f.t === "call").length === 2);
    socket.close();
    assert.equal(frames[0]!.t, "snapshot");
    const calls = frames.filter((f) => f.t === "call").map((f) => [f.call.id, f.call.status, f.call.agentId, f.call.direction]);
    assert.deepEqual(calls, [
      ["cR", "missed", "alpha", "out"],
      ["cA", "ended", "alpha", "in"],
    ]);
    assert.ok(frames.some((f) => f.t === "message" && f.message.body.callId === "cA" && f.message.body.status === "ended"));
    clock.advance(16 * 60 * 1000);
    assert.deepEqual(app.actions.staleCallFrames(), []);
  });
});

describe("scripts/remove-provider-notices.ts", () => {
  test("removes only notices with the provider/model error, with a dry run first", () => {
    const home = tempDir();
    const store = new Store(join(home, "crew.sqlite"));
    store.addMessage("recapp", "system", "notice", { text: "Не удалось обновить контекст: t3 thread start failed (exit 1): --provider and --model go together.. Crew попробует снова." });
    store.addMessage("recapp", "system", "notice", { text: "Контекст обновлён из памяти" });
    store.addMessage("recapp", "agent", "text", { text: "про --provider and --model go together в тексте агента" });
    store.close();
    const run = (...args: string[]) => spawnSync(process.execPath, ["--no-warnings", join(repoRoot, "scripts", "remove-provider-notices.ts"), ...args], { env: { ...process.env, CREW_HOME: home }, encoding: "utf8" });
    const dry = run("--dry-run");
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /1 notice\(s\) match \(dry run, nothing removed\)/);
    const real = run();
    assert.match(real.stdout, /removed 1 notice\(s\)/);
    const after = new Store(join(home, "crew.sqlite"));
    assert.deepEqual(
      after.recentMessages("recapp", 10).map((m) => m.body.text),
      ["Контекст обновлён из памяти", "про --provider and --model go together в тексте агента"],
    );
    after.close();
    const missing = spawnSync(process.execPath, ["--no-warnings", join(repoRoot, "scripts", "remove-provider-notices.ts")], { env: { PATH: process.env.PATH }, encoding: "utf8" });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /usage: CREW_HOME=/);
    rmSync(home, { recursive: true, force: true });
  });
});
