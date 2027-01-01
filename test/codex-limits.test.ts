import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { ACCOUNT_LIMITS_SETTING } from "../server/fallback.ts";
import { CODEX_RESUME_LINE, RESUME_AFTER_RESET_MS, UNKNOWN_RESET_MS } from "../server/limits.ts";
import { CLAUDE_USAGE_URL } from "../server/usage.ts";
import { boot, makeApp, sentTo, startSub, type TestApp } from "./helpers.ts";

const model = "gpt-6.3-astra";
const reset = "2026-12-01T13:00:00.000Z";
let app: TestApp;
afterEach(async () => { await app?.cleanup(); });

async function open() {
  app = makeApp({
    agents: ([a, b]) => [{ ...a, provider: ["codex"] }, b],
    env: { CREW_USAGE: "fake" },
    overrides: {
      usageFetch: async url => url === CLAUDE_USAGE_URL
        ? Response.json({ limits: [{ kind: "weekly_all", percent: 100, resets_at: reset }] })
        : new Response(null, { status: 404 }),
    },
  });
  app.store.updateAgent("alpha", { model });
  const threads = await boot(app);
  assert.equal(app.fake.thread(threads.alpha)?.selection?.instanceId, "codex");
  assert.equal(app.supervisor.agentView("alpha").model, model);
  return threads;
}

function notices() {
  return app.store.recentMessages("alpha", 50).filter(m => m.kind === "notice").map(m => String(m.body.text)).join("\n");
}

test("Codex pauses for T3's reset and resumes on the same thread, provider and model without a Claude account hit", async () => {
  const { alpha } = await open();
  await app.actions.andreiText("alpha", "Continue this work");
  app.fake.hitLimit(alpha, reset);
  await app.supervisor.poll();
  const pause = app.limits.get(alpha)!;
  assert.equal(pause.provider, "codex");
  assert.equal(pause.resetAt, reset);
  assert.equal(pause.home, undefined);
  assert.equal(Date.parse(pause.resumeAt), Date.parse(reset) + RESUME_AFTER_RESET_MS);
  assert.equal(app.store.setting(ACCOUNT_LIMITS_SETTING), null);
  assert.deepEqual(app.store.events("account-limit"), []);
  assert.equal(app.fallback.room("claudeAgent", null).ok, true);
  assert.match(app.hub.bannerFrame().text, /Codex.*13:00/);
  assert.doesNotMatch(app.hub.bannerFrame().text, /Claude/);
  app.clock.set(reset);
  await app.supervisor.poll();
  assert.equal(sentTo(app, alpha).length, 1);
  app.clock.advance(RESUME_AFTER_RESET_MS);
  await app.supervisor.poll();
  assert.ok(sentTo(app, alpha).at(-1)?.includes(CODEX_RESUME_LINE));
  assert.equal(app.agents.row("alpha").current_thread_id, alpha);
  assert.equal(app.fake.thread(alpha)?.selection?.instanceId, "codex");
  assert.equal(app.fake.thread(alpha)?.selection?.model, model);
  assert.deepEqual(app.store.events("agent-moved"), []);
  app.fake.reply(alpha, "Done");
  await app.supervisor.poll();
  assert.equal(app.limits.get(alpha), null);
  assert.match(notices(), /Codex/);
  assert.doesNotMatch(notices(), /Claude/);
});

test("an unknown Codex reset does not borrow a full Claude meter or merge its pause or voice notice", async () => {
  const { alpha, beta } = await open();
  await app.usage.check();
  assert.equal(app.usage.meters().find(m => m.id === "claude")?.resetsAt, reset);
  const call = app.stub.start("alpha");
  await app.stub.utterance(call.id, Buffer.from("Continue"), "audio/wav");
  app.fake.hitLimit(alpha, null);
  await app.supervisor.poll();
  assert.equal(app.limits.get(alpha)?.resetAt, null);
  assert.equal(Date.parse(app.limits.get(alpha)!.resumeAt), app.clock.ms + UNKNOWN_RESET_MS);
  assert.match(app.stub.replies.at(-1)!.text, /Codex/);
  assert.match(notices(), /reset time is unavailable/);
  assert.doesNotMatch(notices(), /Claude|13:00/);
  await app.actions.andreiText("beta", "Continue");
  app.fake.hitLimit(beta, null);
  await app.supervisor.poll();
  assert.equal(app.limits.get(beta)?.resetAt, reset);
  assert.match(app.hub.bannerFrame().text, /Codex.*Claude/);
});

test("Codex sign-in failure never opens a Claude login incident", async () => {
  const { alpha } = await open();
  await app.actions.andreiText("alpha", "Check");
  app.fake.loseLogin(alpha);
  await app.supervisor.poll();
  assert.deepEqual(app.logins.list(), []);
  assert.equal(app.limits.get(alpha), null);
  assert.match(notices(), /Codex could not sign in/);
  assert.doesNotMatch(notices(), /Claude/);
});

test("a Claude login hold does not delay Codex retries", async () => {
  const { alpha, beta } = await open();
  await app.actions.andreiText("alpha", "Continue");
  app.fake.hitLimit(alpha, reset);
  await app.supervisor.poll();
  app.logins.failed("claudeAgent", beta, app.fake.latestRun(beta)!);
  assert.equal(app.agents.loginHeld("beta"), true);
  assert.equal(app.agents.loginHeld("alpha"), false);
  app.clock.set(app.limits.get(alpha)!.resumeAt);
  await app.supervisor.resumeLimited();
  assert.ok(sentTo(app, alpha).at(-1)?.includes(CODEX_RESUME_LINE));
  assert.equal(app.agents.loginHeld("beta"), true);
});

test("a later Claude turn does not reassign the previous Codex run's quota hit", async () => {
  const { alpha } = await open();
  await app.actions.andreiText("alpha", "Limited");
  const failed = app.fake.hitLimit(alpha, reset);
  await app.fake.setSelection(alpha, { instanceId: "claudeAgent", model: "claude-opus-5-6" });
  await app.fake.send(alpha, "Later turn");
  app.fake.reply(alpha, "Completed");
  assert.equal(app.fake.ranOn(alpha), "claudeAgent");
  assert.equal(app.fake.ranOn(alpha, failed), "codex");
  await app.supervisor.poll();
  assert.ok(app.store.events("limit-paused").some(e => (e.detail as { provider?: string }).provider === "codex"));
  assert.equal(app.store.setting(ACCOUNT_LIMITS_SETTING), null);
  assert.deepEqual(app.store.events("account-limit"), []);
  assert.equal(app.fallback.room("claudeAgent", null).ok, true);
});

test("a named Codex profile has no Claude bootstrap and keeps its driver when settings go offline", async () => {
  app = makeApp({ agents: ([a, b]) => [{ ...a, provider: ["studio"] }, b] });
  app.fake.instanceList!.push({ id: "studio", name: "Studio", driver: "codex", home: app.fx.dir + "/codex-profile" });
  app.agents.setModel("alpha", model, new Map([["studio", [{ slug: model, efforts: ["xhigh"] }]]]));
  const { alpha } = await boot(app);
  const started = app.fake.calls.find(c => c.kind === "start" && c.input.provider === "studio");
  assert.ok(started?.kind === "start");
  assert.doesNotMatch(started.input.message, /another Claude subscription|~\/.claude\/CLAUDE\.md/);
  await app.actions.andreiText("alpha", "Continue");
  app.fake.hitLimit(alpha, reset);
  app.fake.instanceList = null;
  await app.supervisor.poll();
  assert.equal(app.limits.get(alpha)?.driver, "codex");
  assert.equal(app.limits.get(alpha)?.provider, "studio");
  assert.equal(app.store.setting(ACCOUNT_LIMITS_SETTING), null);
  assert.equal(app.fallback.room("claudeAgent", null).ok, true);
});

test("a linked Codex copy does not inherit the configured Claude login alarm or outbox hold", async () => {
  const { beta } = await open();
  const source = app.fake.createThread({ projectRoot: app.fx.dir, title: "Conversation" });
  await app.fake.send(source, "Begin");
  app.fake.reply(source, "Started");
  const { agentId } = await app.roster.voiceChatFor("alpha", source);
  const copy = app.agents.row(agentId).current_thread_id!;
  await app.fake.setSelection(copy, { instanceId: "codex", model });
  app.logins.failed("claudeAgent", beta, app.fake.latestRun(beta)!);
  assert.equal(app.agents.loginHeld("beta"), true);
  assert.equal(app.agents.loginHeld(agentId), false);
  assert.equal(app.loginAlarm.noticeFor(agentId), null);
  await app.actions.andreiText(agentId, "Keep talking");
  assert.equal(app.store.outboxSize(agentId), 0);
  assert.ok(sentTo(app, copy).some(message => message.includes("Keep talking")));
  assert.equal(app.fake.selections.at(-1)?.modelSelection, null);
});

for (const transient of [true, false]) {
  test(`an ${transient ? "interrupted" : "unverifiable"} historical provider lookup cannot charge the current Claude selection`, async () => {
    const { alpha } = await open();
    await app.actions.andreiText("alpha", "Limited");
    const id = app.fake.hitLimit(alpha, reset);
    await app.fake.setSelection(alpha, { instanceId: "claudeAgent", model: "claude-opus-5-6" });
    const read = app.fake.ranOn.bind(app.fake);
    app.fake.ranOn = (thread, run) => {
      if (run !== id) return read(thread, run);
      if (transient) throw new Error("interrupted");
      return null;
    };
    await app.supervisor.poll();
    assert.equal(app.store.isProcessed(id), !transient);
    assert.deepEqual(app.store.events("account-limit"), []);
    assert.equal(app.store.setting(ACCOUNT_LIMITS_SETTING), null);
    assert.equal(app.limits.get(alpha), null);
    app.fake.ranOn = read;
    await app.supervisor.poll();
    assert.equal(app.store.isProcessed(id), true);
    assert.equal(app.store.setting(ACCOUNT_LIMITS_SETTING), null);
    if (transient) assert.equal(app.limits.get(alpha)?.driver, "codex");
  });
}

async function linkedCopy(instanceId: "codex" | "claudeAgent") {
  await open();
  const source = app.fake.createThread({ projectRoot: app.fx.dir, title: "Switching" });
  await app.fake.send(source, "Begin");
  app.fake.reply(source, "Ready");
  const { agentId } = await app.roster.voiceChatFor("alpha", source);
  const thread = app.agents.row(agentId).current_thread_id!;
  await app.fake.setSelection(thread, { instanceId, model: instanceId === "codex" ? model : "claude-opus-5-6" });
  await app.actions.andreiText(agentId, "Previous request");
  return { thread, agentId };
}

test("a linked copy never retries a Codex quota pause on Claude", async () => {
  const { thread } = await linkedCopy("codex");
  app.fake.hitLimit(thread, reset);
  await app.supervisor.poll();
  assert.equal(app.limits.get(thread)?.driver, "codex");
  await app.fake.setSelection(thread, { instanceId: "claudeAgent", model: "claude-opus-5-6" });
  app.clock.advance(4 * 3_600_000);
  await app.supervisor.resumeLimited();
  assert.equal(app.limits.get(thread), null);
  assert.equal(sentTo(app, thread).length, 1);
  assert.equal(app.fake.thread(thread)?.selection?.instanceId, "claudeAgent");
});

test("a new message can reach a linked Codex copy without replaying an old Claude login pause", async () => {
  const { thread, agentId } = await linkedCopy("claudeAgent");
  app.fake.loseLogin(thread);
  await app.supervisor.poll();
  assert.ok(app.limits.get(thread)?.login);
  await app.fake.setSelection(thread, { instanceId: "codex", model });
  await app.actions.andreiText(agentId, "New request");
  assert.equal(app.store.outboxSize(agentId), 0);
  assert.equal(app.limits.get(thread), null);
  await app.supervisor.resumeLimited();
  assert.equal(sentTo(app, thread).length, 2);
  assert.match(sentTo(app, thread)[1], /New request/);
  assert.doesNotMatch(sentTo(app, thread)[1], /Previous request/);
  assert.equal(app.fake.thread(thread)?.selection?.instanceId, "codex");
});

test("a manually switched sub-agent's Codex failure never exhausts Claude", async () => {
  await open();
  const thread = await startSub(app, "beta", { title: "Example", brief: "Local work" });
  app.fake.reply(thread, "Done");
  await app.supervisor.poll();
  await app.fake.setSelection(thread, { instanceId: "codex", model });
  await app.fake.send(thread, "Manually moved");
  app.fake.hitLimit(thread, reset);
  await app.fake.setSelection(thread, { instanceId: "claudeAgent", model: "claude-opus-5-6" });
  await app.fake.send(thread, "Back");
  app.fake.reply(thread, "Done");
  await app.supervisor.poll();
  assert.equal(app.store.setting(ACCOUNT_LIMITS_SETTING), null);
  assert.equal(app.limits.get(thread), null);
  assert.deepEqual(app.store.events("account-limit"), []);
  assert.equal(app.fallback.room("claudeAgent", null).ok, true);
});

test("switching away and back between polls cannot replay Codex requests in a Claude login retry", async () => {
  const { thread } = await linkedCopy("claudeAgent");
  app.usage.signIn = async () => "unsure";
  app.fake.loseLogin(thread);
  await app.supervisor.poll();
  await app.logins.settled();
  const first = app.limits.get(thread)!;
  await app.fake.setSelection(thread, { instanceId: "codex", model });
  await app.fake.send(thread, "Only Codex");
  app.fake.loseLogin(thread);
  await app.fake.setSelection(thread, { instanceId: "claudeAgent", model: "claude-opus-5-6" });
  await app.fake.send(thread, "Latest Claude");
  app.fake.loseLogin(thread);
  await app.supervisor.poll();
  await app.logins.settled();
  const latest = app.limits.get(thread)!;
  assert.equal(latest.from, latest.ordinal);
  assert.ok(latest.ordinal > first.ordinal);
  const retry = app.agents.loginResumeText(thread, first.ordinal, latest.provider);
  assert.match(retry, /Latest Claude/);
  assert.doesNotMatch(retry, /Only Codex|Previous request/);
  app.clock.advance(30_000);
  await app.supervisor.poll();
  const sent = sentTo(app, thread).at(-1)!;
  assert.match(sent, /after a lost login/);
  assert.match(sent, /Latest Claude/);
  assert.doesNotMatch(sent, /Only Codex|Previous request/);
});

test("Codex narration cannot release another bird's Claude login hold during a trial", async () => {
  const { thread } = await linkedCopy("claudeAgent");
  app.usage.signIn = async () => "unsure";
  app.fake.loseLogin(thread);
  await app.supervisor.poll();
  await app.logins.settled();
  assert.ok(app.agents.loginHeld("beta"));
  app.clock.advance(30_000);
  await app.fake.setSelection(thread, { instanceId: "codex", model });
  await app.supervisor.poll();
  assert.equal(app.logins.list()[0]?.trial?.threadId, thread);
  await app.fake.send(thread, "Codex work");
  app.fake.narrate(thread, "Working on it");
  await app.supervisor.poll();
  assert.ok(app.agents.loginHeld("beta"));
  assert.equal(app.logins.list()[0]?.state, "checking");
  assert.deepEqual(app.store.events("login-odd-failure"), []);
});

test("a new provider starts with its own quota retry delay after a failed retry", async () => {
  const { thread } = await linkedCopy("codex");
  app.fake.hitLimit(thread, new Date(app.clock.ms + 60_000).toISOString());
  await app.supervisor.poll();
  app.clock.set(app.limits.get(thread)!.resumeAt);
  await app.supervisor.resumeLimited();
  app.fake.hitLimit(thread, reset);
  await app.fake.setSelection(thread, { instanceId: "claudeAgent", model: "claude-opus-5-6" });
  await app.fake.send(thread, "New account");
  app.fake.hitLimit(thread, new Date(app.clock.ms + 60_000).toISOString());
  await app.supervisor.poll();
  const pause = app.limits.get(thread)!;
  assert.equal(pause.provider, "claudeAgent");
  assert.equal(pause.tries, 0);
  assert.equal(Date.parse(pause.resumeAt), app.clock.ms + 60_000 + RESUME_AFTER_RESET_MS);
});
