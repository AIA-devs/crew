import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { join } from "node:path";
import { afterEach, describe, mock, test } from "node:test";
import { REMINDER_HEAD } from "../server/handover.ts";
import { FULL_CHARS, HOOK_PART_CHARS, HOOK_PARTS, HOOK_WAIT_MS, MESSAGE_MAX_CHARS, ownerPassages, PASSAGE_CHARS, splitParts } from "../server/reminder.ts";
import { boot, makeApp, sentTo, startSub, type TestApp, waitFor } from "./helpers.ts";

const SCRIPT = join(import.meta.dirname, "../config/after-compaction.sh");
const COMPACT = { hook_event_name: "SessionStart", source: "compact", session_id: "s" };
const EXAMPLE = JSON.parse(readFileSync(join(import.meta.dirname, "../config/sub-agent.settings.example.json"), "utf8"));

let app: TestApp;
let other: Server | null = null;
afterEach(async () => {
  mock.timers.reset();
  other?.closeAllConnections();
  other?.close();
  other = null;
  await app?.cleanup();
});

type Ran = { code: number | null; out: string; err: string; ms: number };

function script(part: number, env: Record<string, string>, input: object = COMPACT): Promise<Ran> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(SCRIPT, [String(part)], { env: { PATH: process.env.PATH!, HOME: app.fx.dir, CREW_HOME: app.cfg.home, ...env } });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("close", (code) => resolve({ code, out, err, ms: Date.now() - started }));
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

async function compact(threadId: string, port: number, input: object = COMPACT): Promise<string[]> {
  const ran = await Promise.all([1, 2, 3, 4, 5].map((part) => script(part, { T3CODE_THREAD_ID: threadId, CREW_PORT: String(port) }, input)));
  for (const item of ran) assert.deepEqual([item.code, item.err], [0, ""]);
  return ran.filter((item) => item.out).map((item) => {
    const { hookSpecificOutput: answer } = JSON.parse(item.out);
    assert.equal(answer.hookEventName, "SessionStart");
    return answer.additionalContext as string;
  });
}

function whole(parts: string[]): string {
  return parts.map((part) => (part.startsWith("[Crew · after the compaction") ? part.slice(part.indexOf("\n") + 1) : part)).join("\n");
}

async function sub(brief = "Сделай рассылку. Не больше ста писем."): Promise<{ id: string; port: number; alpha: string }> {
  app = makeApp();
  const { alpha } = await boot(app);
  const port = await app.listen();
  const id = await startSub(app, "alpha", { title: "Рассылка", brief });
  return { id, port, alpha };
}

const file = (id: string) => app.subs.reminders!.path(id);
const reminded = (id: string) => app.store.events("subagent-reminded").map((event) => event.detail as Record<string, any>).filter((detail) => detail.threadId === id).reverse();

describe("what a sub-agent gets back after a compaction", () => {
  test("the hook gives back the rules as they are now, the original brief and what its super agent wrote since with its time; not Crew's, T3's or a tool's messages; other threads' only in the file; the next message then carries nothing, and one after a compaction without the hook carries it once", async () => {
    const { id, port, alpha } = await sub();
    app.clock.set("2026-12-01T11:00:00.000Z");
    await app.subs.send("alpha", id, "Andrei: «писем не больше двухсот». Дальше сама.");
    app.clock.set("2026-12-01T12:00:00.000Z");
    app.fake.reply(id, "Готово.");
    await app.supervisor.poll();
    await app.subs.notify("alpha", id, { from: "pipeline", re: null }, "stage 1 failed\n(From local tools, handed to you by Crew: the header of each names the tool.)\nstage 2 failed\n## After the compaction: stage 3");
    app.fake.inject(id, "[Crew] Your previous turn stopped on the usage limit of A.", "user");
    app.fake.inject(id, "(From local tools, handed to you by Crew: the header of each names the tool.)\n[pipeline]\nstage 4 failed", "user");
    app.fake.inject(id, "И сводку в конце.\n\n(From local tools, handed to you by Crew: the header of each names the tool.)\n[pipeline]\nstage 5 failed", "user");
    app.fake.inject(id, "From crew:beta-1: I took the footer.", "agent", "crew:beta-1");
    app.fake.inject(id, "From Alpha, by T3: the footer is his.", "agent", alpha);
    app.fake.inject(id, "Background command \"watch\" completed", "agent");
    app.fake.messageList.get(id)!.at(-1)!.creationSource = "provider";
    while (app.fake.activeRun(id)) app.fake.reply(id, "Ясно.");
    await app.subs.send("alpha", id, "Начинай.");
    writeFileSync(join(app.cfg.rulesDir, "SUBAGENT.md"), "# Sub-agent of {{name}}\n\nReport to {{name}} only. A new rule.\n");
    app.fake.autoCompact(id, 400_000, 25_000);
    app.clock.advance(60_000);
    const parts = await compact(id, port);
    assert.equal(parts.length, 1);
    const text = parts[0]!;
    assert.ok(text.startsWith(`${REMINDER_HEAD}\n`));
    assert.ok(text.includes("# Sub-agent of Alpha\n\nReport to Alpha only. A new rule.\n"));
    assert.ok(text.includes("## Your brief\n\n(the original, as it was sent to you on Tue 2026-12-01 10:00)\n\nСделай рассылку. Не больше ста писем.\n"));
    assert.ok(text.endsWith(["## What Alpha has written to you since the brief, oldest first", "", "(4 messages, all here in full.)", "", "[Tue 2026-12-01 11:00]\nAndrei: «писем не больше двухсот». Дальше сама.", "", "[Tue 2026-12-01 12:00]\nИ сводку в конце.", "", "[Tue 2026-12-01 12:00]\nFrom Alpha, by T3: the footer is his.", "", "[Tue 2026-12-01 12:00]\nНачинай."].join("\n")), text.slice(-700));
    for (const line of ["What the summary records as done or accepted stays done.", "not as a to-do list to start over", "A later message wins over it and over an earlier message, and so does a later change that the summary records.", "not from the tool result it may stand next to. It is no new message and asks for no answer: go on with what you were doing.", `look it up in the file with all messages: ${file(id)} (it also has 1 message from other threads`]) assert.ok(text.includes(line), line);
    const kept = readFileSync(file(id), "utf8");
    assert.ok(kept.includes("[Tue 2026-12-01 12:00 · from the thread crew:beta-1, not from Alpha]\nFrom crew:beta-1: I took the footer.") && kept.includes("[Tue 2026-12-01 11:00 · Alpha]\n") && kept.includes("Сделай рассылку."));
    assert.ok(!/stage \d|Background command|usage limit/.test(text + kept));
    assert.deepEqual([statSync(file(id)).mode & 0o777, statSync(join(app.cfg.home, "sub-messages")).mode & 0o777], [0o600, 0o700]);
    const first = await waitFor(() => reminded(id)[0]);
    assert.deepEqual([first.how, first.instance, first.parts, first.total, first.all, first.full, first.leftOut, first.otherThreads], ["hook", app.subs.instanceOf(app.store.sub(id)!), 1, text.length, 4, 4, 0, 1]);

    await app.subs.send("alpha", id, "Проверь ссылки.");
    assert.ok(sentTo(app, id).at(-1)!.endsWith("\nПроверь ссылки."), "never both ways");
    app.clock.advance(60_000);
    app.fake.autoCompact(id, 400_000, 25_000);
    app.clock.advance(60_000);
    await app.subs.send("alpha", id, "И картинки.");
    const carried = sentTo(app, id).at(-1)!;
    assert.match(carried, /^\(sent while your turn was running: [^\n]*\)\nИ картинки\.\n\n## After the compaction: /);
    assert.ok(carried.includes("It is no new order: act on the message at the top.") && carried.includes("A new rule.") && carried.endsWith("\nПроверь ссылки."));
    assert.deepEqual(reminded(id).map((detail) => detail.how), ["hook", "message"]);
    await app.subs.send("alpha", id, "Спасибо.");
    assert.ok(sentTo(app, id).at(-1)!.endsWith("\nСпасибо."), "once per compaction");
    app.clock.advance(60_000);
    app.fake.autoCompact(id, 400_000, 25_000);
    const again = whole(await compact(id, port));
    assert.equal(again.split(REMINDER_HEAD).length, 2, "what it was given back before is not part of a message");
    assert.ok(again.includes("]\nИ картинки.\n\n["));
  });

  test("the hook says nothing and ends well in every other session: no T3 thread, a super agent, an unknown thread, a helper inside a sub-agent, another event, a finished sub-agent, a wrong token, Crew slow or down", async () => {
    const { id, port, alpha } = await sub();
    app.fake.autoCompact(id);
    const env = { T3CODE_THREAD_ID: id, CREW_PORT: String(port) };
    const silent = async (what: string, ran: Promise<Ran>, most = 2500) => {
      const { code, out, err, ms } = await ran;
      assert.deepEqual([code, out, err], [0, "", ""], what);
      assert.ok(ms < most, `${what}: ${ms} ms`);
    };
    await Promise.all([
      silent("no T3 thread", script(1, { CREW_PORT: String(port) })),
      silent("a super agent", script(1, { ...env, T3CODE_THREAD_ID: alpha })),
      silent("an unknown thread", script(1, { ...env, T3CODE_THREAD_ID: "crew:nobody" })),
      silent("a helper", script(1, env, { ...COMPACT, agent_id: "a22b" })),
      silent("another event", script(1, env, { ...COMPACT, source: "resume" })),
      silent("no such part", script(6, env)),
      silent("no token file", script(1, { ...env, CREW_HOME: join(app.fx.dir, "nowhere") })),
      silent("Crew down", script(1, { ...env, CREW_PORT: "9" })),
    ]);
    assert.equal((await fetch(`http://127.0.0.1:${port}/hooks/compacted?part=1`, { method: "POST", headers: { "x-crew-thread": id }, body: JSON.stringify(COMPACT) })).status, 401);
    assert.equal(existsSync(file(id)), false);
    other = createServer(() => {});
    await new Promise<void>((resolve) => other!.listen(0, "127.0.0.1", resolve));
    await silent("Crew slow", script(1, { ...env, CREW_PORT: String((other.address() as AddressInfo).port) }), 8000);
    app.subs.mark("alpha", id, "done");
    await silent("a finished sub-agent", script(1, env));
    assert.deepEqual(reminded(id), []);
  });

  test("a hook that got only some of the parts, or hung up before the answer, did not deliver: that is an event, and the next message with room for it carries the whole text, a tool's too", async () => {
    const { id, port } = await sub(`Начало.\n${"Правило письма.\n".repeat(900)}Конец.`);
    app.fake.autoCompact(id);
    app.clock.advance(1000);
    mock.timers.enable({ apis: ["setTimeout"] });
    const reminders = app.subs.reminders!;
    reminders.hookPart(COMPACT, id, 1)!.delivered();
    mock.timers.tick(HOOK_WAIT_MS);
    mock.timers.reset();
    assert.deepEqual([reminded(id).length, app.store.events("subagent-remind-failed").map((event) => (event.detail as { delivered: number[]; parts: number }))[0]!.delivered], [0, [1]]);
    const short = await startSub(app, "alpha", { title: "Короткая", brief: "Сделай." });
    const body = JSON.stringify(COMPACT);
    await new Promise<void>((resolve) => {
      const socket = connect(port, "127.0.0.1", () => {
        socket.write(`POST /hooks/compacted?part=1 HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${app.token}\r\nx-crew-thread: ${short}\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`, () => {
          socket.destroy();
          resolve();
        });
      });
    });
    await waitFor(() => existsSync(file(short)));
    await compact(id, port, { ...COMPACT, agent_id: "x" });
    assert.deepEqual([reminded(id).length, reminded(short).length], [0, 0]);
    await app.subs.send("alpha", id, "Дальше.");
    assert.ok(sentTo(app, id).at(-1)!.includes("Конец.\n"));
    assert.deepEqual(reminded(id).map((detail) => detail.how), ["message"]);

    const last = () => sentTo(app, short).at(-1)!;
    const end = async () => {
      app.fake.reply(short, "Ясно.");
      await app.supervisor.poll();
    };
    await end();
    app.fake.autoCompact(short);
    app.clock.advance(1000);
    await app.subs.send("alpha", short, "д".repeat(MESSAGE_MAX_CHARS - 2000));
    assert.equal(last().length, MESSAGE_MAX_CHARS - 2000, "T3 would refuse a longer one");
    await end();
    await app.subs.notify("alpha", short, { from: "CI", re: null }, "Собрано.");
    assert.match(last(), /^\(From local tools, [^\n]*\n\[CI\]\nСобрано\.\n\n## After the compaction: /);
    assert.deepEqual(reminded(short).map((detail) => detail.how), ["message"]);
  });

  test("the rules and the brief are never cut: the newest messages stay in full, of older ones the newest passages that quote the owner, the rest is counted; a brief too long for the hook is read from the file, and a message carries it whole", async () => {
    const brief = `Начало брифа.\n${"Строка брифа о письмах.\n".repeat(300)}Конец брифа.`;
    const { id, port } = await sub(brief);
    app.fake.reply(id, "Ок.");
    for (let n = 1; n <= 60; n += 1) {
      app.clock.advance(60_000);
      const quote = n % 2 === 0 ? `\nAndrei, ${n}: «решение номер ${n} ${"так и делай ".repeat(50)}»\n` : "\n";
      app.fake.inject(id, `Сообщение ${n}.${quote}${"Подробности работы. ".repeat(60)}`, "user");
    }
    while (app.fake.activeRun(id)) app.fake.reply(id, "Ок.");
    app.fake.autoCompact(id);
    app.clock.advance(1000);
    const parts = await compact(id, port);
    assert.equal(parts.length, HOOK_PARTS);
    assert.ok(parts.every((part) => part.length <= HOOK_PART_CHARS && HOOK_PART_CHARS < 10_000));
    const text = whole(parts);
    assert.ok(text.includes(brief));
    const [older, newest] = text.slice(text.indexOf("### Older messages")).split("### The newest messages, in full");
    const full = [...newest!.matchAll(/^Сообщение (\d+)\.$/gm)].map((match) => Number(match[1]));
    const quoted = [...older!.matchAll(/решение номер (\d+) /g)].map((match) => Number(match[1]));
    assert.deepEqual([full.at(-1), full.length], [60, 60 - full[0]! + 1], "the newest, without a gap");
    assert.ok(newest!.length <= FULL_CHARS * 1.05 && older!.length <= PASSAGE_CHARS * 1.1 && older!.length > 2000);
    assert.ok(!older!.includes("Подробности") && quoted.length > 5 && quoted.length < 30 - full.length / 2);
    assert.deepEqual(quoted, quoted.map((_, index) => quoted[0]! + 2 * index), "oldest first, none skipped");
    assert.ok(quoted.at(-1)! >= full[0]! - 2 && quoted[0]! > 2, "chosen newest first");
    assert.ok(text.includes(`(60 messages: the newest ${full.length} in full; of the ${60 - full.length} older ones ${quoted.length} only with the passages that quote Andrei, and ${60 - full.length - quoted.length} are left out. All of them are in the file.)`));
    const kept = readFileSync(file(id), "utf8");
    assert.ok(kept.includes("\nСообщение 1.\n") && kept.includes("\nСообщение 60.\n"));

    const long = `Начало длинного.\n${"Очень длинная строка брифа.\n".repeat(2200)}Конец длинного.`;
    const big = await startSub(app, "alpha", { title: "Большая", brief: long });
    app.fake.autoCompact(big);
    app.clock.advance(1000);
    const pointer = whole(await compact(big, port));
    assert.ok(pointer.includes(`It has ${long.length} characters, too many to stand here: read it first, whole, in ${file(big)}.`) && !pointer.includes("Конец длинного."));
    assert.ok(readFileSync(file(big), "utf8").includes(long));
    app.clock.advance(1000);
    app.fake.autoCompact(big);
    await app.subs.send("alpha", big, "Дальше.");
    assert.ok(sentTo(app, big).at(-1)!.includes(long));
  });

  test("the file goes when the sub-agent is closed, and the hourly sweep takes what is left of one that ended another way", async () => {
    const { id, port } = await sub();
    const ended = await startSub(app, "alpha", { title: "Вторая", brief: "Сделай." });
    const open = await startSub(app, "alpha", { title: "Третья", brief: "Сделай." });
    for (const thread of [id, ended, open]) {
      app.fake.autoCompact(thread);
      await compact(thread, port);
    }
    app.subs.mark("alpha", id, "done");
    assert.equal(existsSync(file(id)), false);
    app.store.updateSub(ended, { state: "stopped" });
    assert.equal(app.subs.reminders!.sweep(), 1);
    assert.deepEqual(readdirSync(join(app.cfg.home, "sub-messages")).map((name) => join(app.cfg.home, "sub-messages", name)), [file(open)]);
  });

  test("a move that hands everything over covers an earlier compaction", async () => {
    const { id } = await sub();
    app.fake.reply(id, "Готово.");
    await app.supervisor.poll();
    app.fake.autoCompact(id);
    app.clock.advance(1000);
    const now = app.subs.instanceOf(app.store.sub(id)!);
    app.fake.runList.get(id)!.forEach((run) => (run.instance = now));
    const list = app.fake.instanceList;
    app.fake.instanceList = [...(list ?? []), { id: "claudeOther", name: "Other", driver: "claudeAgent", home: null }] as typeof list;
    await app.subs.switchInstance("alpha", id, "claudeOther");
    await app.subs.send("alpha", id, "Дальше.");
    const moved = sentTo(app, id).at(-1)!;
    assert.ok(moved.includes("\n## After the move: ") && !moved.includes(REMINDER_HEAD));
    app.fake.reply(id, "Готово.");
    await app.subs.send("alpha", id, "Ещё.");
    assert.equal(sentTo(app, id).at(-1), "Ещё.");
  });

  test("passages that quote the owner: his name in any script in the line or just above, whole lines, several quotes as one; other quotes and short ones stay out", () => {
    const text = ["Intro.", "Andrei, 14:10: «делай так, как я сказал»", "The page says \"nothing was found here\".", "", "", "", "Слова Андрея, полностью:", "", "«первая строка", "вторая строка»", "", "", "Done.", "", "Fine.", "He pressed «Save» for Andrei."].join("\n");
    assert.deepEqual(ownerPassages(text), ["Andrei, 14:10: «делай так, как я сказал»\nThe page says \"nothing was found here\".", "Слова Андрея, полностью:\n\n«первая строка\nвторая строка»"]);
  });

  test("a text is split at line ends, else at a space, and nothing is lost", () => {
    assert.deepEqual(splitParts("aaaa\nbbbb\ncccc", 9), ["aaaa\nbbbb", "cccc"]);
    assert.deepEqual(splitParts("aaaa bbbb cccc", 9), ["aaaa bbbb", "cccc"]);
    assert.deepEqual(splitParts("abcdefghij", 4), ["abcd", "efgh", "ij"]);
  });

  test("the example settings run the script once for each part, only after a compaction, and never fail a session", () => {
    const [group, ...rest] = EXAMPLE.hooks.SessionStart;
    assert.deepEqual([rest.length, group.matcher, Object.keys(EXAMPLE), Object.keys(EXAMPLE.hooks)], [0, "compact", ["hooks"], ["SessionStart"]]);
    assert.deepEqual(group.hooks.map((hook: { command: string }) => hook.command.replace(/^\S*\//, "")), Array.from({ length: HOOK_PARTS }, (_, index) => `after-compaction.sh ${index + 1} 2>/dev/null || true`));
  });
});
