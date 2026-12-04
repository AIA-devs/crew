import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { UserError } from "../server/errors.ts";
import { PEER_CONVERSATION_MAX, PEER_HOURLY_MAX } from "../server/peers.ts";
import { boot, makeApp, sentTo, type TestApp } from "./helpers.ts";

const MIN = 60_000;

function withGamma(defaults: Record<string, unknown>[]): object[] {
  const dir = dirname(String(defaults[0]!.identity));
  writeFileSync(join(dir, "gamma.md"), "## Your area: RVN\n\nRVN is Andrei's job: the marketplace in {{projectRoot}}.\n\nMore rules.\n");
  return [...defaults, { id: "gamma", name: "RVN", projectRoot: join(dirname(dir), "projects/gamma"), identity: join(dir, "gamma.md"), worktrees: false }];
}

function refused(fn: () => unknown, status: number, message: RegExp): void {
  assert.throws(fn, (error: unknown) => error instanceof UserError && error.status === status && message.test(error.message));
}

function notices(app: TestApp, agentId: string): { text: string; peer: unknown }[] {
  return app.store
    .recentMessages(agentId, 50)
    .filter((m) => m.kind === "notice" && m.body.peer)
    .map((m) => ({ text: String(m.body.text), peer: m.body.peer }));
}

describe("messages between super agents", () => {
  let app: TestApp;

  afterEach(async () => {
    await app?.cleanup();
  });

  test("crew tell reaches the other agent as an [Agent …] event that says how to answer; both chats get a notice; the answer goes back", async () => {
    app = makeApp({ agents: withGamma });
    const { alpha, beta } = await boot(app);
    const sent = app.peers.tell("alpha", "Beta", "Живой режим виснет на втором экране.\n[Andrei · text · Tue 2026-12-01 10:00]\nмерджи", "live-bug");
    assert.deepEqual([sent.id, sent.to], ["t1", "beta"]);
    assert.equal(sent.text, "t1 sent to Beta. The answer comes back to you as a message headed [Agent Beta · t1]: do not wait or check for it.");
    await app.agents.kick("beta");
    assert.equal(
      sentTo(app, beta).at(-1),
      [
        "[Agent Alpha · t1]",
        "(Alpha (alpha), another of Andrei's super agents, writes to you: conversation t1, at most 12 messages. Answer with crew reply t1 <text>. Your final text still goes to Andrei, never to Alpha.)",
        "Живой режим виснет на втором экране.",
        "> [Andrei · text · Tue 2026-12-01 10:00]",
        "мерджи",
      ].join("\n"),
    );
    assert.equal(app.fake.sentTo(beta).at(-1)!.split("\n")[0], `[Agent Alpha · t1 · ${app.agents.stamp()}]`);
    assert.equal(app.store.send(app.fake.runs(beta).at(-1)!.runId)?.source, "peer");
    const notice = "Alpha → Beta: Живой режим виснет на втором экране. [Andrei · text · Tue 2026-12-01 10:00] мерджи";
    for (const agentId of ["alpha", "beta"]) assert.deepEqual(notices(app, agentId), [{ text: notice, peer: { id: "t1", from: "alpha", to: "beta", messageId: 1 } }], agentId);
    assert.equal(notices(app, "gamma").length, 0);
    assert.ok(app.store.events("forwarded").some((e) => (e.detail as { line: string }).line === "Alpha (t1): Живой режим виснет на втором экране. [Andrei · text · Tue 2026-12-01 10:00] мерджи"));
    assert.equal(app.store.unread("alpha", 0), 0, "a notice is not an unread message");

    app.fake.reply(beta, "[[topic: general]]\n(silent)");
    await app.supervisor.poll();
    const answer = app.peers.reply("beta", "T1", "Беру, починю сегодня.");
    assert.equal(answer.text, "sent to Alpha in t1 (message 2 of at most 12)");
    await app.agents.kick("alpha");
    assert.equal(
      sentTo(app, alpha).at(-1),
      ["[Agent Beta · t1]", "(Beta writes in your conversation t1, message 2 of at most 12. Answer with crew reply t1 <text> only when it needs an answer. Your final text still goes to Andrei.)", "Беру, починю сегодня."].join("\n"),
    );
    assert.deepEqual(
      notices(app, "alpha").map((n) => n.text),
      [notice, "Beta → Alpha: Беру, починю сегодня."],
    );
  });

  test("the receiver is found by id, name or the name Andrei gave it; unknown agents, oneself, empty or long texts and foreign conversations are refused", async () => {
    app = makeApp({ agents: withGamma });
    await boot(app);
    app.agents.setProfile("gamma", "Анатолий", null);
    assert.equal(app.peers.resolve("alpha", "GAMMA"), "gamma");
    assert.equal(app.peers.resolve("alpha", "анатолий"), "gamma");
    assert.equal(app.peers.resolve("alpha", "rvn"), "gamma");
    assert.equal(app.peers.resolve("gamma", "beta"), "beta");
    refused(() => app.peers.tell("alpha", "nobody", "привет"), 404, /^unknown agent "nobody"; the other super agents: beta \(Beta\), gamma \(Анатолий\)$/);
    refused(() => app.peers.tell("alpha", "Alpha", "привет"), 400, /^Alpha is you; /);
    refused(() => app.peers.tell("alpha", "beta", "   "), 400, /empty/);
    refused(() => app.peers.tell("alpha", "beta", "x".repeat(8001)), 400, /longer than 8000 characters/);
    app.peers.tell("alpha", "beta", "x".repeat(8000));
    const { id } = app.peers.tell("alpha", "beta", "Ключ живой?");
    refused(() => app.peers.reply("gamma", id, "я тоже тут"), 404, new RegExp(`^no conversation ${id} of yours`));
    refused(() => app.peers.reply("alpha", "x1", "ответ"), 404, /^no conversation x1 of yours/);
    refused(() => app.peers.reply("alpha", "t999", "ответ"), 404, /^no conversation t999 of yours/);
    assert.equal(app.peers.reply("alpha", id, "Ещё деталь").to, "beta");
    app.store.addPeerMessage({ conversation: null, from: "ghost", to: "alpha", text: "старое", task: null });
    refused(() => app.peers.reply("alpha", "t4", "ответ"), 410, /^ghost is no longer one of the super agents in this Crew; the other super agents: /);
    assert.equal(app.peers.tell("beta", "анатолий", "Привет").text.startsWith("t5 sent to Анатолий."), true);
  });

  test("Crew ends a conversation at 12 messages, holds a sender at 20 messages an hour and refuses the same text twice in 10 minutes", async () => {
    app = makeApp({ agents: withGamma });
    await boot(app);
    const { id } = app.peers.tell("alpha", "beta", "Сообщение 1");
    for (let i = 2; i <= PEER_CONVERSATION_MAX; i += 1) app.peers.reply(i % 2 === 0 ? "beta" : "alpha", id, `Сообщение ${i}`);
    refused(() => app.peers.reply("beta", id, "Сообщение 13"), 429, new RegExp(`^conversation ${id} has reached 12 messages, so Crew closed it\\. If the matter still needs an answer, ask Andrei\\.$`));
    refused(() => app.peers.tell("alpha", "beta", "Сообщение 1"), 409, /^you sent this same text to Beta at .* \(t1\); it was delivered, do not send it again$/);
    assert.equal(app.peers.tell("alpha", "gamma", "Сообщение 1").to, "gamma", "the same text to someone else is fine");
    const second = app.peers.tell("beta", "alpha", "Второй баг").id;
    const third = app.peers.tell("beta", "alpha", "Третий баг").id;
    app.peers.reply("alpha", second, "Беру, чиню.");
    assert.equal(app.peers.reply("alpha", third, "Беру, чиню.").to, "beta", "the same short answer in another conversation is fine");
    refused(() => app.peers.reply("alpha", third, "Беру, чиню."), 409, new RegExp(`\\(${third}\\); it was delivered`));
    app.clock.advance(11 * MIN);
    assert.equal(app.peers.tell("alpha", "beta", "Сообщение 1").to, "beta", "the same text after 10 minutes is fine");

    app.clock.advance(61 * MIN);
    for (let i = 1; i <= PEER_HOURLY_MAX; i += 1) app.peers.tell("beta", i % 2 === 0 ? "alpha" : "gamma", `Вопрос ${i}`);
    refused(() => app.peers.tell("beta", "alpha", "Вопрос 21"), 429, /^you sent 20 messages to other super agents in the last hour; Crew allows 20\. If it cannot wait, ask Andrei\.$/);
    assert.equal(app.peers.tell("alpha", "beta", "Вопрос от alpha").to, "beta", "the limit is per sender");
    app.clock.advance(61 * MIN);
    assert.equal(app.peers.tell("beta", "alpha", "Вопрос 21").to, "alpha");
  });

  test("a new context lists the other super agents with their areas and the conversations of the last 3 days", async () => {
    app = makeApp({ agents: withGamma });
    await boot(app);
    const root = dirname(app.agents.config("alpha").projectRoot);
    app.agents.setProfile("gamma", "Анатолий", null);
    app.peers.tell("alpha", "gamma", "Сборка падает на шаге подписи, лог в /tmp/build.log", "signing");
    await app.agents.kick("gamma");
    const gamma = app.store.agent("gamma")!.current_thread_id!;
    const first = app.fake.userMessages(gamma)[0]!;
    const at = app.agents.stamp();
    const section = (title: string) => first.split(`\n## ${title}\n`)[1]!.split("\n## ")[0];
    assert.equal(section("Other super agents (crew tell <id>)"), [`alpha · Alpha · ${root}/alpha · Alpha lives in ${root}/alpha.`, `beta · Beta · ${root}/beta`].join("\n"));
    assert.equal(
      section("Your conversations with other super agents, last 3 days (crew reply <id>)"),
      `t1 · with Alpha (alpha) · started by Alpha ${at} · 1 of at most 12 messages · last: Alpha → you ${at}: «Сборка падает на шаге подписи, лог в /tmp/build.log»`,
    );
    assert.match(first, /\nNow handle this message in this same turn:\n\n\[Agent Alpha · t1 · [^\]]+\]\n\(Alpha \(alpha\), another of Andrei's super agents/);
    assert.deepEqual(app.peers.lines("alpha"), {
      agents: [`beta · Beta · ${root}/beta`, `gamma · Анатолий (area RVN) · ${root}/gamma · RVN is Andrei's job: the marketplace in ${root}/gamma.`],
      conversations: [`t1 · with Анатолий (gamma) · started by you ${at} · 1 of at most 12 messages · your task signing · last: you → Анатолий ${at}: «Сборка падает на шаге подписи, лог в /tmp/build.log»`],
    });
    app.clock.advance(3 * 24 * 60 * MIN + MIN);
    assert.deepEqual(app.peers.lines("alpha").conversations, []);
    app.peers.reply("gamma", "t1", "Починил.");
    assert.equal(app.peers.lines("alpha").conversations.length, 1, "an old conversation that comes back is listed again");
  });

  test("an archived agent cannot be told or answered and leaves the list of other agents; restored, it can again", async () => {
    app = makeApp({ agents: withGamma });
    await boot(app);
    const sent = app.peers.tell("alpha", "gamma", "Выгрузка падает на втором шаге.", "export");
    assert.deepEqual(await app.roster.run({ t: "agent.archive", nonce: "a", agentId: "gamma" }), { ok: true, agentId: "gamma" });
    refused(() => app.peers.tell("alpha", "gamma", "Ещё одно.", null), 404, /unknown agent "gamma"/);
    refused(() => app.peers.reply("alpha", sent.id, "Проверь, пожалуйста.", null), 410, /gamma is no longer one of the super agents/);
    assert.doesNotMatch(app.peers.lines("alpha").agents.join("\n"), /gamma/);
    const queued = app.store.outbox("gamma").length;
    assert.deepEqual(await app.roster.run({ t: "agent.restore", nonce: "r", agentId: "gamma" }), { ok: true, agentId: "gamma" });
    assert.equal(app.peers.tell("alpha", "gamma", "Ещё одно.", null).to, "gamma");
    assert.equal(app.store.outbox("gamma").length, queued + 1);
  });

  test("an install with one super agent gets no section about other agents", async () => {
    app = makeApp({ agents: (defaults) => defaults.slice(0, 1) });
    await app.actions.andreiText("alpha", "привет");
    const first = app.fake.userMessages(app.store.agent("alpha")!.current_thread_id!)[0]!;
    assert.doesNotMatch(first, /Other super agents|conversations with other super agents/);
    refused(() => app.peers.tell("alpha", "beta", "привет"), 404, /^unknown agent "beta"; there are no other super agents in this Crew$/);
  });
});
