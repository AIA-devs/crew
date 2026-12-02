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

  test("a super agent's T3 secret request becomes a secure card instead of endless typing, and the answer goes to T3 and nowhere else", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.agents.sendToAgent("alpha", "[Andrei · text]\nподключи пуши", "andrei-text");
    await app.supervisor.poll();
    assert.equal(app.supervisor.agentView("alpha").status, "working");
    const requestId = app.fake.requestSecret(alpha, { label: "APNs key", reason: "Для пушей на iPhone.", url: "https://developer.apple.com/account", placeholder: "-----BEGIN PRIVATE KEY----- ...", delivery: "file" });
    await app.supervisor.poll();
    await app.supervisor.poll();
    const cards = app.store.recentMessages("alpha", 50).filter((m) => m.kind === "secret");
    assert.equal(cards.length, 1, "one card per request");
    assert.equal(app.fake.secretWarmups, 1, "T3's session is made ready while he pastes");
    const card = cards[0]!;
    assert.equal(card.role, "agent");
    assert.deepEqual(card.body, {
      requestId,
      threadId: alpha,
      label: "APNs key",
      reason: "Для пушей на iPhone.",
      url: "https://developer.apple.com/account",
      placeholder: "-----BEGIN PRIVATE KEY----- ...",
      delivery: "file",
      status: "pending",
      from: { kind: "agent" },
      link: app.fake.link(alpha),
      text: "Needs a secret: APNs key. Enter it on Crew’s web page, or in T3.",
    });
    let view = app.supervisor.agentView("alpha");
    assert.equal(view.status, "waiting-for-you");
    assert.equal(view.attention, 1);
    assert.equal(view.activity, null, "it waits for Andrei, it is not thinking");

    const value = "test-secret-123-a1b2c3";
    assert.deepEqual(await app.prompts.answer({ agentId: "beta", messageId: card.id, answer: "save", secret: value }), { ok: false, error: TEXT.secretNotFound });
    assert.deepEqual(await app.prompts.answer({ agentId: "alpha", messageId: card.id, answer: "save", secret: "  \n " }), { ok: false, error: TEXT.secretEmpty });
    assert.deepEqual(await app.prompts.answer({ agentId: "alpha", messageId: card.id, answer: "save", secret: "x".repeat(65_537) }), { ok: false, error: TEXT.secretTooLong });
    assert.deepEqual(app.fake.secretAnswers, []);
    app.sleep.set(true, "alpha", "test");
    assert.equal(app.sleep.asleep(), true);
    app.clock.advance(60_000);
    assert.deepEqual(await app.prompts.answer({ agentId: "alpha", messageId: card.id, answer: "save", secret: `  ${value}\n` }), { ok: true });
    assert.equal(app.sleep.asleep(), false, "answering a secret card wakes Crew like a card answer");
    assert.deepEqual(app.fake.secretAnswers, [{ threadId: alpha, id: requestId, type: "save", secret: value }]);
    const saved = app.store.message(card.id)!;
    assert.equal(saved.body.status, "saved");
    assert.equal(saved.body.answeredAt, app.clock.now().toISOString());
    assert.equal(saved.body.text, "Secret “APNs key”: saved securely.");
    view = app.supervisor.agentView("alpha");
    assert.equal(view.attention, 0);
    assert.equal(view.status, "working");
    assert.deepEqual(await app.prompts.answer({ agentId: "alpha", messageId: card.id, answer: "save", secret: value }), { ok: false, error: "This secret request was already answered." });
    await app.supervisor.poll();
    assert.equal(app.store.message(card.id)!.body.status, "saved");
    assert.ok(app.store.events("secret-answered").some((e) => (e.detail as { ok?: boolean }).ok === true));

    const dump: string[] = [];
    const db = app.store.db;
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) dump.push(JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()));
    assert.ok(dump.join("\n").length > 1000);
    assert.equal(dump.join("\n").includes(value), false, "the secret is nowhere in Crew's database");
  });

  test("a secret request that T3 ends closes its card; a refused answer gives T3's reason; decline is passed on", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.agents.sendToAgent("alpha", "[Andrei · text]\nключ", "andrei-text");
    const first = app.fake.requestSecret(alpha, { label: "Recraft API key" });
    await app.supervisor.poll();
    app.fake.endPrompt(first, "cancelled");
    await app.supervisor.poll();
    const ended = app.store.recentMessages("alpha", 50).find((m) => m.kind === "secret" && m.body.requestId === first)!;
    assert.equal(ended.body.status, "cancelled");
    assert.equal(ended.body.text, "Secret “Recraft API key”: request ended.");
    assert.equal(ended.body.answeredAt, undefined);
    assert.deepEqual(await app.prompts.answer({ agentId: "alpha", messageId: ended.id, answer: "save", secret: "test-secret" }), { ok: false, error: "This secret request has ended." });

    const second = app.fake.requestSecret(alpha, { label: "Anthropic API key" });
    await app.supervisor.poll();
    const card = app.store.recentMessages("alpha", 50).find((m) => m.kind === "secret" && m.body.requestId === second)!;
    app.fake.failNextSecretAnswer = "secrets.answerRequest: T3 could not store the secret.";
    assert.deepEqual(await app.prompts.answer({ agentId: "alpha", messageId: card.id, answer: "save", secret: "test-secret" }), { ok: false, error: "T3 could not store the secret." });
    assert.equal(app.store.message(card.id)!.body.status, "pending");
    assert.deepEqual(await app.prompts.answer({ agentId: "alpha", messageId: card.id, answer: "decline" }), { ok: true });
    assert.deepEqual(app.fake.secretAnswers, [{ threadId: alpha, id: second, type: "decline" }]);
    assert.equal(app.store.message(card.id)!.body.status, "declined");
    assert.equal(app.supervisor.agentView("alpha").attention, 0);

    const third = app.fake.requestSecret(alpha, { label: "Late key" });
    await app.supervisor.poll();
    const late = app.store.recentMessages("alpha", 50).find((m) => m.kind === "secret" && m.body.requestId === third)!;
    app.fake.reply(alpha, "готово");
    assert.deepEqual(await app.prompts.answer({ agentId: "alpha", messageId: late.id, answer: "save", secret: "test-secret" }), { ok: false, error: "The agent that asked has stopped, so this secret can't be used." });
  });

  test("secret requests and other T3 prompts of sub-agents, linked threads and their child threads reach the super agent's chat; other threads stay in T3", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const sub = app.fake.createThread({ title: "iOS build" });
    const child = app.fake.createThread({ title: "Child of iOS build", parentThreadId: sub });
    const lead = app.fake.createThread({ title: "vw-311 · Lead", launchedBy: "orchestrator" });
    const stranger = app.fake.createThread({ title: "Andrei's own thread" });
    for (const thread of [sub, child, lead, stranger]) await app.fake.send(thread, "brief");
    app.store.addSub({ thread_id: sub, agent_id: "alpha", title: "iOS build", project_root: "/p", branch: null, link: app.fake.link(sub), model: "claude-opus-5-5", state: "active" });
    app.store.addSub({ thread_id: lead, agent_id: "alpha", title: "vw-311 · Lead", project_root: "/p", branch: null, link: app.fake.link(lead), model: "claude-opus-5-5", state: "active", linked: 1 });
    const childSecret = app.fake.requestSecret(child, { label: "ASC key", delivery: "file" });
    const leadSecret = app.fake.requestSecret(lead, { label: "Slack token" });
    app.fake.requestSecret(stranger, { label: "Not ours" });
    const approve = app.fake.addRequest(sub, "command", { command: "rm -rf build" });
    app.fake.addPrompt(sub, "approval_request", { requestKind: "command", prompt: "rm -rf build\n&& npm ci" }, { requestId: approve });
    app.fake.addPrompt(child, "user_input_request", { questions: [{ id: "q", header: "Цвет", question: "Какой цвет кнопки?", options: [] }] }, { requestId: "rq-question" });
    const link = app.fake.addPrompt(lead, "link_request", { label: "MacBook", reason: "iOS build", linkStatus: "pending" });
    const ownRuntime = app.fake.addRequest(alpha, "command", { command: "git push" });
    app.fake.addPrompt(alpha, "approval_request", { requestKind: "command", prompt: "git push" }, { requestId: ownRuntime });
    await app.supervisor.poll();
    await app.supervisor.poll();

    const messages = app.store.recentMessages("alpha", 50);
    const cards = messages.filter((m) => m.kind === "secret").map((m) => [m.body.requestId, m.body.threadId, m.body.from, m.body.link]);
    assert.deepEqual(cards, [
      [childSecret, child, { kind: "sub-agent", title: "iOS build" }, app.fake.link(child)],
      [leadSecret, lead, { kind: "linked", title: "vw-311 · Lead" }, app.fake.link(lead)],
    ]);
    assert.equal(app.store.recentMessages("beta", 50).filter((m) => m.kind === "secret").length, 0);
    const notices = messages.filter((m) => m.kind === "notice" && m.body.t3Request).map((m) => m.body);
    assert.deepEqual(notices, [
      { text: "Alpha is waiting in T3: a command to approve", t3Request: { kind: "command", link: app.fake.link(alpha) } },
      { text: "Sub-agent “iOS build” is waiting in T3: a command to approve: rm -rf build && npm ci", t3Request: { kind: "command", link: app.fake.link(sub), requestId: approve } },
      { text: "Sub-agent “iOS build” is waiting in T3: a question: Какой цвет кнопки?", t3Request: { kind: "user_input", link: app.fake.link(child), requestId: "rq-question" } },
      { text: "Linked thread “vw-311 · Lead” is waiting in T3: to link another machine: MacBook", t3Request: { kind: "link", link: app.fake.link(lead), requestId: link } },
    ]);
    assert.equal(app.store.events("forward-request").filter((e) => (e.detail as { requestId?: string }).requestId === approve).length, 1, "the super agent still gets the sub-agent's request");
    let view = app.supervisor.agentView("alpha");
    assert.equal(view.status, "waiting-for-you");
    assert.equal(view.attention, 2 + 3 + 1);
    const inbox = app.supervisor.inbox();
    assert.equal(inbox.filter((item) => item.kind === "secret" || item.kind === "prompt").length, view.attention);
    assert.deepEqual(inbox.filter((item) => item.kind === "secret").map((item) => item.message!.body.requestId), [childSecret, leadSecret]);
    assert.deepEqual(
      inbox
        .filter((item) => item.kind === "prompt")
        .map((item) => [item.prompt!.text, item.prompt!.kind, item.prompt!.link])
        .sort((a, b) => a[0]!.localeCompare(b[0]!)),
      [
        ["Alpha is waiting in T3: a command to approve", "command", app.fake.link(alpha)],
        ["Linked thread “vw-311 · Lead” is waiting in T3: to link another machine: MacBook", "link", app.fake.link(lead)],
        ["Sub-agent “iOS build” is waiting in T3: a command to approve: rm -rf build && npm ci", "command", app.fake.link(sub)],
        ["Sub-agent “iOS build” is waiting in T3: a question: Какой цвет кнопки?", "user_input", app.fake.link(child)],
      ],
    );
    assert.deepEqual(Object.fromEntries(view.subagents.map((s) => [s.title, s.waiting])), { "iOS build": "secret", "vw-311 · Lead": "secret" });

    for (const prompt of app.fake.prompts) app.fake.endPrompt(prompt.id, "cancelled");
    app.fake.resolveRequest(ownRuntime);
    app.fake.resolveRequest(approve);
    await app.supervisor.poll();
    view = app.supervisor.agentView("alpha");
    assert.equal(view.attention, 0);
    assert.deepEqual(app.supervisor.inbox(), []);
    assert.deepEqual(view.subagents.map((s) => s.waiting), [undefined, undefined]);
    assert.equal(app.store.recentMessages("alpha", 50).filter((m) => m.kind === "secret" && m.body.status === "pending").length, 0);
  });

  test("attention adds open cards, a ringing call and unseen missed calls", async () => {
    app = makeApp();
    await boot(app);
    app.actions.ask("alpha", { task: "T", context: "", question: "Q?", recommendation: "R", ifNoAnswer: "" });
    app.actions.ring("alpha", "Срочно");
    assert.equal(app.supervisor.agentView("alpha").attention, 2);
    const missed = app.store.addMessage("beta", "agent", "call", { callId: "cm", direction: "out", status: "missed", reason: "r", startedAt: "", transcript: [] });
    assert.equal(app.supervisor.agentView("beta").attention, 1);
    assert.deepEqual(app.supervisor.inbox().map((item) => [item.id, item.agentId, item.kind]), [
      [`q${app.store.openQuestions("alpha")[0]!.id}`, "alpha", "question"],
      [`c${missed.id}`, "beta", "missed-call"],
    ]);
    app.actions.markRead("beta");
    assert.equal(app.supervisor.agentView("beta").attention, 0);
    assert.deepEqual(app.supervisor.inbox().map((item) => item.kind), ["question"]);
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
