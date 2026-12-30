import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { appAgentFile, appAreaFile } from "../server/config.ts";
import { UserError } from "../server/errors.ts";
import type { AgentCommand } from "../server/roster.ts";
import { makeApp, sentTo, type TestApp } from "./helpers.ts";

const WAY_BACK = 'When he moves to another task or to anything outside this thread, hand the call back: crew transfer back --note "<what he wants>".';
const AREA = "Discuss ideas and help me think through tasks in voice calls.";

let app: TestApp | undefined;

afterEach(async () => {
  await app?.cleanup();
  app = undefined;
});

function frames(test: TestApp): object[] {
  const seen: object[] = [];
  const original = test.hub.broadcast.bind(test.hub);
  test.hub.broadcast = (msg: object) => {
    seen.push(msg);
    original(msg);
  };
  return seen;
}

async function turn(test: TestApp, threadId: string, asked: string, answered: string): Promise<string> {
  test.clock.advance(60_000);
  await test.fake.send(threadId, asked);
  test.clock.advance(1000);
  return test.fake.reply(threadId, answered);
}

async function refused(promise: Promise<unknown>, status: number, message: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => error instanceof UserError && error.status === status && error.message === message);
}

describe("the voice chat of a T3 thread for crew transfer --thread", () => {
  test("a thread without one gets a fresh fork: the definition with source, fork and creator, the default discussion role, a free look, no setup message, its lines as intro, event agent-created forTransfer and the agent frame", async () => {
    app = makeApp();
    const source = app.fake.createThread({ title: "Release checklist for the winter build", projectRoot: app.fx.dir });
    await turn(app, source, "What is left?", "Two tests.");
    const seen = frames(app);
    const made = await app.roster.voiceChatFor("alpha", source);
    assert.equal(made.agentId, "release-checklist-for-the-winter");
    const config = app.agents.config(made.agentId);
    assert.equal(config.name, "Release checklist for the winter");
    assert.equal(config.sourceThreadId, source);
    assert.equal(config.createdBy, "alpha");
    const fork = config.forkThreadId!;
    assert.equal(app.fake.thread(fork)?.parentThreadId, source);
    assert.equal(app.store.agent(made.agentId)!.current_thread_id, fork);
    assert.equal(config.projectRoot, app.fx.dir);
    assert.equal(readFileSync(appAreaFile(app.cfg.home, made.agentId), "utf8"), `## Your area: {{name}}\n\n${AREA}\n`);
    const saved = JSON.parse(readFileSync(appAgentFile(app.cfg.home, made.agentId), "utf8"));
    assert.deepEqual([saved.sourceThreadId, saved.forkThreadId, saved.createdBy, saved.introduced], [source, fork, "alpha", false]);
    const looks = ["alpha", "beta"].map((id) => app!.store.agent(id)?.look ?? null);
    assert.ok(app.store.agent(made.agentId)!.look);
    assert.equal(looks.includes(app.store.agent(made.agentId)!.look), false);
    assert.deepEqual(sentTo(app, fork), [], "no voice chat setup message is sent");
    assert.equal(app.store.outbox(made.agentId).length, 0);
    assert.equal(made.intro.length, 4);
    assert.ok(made.intro[0]!.startsWith(`You are Release checklist for the winter, a Crew conversation partner made just now for this call in a fork of the T3 Code thread “Release checklist for the winter build”.`), made.intro[0]);
    assert.ok(made.intro[1]!.includes("`crew original -`"));
    assert.equal(made.intro[2], `If the shell lacks T3CODE_THREAD_ID, set it to ${fork} for the Crew command.`);
    assert.equal(made.intro[3], WAY_BACK);
    assert.equal(JSON.parse(readFileSync(appAgentFile(app.cfg.home, made.agentId), "utf8")).introduced, false, "not introduced until a transfer to it went through");
    made.done!();
    assert.equal(JSON.parse(readFileSync(appAgentFile(app.cfg.home, made.agentId), "utf8")).introduced, true);
    const created = app.store.events("agent-created").find((event) => event.agentId === made.agentId)!;
    assert.deepEqual(created.detail, { id: made.agentId, name: config.name, sourceThreadId: source, forkThreadId: fork, createdBy: "alpha", forTransfer: true });
    assert.ok(seen.some((frame) => (frame as { t?: string; agent?: { id?: string } }).t === "agent" && (frame as { agent: { id: string } }).agent.id === made.agentId));
  });

  test("names and ids are made unique with 2, 3, …; an empty title is Voice chat; a Cyrillic title gets a Latin id", async () => {
    app = makeApp();
    const first = app.fake.createThread({ title: "Release", projectRoot: app.fx.dir });
    const second = app.fake.createThread({ title: "Release", projectRoot: app.fx.dir });
    const third = app.fake.createThread({ title: "Release", projectRoot: app.fx.dir });
    const blank = app.fake.createThread({ title: "  ", projectRoot: app.fx.dir });
    const russian = app.fake.createThread({ title: "Проверка релиза", projectRoot: app.fx.dir });
    for (const id of [first, second, third, blank, russian]) await turn(app, id, "Q", "A");
    const made = [];
    for (const id of [first, second, third, blank, russian]) made.push(await app.roster.createVoiceChatFor("beta", id));
    assert.deepEqual(made.map((item) => [item.agentId, app!.agents.displayName(item.agentId)]), [
      ["release", "Release"],
      ["release-2", "Release 2"],
      ["release-3", "Release 3"],
      ["voice-chat", "Voice chat"],
      ["proverka-reliza", "Проверка релиза"],
    ]);
  });

  test("an active voice chat of the thread is used again, the newest one: its role lines again until a transfer to it went through, then the runs completed since its copy as intro: the 4 newest, oldest first, cut to 300 and 700; marked only by done()", async () => {
    app = makeApp();
    const source = app.fake.createThread({ title: "Pipeline", projectRoot: app.fx.dir });
    await turn(app, source, "Start", "Started");
    const older = await app.roster.createVoiceChatFor("alpha", source);
    app.clock.advance(1000);
    const newer = await app.roster.createVoiceChatFor("alpha", source);
    assert.notEqual(older.agentId, newer.agentId);
    const fork = app.agents.config(newer.agentId).forkThreadId!;
    const unintroduced = await app.roster.voiceChatFor("alpha", source);
    assert.equal(unintroduced.agentId, newer.agentId);
    assert.equal(unintroduced.intro.length, 4);
    assert.ok(unintroduced.intro[0]!.startsWith("You are Pipeline 2, a Crew conversation partner"), unintroduced.intro[0]);
    assert.equal(unintroduced.intro[2], `If the shell lacks T3CODE_THREAD_ID, set it to ${fork} for the Crew command.`);
    assert.equal(unintroduced.intro[3], WAY_BACK);
    assert.deepEqual((await app.roster.voiceChatFor("alpha", source)).intro, unintroduced.intro, "a transfer that did not go through leaves it unintroduced");
    unintroduced.done!();
    const fresh = await app.roster.voiceChatFor("alpha", source);
    assert.equal(fresh.agentId, newer.agentId);
    assert.deepEqual(fresh.intro, [WAY_BACK], "nothing happened in the original since the copy");
    assert.equal(fresh.done, undefined);
    const runs: string[] = [];
    for (let n = 1; n <= 5; n += 1) runs.push(await turn(app, source, n === 5 ? `Q5 ${"q".repeat(400)}` : `Q${n}`, n === 5 ? `A5 ${"a".repeat(900)}` : `A${n}`));
    const caught = await app.roster.voiceChatFor("alpha", source);
    assert.equal(caught.agentId, newer.agentId);
    assert.equal(caught.intro.length, 6);
    assert.equal(caught.intro[0], "since your copy was made the original thread went on; its latest turns:");
    assert.deepEqual(caught.intro.slice(1, 4), ["asked: «Q2» → answered: «A2»", "asked: «Q3» → answered: «A3»", "asked: «Q4» → answered: «A4»"]);
    const last = /^asked: «(.*)» → answered: «(.*)»$/.exec(caught.intro[4]!)!;
    assert.equal(last[1]!.length, 300);
    assert.equal(last[2]!.length, 700);
    assert.equal(caught.intro[5], WAY_BACK);
    assert.equal(app.store.lastEvent(newer.agentId, "voice-chat-caught-up"), null);
    caught.done!();
    assert.deepEqual(app.store.lastEvent(newer.agentId, "voice-chat-caught-up")!.detail, { sourceThreadId: source, runId: runs.at(-1), runs: 4 });
    app.clock.advance(1000);
    assert.deepEqual((await app.roster.voiceChatFor("alpha", source)).intro, [WAY_BACK]);
    await turn(app, source, "Q6", "A6");
    assert.deepEqual((await app.roster.voiceChatFor("alpha", source)).intro, ["since your copy was made the original thread went on; its latest turns:", "asked: «Q6» → answered: «A6»", WAY_BACK]);
    await app.fake.send(source, "Q7 still running");
    assert.deepEqual((await app.roster.voiceChatFor("alpha", source)).intro.length, 3, "a run that has not completed is not a turn yet");
  });

  test("an archived voice chat of the thread is restored and used", async () => {
    app = makeApp();
    const source = app.fake.createThread({ title: "Pipeline", projectRoot: app.fx.dir });
    await turn(app, source, "Start", "Started");
    const made = await app.roster.createVoiceChatFor("alpha", source);
    assert.equal(app.roster.archive(made.agentId).ok, true);
    assert.equal(app.agents.has(made.agentId), false);
    await turn(app, source, "Later", "Done later");
    const back = await app.roster.voiceChatFor("beta", source);
    assert.equal(back.agentId, made.agentId);
    assert.equal(app.agents.has(made.agentId), true);
    assert.equal(app.store.agent(made.agentId)!.archived_at, null);
    assert.ok(back.intro[0]!.startsWith("You are Pipeline, a Crew conversation partner"), "never introduced: the role lines come first");
    assert.deepEqual(back.intro.slice(3), ["since your copy was made the original thread went on; its latest turns:", "asked: «Later» → answered: «Done later»", WAY_BACK]);
    assert.equal(app.store.events("agent-restored").length, 1);
    assert.equal(app.agents.config(made.agentId).createdBy, "alpha");
  });

  test("a thread that has not finished a turn, a missing and a deleted thread are refused and nothing is made", async () => {
    app = makeApp();
    const busy = app.fake.createThread({ title: "Busy", projectRoot: app.fx.dir });
    await app.fake.send(busy, "Working on it");
    await refused(app.roster.voiceChatFor("alpha", busy), 409, "That thread has not finished a turn yet: answer from what you know, or let it finish.");
    await refused(app.roster.voiceChatFor("alpha", "missing"), 404, "There is no T3 thread missing on this server.");
    const gone = app.fake.createThread({ title: "Gone", projectRoot: app.fx.dir });
    await turn(app, gone, "Q", "A");
    app.fake.remove(gone);
    await refused(app.roster.voiceChatFor("alpha", gone), 409, "That thread is no longer available.");
    assert.deepEqual(app.agents.list.map((agent) => agent.id), ["alpha", "beta"]);
    assert.equal(existsSync(join(app.cfg.home, "agents", "busy")), false);
  });

  test("a voice chat whose T3 copy no longer exists is archived and a fresh one is made; an archived one with its copy gone is not restored", async () => {
    app = makeApp();
    const source = app.fake.createThread({ title: "Importer", projectRoot: app.fx.dir });
    await turn(app, source, "Q", "A");
    const first = await app.roster.createVoiceChatFor("alpha", source);
    app.fake.remove(app.agents.config(first.agentId).forkThreadId!);
    const second = await app.roster.voiceChatFor("alpha", source);
    assert.notEqual(second.agentId, first.agentId);
    assert.equal(app.agents.has(first.agentId), false);
    assert.ok(app.store.agent(first.agentId)!.archived_at);
    const firstFork = app.store.events("agent-created").find((event) => event.agentId === first.agentId)!.detail;
    assert.deepEqual(app.store.events("voice-chat-copy-gone").map((event) => [event.agentId, event.detail]), [[first.agentId, { sourceThreadId: source, forkThreadId: (firstFork as { forkThreadId: string }).forkThreadId, archived: true }]]);
    assert.equal((await app.roster.voiceChatFor("alpha", source)).agentId, second.agentId, "the fresh one is used from then on");
    assert.equal(app.roster.archive(second.agentId).ok, true);
    const third = await app.roster.voiceChatFor("alpha", source);
    assert.equal(third.agentId, second.agentId, "an archived chat whose copy is there is restored");
    const thirdFork = app.agents.config(third.agentId).forkThreadId!;
    assert.equal(app.roster.archive(third.agentId).ok, true);
    app.fake.remove(thirdFork);
    const fourth = await app.roster.voiceChatFor("alpha", source);
    assert.ok(![first.agentId, second.agentId].includes(fourth.agentId), "an archived chat whose copy is gone is not restored");
  });

  test("a voice chat cannot start another one: with no voice chat of that thread it is 403, an existing one is used", async () => {
    app = makeApp();
    const one = app.fake.createThread({ title: "One", projectRoot: app.fx.dir });
    const two = app.fake.createThread({ title: "Two", projectRoot: app.fx.dir });
    for (const id of [one, two]) await turn(app, id, "Q", "A");
    const chat = await app.roster.createVoiceChatFor("alpha", one);
    await refused(app.roster.voiceChatFor(chat.agentId, two), 403, "A voice chat cannot start another one: crew transfer back.");
    await refused(app.roster.createVoiceChatFor(chat.agentId, two), 403, "A voice chat cannot start another one: crew transfer back.");
    const other = await app.roster.createVoiceChatFor("beta", two);
    assert.equal((await app.roster.voiceChatFor(chat.agentId, two)).agentId, other.agentId);
    assert.equal(app.agents.list.filter((agent) => agent.sourceThreadId).length, 2);
  });

  test("a voice chat made from a link in the app ends its setup with the way back", async () => {
    app = makeApp();
    const source = app.fake.createThread({ title: "Design", projectRoot: app.fx.dir });
    await turn(app, source, "Q", "A");
    const result = await app.roster.run({ t: "agent.create", nonce: "n", name: "Design talk", look: { shape: "round", color: "pink", crest: "heart" }, area: "Talk about the design.", persona: null, threadUrl: app.fake.link(source) } as AgentCommand);
    assert.equal(result.ok, true);
    const fork = app.agents.config("design-talk").forkThreadId!;
    await app.agents.kick("design-talk");
    const setup = sentTo(app, fork).find((text) => text.startsWith("[Andrei · voice chat setup]"))!;
    assert.ok(setup.endsWith(`\n${WAY_BACK}`), setup);
  });
});
