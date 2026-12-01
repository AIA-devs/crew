import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { repoRoot } from "../server/config.ts";
import { Store } from "../server/store.ts";
import { MAX_RUNNING } from "../server/subagents.ts";
import { CallManager } from "../server/voice/call.ts";
import { boot, fakeVoice, makeApp, sentTo, type TestApp, tempDir } from "./helpers.ts";

describe("topics", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("Andrei's message, the reply and crew say/ask during the run are filed under the topic; a run without a topic line keeps the previous one", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Как рассылка?");
    const said = app.actions.say("alpha", "Смотрю логи рассылки");
    const card = app.actions.ask("alpha", { task: "Рассылка", context: "", question: "Шлём?", recommendation: "Да", ifNoAnswer: "" });
    app.fake.reply(alpha, "[[topic: mailing]]\nВсё отправлено.");
    await app.supervisor.poll();
    await app.actions.andreiText("alpha", "А открываемость?");
    app.fake.reply(alpha, "42%.");
    await app.supervisor.poll();
    await app.actions.answer("alpha", card.body.questionId, "yes");
    app.fake.reply(alpha, "[[topic: billing]]\n(silent)");
    await app.supervisor.poll();
    const topics = app.store.recentMessages("alpha", 50).filter((m) => m.kind !== "notice").map((m) => [m.kind, m.role, m.body.text ?? m.body.question, m.topic]);
    assert.deepEqual(topics, [
      ["text", "andrei", "Как рассылка?", "mailing"],
      ["text", "agent", "Смотрю логи рассылки", "mailing"],
      ["question", "agent", "Шлём?", "mailing"],
      ["text", "agent", "Всё отправлено.", "mailing"],
      ["text", "andrei", "А открываемость?", "mailing"],
      ["text", "agent", "42%.", "mailing"],
    ]);
    assert.equal(app.store.message(said.id)!.topic, "mailing");
    assert.equal(app.store.findQuestion("alpha", card.body.questionId)!.topic, "mailing", "a card keeps the topic it was first filed under");
  });

  test("(silent) is tested after the topic line is removed", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "ок");
    app.fake.reply(alpha, "[[topic: general]]\n  (silent)  ");
    await app.supervisor.poll();
    assert.equal(app.store.recentMessages("alpha", 50).filter((m) => m.role === "agent").length, 0);
  });

  test("in a call the topic line is removed before text-to-speech", async () => {
    const spoken: string[] = [];
    app = makeApp({
      overrides: {
        calls: (deps) =>
          new CallManager({
            ...deps,
            fillerDelayMs: 60_000,
            voice: {
              transcribe: fakeVoice.transcribe,
              speak: async (text: string) => {
                spoken.push(text);
                return Buffer.from("mp3");
              },
            },
          }),
      },
    });
    const { alpha } = await boot(app);
    const call = app.calls.start("alpha") as { id: string };
    await app.calls.utterance(call.id, Buffer.from("FAKE:как дела"), "audio/wav");
    await app.agents.kick("alpha");
    app.fake.reply(alpha, "[[topic: general]]\nВсё хорошо. Работаем.");
    await app.supervisor.poll();
    await (app.calls as unknown as CallManager).settled(call.id);
    assert.ok(spoken.includes("Всё хорошо."));
    assert.equal(spoken.some((text) => text.includes("topic")), false);
    await app.calls.agentReply(call.id, "[[topic: x]]\nПрямо в звонок.");
    await (app.calls as unknown as CallManager).settled(call.id);
    assert.equal(spoken.some((text) => text.includes("[[")), false);
    app.calls.end(call.id);
  });

  test("recall prints the last messages of a topic, oldest first, cut at 1500 characters", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    for (let i = 1; i <= 3; i += 1) {
      await app.actions.andreiText("alpha", `вопрос ${i} ${"я".repeat(i === 3 ? 2000 : 0)}`.trim());
      app.fake.reply(alpha, `[[topic: mailing]]\nответ ${i}`);
      await app.supervisor.poll();
    }
    const port = await app.listen();
    const call = async (topic: string, messages?: number) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/cli/recall`, {
        method: "POST",
        headers: { authorization: `Bearer ${app.token}`, "x-crew-thread": alpha, "content-type": "application/json" },
        body: JSON.stringify({ topic, messages }),
      });
      return ((await response.json()) as { text: string }).text;
    };
    const lines = (await call("mailing", 3)).split("\n");
    assert.equal(lines.length, 3);
    assert.equal(lines[0], "Tue 2026-12-01 10:00 · you: ответ 2");
    assert.match(lines[1]!, /^Tue 2026-12-01 10:00 · Andrei: вопрос 3 я+…$/);
    assert.equal(lines[1]!.length, "Tue 2026-12-01 10:00 · Andrei: ".length + 1500);
    assert.equal(lines[2], "Tue 2026-12-01 10:00 · you: ответ 3");
    assert.equal((await call("mailing")).split("\n").length, 6);
    assert.equal(await call("nothing-here"), 'no chat messages filed under "nothing-here"');
  });
});

describe("the cap of three running sub-agents", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  async function three(): Promise<string[]> {
    const ids: string[] = [];
    for (const title of ["Один", "Два", "Три"]) ids.push((await app.subs.start("alpha", { title, brief: "b", task: title.toLowerCase() })).threadId);
    return ids;
  }

  test("a fourth start is queued with an id, starts when a slot frees, and keeps answering to its first id", async () => {
    app = makeApp();
    await boot(app);
    const [one] = await three();
    assert.equal(app.subs.runningCount("alpha"), MAX_RUNNING);
    const queued = await app.subs.start("alpha", { title: "Четыре", brief: "бриф четыре", task: "four" });
    assert.equal(queued.queued, true);
    assert.match(queued.threadId, /^pending-/);
    assert.equal(app.store.sub(queued.threadId)!.state, "queued");
    assert.equal(app.fake.calls.filter((c) => c.kind === "start" && c.input.title === "Четыре").length, 0);
    assert.match(app.subs.subLine(app.store.sub(queued.threadId)!), /· Четыре · queued · queued · task four · \(not started yet\)$/);
    const sent = await app.subs.send("alpha", queued.threadId, "сначала прочитай README");
    assert.equal(sent.delivery, "queued");
    await app.supervisor.poll();
    assert.equal(app.store.sub(queued.threadId)!.state, "queued", "no slot yet");
    app.fake.reply(one!, "готово");
    await app.supervisor.poll();
    const started = app.fake.calls.find((c) => c.kind === "start" && c.input.title === "Четыре");
    assert.ok(started && started.kind === "start");
    assert.match(started.input.message, /## Your brief\n\nбриф четыре\n$/);
    const real = app.store.subs("alpha").find((sub) => sub.title === "Четыре")!;
    assert.notEqual(real.thread_id, queued.threadId);
    assert.equal(real.alias, queued.threadId);
    assert.equal(real.state, "active");
    assert.equal(real.task, "four");
    assert.equal(app.subs.resolve("alpha", queued.threadId).thread_id, real.thread_id);
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, real.thread_id), ["сначала прочитай README"], "queued sends follow the start");
  });

  test("sends to a running sub-agent go at once; sends to an idle one wait while three run and are merged", async () => {
    app = makeApp();
    await boot(app);
    const [one, two, three_] = await three();
    app.fake.reply(three_!, "жду");
    await app.supervisor.poll();
    await app.subs.start("alpha", { title: "Четыре", brief: "b", task: "four" });
    assert.equal(app.subs.runningCount("alpha"), 3);
    assert.deepEqual(await app.subs.send("alpha", one!, "добавь тесты"), { threadId: one!, runId: app.fake.runs(one!).at(-1)!.runId, delivery: "delivered" });
    const first = await app.subs.send("alpha", three_!, "первое");
    const second = await app.subs.send("alpha", three_!, "второе");
    assert.equal(first.delivery, "queued");
    assert.equal(second.delivery, "queued");
    assert.equal(app.subs.statusOf(app.store.sub(three_!)!), "queued");
    assert.equal(sentTo(app, three_!).length, 0);
    app.fake.reply(two!, "готово");
    await app.supervisor.poll();
    assert.deepEqual(sentTo(app, three_!), ["первое\n\nвторое"]);
    assert.equal(app.store.subQueue("alpha").length, 0);
  });

  test("crew sub start and send print what happened", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await three();
    const port = await app.listen();
    const cli = async (command: string, body: object) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/cli/${command}`, {
        method: "POST",
        headers: { authorization: `Bearer ${app.token}`, "x-crew-thread": alpha, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return ((await response.json()) as { text: string }).text;
    };
    const start = await cli("sub/start", { title: "Пятый", brief: "b", task: "five" });
    assert.match(start, /^pending-\S+ queued \(3 sub-agents are running\)$/);
    const id = start.split(" ")[0]!;
    assert.equal(await cli("sub/send", { id, text: "x" }), `queued for ${id} (3 sub-agents are running)`);
    const list = await cli("sub/list", {});
    assert.match(list, new RegExp(`${id} · queued · queued · task five · `));
    const done = await cli("sub/stop", { id });
    assert.match(done, /marked stopped/);
    assert.equal(app.store.subQueue("alpha").length, 0, "stopping a queued sub-agent drops its queue rows");
  });
});

describe("scripts/mark-stale.ts", () => {
  test("marks every agent stale, adding the column on an old store, with a dry run", () => {
    const home = tempDir();
    const store = new Store(join(home, "crew.sqlite"));
    store.ensureAgent("heartbit", "HeartBit");
    store.ensureAgent("rvn", "RVN");
    store.updateAgent("heartbit", { current_thread_id: "t1", prepare_run_id: "r1" });
    store.db.exec("ALTER TABLE agents DROP COLUMN stale");
    store.close();
    const run = (...args: string[]) => spawnSync(process.execPath, ["--no-warnings", join(repoRoot, "scripts", "mark-stale.ts"), ...args], { env: { ...process.env, CREW_HOME: home }, encoding: "utf8" });
    const dry = run("--dry-run");
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /2 agent\(s\) would be marked stale \(dry run, nothing changed\)/);
    const real = run();
    assert.match(real.stdout, /marked 2 agent\(s\) stale/);
    const after = new Store(join(home, "crew.sqlite"));
    assert.equal(after.agent("heartbit")!.stale, 1);
    assert.equal(after.agent("heartbit")!.prepare_run_id, null);
    assert.equal(after.agent("heartbit")!.current_thread_id, "t1");
    assert.equal(after.agent("rvn")!.stale, 1);
    after.close();
    rmSync(home, { recursive: true, force: true });
  });
});
