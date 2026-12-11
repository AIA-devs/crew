import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { repoRoot } from "../server/config.ts";
import { Store } from "../server/store.ts";
import { steeredSubText } from "../server/subagents.ts";
import { CallManager } from "../server/voice/call.ts";
import { boot, fakeVoice, makeApp, sentTo, type TestApp, tempDir, startSub } from "./helpers.ts";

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
    await app.actions.andreiText("alpha", "а теперь?");
    app.fake.reply(alpha, "[[template: none]]\n[[topic: general]]\n(silent)");
    await app.supervisor.poll();
    assert.equal(app.store.recentMessages("alpha", 50).filter((m) => m.role === "agent").length, 0);
  });

  test("control lines before the topic line do not hide it, and no [[…]] line reaches the chat", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "Как рассылка?");
    app.fake.reply(alpha, "[[template: none]]\n[[topic: mailing]]\nВсё отправлено.\n[[status: done]]");
    await app.supervisor.poll();
    const said = app.actions.say("alpha", "[[topic: mailing]]\nСмотрю логи");
    const texts = app.store.recentMessages("alpha", 50).filter((m) => m.kind === "text").map((m) => [m.role, m.body.text, m.topic]);
    assert.deepEqual(texts, [
      ["andrei", "Как рассылка?", "mailing"],
      ["agent", "Всё отправлено.", "mailing"],
      ["agent", "Смотрю логи", null],
    ]);
    assert.equal(said.body.text, "Смотрю логи");
  });

  test("in a call control lines are removed before text-to-speech and from the transcript the call screens caption", async () => {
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
    app.fake.reply(alpha, "[[template: none]]\n[[topic: general]]\nВсё хорошо. Работаем.");
    await app.supervisor.poll();
    await (app.calls as unknown as CallManager).settled(call.id);
    assert.ok(spoken.includes("Всё хорошо."));
    assert.equal(spoken.some((text) => text.includes("topic") || text.includes("template")), false);
    await app.calls.agentReply(call.id, "[[template: none]]\n[[topic: x]]\nПрямо в звонок.");
    await (app.calls as unknown as CallManager).settled(call.id);
    await app.calls.utterance(call.id, Buffer.from("FAKE:а тесты?"), "audio/wav");
    await app.agents.kick("alpha");
    const streamed = app.fake.narrate(alpha, "[[template: none]]\n[[topic: checks]]\nСейчас гляну. Секу", { streaming: true });
    await app.supervisor.pollCalls();
    app.fake.stream(alpha, streamed, "[[template: none]]\n[[topic: checks]]\nСейчас гляну. Секунду.", false);
    app.fake.reply(alpha, null);
    await app.supervisor.pollCalls();
    await (app.calls as unknown as CallManager).settled(call.id);
    assert.ok(spoken.includes("Сейчас гляну."), "a sentence spoken while the text is still written");
    assert.equal(spoken.some((text) => text.includes("[[")), false);
    const agentLines = (transcript: { who: string; text: string }[]) => transcript.filter((line) => line.who === "agent").map((line) => line.text);
    const live = agentLines((app.calls as unknown as CallManager).get(call.id)!.transcript);
    assert.ok(live.some((text) => text.startsWith("Всё хорошо.")) && live.some((text) => text.startsWith("Сейчас гляну.")), JSON.stringify(live));
    assert.equal(live.some((text) => text.includes("[[")), false, JSON.stringify(live));
    app.calls.end(call.id);
    const stored = app.store.findCall(call.id)!.body.transcript as { who: string; text: string }[];
    assert.equal(agentLines(stored).some((text) => text.includes("[[")), false, "the call row in the chat keeps the same clean transcript");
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
    for (const title of ["Один", "Два", "Три"]) ids.push(await startSub(app, "alpha", { title, brief: "b", task: title.toLowerCase() }));
    return ids;
  }

  test("there is no cap: a fourth and a fifth start run at once, and a send to an idle sub-agent goes at once", async () => {
    app = makeApp();
    await boot(app);
    const [, , three_] = await three();
    app.fake.reply(three_!, "жду");
    await app.supervisor.poll();
    await startSub(app, "alpha", { title: "Четыре", brief: "бриф четыре", task: "four" });
    const five = await startSub(app, "alpha", { title: "Пять", brief: "b", task: "five" });
    assert.equal(app.store.sub(five)!.state, "active");
    assert.equal(app.subs.runningCount("alpha"), 4);
    assert.equal(app.fake.calls.filter((c) => c.kind === "start" && ["Четыре", "Пять"].includes(c.input.title)).length, 2);
    const sent = await app.subs.send("alpha", three_!, "продолжай");
    assert.equal(sent.delivery, "delivered");
    assert.deepEqual(sentTo(app, three_!), ["продолжай"]);
    assert.equal(app.store.subQueue("alpha").length, 0);
  });

  test("a sub-agent left queued by an older Crew starts on the next poll, keeps its first id and gets the sends queued for it", async () => {
    app = makeApp();
    await boot(app);
    const [one] = await three();
    const projectRoot = app.store.sub(one!)!.project_root;
    const placeholder = "pending-old1";
    app.store.addSub({ thread_id: placeholder, agent_id: "alpha", title: "Четыре", project_root: projectRoot, branch: null, link: "", model: "claude-opus-5-5", state: "queued", task: "four" });
    app.store.enqueueSub("alpha", placeholder, "start", { title: "Четыре", model: "claude-opus-5-5", base: null, branch: null, message: "бриф четыре", task: "four", projectRoot });
    assert.match(app.subs.subLine(app.store.sub(placeholder)!), /· Четыре · queued · starting · task four · \(not started yet\)$/);
    const sent = await app.subs.send("alpha", placeholder, "сначала прочитай README");
    assert.equal(sent.delivery, "queued");
    await app.supervisor.poll();
    await app.subs.idle("alpha");
    const started = app.fake.calls.find((c) => c.kind === "start" && c.input.title === "Четыре");
    assert.ok(started && started.kind === "start");
    const real = app.store.subs("alpha").find((sub) => sub.title === "Четыре")!;
    assert.equal(real.alias, placeholder);
    assert.equal(real.state, "active");
    assert.equal(app.subs.resolve("alpha", placeholder).thread_id, real.thread_id);
    await app.supervisor.poll();
    await app.subs.idle("alpha");
    assert.deepEqual(sentTo(app, real.thread_id), [steeredSubText("сначала прочитай README")], "queued sends follow the start, into its first turn");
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
    const start = await cli("sub/start", { title: "Четвёртый", brief: "b", task: "four" });
    assert.match(start, /^pending-[a-z0-9]{8} starting$/);
    assert.doesNotMatch(start, /queued/);
    await app.subs.idle("alpha");
    const id = app.subs.resolve("alpha", start.split(" ")[0]!).thread_id;
    assert.equal(await cli("sub/send", { id, text: "x" }), `delivered to ${id} into its running turn`);
    app.fake.reply(id, "Готово.");
    assert.equal(await cli("sub/send", { id, text: "дальше" }), `delivered to ${id}`);
    const list = await cli("sub/list", {});
    assert.match(list, new RegExp(`${id} · active · running · task four · .*«Четвёртый»`));
    const done = await cli("sub/stop", { id });
    assert.match(done, /marked stopped/);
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
