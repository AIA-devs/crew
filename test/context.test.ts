import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { memoryText, renderSections } from "../server/agents.ts";
import { repoRoot } from "../server/config.ts";
import { type ContextInput, decideContext, sizeLimit } from "../server/context.ts";
import { CREW_MESSAGES, formatStamp, inQuietHours, parseTopic, setOwnerName, stampHeader, stripControl } from "../server/protocol.ts";
import { repositoryNow } from "../server/repo.ts";
import { T3_CODE, TALIA } from "../server/t3/host.ts";
import { boot, BOOT_INPUT, Clock, fixture, makeApp, sentTo, type TestApp, unstamp, userMessages, startSub } from "./helpers.ts";

const MIN = 60_000;
const CALL_LINE = "(Live call. Answer in one short spoken sentence, two at most, in the language he used. Do not repeat yourself or his words. No markdown, lists, code or links. Before any tool, first one short sentence of what you do. When he says goodbye and nothing is left open, say a short goodbye and put [[hangup]] on its own last line.)";
const HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-01T10:00:00.000Z");

const base: ContextInput = {
  now: T0,
  hasThread: true,
  stale: false,
  threadGone: null,
  prepareRunId: null,
  prepareRunStatus: null,
  prepareRunRequestedAt: null,
  prepareReason: null,
  runActive: false,
  unprocessed: false,
  queued: false,
  callActive: false,
  lastAndreiAt: null,
  resetRequested: false,
  resetReason: null,
  lastTwoFailed: false,
  contextUsed: 60_000,
  background: false,
  cacheExpiresAt: T0 + HOUR,
  lastRealTurnAt: T0,
  lastRunCompletedAt: T0,
  quiet: false,
  capTokens: 180_000,
  hardCapTokens: 500_000,
  capPauseMs: 0,
  idleDropTokens: 100_000,
  keepWarmMs: 3 * HOUR,
  keepAliveEveryMs: 50 * MIN,
};

describe("decideContext", () => {
  test("nothing without a usable thread: no bootstrap without an input", () => {
    assert.deepEqual(decideContext({ ...base, hasThread: false }), { action: "none" });
    assert.deepEqual(decideContext({ ...base, stale: true, contextUsed: 900_000 }), { action: "none" });
  });

  test("a gone thread is dropped at once, ahead of the guards", () => {
    assert.deepEqual(decideContext({ ...base, threadGone: "thread archived", runActive: true, callActive: true, lastAndreiAt: T0 }), { action: "stale", reason: "thread archived" });
  });

  test("while a checkpoint runs nothing else happens; when it has ended the context is dropped", () => {
    assert.deepEqual(decideContext({ ...base, prepareRunId: "r", prepareRunStatus: "running", contextUsed: 900_000 }), { action: "none" });
    assert.deepEqual(decideContext({ ...base, prepareRunId: "r", prepareRunStatus: "failed", prepareReason: "cold and large" }), { action: "stale", reason: "cold and large" });
    assert.deepEqual(decideContext({ ...base, prepareRunId: "r", prepareRunStatus: "running", prepareRunRequestedAt: T0 - 19 * MIN }), { action: "none" });
    assert.deepEqual(decideContext({ ...base, prepareRunId: "r", prepareRunStatus: "running", prepareRunRequestedAt: T0 - 20 * MIN }), { action: "stale", reason: "checkpoint took too long" }, "held inputs are never stuck behind a hung checkpoint");
  });

  test("guards: active run, unprocessed run, queued input, active call, Andrei within 2 minutes", () => {
    const urgent = { ...base, resetRequested: true, resetReason: "confused" };
    for (const guard of [{ runActive: true }, { unprocessed: true }, { queued: true }, { callActive: true }, { lastAndreiAt: T0 - 119_000 }]) {
      assert.deepEqual(decideContext({ ...urgent, ...guard }), { action: "none" }, JSON.stringify(guard));
      assert.deepEqual(decideContext({ ...base, contextUsed: 200_000, ...guard }), { action: "none" }, JSON.stringify(guard));
    }
    assert.deepEqual(decideContext({ ...urgent, lastAndreiAt: T0 - 121_000 }), { action: "stale", reason: "confused" });
  });

  test("reset and two failures drop without a checkpoint; the size cap prepares first, even while warm", () => {
    assert.deepEqual(decideContext({ ...base, resetRequested: true, resetReason: "topic mixed up" }), { action: "stale", reason: "topic mixed up" });
    assert.deepEqual(decideContext({ ...base, lastTwoFailed: true }), { action: "stale", reason: "two failed runs in a row" });
    assert.deepEqual(decideContext({ ...base, lastTwoFailed: true, limitPaused: true }), { action: "none" }, "turns stopped by Claude's usage limit wait for the reset, the context stays");
    assert.deepEqual(decideContext({ ...base, prepareRunId: "r", prepareRunStatus: "failed", prepareRunRequestedAt: T0, limitPaused: true }), { action: "none" }, "a checkpoint the limit stopped is finished after the reset, not dropped");
    assert.deepEqual(decideContext({ ...base, contextUsed: 180_000 }), { action: "prepare" });
    assert.deepEqual(decideContext({ ...base, contextUsed: 179_999 }), { action: "none" });
  });

  test("the way back to a subscription with room again: a checkpoint while the cache lives, else a plain drop, behind the same guards; a move that waits for the next message leaves the context alone", () => {
    const back = { ...base, moveBack: "moved back from b to a" };
    assert.deepEqual(decideContext(back), { action: "checkpoint", reason: "moved back from b to a" });
    assert.deepEqual(decideContext({ ...back, now: T0 + 61 * MIN }), { action: "stale", reason: "moved back from b to a, cache already expired" });
    assert.deepEqual(decideContext({ ...back, cacheExpiresAt: null }), { action: "stale", reason: "moved back from b to a, cache already expired" });
    for (const guard of [{ runActive: true }, { unprocessed: true }, { queued: true }, { callActive: true }, { limitPaused: true }, { lastAndreiAt: T0 - 119_000 }]) assert.deepEqual(decideContext({ ...back, ...guard }), { action: "none" }, JSON.stringify(guard));
    for (const state of [{ contextUsed: 900_000 }, { now: T0 + 50 * MIN }, { now: T0 + 500 * MIN, contextUsed: 150_000 }]) assert.deepEqual(decideContext({ ...base, ...state, moveWaits: true }), { action: "none" }, "nothing is spent on a subscription without room");
  });

  test("keep-alive every 50 minutes for 3 hours after the last real turn, never in quiet hours or on a dead cache", () => {
    assert.deepEqual(decideContext({ ...base, now: T0 + 49 * MIN }), { action: "none" });
    assert.deepEqual(decideContext({ ...base, now: T0 + 50 * MIN }), { action: "keepalive" });
    assert.deepEqual(decideContext({ ...base, now: T0 + 120 * MIN, lastRunCompletedAt: T0 + 100 * MIN, cacheExpiresAt: T0 + 160 * MIN }), { action: "none" });
    assert.deepEqual(decideContext({ ...base, now: T0 + 150 * MIN, lastRunCompletedAt: T0 + 100 * MIN, cacheExpiresAt: T0 + 160 * MIN }), { action: "keepalive" });
    assert.deepEqual(decideContext({ ...base, now: T0 + 50 * MIN, quiet: true }), { action: "none" });
    assert.deepEqual(decideContext({ ...base, now: T0 + 50 * MIN, cacheExpiresAt: T0 + 40 * MIN }), { action: "none" });
    assert.deepEqual(decideContext({ ...base, now: T0 + 3 * HOUR, lastRunCompletedAt: T0 + 150 * MIN, cacheExpiresAt: T0 + 210 * MIN }), { action: "none" }, "the window has closed");
  });

  test("after the window: small contexts stay, large ones get a checkpoint 10 minutes before the cache dies, or are dropped if it is dead", () => {
    const cold = { ...base, now: T0 + 200 * MIN, lastRunCompletedAt: T0 + 150 * MIN, cacheExpiresAt: T0 + 210 * MIN };
    assert.deepEqual(decideContext({ ...cold, contextUsed: 99_999 }), { action: "none" });
    assert.deepEqual(decideContext({ ...cold, contextUsed: 100_000 }), { action: "checkpoint", reason: "cold and large" });
    assert.deepEqual(decideContext({ ...cold, contextUsed: 100_000, now: T0 + 199 * MIN }), { action: "none" });
    assert.deepEqual(decideContext({ ...cold, contextUsed: 100_000, now: T0 + 211 * MIN }), { action: "stale", reason: "cold and large, cache already expired" });
    assert.deepEqual(decideContext({ ...cold, contextUsed: 150_000, lastRealTurnAt: null, lastRunCompletedAt: T0 }), { action: "checkpoint", reason: "cold and large" }, "falls back to the last run when the turn time is unknown");
    assert.deepEqual(decideContext({ ...cold, contextUsed: 150_000, lastRealTurnAt: null }), { action: "keepalive" }, "a recent last run keeps it warm");
  });

  test("a long-context agent past the cap is cut only after a long pause of his, or at the hard cap; every other agent at the cap", () => {
    const over = { ...base, contextUsed: 320_000, capTokens: 300_000, idleDropTokens: 200_000, capPauseMs: HOUR };
    assert.deepEqual(decideContext({ ...over, lastAndreiAt: T0 - 30 * MIN }), { action: "none" }, "he is still around");
    assert.deepEqual(decideContext({ ...over, lastAndreiAt: T0 - 59 * MIN, now: T0 + 50 * MIN, lastRunCompletedAt: T0 }), { action: "prepare" });
    assert.deepEqual(decideContext({ ...over, lastAndreiAt: T0 - HOUR }), { action: "prepare" });
    assert.deepEqual(decideContext({ ...over, lastAndreiAt: T0 - 3 * MIN, contextUsed: 500_000 }), { action: "prepare" }, "the hard cap does not wait");
    assert.deepEqual(decideContext({ ...over, lastAndreiAt: T0 - MIN, contextUsed: 500_000 }), { action: "none" }, "but never within two minutes of his message");
    assert.deepEqual(decideContext({ ...over, capPauseMs: 0, lastAndreiAt: T0 - 3 * MIN }), { action: "prepare" }, "an agent that is not on the list");
  });

  test("a context whose background work still runs is not cut for size or age, for at most 4 hours after its last turn and never past the hard cap", () => {
    const working = { ...base, background: true, contextUsed: 320_000, capTokens: 300_000, idleDropTokens: 200_000 };
    assert.deepEqual(decideContext(working), { action: "none" });
    assert.deepEqual(decideContext({ ...working, contextUsed: 510_000 }), { action: "prepare" });
    const cold = { ...working, contextUsed: 250_000, now: T0 + 210 * MIN, cacheExpiresAt: T0 + 60 * MIN };
    assert.deepEqual(decideContext(cold), { action: "none" });
    assert.deepEqual(decideContext({ ...cold, background: false }), { action: "stale", reason: "cold and large, cache already expired" });
    assert.deepEqual(decideContext({ ...cold, now: T0 + 4 * HOUR }), { action: "stale", reason: "cold and large, cache already expired" }, "a task that never ends does not hold it for ever");
    assert.deepEqual(decideContext({ ...working, resetRequested: true, resetReason: "confused" }), { action: "stale", reason: "confused" }, "crew reset does not wait");
  });

  test("a context Claude Code compacted is dropped whatever its size, behind the guards, and waits for background work like the others", () => {
    const compacted = { ...base, compacted: true, contextUsed: 9000 };
    assert.deepEqual(decideContext(compacted), { action: "stale", reason: "compacted by Claude Code" });
    for (const guard of [{ runActive: true }, { queued: true }, { callActive: true }, { lastAndreiAt: T0 - MIN }]) assert.deepEqual(decideContext({ ...compacted, ...guard }), { action: "none" }, JSON.stringify(guard));
    assert.deepEqual(decideContext({ ...compacted, background: true }), { action: "none" });
    assert.deepEqual(decideContext({ ...compacted, background: true, now: T0 + 4 * HOUR }), { action: "stale", reason: "compacted by Claude Code" });
  });

  test("the largest size stays below the point where Claude Code compacts: its window less about 33 000, whichever of the instance's and the model's window is smaller", () => {
    assert.deepEqual([sizeLimit(null, 1_000_000), sizeLimit(null, null), sizeLimit(400_000, 1_000_000), sizeLimit(537_000, 1_000_000), sizeLimit(null, 200_000)], [330_000, 330_000, 363_000, 500_000, 130_000]);
  });
});

describe("protocol helpers", () => {
  test("rules sections: {{#flag}} keeps its text when the flag is set, {{^flag}} when it is not, nested ones too; an unknown flag stays as written", () => {
    const text = "A\n\n{{^me}}\n## B\n\n{{#other}}\n- tell other\n{{/other}}\n{{^other}}\n- tell owner\n{{/other}}\n- always\n{{/me}}\n\n## C {{#other}}inline{{/other}}\n{{#typo}}\nkept\n{{/typo}}\n";
    assert.equal(renderSections(text, { me: false, other: true }), "A\n\n## B\n\n- tell other\n- always\n\n## C inline\n{{#typo}}\nkept\n{{/typo}}\n");
    assert.equal(renderSections(text, { me: false, other: false }), "A\n\n## B\n\n- tell owner\n- always\n\n## C \n{{#typo}}\nkept\n{{/typo}}\n");
    assert.equal(renderSections(text, { me: true, other: false }), "A\n\n## C \n{{#typo}}\nkept\n{{/typo}}\n");
    assert.equal(renderSections("no sections {{name}}\n\n\n", { me: true }), "no sections {{name}}\n\n\n");
  });

  test("time stamps are EEE yyyy-MM-dd HH:mm in the configured zone", () => {
    assert.equal(formatStamp(new Date("2026-12-01T09:14:00.000Z"), "UTC"), "Tue 2026-12-01 09:14");
    assert.equal(formatStamp(new Date("2026-12-01T22:30:00.000Z"), "Europe/Minsk"), "Wed 2026-12-02 01:30");
  });

  test("header lines of the owner, sub-agents and the watchdog get the stamp as their last field, once", () => {
    const stamp = "Tue 2026-12-01 09:14";
    setOwnerName("Vanya");
    assert.equal(stampHeader("[Vanya · text]\nпривет", stamp), "[Vanya · text · Tue 2026-12-01 09:14]\nпривет");
    assert.equal(stampHeader("[Andrei · text]\nпривет", stamp), "[Andrei · text]\nпривет");
    setOwnerName("Andrei");
    assert.equal(stampHeader("[Andrei · text]\nпривет", stamp), "[Andrei · text · Tue 2026-12-01 09:14]\nпривет");
    assert.equal(stampHeader("[Andrei · answer · question q12 · task «Рассылка»]\nДа", stamp), "[Andrei · answer · question q12 · task «Рассылка» · Tue 2026-12-01 09:14]\nДа");
    assert.equal(stampHeader("[Sub-agent t1 «T» · turn ended · completed]\nok", stamp), "[Sub-agent t1 «T» · turn ended · completed · Tue 2026-12-01 09:14]\nok");
    assert.equal(stampHeader("[Linked thread t2 «vw-1 · T» · turn ended · completed]\nok", stamp), "[Linked thread t2 «vw-1 · T» · turn ended · completed · Tue 2026-12-01 09:14]\nok");
    assert.equal(stampHeader("[Watchdog]\n- x", stamp), "[Watchdog · Tue 2026-12-01 09:14]\n- x");
    assert.equal(stampHeader("[Andrei · call ended]", stamp), "[Andrei · call ended · Tue 2026-12-01 09:14]");
    const once = stampHeader("[Andrei · text]\nx", stamp);
    assert.equal(stampHeader(once, "Wed 2026-12-02 10:00"), once);
    assert.equal(stampHeader("[Crew · keepalive]\nx", stamp), "[Crew · keepalive]\nx");
  });

  test("the topic line is stripped and returned, wherever it stands, and no other control line is left in the text", () => {
    assert.deepEqual(parseTopic("[[topic: mailing-v2]]\nГотово."), { topic: "mailing-v2", text: "Готово." });
    assert.deepEqual(parseTopic("  [[topic:  general ]]  \n\n(silent)\n"), { topic: "general", text: "(silent)" });
    assert.deepEqual(parseTopic("Без темы"), { topic: null, text: "Без темы" });
    assert.deepEqual(parseTopic("[[template: none]]\n[[topic: general]]\nПривет."), { topic: "general", text: "Привет." });
    assert.deepEqual(parseTopic("\n[[Template]]\n[[TOPIC:general]]\r\n[[note: x]]\n(silent)"), { topic: "general", text: "(silent)" });
    assert.deepEqual(parseTopic("Текст\n[[topic: x]]"), { topic: "x", text: "Текст" });
    assert.deepEqual(parseTopic("[[topic: a]]\nОдин\n[[topic: b]]\nДва"), { topic: "a", text: "Один\nДва" });
    assert.deepEqual(parseTopic("[[ topic: a ]]\nОдин\n\n[[status: done]]\n\nДва\n[[ hangup ]]"), { topic: "a", text: "Один\n\nДва\n[[hangup]]" });
    assert.deepEqual(parseTopic("[[topic: a]]\n> [[note: quoted]]"), { topic: "a", text: "> [[note: quoted]]" });
    assert.deepEqual(parseTopic("[[topic: t]]\nПока!\n[[hangup]]"), { topic: "t", text: "Пока!\n[[hangup]]" });
    assert.deepEqual(parseTopic("[[topic: t]]\nСсылка [[topic: x]] в строке и [[wiki]]."), { topic: "t", text: "Ссылка [[topic: x]] в строке и [[wiki]]." });
    assert.deepEqual(parseTopic("[[topic: t]]\nCargo.toml:\n[[bin]]\n[[Страница]]\n[[Big Page]]"), { topic: "t", text: "Cargo.toml:\n[[bin]]\n[[Страница]]\n[[Big Page]]" });
    const fenced = "Пример:\n```\n[[topic: x]]\n[[bin]]\n```\nВсё.";
    assert.deepEqual(parseTopic(`[[topic: t]]\n${fenced}`), { topic: "t", text: fenced });
  });

  test("stripControl leaves no control line in a text and reports [[hangup]]", () => {
    assert.deepEqual(stripControl("[[template: none]]\n[[topic: general]]\nДо связи.\n[[hangup]]"), { text: "До связи.", hangup: true });
    assert.deepEqual(stripControl("[[template: none]]\nПривет."), { text: "Привет.", hangup: false });
  });

  test("quiet hours wrap around midnight in the configured zone", () => {
    const at = (iso: string) => new Date(iso);
    assert.equal(inQuietHours(at("2026-12-01T23:30:00Z"), "23-07", "UTC"), true);
    assert.equal(inQuietHours(at("2026-12-01T06:59:00Z"), "23-07", "UTC"), true);
    assert.equal(inQuietHours(at("2026-12-01T07:00:00Z"), "23-07", "UTC"), false);
    assert.equal(inQuietHours(at("2026-12-01T20:30:00Z"), "23-07", "Europe/Minsk"), true);
    assert.equal(inQuietHours(at("2026-12-01T12:00:00Z"), "", "UTC"), false);
  });
});

describe("new contexts", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("first start creates the memory layout and no thread; nothing starts a context without an input", async () => {
    app = makeApp();
    const memory = join(app.fx.home, "agents", "alpha", "memory");
    assert.equal(readFileSync(join(memory, "memory.md"), "utf8"), "# Memory\n\n## Standing rules\n\n## Facts\n");
    assert.equal(readFileSync(join(memory, "recent.md"), "utf8"), "# Recent\n");
    assert.equal(existsSync(join(memory, "index.md")), false);
    assert.equal(readFileSync(join(memory, "decisions.md"), "utf8"), "# Decisions\n");
    assert.equal(readFileSync(join(memory, "log.md"), "utf8"), "# Log\n");
    assert.ok(existsSync(join(memory, "tasks")) && existsSync(join(memory, "closed")));
    for (const old of ["handoff.md", "tasks.md", "notes.md"]) assert.equal(existsSync(join(memory, old)), false);
    for (let i = 0; i < 5; i += 1) {
      await app.supervisor.poll();
      await app.watchdog.pass();
      app.clock.advance(6 * HOUR);
    }
    assert.equal(app.fake.calls.filter((c) => c.kind === "start").length, 0);
    assert.equal(app.store.agent("alpha")!.current_thread_id, null);
  });

  test("the first input becomes the bootstrap: one turn, its source, its topic, and the reply shown without the topic line", async () => {
    app = makeApp({ env: { CREW_TZ: "Europe/Minsk" } });
    const root = app.agents.config("alpha").projectRoot;
    mkdirSync(root, { recursive: true });
    execFileSync("git", ["-C", root, "init", "-q", "-b", "main"]);
    execFileSync("git", ["-C", root, "remote", "add", "origin", "https://bot:s3cret@github.com/acme/alpha.git"]);
    app.actions.ask("alpha", { task: "Рассылка", context: "", question: "Шлём в пятницу?", recommendation: "Да", ifNoAnswer: "" });
    await app.actions.andreiText("alpha", "Что с рассылкой?");
    const thread = app.store.agent("alpha")!.current_thread_id!;
    assert.ok(thread);
    assert.equal(app.fake.calls.filter((c) => c.kind === "start").length, 1);
    assert.deepEqual(app.fake.sentTo(thread), [], "no separate send");
    const first = app.fake.userMessages(thread)[0]!;
    assert.match(first, /^\[Crew · new context · Tue 2026-12-01 13:00\]\n# You are Alpha/);
    assert.match(first, /\n## memory\.md, as it is now\n# Memory\n\n## Standing rules\n\n## Facts\n## recent\.md, as it is now [^\n]*\n# Recent\n## Your open tasks [^\n]*\n\(none\)\n/);
    assert.match(first, /\n## Your repository now\nbranch main · origin https:\/\/github\.com\/acme\/alpha\.git\n## Sub-agents now\n/, "the remote is read from git, not from rules or memory");
    assert.doesNotMatch(first, /s3cret/);
    assert.match(first, /\n## Sub-agents now\n\(none\)\n## Open questions to Andrei\nq\d+ · Рассылка · Шлём в пятницу\?\n## To discuss with Andrei \(your list in Crew\)\n\(empty\)\n## Your reminders and watchers in Crew \(crew later, crew watch\)\n\(none\)\n## Other super agents \(crew tell <id>\)\nbeta · Beta · [^\n]*\/projects\/beta\n## Your conversations with other super agents, last 3 days \(crew reply <id>\)\n\(none\)\n## What reached you since Andrei's last message\n\(nothing\)\n## The last messages of your chat with Andrei\n/);
    assert.ok(first.endsWith("\n\nNow handle this message in this same turn:\n\n[Andrei · text · Tue 2026-12-01 13:00]\nЧто с рассылкой?"));
    assert.doesNotMatch(first, /Old memory files/);
    const run = app.fake.runs(thread)[0]!;
    assert.equal(app.store.send(run.runId)?.source, "andrei-text");
    assert.ok(app.store.recentMessages("alpha", 10).some((m) => m.kind === "notice" && m.body.text === "Context refreshed from memory"));
    app.fake.reply(thread, "[[topic: mailing]]\nВ пятницу, как договорились.");
    await app.supervisor.poll();
    const shown = app.store.recentMessages("alpha", 20).filter((m) => m.kind === "text");
    assert.deepEqual(
      shown.map((m) => [m.role, m.body.text, m.topic]),
      [
        ["andrei", "Что с рассылкой?", "mailing"],
        ["agent", "В пятницу, как договорились.", "mailing"],
      ],
    );
    assert.equal(app.store.agent("alpha")!.last_real_turn_at, run.completedAt ?? app.fake.runs(thread)[0]!.completedAt);
  });

  test("the bootstrap keeps open questions and sub-agents to their budget, and lists the open tasks from their files", async () => {
    app = makeApp();
    const memory = join(app.fx.home, "agents", "alpha", "memory");
    writeFileSync(join(memory, "tasks", "mailing.md"), "# Mailing\n\n## State\n- Waits for his yes. (2026-12-01)\n- Older.\n");
    writeFileSync(join(memory, "tasks", "bare.md"), "# Bare\n");
    for (let i = 1; i <= 12; i += 1) app.actions.ask("alpha", { task: `Задача ${i}`, context: "", question: `Вопрос ${i}?`, recommendation: "Да", ifNoAnswer: "" });
    await app.actions.andreiText("alpha", "привет");
    const first = app.fake.userMessages(app.store.agent("alpha")!.current_thread_id!)[0]!;
    assert.match(first, /\n## Your open tasks \(tasks\/<slug>\.md, with the first line of each State\)\n- bare\n- mailing · Waits for his yes\. \(2026-12-01\)\n/);
    assert.match(first, /\n## Open questions to Andrei\n\(2 older open questions are not shown here; crew status lists them all\)\nq\d+ · Задача 3 · /);
    assert.doesNotMatch(first, /Задача 2 ·/);
    assert.match(first, /Задача 12 · Вопрос 12\?\n## To discuss with Andrei \(your list in Crew\)\n\(empty\)\n## Your reminders and watchers in Crew \(crew later, crew watch\)\n\(none\)\n## Other super agents \(crew tell <id>\)\nbeta · Beta · [^\n]*\/projects\/beta\n## Your conversations with other super agents, last 3 days \(crew reply <id>\)\n\(none\)\n## What reached you/);
  });

  test("memory.md over its budget is still pasted whole with a note; only far beyond it the rest is cut", () => {
    assert.equal(memoryText("memory.md", "# Memory\n- short\n", 100), "# Memory\n- short");
    assert.equal(memoryText("recent.md", " \n", 100), "(recent.md is empty)");
    const lines = (count: number) => Array.from({ length: count }, (_, i) => `- ${i + 1}:${"x".repeat(94)}`).join("\n");
    const over = memoryText("memory.md", lines(250), 20_000);
    assert.match(over, /\n- 250:x+\n\(memory\.md is \d+ characters, over its budget of 20000\. Crew shortens it[^\n]*\)$/);
    const far = memoryText("memory.md", lines(1000), 20_000);
    assert.ok(far.length < 41_000);
    assert.match(far, /The rest is cut here: read the file for it\./);
  });

  test("the repository line covers a folder outside git, a repository without a remote and a detached head", () => {
    const fx = fixture();
    const root = join(fx.dir, "plain");
    mkdirSync(root, { recursive: true });
    assert.equal(repositoryNow(root), "(not a git repository)");
    assert.equal(repositoryNow(join(fx.dir, "missing")), "(not a git repository)");
    execFileSync("git", ["-C", root, "init", "-q", "-b", "dev"]);
    assert.equal(repositoryNow(root), "branch dev · no remote");
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]);
    execFileSync("git", ["-C", root, "checkout", "-q", "--detach"]);
    execFileSync("git", ["-C", root, "remote", "add", "upstream", "git@github.com:acme/up.git"]);
    execFileSync("git", ["-C", root, "remote", "add", "origin", "ssh://git@example.com/acme/alpha.git"]);
    assert.equal(repositoryNow(root), "detached HEAD · origin ssh://example.com/acme/alpha.git · upstream git@github.com:acme/up.git");
  });

  test("the start cost of a new context is recorded once, and one above the budget leaves a notice", async () => {
    app = makeApp();
    await app.actions.andreiText("alpha", "привет");
    const thread = app.store.agent("alpha")!.current_thread_id!;
    await app.supervisor.poll();
    assert.equal(app.store.events("context-start").length, 0, "nothing before the first turn ends");
    app.fake.setTokens(thread, 84_000);
    app.fake.reply(thread, "[[topic: general]]\nпривет");
    await app.supervisor.poll();
    app.fake.setTokens(thread, 90_000);
    await app.supervisor.poll();
    assert.deepEqual(app.store.events("context-start").map((e) => e.detail), [{ threadId: thread, tokens: 84_000, budget: 80_000 }]);
    const notices = app.store.recentMessages("alpha", 20).filter((m) => m.kind === "notice").map((m) => m.body.text);
    assert.ok(notices.includes("Alpha started a new context at 84k tokens, above the 80k budget."), JSON.stringify(notices));
    app.agents.dropContext("alpha", "test");
    await app.actions.andreiText("alpha", "снова");
    const next = app.store.agent("alpha")!.current_thread_id!;
    app.fake.setTokens(next, 55_000);
    app.fake.reply(next, "[[topic: general]]\nок");
    await app.supervisor.poll();
    assert.deepEqual(app.store.events("context-start").map((e) => (e.detail as { tokens: number }).tokens), [55_000, 84_000]);
    assert.equal(app.store.recentMessages("alpha", 40).filter((m) => m.kind === "notice" && String(m.body.text).includes("above the")).length, 1);
  });

  test("a call utterance can be the carried input: it is answered in the bootstrap turn and spoken", async () => {
    app = makeApp();
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\n(he just called you)\nкак дела?"), "audio/wav");
    const thread = app.store.agent("alpha")!.current_thread_id!;
    const first = app.fake.userMessages(thread)[0]!;
    assert.match(first, /Now handle this message in this same turn:\n\n\[Andrei · call · Tue 2026-12-01 10:00\]\n\(he just called you\)\nкак дела\?$/);
    const send = app.store.send(app.fake.runs(thread)[0]!.runId)!;
    assert.deepEqual([send.source, send.call_id], ["andrei-call", call.id]);
    app.fake.reply(thread, "[[topic: general]]\nВсё идёт по плану.");
    await app.supervisor.poll();
    assert.deepEqual(app.stub.replies, [{ callId: call.id, text: "Всё идёт по плану." }]);
  });

  test("an answer to a card and a sub-agent event can be carried too, with their own sources", async () => {
    app = makeApp();
    const card = app.actions.ask("alpha", { task: "Т", context: "", question: "В?", recommendation: "Р", ifNoAnswer: "" });
    await app.actions.answer("alpha", card.body.questionId, "yes");
    const thread = app.store.agent("alpha")!.current_thread_id!;
    assert.equal(app.store.send(app.fake.runs(thread)[0]!.runId)?.source, "answer");
    assert.match(app.fake.userMessages(thread)[0]!, /\[Andrei · answer · question q\d+ · task «Т» · Tue 2026-12-01 10:00\]\nДа — принимаю рекомендацию: Р$/);
    await app.agents.sendToAgent("beta", "[Sub-agent s1 «Отчёт» · turn ended · completed]\nготово", "subagent-event", { summary: "sub-agent s1 «Отчёт» ended a turn: готово" });
    const betaThread = app.store.agent("beta")!.current_thread_id!;
    assert.equal(app.store.send(app.fake.runs(betaThread)[0]!.runId)?.source, "subagent-event");
    assert.match(app.fake.userMessages(betaThread)[0]!, /## What reached you since Andrei's last message\n\(nothing\)\n/, "the carried event is not listed twice");
  });

  test("the bootstrap lists what reached the agent since Andrei's last message, the tail of the chat, and open sub-agents", async () => {
    app = makeApp({ env: { CREW_TAIL: "2" } });
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "первое");
    app.fake.reply(alpha, "[[topic: t1]]\nответ один");
    await app.supervisor.poll();
    await app.actions.andreiText("alpha", "второе");
    app.fake.reply(alpha, "[[topic: t1]]\nответ два");
    await app.supervisor.poll();
    await startSub(app, "alpha", { title: "Рассылка", brief: "b", task: "mailing" });
    const quiet = await startSub(app, "alpha", { title: "Обзор", brief: "b", task: "review" });
    app.fake.reply(quiet, "Готово.");
    await app.supervisor.poll();
    app.fake.reply(alpha, "[[topic: t1]]\n(silent)");
    await app.supervisor.poll();
    app.clock.advance(5 * MIN);
    for (let i = 0; i < 9; i += 1) app.agents.queue("alpha", `[Sub-agent s${i} «S${i}» · turn ended · completed]\nотчёт ${i}`, "subagent-event", { summary: `sub-agent s${i} «S${i}» ended a turn: отчёт ${i}` });
    await app.agents.kick("alpha");
    app.fake.reply(alpha, "[[topic: t1]]\n(silent)");
    await app.supervisor.poll();
    app.agents.dropContext("alpha", "test");
    await app.actions.andreiText("alpha", "третье");
    const fresh = app.store.agent("alpha")!.current_thread_id!;
    const first = app.fake.userMessages(fresh)[0]!;
    const since = first.split("## What reached you since Andrei's last message\n")[1]!.split("\n## ")[0]!.split("\n");
    assert.equal(since.length, 1, "Andrei's newest message came after the events");
    assert.equal(since[0], "(nothing)");
    const tail = first.split("## The last messages of your chat with Andrei\n")[1]!.split("\n\nNow handle")[0]!.split("\n");
    assert.deepEqual(tail, ["Tue 2026-12-01 10:00 · Andrei: второе", "Tue 2026-12-01 10:00 · you: ответ два"]);
    const subs = first.split("## Sub-agents now\n")[1]!.split("\n## ")[0]!.split("\n");
    assert.match(subs.find((line) => line.includes("Обзор"))!, / · active · idle[^·]* · last turn ended Tue 2026-12-01 10:00 · task review · /);
    assert.equal(subs.at(-1), CREW_MESSAGES.idleSubs);
    assert.doesNotMatch(subs.find((line) => line.includes("Рассылка"))!, /last turn ended/);
    assert.match(first, /\n\S+ · Рассылка · active · running · task mailing · on claudeAgent · https:\/\/app\.t3\.codes\//);
    assert.match(first, /\n## Open questions to Andrei\n\(none\)\n## To discuss with Andrei \(your list in Crew\)\n\(empty\)\n## Your reminders and watchers in Crew \(crew later, crew watch\)\n\(none\)\n## Other super agents \(crew tell <id>\)\nbeta · Beta · [^\n]*\/projects\/beta\n## Your conversations with other super agents, last 3 days \(crew reply <id>\)\n\(none\)\n## What reached you/);
    assert.doesNotMatch(first, /asleep/);
  });

  test("the bootstrap carries the list to discuss and, while Andrei sleeps, the sleep line; the rules carry his name and character for the agent", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const pay = app.agents.addAgenda("alpha", "Оплата: два варианта", "pay").item;
    const release = app.agents.addAgenda("alpha", "Релиз  готов", null).item;
    app.agents.setProfile("alpha", "Кеша", "Говорит коротко.");
    await app.agents.kick("alpha");
    app.fake.reply(alpha, "(silent)");
    await app.supervisor.poll();
    app.sleep.set(true, "alpha", "agent");
    app.agents.dropContext("alpha", "test");
    app.clock.advance(MIN);
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «A» · turn ended · completed]\nготово", "subagent-event");
    const fresh = app.store.agent("alpha")!.current_thread_id!;
    assert.notEqual(fresh, alpha);
    assert.ok(app.sleep.state(), "an event does not wake him");
    const first = app.fake.userMessages(fresh)[0]!;
    assert.match(first, new RegExp(`\\n## To discuss with Andrei \\(your list in Crew\\)\\na${pay.id} · pay · Оплата: два варианта\\na${release.id} · - · Релиз готов\\n## Your reminders and watchers in Crew \\(crew later, crew watch\\)\\n\\(none\\)\\n## Other super agents \\(crew tell <id>\\)\\nbeta · Beta · [^\\n]*\\/projects\\/beta\\n## Your conversations with other super agents, last 3 days \\(crew reply <id>\\)\\n\\(none\\)\\n## What reached you`));
    assert.match(first, /\n\nAndrei is asleep since Tue 2026-12-01 10:00 \(sleep mode\): only a call reaches him audibly, so call only for what cannot wait until morning\.\n\nNow handle this message in this same turn:/);
    assert.match(first, /^\[Crew · new context · [^\]]+\]\n(.*\n)?# You are Кеша \(alpha\)\n\nAndrei named you Кеша; your area is Alpha\.\n/);
    assert.match(first, /## Your character \(set by Andrei\)\n\n[^\n]+\n\nГоворит коротко\.\n/);
  });

  test("a new context gets no separate effort turn: in a call the bootstrap answers his first words and his next words are the next turn, at medium", async () => {
    app = makeApp();
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\n(he just called you)\nкак дела?"), "audio/wav");
    const thread = app.store.agent("alpha")!.current_thread_id!;
    assert.deepEqual(app.fake.sentTo(thread), [], "nothing is queued behind the bootstrap");
    app.fake.reply(thread, "[[topic: general]]\nВсё идёт по плану.");
    await app.supervisor.poll();
    assert.deepEqual(app.stub.replies, [{ callId: call.id, text: "Всё идёт по плану." }]);
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nа что с рассылкой?"), "audio/wav");
    assert.equal(app.fake.sentTo(thread).length, 1);
    assert.match(app.fake.sentTo(thread)[0]!, /^\[Andrei · call · /);
    assert.deepEqual(app.fake.selections.map((entry) => [entry.threadId, entry.modelSelection?.options?.[0]?.value]), [[thread, "medium"]]);
    assert.equal(app.fake.runs(thread).length, 2);
    const start = app.fake.calls.find((entry) => entry.kind === "start");
    assert.equal(start && start.kind === "start" ? start.input.effort : null, "medium", "the new context's first turn in a call starts at the call's effort");
  });

  test("CREW_T3 decides how T3's tools are called in the rules, the sub-agent's preamble and Crew's messages; the rules' version follows", async () => {
    const written = (host: typeof T3_CODE) => {
      const fx = fixture({ CREW_RULES_DIR: join(repoRoot, "agents") });
      app = makeApp({ fx: { ...fx, cfg: { ...fx.cfg, t3Host: host } } });
      const alpha = app.agents.config("alpha");
      return { rules: app.agents.renderRules(alpha), sub: app.agents.subagentPreamble("alpha"), version: app.agents.rulesVersion(alpha), messages: [CREW_MESSAGES.checkpoint, CREW_MESSAGES.prepare, CREW_MESSAGES.archivePrevious("th-1")] };
    };
    const talia = written(TALIA);
    const t3 = written(T3_CODE);
    for (const tool of ["thread_interrupt", "thread_organize", "thread_configure"]) {
      assert.ok(t3.rules.includes(`t3_${tool}`), tool);
      assert.ok(talia.rules.includes(tool) && !talia.rules.includes(`t3_${tool}`), tool);
    }
    for (const text of t3.messages) assert.match(text, /T3 tool t3_thread_organize, action "archive"/);
    for (const text of talia.messages) assert.match(text, /T3 tool thread_organize, action "archive"/);
    for (const text of [t3.rules, t3.sub]) assert.doesNotMatch(text, /talia|\{\{t3:/i);
    for (const text of [talia.rules, talia.sub]) assert.equal(text.split("## T3 is Talia here").length, 2);
    assert.notEqual(t3.version, talia.version);
  });

  test("CREW_PROVIDER starts super agent threads on that T3 provider instance and names it in the rules and every message's model selection; sub-agents keep the default", async () => {
    const fx = fixture({ CREW_PROVIDER: "claudeCrew" });
    writeFileSync(join(fx.rulesDir, "SHARED.md"), "# You are {{name}}\n\nSwitch with instanceId {{provider}}.\n");
    app = makeApp({ fx });
    await app.actions.andreiText("alpha", "привет");
    const thread = app.store.agent("alpha")!.current_thread_id!;
    const starts = app.fake.calls.filter((call) => call.kind === "start").map((call) => (call as { input: { provider?: string; message: string; title: string } }).input);
    assert.equal(starts[0]!.provider, "claudeCrew");
    assert.equal((starts[0] as { effort?: string }).effort, "xhigh", "a new context's first turn in the chat starts at the chat's effort");
    assert.ok(starts[0]!.message.includes("Switch with instanceId claudeCrew."));
    app.fake.reply(thread, "[[topic: general]]\nпривет");
    await app.supervisor.poll();
    await app.actions.andreiText("alpha", "ещё");
    assert.deepEqual(app.fake.selections.map((entry) => [entry.threadId, entry.modelSelection?.instanceId]), [[thread, "claudeCrew"]]);
    await app.subs.start("alpha", { title: "Рассылка", brief: "Сделай рассылку." });
    const sub = app.fake.calls.filter((call) => call.kind === "start").map((call) => (call as { input: { provider?: string; title: string } }).input).find((input) => input.title === "Рассылка")!;
    assert.equal(sub.provider, "claudeAgent");
  });

  test("CREW_SUB_PROVIDER starts sub-agents and background jobs on that T3 provider instance and names it in the rules; super agents keep CREW_PROVIDER; an agent's own subProvider wins for its sub-agents", async () => {
    const fx = fixture({ CREW_PROVIDER: "claudeCrew", CREW_SUB_PROVIDER: "claudeSub" }, (defaults) => [defaults[0]!, { ...defaults[1], subProvider: " claudeMicro1 " }]);
    writeFileSync(join(fx.rulesDir, "SHARED.md"), "# You are {{name}}\n\nYours: {{provider}}. Sub-agents: {{subProvider}}.\n");
    app = makeApp({ fx });
    for (const id of ["claudeCrew", "claudeSub", "claudeMicro1"]) app.fake.instanceList!.push({ id, name: id, driver: "claudeAgent", home: null });
    await app.actions.andreiText("alpha", "привет");
    await app.actions.andreiText("beta", "привет");
    const starts = () => app!.fake.calls.filter((call) => call.kind === "start").map((call) => (call as { input: { provider?: string; message: string; title: string } }).input);
    assert.equal(starts()[0]!.provider, "claudeCrew");
    assert.ok(starts()[0]!.message.includes("Yours: claudeCrew. Sub-agents: claudeSub."));
    assert.equal(starts()[1]!.provider, "claudeCrew", "an agent's subProvider does not move the agent itself");
    assert.ok(starts()[1]!.message.includes("Yours: claudeCrew. Sub-agents: claudeMicro1."));
    await (await app.subs.start("alpha", { title: "Рассылка", brief: "Сделай рассылку." })).started;
    await (await app.subs.background("alpha", "Посчитай строки в server/")).started;
    await (await app.subs.start("beta", { title: "Разметка", brief: "Размечай." })).started;
    await (await app.subs.background("beta", "Проверь лимиты")).started;
    assert.deepEqual(starts().slice(2).map((input) => [input.title, input.provider]), [["Рассылка", "claudeSub"], ["Посчитай строки в server/", "claudeSub"], ["Разметка", "claudeMicro1"], ["Проверь лимиты", "claudeMicro1"]]);
    assert.deepEqual(app.store.events("subagent-start").map((event) => [(event.detail as { title: string }).title, (event.detail as { provider: string }).provider]).sort(), [["Посчитай строки в server/", "claudeSub"], ["Проверь лимиты", "claudeMicro1"], ["Разметка", "claudeMicro1"], ["Рассылка", "claudeSub"]]);
    assert.deepEqual(app.store.subs("beta").map((sub) => sub.provider), ["claudeMicro1", "claudeMicro1"]);
  });

  test("CREW_OWNER_NAME names the owner in the rules, the header lines and the new context's sections", async () => {
    const fx = fixture({ CREW_OWNER_NAME: "Vanya" });
    writeFileSync(join(fx.rulesDir, "SHARED.md"), "# You are {{name}}, one of {{owner}}'s super agents\n");
    writeFileSync(join(fx.rulesDir, "SUBAGENT.md"), "# Sub-agent of {{name}}; never talk to {{owner}}\n");
    app = makeApp({ fx });
    try {
      await app.actions.andreiText("alpha", "привет");
      const start = app.fake.calls.find((call) => call.kind === "start") as { input: { message: string } };
      const message = start.input.message;
      assert.ok(message.includes("# You are Alpha, one of Vanya's super agents"));
      assert.ok(message.includes("## Open questions to Vanya\n"));
      assert.ok(message.includes("## The last messages of your chat with Vanya\n"));
      assert.match(message, /\n\[Vanya · text · \w{3} \d{4}-\d{2}-\d{2} \d{2}:\d{2}\]\nпривет$/);
      assert.doesNotMatch(message, /Andrei/);
      assert.equal(app.agents.subagentPreamble("alpha"), "# Sub-agent of Alpha; never talk to Vanya");
    } finally {
      setOwnerName("Andrei");
    }
  });

  test("the agent that maintains Crew (\"maintainsCrew\" in the agents file) gets Crew's faults and fix proposals from the others; it gets no such rule itself; without one the others tell Andrei", async () => {
    const rulesDir = join(repoRoot, "agents");
    app = makeApp({ fx: fixture({ CREW_RULES_DIR: rulesDir }, (defaults) => [{ ...defaults[0], maintainsCrew: true }, defaults[1]!]) });
    const heading = "## When Crew itself gets in your way";
    const beta = app.agents.renderRules(app.agents.config("beta"));
    assert.ok(beta.includes(heading));
    assert.ok(beta.includes("- Write to `alpha`, the super agent whose area Crew is: `crew tell alpha <<'EOF' … EOF`"));
    assert.ok(beta.includes("- Each proposal says what happened, how often"));
    assert.doesNotMatch(beta, /Tell Andrei: put it on your list|\{\{/);
    const alpha = app.agents.renderRules(app.agents.config("alpha"));
    assert.ok(!alpha.includes(heading) && !alpha.includes("crew tell alpha"));
    assert.doesNotMatch(alpha, /\{\{|\n\n\n/);
    assert.ok(alpha.includes("by \"What Andrei sees\".\n\n## Checkpoints\n"));
    assert.match(app.agents.subagentPreamble("beta"), /Crew itself counts too \(these rules, the thread and worktree Crew gave you\): when it gets in your way, put one example and the fix you propose in your report\./);
    const withMaintainer = app.agents.rulesVersion(app.agents.config("beta"));
    await app.cleanup();
    app = makeApp({ fx: fixture({ CREW_RULES_DIR: rulesDir }) });
    const alone = app.agents.renderRules(app.agents.config("beta"));
    assert.ok(alone.includes(heading));
    assert.ok(alone.includes("- Tell Andrei: put it on your list to discuss (`crew agenda add --task <slug> \"Crew: <a few words>\"`)"));
    assert.doesNotMatch(alone, /crew tell alpha|Write to `|\{\{/);
    assert.notEqual(app.agents.rulesVersion(app.agents.config("beta")), withMaintainer, "naming the agent that maintains Crew is a rules change");
  });

  test("the rules speak of projects only where project commands are on (CREW_FRONT_AGENT)", async () => {
    const rulesDir = join(repoRoot, "agents");
    const rules = async (env: Record<string, string>) => {
      app = makeApp({ fx: fixture({ CREW_RULES_DIR: rulesDir, ...env }) });
      const alpha = app.agents.config("alpha");
      const result = { text: app.agents.renderRules(alpha), version: app.agents.rulesVersion(alpha) };
      await app.cleanup();
      return result;
    };
    const off = await rules({});
    const on = await rules({ CREW_FRONT_AGENT: "alpha" });
    assert.doesNotMatch(off.text, /crew project|## Projects|\{\{|\n\n\n/);
    assert.match(off.text, /\n\n## Other super agents\n/);
    assert.match(off.text, /\ncrew directory .*\ncrew remember --rule/);
    for (const line of ["\n## Projects: only for this server's front agent\n", "\ncrew project create <id>", "\ncrew project archive|restore|remove <id>"]) assert.ok(on.text.includes(line), line);
    assert.doesNotMatch(on.text, /\{\{/);
    assert.notEqual(on.version, off.version, "turning projects on is a rules change");
    app = makeApp();
  });

  test("a new context is told to archive the thread it replaces, unless that thread already archived itself", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    app.agents.dropContext("alpha", "test");
    await app.actions.andreiText("alpha", "раз");
    const second = app.store.agent("alpha")!.current_thread_id!;
    assert.notEqual(second, alpha);
    const first = app.fake.userMessages(second)[0]!;
    assert.ok(first.includes(CREW_MESSAGES.archivePrevious(alpha)), "the replaced thread is named for archiving");
    app.fake.reply(second, "[[topic: t]]\nок");
    await app.supervisor.poll();
    app.fake.archive(second);
    await app.supervisor.poll();
    await app.actions.andreiText("alpha", "два");
    const third = app.store.agent("alpha")!.current_thread_id!;
    assert.notEqual(third, second);
    assert.ok(!app.fake.userMessages(third)[0]!.includes("Your previous thread"), "an archived thread is not named again");
  });

  test("events since Andrei's last message: at most 8 lines, the newest, oldest first", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "задача");
    app.fake.reply(alpha, "[[topic: t]]\nок");
    await app.supervisor.poll();
    app.clock.advance(MIN);
    for (let i = 0; i < 10; i += 1) {
      await app.agents.sendToAgent("alpha", `[Sub-agent s${i} «S» · turn ended · completed]\nотчёт ${i}`, "subagent-event", { summary: `sub-agent s${i} «S» ended a turn: отчёт ${i}` });
      app.fake.reply(alpha, "[[topic: t]]\n(silent)");
      await app.supervisor.poll();
    }
    app.agents.dropContext("alpha", "test");
    await app.agents.sendToAgent("alpha", "[Watchdog]\n- новое", "watchdog");
    const fresh = app.store.agent("alpha")!.current_thread_id!;
    const since = app.fake.userMessages(fresh)[0]!.split("## What reached you since Andrei's last message\n")[1]!.split("\n## ")[0]!.split("\n");
    assert.equal(since.length, 8);
    assert.match(since[0]!, /^Tue 2026-12-01 10:01 · sub-agent s2 «S» ended a turn: отчёт 2$/);
    assert.match(since[7]!, /отчёт 9$/);
  });

  test("old v0 memory files are kept and the first bootstrap asks to migrate them", async () => {
    app = makeApp();
    const memory = join(app.fx.home, "agents", "alpha", "memory");
    writeFileSync(join(memory, "handoff.md"), "# Handoff\nold\n");
    writeFileSync(join(memory, "decisions.md"), "# Decisions\n- 2026-11-30 keep\n");
    app.agents.renderFolder(app.agents.config("alpha"));
    assert.equal(readFileSync(join(memory, "decisions.md"), "utf8"), "# Decisions\n- 2026-11-30 keep\n");
    await app.actions.andreiText("alpha", "привет");
    const first = app.fake.userMessages(app.store.agent("alpha")!.current_thread_id!)[0]!;
    assert.ok(first.includes(`\n${CREW_MESSAGES.migration}\n${CREW_MESSAGES.openTasksHead}\n(none)\n${CREW_MESSAGES.tasksHead}\n${CREW_MESSAGES.tasksNone}\n## Your repository now\n`));
    assert.ok(existsSync(join(memory, "handoff.md")));
  });
});

describe("dropping, checkpoints and keep-alive in the running server", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  async function conversation(tokens: number): Promise<string> {
    app = makeApp({ clock: new Clock("2026-12-01T10:00:00.000Z") });
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "обсуждаем");
    app.fake.reply(alpha, "[[topic: t]]\nобсудили");
    await app.supervisor.poll();
    app.fake.setTokens(alpha, tokens);
    return alpha;
  }

  async function keepAlives(alpha: string): Promise<number[]> {
    const at: number[] = [];
    for (let minute = 1; minute <= 260; minute += 1) {
      app.clock.advance(MIN);
      await app.supervisor.poll();
      const last = sentTo(app, alpha).at(-1) ?? "";
      if (last.startsWith("[Crew · keepalive]") && app.fake.activeRun(alpha)) {
        at.push(minute);
        app.fake.reply(alpha, "[[topic: general]]\n(silent)");
        await app.supervisor.poll();
      }
      if (last.startsWith("[Crew · checkpoint]")) break;
    }
    return at;
  }

  test("keep-alive every 50 minutes for 3 hours; it never moves last_real_turn_at and its reply is never shown", async () => {
    const alpha = await conversation(150_000);
    const realTurn = app.store.agent("alpha")!.last_real_turn_at;
    const at = await keepAlives(alpha);
    assert.deepEqual(at, [50, 100, 150]);
    assert.equal(app.store.agent("alpha")!.last_real_turn_at, realTurn);
    assert.equal(app.store.send(app.fake.runs(alpha).at(-1)!.runId)?.source, "keepalive");
    assert.equal(app.store.recentMessages("alpha", 50).filter((m) => m.kind === "text" && m.role === "agent").length, 1);
    assert.equal(app.store.agent("alpha")!.stale, 0, "a context below 200 000 tokens stays after the window");
    await app.actions.andreiText("alpha", "я вернулся");
    assert.equal(app.store.agent("alpha")!.current_thread_id, alpha, "the next input goes to the same thread");
  });

  test("the hard cap comes before the point where Claude Code would compact, and moves with the point T3 records for the context", async () => {
    app = makeApp({ env: { CREW_LONG_CONTEXT: "alpha" } });
    const { alpha } = await boot(app);
    const capLine = () => app.agents.capLine("alpha", app.fake.contextTokens(alpha));
    const talk = async (tokens: number, compactsAt?: number) => {
      await app.actions.andreiText("alpha", "обсуждаем");
      app.fake.reply(alpha, "[[topic: t]]\nобсудили");
      app.fake.setTokens(alpha, tokens, 1_000_000, compactsAt);
      app.clock.advance(3 * MIN);
      await app.supervisor.poll();
      return sentTo(app, alpha).at(-1)!;
    };
    assert.doesNotMatch(await talk(329_999), /prepare for context refresh/);
    assert.equal(capLine(), "cap 300000 after a pause of 60 minutes, 330000 at once");
    assert.doesNotMatch(await talk(499_999, 537_000), /prepare for context refresh/);
    assert.equal(capLine(), "cap 300000 after a pause of 60 minutes, 500000 at once");
    assert.match(await talk(330_000), /^\[Crew · prepare for context refresh\]/);
  });

  test("a keep-alive that answers with text is logged, not shown", async () => {
    const alpha = await conversation(60_000);
    app.clock.advance(50 * MIN);
    await app.supervisor.poll();
    app.fake.reply(alpha, "[[topic: general]]\nВсё спокойно");
    await app.supervisor.poll();
    assert.equal(app.store.recentMessages("alpha", 50).filter((m) => m.kind === "text" && m.role === "agent").length, 1);
    assert.equal(app.store.events("keepalive-text").length, 1);
  });

  test("no keep-alive in quiet hours", async () => {
    app = makeApp({ env: { CREW_QUIET_HOURS: "10-12" } });
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "ночью");
    app.fake.reply(alpha, "[[topic: t]]\nок");
    await app.supervisor.poll();
    app.clock.advance(55 * MIN);
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).filter((m) => m.startsWith("[Crew · keepalive]")).length, 0);
  });

  test("a cold and large context gets a checkpoint, inputs wait for it, and the next context carries them", async () => {
    const alpha = await conversation(220_000);
    await keepAlives(alpha);
    const sent = sentTo(app, alpha);
    assert.equal(sent.at(-1), CREW_MESSAGES.checkpoint);
    assert.match(CREW_MESSAGES.checkpoint, /Then archive this thread: T3 tool t3_thread_organize, action "archive", no threadId\.$/);
    const checkpointRun = app.fake.runs(alpha).at(-1)!;
    assert.equal(app.store.send(checkpointRun.runId)?.source, "checkpoint");
    assert.equal(app.store.agent("alpha")!.prepare_run_id, checkpointRun.runId);
    await app.actions.andreiText("alpha", "пока ты записываешь");
    await app.agents.sendToAgent("alpha", "[Sub-agent s «S» · turn ended · completed]\nготово", "subagent-event");
    assert.equal(sentTo(app, alpha).length, sent.length, "nothing goes to a thread that is about to archive itself");
    app.fake.archive(alpha);
    app.fake.reply(alpha, null, "failed");
    await app.supervisor.poll();
    const fresh = app.store.agent("alpha")!.current_thread_id!;
    assert.notEqual(fresh, alpha);
    assert.ok(userMessages(app, fresh)[0]!.endsWith("Now handle this message in this same turn:\n\n[Andrei · text]\nпока ты записываешь"));
    assert.equal(app.store.recentMessages("alpha", 50).filter((m) => m.kind === "notice" && /failed|Couldn’t/.test(m.body.text)).length, 0, "the archived checkpoint is not an error");
    assert.ok(app.store.events("checkpoint-ended").some((e) => (e.detail as { archived: boolean }).archived === true));
    app.fake.reply(fresh, "[[topic: t]]\nпонял");
    await app.supervisor.poll();
    assert.equal(sentTo(app, fresh).at(-1), "[Sub-agent s «S» · turn ended · completed]\nготово");
  });

  test("a cold and large context whose cache has already died is dropped without a checkpoint", async () => {
    const alpha = await conversation(250_000);
    app.clock.advance(5 * HOUR);
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.stale, 1);
    assert.equal(sentTo(app, alpha).filter((m) => m.startsWith("[Crew · checkpoint]")).length, 0);
    assert.equal(app.fake.calls.filter((c) => c.kind === "start").length, 2, "no new context until an input arrives");
  });

  function rules(text: string): void {
    writeFileSync(join(app.fx.rulesDir, "SHARED.md"), text);
  }

  async function answered(thread: string, words: string): Promise<string> {
    await app.actions.andreiText("alpha", words);
    const got = sentTo(app, thread).at(-1)!;
    app.fake.reply(thread, "[[topic: t]]\nок");
    await app.supervisor.poll();
    return got;
  }

  const RULES = ["# You are {{name}} ({{id}})", "", "## Writing", "", "- Write short. Two sentences at most. No headings.", "- Never use tables.", "- Say what it means for him.", "", "## Calls", "", "- Answer in one spoken sentence.", "", "## Memory", "", ...Array.from({ length: 12 }, (_, i) => `- Rule ${i} about the memory files stays as it is, word for word, in every version of these rules.`), ""];

  test("a change of the rules or the area never drops a context: the next message carries all changes since it last got them, once, with what they replace", async () => {
    app = makeApp({ clock: new Clock("2026-12-01T10:00:00.000Z") });
    rules(RULES.join("\n"));
    const { alpha } = await boot(app);
    app.fake.setTokens(alpha, 40_000);
    rules(RULES.join("\n").replace("Two sentences at most.", "Three sentences at most."));
    app.clock.advance(5 * HOUR);
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.stale, 0, "cold, on older rules, and kept");
    rules(RULES.join("\n").replace("Two sentences at most.", "One sentence at most.").replace("- Never use tables.\n", "").replace("- Answer in one spoken sentence.", "- Answer in one spoken sentence.\n- Greet him by name."));
    const area = join(app.fx.rulesDir, "alpha.md");
    writeFileSync(area, `${readFileSync(area, "utf8")}\nAlpha also owns the bakery.\n`);
    assert.equal(
      await answered(alpha, "привет"),
      [
        CREW_MESSAGES.rulesHead,
        CREW_MESSAGES.rulesDiff,
        "",
        "## Writing",
        "Removed, no longer valid:",
        "- Never use tables.",
        "Changed:",
        "No longer valid: «Two sentences at most.»",
        "The whole rule now: - Write short. One sentence at most. No headings.",
        "",
        "## Calls",
        "New:",
        "- Greet him by name.",
        "",
        "## Your area: Alpha",
        "New:",
        "Alpha also owns the bakery.",
        "",
        CREW_MESSAGES.handle,
        "",
        "[Andrei · text]",
        "привет",
      ].join("\n"),
    );
    assert.equal(app.store.agent("alpha")!.current_thread_id, alpha);
    assert.equal(await answered(alpha, "ещё"), "[Andrei · text]\nещё", "told once");
    assert.equal(app.store.agentThreadRules(alpha), app.agents.rulesVersion(app.agents.config("alpha")));
    rules(RULES.join("\n").replace("Two sentences at most.", "Four sentences at most."));
    rules(RULES.join("\n").replace("Two sentences at most.", "One sentence at most.").replace("- Never use tables.\n", "").replace("- Answer in one spoken sentence.", "- Answer in one spoken sentence.\n- Greet him by name."));
    assert.equal(await answered(alpha, "и ещё"), "[Andrei · text]\nи ещё", "a change taken back before he wrote is no change");
    rules(readFileSync(join(app.fx.rulesDir, "SHARED.md"), "utf8").replace("One sentence at most.", "Two sentences at most."));
    const again = await answered(alpha, "снова");
    assert.ok(again.includes("No longer valid: «One sentence at most.»") && !again.includes("Never use tables") && !again.includes("Greet him"), "against what it last got, not against its first rules");
    writeFileSync(join(app.fx.rulesDir, "SHARED.md"), "");
    assert.equal(await answered(alpha, "пусто"), "[Andrei · text]\nпусто", "a rules file that cannot be read is not a change");
    assert.equal(app.store.events("context-dropped").length, 0);
  });

  test("the first start after contexts were opened without a kept copy of their rules takes the old text from their first message; with none to be found, or a change of most of the text, the rules go in full", async () => {
    app = makeApp({ clock: new Clock("2026-12-01T10:00:00.000Z") });
    rules(RULES.join("\n"));
    const { alpha } = await boot(app);
    const forget = () => app.store.db.exec("DELETE FROM rule_texts");
    forget();
    rules(RULES.join("\n").replace("- Never use tables.\n", ""));
    const got = await answered(alpha, "раз");
    assert.ok(got.includes("Removed, no longer valid:\n- Never use tables.\n") && !got.includes("Write short"), got);
    forget();
    app.fake.messageList.get(alpha)!.length = 0;
    rules(RULES.join("\n"));
    const full = await answered(alpha, "два");
    assert.ok(full.startsWith(`${CREW_MESSAGES.rulesHead}\n${CREW_MESSAGES.rulesFull}\n\n# You are Alpha (alpha)\n`) && full.includes("- Never use tables.") && full.includes("## Your area: Alpha") && full.endsWith("[Andrei · text]\nдва"));
    rules("# You are {{name}} ({{id}})\n\nEverything is different now.\n");
    assert.ok((await answered(alpha, "три")).includes(`${CREW_MESSAGES.rulesFull}\n\n# You are Alpha (alpha)\n\nEverything is different now.`));
    app.store.db.prepare("UPDATE agent_threads SET rules = NULL WHERE thread_id = ?").run(alpha);
    assert.ok((await answered(alpha, "четыре")).startsWith(CREW_MESSAGES.rulesHead), "a context from before Crew recorded the rules is told too");
    assert.equal(app.store.agent("alpha")!.current_thread_id, alpha);
  });

  test("changed rules wait out a call, survive a send that failed and a turn that never ran, and are not lost with either", async () => {
    app = makeApp({ clock: new Clock("2026-12-01T10:00:00.000Z") });
    rules(RULES.join("\n"));
    const { alpha } = await boot(app);
    rules(RULES.join("\n").replace("- Never use tables.\n", ""));
    const call = app.stub.start("alpha");
    await app.agents.sendToAgent("alpha", "[Andrei · call]\nалло", "andrei-call", { callId: call.id });
    assert.equal(sentTo(app, alpha).at(-1), "[Andrei · call]\nалло", "his words in a call are not delayed by rules");
    app.fake.reply(alpha, "[[topic: general]]\nда");
    await app.supervisor.poll();
    app.stub.end(call.id);
    await app.agents.kick("alpha");
    assert.ok(sentTo(app, alpha).at(-1)!.startsWith(CREW_MESSAGES.rulesHead) && sentTo(app, alpha).at(-1)!.endsWith("[Andrei · call ended]"));
    app.fake.reply(alpha, "[[topic: general]]\n(silent)");
    await app.supervisor.poll();
    rules(RULES.join("\n"));
    app.fake.failAfterSend = "timed out";
    await app.actions.andreiText("alpha", "дошло ли");
    const count = sentTo(app, alpha).length;
    app.clock.advance(MIN);
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).length, count, "the message T3 did take is found, rules and all, and not sent twice");
    app.fake.reply(alpha, "[[topic: t]]\nда");
    await app.supervisor.poll();
    assert.equal(await answered(alpha, "дальше"), "[Andrei · text]\nдальше");
    rules(RULES.join("\n").replace("- Never use tables.\n", ""));
    await app.actions.andreiText("alpha", "отменено");
    app.fake.reply(alpha, null, "cancelled");
    await app.supervisor.poll();
    const resent = sentTo(app, alpha).at(-1)!;
    assert.ok(resent.startsWith(CREW_MESSAGES.rulesHead) && resent.endsWith("[Andrei · text]\nотменено"), "the rules go again with the message");
  });

  test("a context an older Crew dropped only because the rules changed is taken back at the start and gets the change with the next message; any other drop, and a thread that is gone, stays dropped", async () => {
    app = makeApp({ clock: new Clock("2026-12-01T10:00:00.000Z") });
    rules(RULES.join("\n"));
    const { alpha, beta } = await boot(app);
    const restart = async () => {
      await app.stop();
      app = makeApp({ fx: app.fx, clock: app.clock, fake: app.fake });
    };
    app.store.updateAgent("alpha", { stale: 1, reset_reason: "rules changed, cache already expired" });
    app.store.updateAgent("beta", { stale: 1, reset_reason: "cold and large, cache already expired" });
    rules(RULES.join("\n").replace("- Never use tables.\n", ""));
    await restart();
    assert.equal(app.store.agent("alpha")!.stale, 0);
    assert.equal(app.store.agent("beta")!.stale, 1);
    assert.ok((await answered(alpha, "привет")).startsWith(CREW_MESSAGES.rulesHead));
    app.store.updateAgent("beta", { stale: 1, reset_reason: "rules changed" });
    await app.fake.archive(beta);
    await restart();
    assert.equal(app.store.agent("beta")!.stale, 1, "it archived itself in the checkpoint");
  });

  test("the size cap prepares even while warm, and drops the context after that run", async () => {
    const alpha = await conversation(305_000);
    assert.equal(sentTo(app, alpha).filter((m) => m.startsWith("[Crew · prepare")).length, 0, "not within 2 minutes of Andrei");
    app.clock.advance(3 * MIN);
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).at(-1), CREW_MESSAGES.prepare);
    app.fake.reply(alpha, "[[topic: general]]\n(silent)");
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.stale, 1);
    assert.ok(app.store.events("context-dropped").some((e) => (e.detail as { reason: string }).reason === "size cap"));
  });

  test("CREW_LONG_CONTEXT lets the listed agents grow past the cap while he writes; crew status says so; the others are cut as before", async () => {
    app = makeApp({ clock: new Clock("2026-12-01T10:00:00.000Z"), env: { CREW_LONG_CONTEXT: "alpha" } });
    const { alpha, beta } = await boot(app);
    for (const [id, thread] of [["alpha", alpha], ["beta", beta]] as const) {
      await app.actions.andreiText(id, "работаем");
      app.fake.reply(thread, "[[topic: t]]\nда");
      app.fake.setTokens(thread, 305_000);
    }
    await app.supervisor.poll();
    app.clock.advance(3 * MIN);
    await app.supervisor.poll();
    assert.deepEqual([sentTo(app, alpha).at(-1), sentTo(app, beta).at(-1)], ["[Andrei · text]\nработаем", CREW_MESSAGES.prepare]);
    app.clock.advance(58 * MIN);
    await app.supervisor.poll();
    assert.ok(sentTo(app, alpha).includes(CREW_MESSAGES.prepare), "an hour after his last message");
  });

  test("background work of the dropped context that ended with it is named in the new one, finished work is not", async () => {
    const alpha = await conversation(60_000);
    app.fake.addHelper(alpha, { title: "Готовый разбор", status: "completed", result: "ok" });
    app.clock.advance(MIN);
    await app.actions.andreiText("alpha", "запусти автообновление");
    app.fake.addHelper(alpha, { title: "Автообновление ботов" });
    app.fake.addBackgroundTask(alpha, { command: "tail -f log", description: "Следит за логом" });
    app.fake.reply(alpha, "[[topic: t]]\nзапустил");
    await app.supervisor.poll();
    app.agents.dropContext("alpha", "test");
    await app.actions.andreiText("alpha", "ну что там");
    const first = userMessages(app, app.store.agent("alpha")!.current_thread_id!)[0]!;
    const lost = first.split(`${CREW_MESSAGES.lostHead}\n${CREW_MESSAGES.lostWhy}\n`)[1]!.split("\n## ")[0]!;
    assert.equal(lost, "- sub-agent «Автообновление ботов», started Tue 2026-12-01 10:01\n- command: Следит за логом");
  });

  test("a new context carries the last 40 messages, each up to 2000 characters, and State and Decisions of the task it is about", async () => {
    const alpha = await conversation(60_000);
    const memory = join(app.fx.home, "agents", "alpha", "memory");
    writeFileSync(join(memory, "tasks", "t.md"), "# t\n## State\nЖдём ключ.\n## Decisions\n- 2026-12-01: пекарня закрыта.\n");
    writeFileSync(join(memory, "tasks", "mailing.md"), "# mailing\n## State\nРассылка готова.\n");
    for (let i = 0; i < 25; i += 1) await answered(alpha, i === 20 ? `длинное ${"слово ".repeat(200)}конец` : `вопрос ${i}`);
    app.agents.dropContext("alpha", "test");
    await app.actions.andreiText("alpha", "дальше");
    const first = userMessages(app, app.store.agent("alpha")!.current_thread_id!)[0]!;
    const tail = first.split("## The last messages of your chat with Andrei\n")[1]!.split("\n\nNow handle")[0]!.split("\n");
    assert.equal(tail.length, 40);
    assert.ok(tail[0]!.endsWith("Andrei: вопрос 5") && tail.some((line) => line.endsWith("слово конец")), "the long one is whole");
    const task = first.split(`${CREW_MESSAGES.tasksHead}\n${CREW_MESSAGES.tasksWhy}\n`)[1]!.split("\n## ")[0]!;
    assert.equal(task, "### tasks/t.md (the whole file)\n#### t\n#### State\nЖдём ключ.\n#### Decisions\n- 2026-12-01: пекарня закрыта.");
    const thread = app.store.agent("alpha")!.current_thread_id!;
    app.fake.reply(thread, "[[topic: t]]\nок");
    await app.supervisor.poll();
    const sub = await startSub(app, "alpha", { title: "Рассылка", brief: "b", task: "mailing" });
    app.agents.dropContext("alpha", "test");
    app.fake.reply(sub, "готово");
    await app.supervisor.poll();
    const next = userMessages(app, app.store.agent("alpha")!.current_thread_id!)[0]!;
    assert.ok(next.indexOf("### tasks/mailing.md") > 0 && next.indexOf("### tasks/mailing.md") < next.indexOf("### tasks/t.md"), "the task of the report first, then the last topic");
  });

  test("crew reset and two failed runs drop the context after the run, never during a call", async () => {
    const alpha = await conversation(60_000);
    app.agents.requestReset("alpha", "запутался");
    const call = app.stub.start("alpha");
    app.clock.advance(3 * MIN);
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.stale, 0, "not during a call");
    app.stub.end(call.id);
    await app.agents.kick("alpha");
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.stale, 0, "not while the call-ended run is active");
    app.fake.reply(alpha, "[[topic: general]]\n(silent)");
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.stale, 1);
    await app.actions.andreiText("alpha", "новый разговор");
    const fresh = app.store.agent("alpha")!.current_thread_id!;
    app.fake.reply(fresh, null, "failed");
    await app.actions.andreiText("alpha", "раз");
    app.fake.reply(fresh, null, "failed");
    app.clock.advance(3 * MIN);
    await app.supervisor.poll();
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.stale, 1);
    assert.ok(app.store.events("context-dropped").some((e) => (e.detail as { reason: string }).reason === "two failed runs in a row"));
  });
});

describe("events during calls and while busy", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("sub-agent events and watchdog findings wait during a call and arrive in one message after the call-ended turn", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nчто нового?"), "audio/wav");
    app.fake.reply(alpha, "[[topic: general]]\nВсё хорошо.");
    await app.supervisor.poll();
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «A» · turn ended · completed]\nпервый", "subagent-event");
    await app.agents.sendToAgent("alpha", "[Watchdog]\n- s2 молчит", "watchdog");
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).length, 1, "only the utterance went out during the call");
    app.stub.end(call.id);
    await app.agents.kick("alpha");
    assert.match(sentTo(app, alpha).at(-1)!, /^\[Andrei · call ended\]/);
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).length, 2, "held until the call-ended turn completes");
    app.fake.reply(alpha, "[[topic: general]]\n(silent)");
    await app.supervisor.poll();
    const batch = sentTo(app, alpha).at(-1)!;
    assert.equal(batch, "[Sub-agent s1 «A» · turn ended · completed]\nпервый\n\n[Watchdog]\n- s2 молчит");
    assert.equal(app.store.send(app.fake.runs(alpha).at(-1)!.runId)?.source, "subagent-event");
    assert.equal(app.store.outbox("alpha").length, 0);
  });

  test("in a call, events that arrived since his last words go out with his next words, in one spoken turn", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nпривет"), "audio/wav");
    app.fake.reply(alpha, "[[topic: general]]\nПривет.");
    await app.supervisor.poll();
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «Тесты» · turn ended · completed]\nвсе тесты зелёные", "subagent-event");
    await app.agents.sendToAgent("alpha", "[Watchdog]\n- s2 молчит", "watchdog");
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).length, 1, "events alone do not interrupt the call");
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nчто ещё?"), "audio/wav");
    const bundled = unstamp(sentTo(app, alpha).at(-1)!);
    assert.equal(
      bundled,
      `[Andrei · call]\nчто ещё?\n\n${CREW_MESSAGES.duringCall}\n\n[Sub-agent s1 «Тесты» · turn ended · completed]\nвсе тесты зелёные\n\n[Watchdog]\n- s2 молчит`,
    );
    const run = app.fake.runs(alpha).at(-1)!;
    assert.equal(app.store.send(run.runId)?.source, "andrei-call");
    assert.equal(app.store.send(run.runId)?.call_id, call.id);
    assert.equal(app.store.outbox("alpha").length, 0);
    app.fake.reply(alpha, "[[topic: general]]\nНичего. Кстати, тесты зелёные.");
    await app.supervisor.poll();
    assert.ok(app.stub.replies.some((reply) => reply.callId === call.id && reply.text.includes("Кстати, тесты зелёные")), "the answer is spoken in the call");
  });

  test("a call send that fails drops only his words; the events bundled with them stay queued", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    const call = app.stub.start("alpha");
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «Тесты» · turn ended · completed]\nготово", "subagent-event");
    app.fake.failNextSend = "boom";
    await assert.rejects(app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nну что?"), "audio/wav"), /boom/);
    const left = app.store.outbox("alpha");
    assert.equal(left.length, 1);
    assert.equal(left[0]!.source, "subagent-event");
    assert.ok(app.store.events("send-dropped").some((e) => (e.detail as { kept: number }).kept === 1));
    app.clock.advance(MIN);
    await app.stub.utterance(call.id, Buffer.from("[Andrei · call]\nалё"), "audio/wav");
    assert.match(CREW_MESSAGES.duringCall, /Answer his words first; then/);
    assert.equal(unstamp(sentTo(app, alpha).at(-1)!), `[Andrei · call]\nалё\n\n${CREW_MESSAGES.duringCall}\n\n[Sub-agent s1 «Тесты» · turn ended · completed]\nготово`);
    assert.equal(app.store.send(app.fake.runs(alpha).at(-1)!.runId)?.payload.text, app.fake.sentTo(alpha).at(-1));
  });

  test("events that arrive while the agent is busy are batched into one message; Andrei's words are not held", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "работаем");
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «A» · turn ended · completed]\nодин", "subagent-event");
    await app.agents.sendToAgent("alpha", "[Sub-agent s2 «B» · turn ended · completed]\nдва", "subagent-event");
    await app.actions.andreiText("alpha", "ещё");
    assert.deepEqual(sentTo(app, alpha), ["[Andrei · text]\nработаем", "[Andrei · text]\n(he sent this while your turn was running: answer it in this turn's final text. Tool calls just above that read \"The user doesn't want to take this action\" or \"interrupted\" were cut off by this delivery, refused by nobody: check what took effect, then repeat what is still needed)\nещё"]);
    assert.deepEqual(app.fake.steered.map((s) => s.into), [app.fake.latestRun(alpha)!.runId], "his words go into the running turn, ahead of the held events");
    app.fake.reply(alpha, "[[topic: t]]\nок");
    await app.supervisor.poll();
    assert.equal(sentTo(app, alpha).at(-1), "[Sub-agent s1 «A» · turn ended · completed]\nодин\n\n[Sub-agent s2 «B» · turn ended · completed]\nдва");
  });

  test("a profile change is held while the agent works and batched with other events; a newer one replaces one still waiting; with no usable thread it is left to the next context's rules", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "работаем");
    app.agents.setProfile("alpha", "Кеша", null);
    await app.agents.sendToAgent("alpha", "[Sub-agent s1 «A» · turn ended · completed]\nодин", "subagent-event");
    app.agents.setProfile("alpha", "Иннокентий", "Строгий");
    await app.agents.kick("alpha");
    assert.deepEqual(sentTo(app, alpha), ["[Andrei · text]\nработаем"]);
    assert.deepEqual(app.store.outbox("alpha").map((item) => item.source), ["subagent-event", "profile"]);
    app.fake.reply(alpha, "[[topic: t]]\nок");
    await app.supervisor.poll();
    const batch = sentTo(app, alpha).at(-1)!;
    assert.match(batch, /^\[Sub-agent s1 «A» · turn ended · completed\]\nодин\n\n\[Crew · profile\]\nAndrei named you Иннокентий \(your area: Alpha\)\. That is your name from now on\.\nYour character, set by Andrei:\nСтрогий\n/);
    assert.equal(batch.match(/\[Crew · profile/g)!.length, 1);
    assert.ok(app.store.events("forwarded").some((e) => (e.detail as { source: string }).source === "profile"));
    app.fake.reply(alpha, "[[topic: t]]\n(silent)");
    await app.supervisor.poll();
    assert.equal(app.store.recentMessages("alpha", 50).filter((m) => m.role === "agent" && m.kind === "text" && m.body.text === "(silent)").length, 0);
    await app.actions.andreiText("alpha", "ещё");
    app.agents.setProfile("alpha", "Кеша", null);
    assert.deepEqual(app.store.outbox("alpha").map((item) => item.source), ["profile"]);
    const starts = app.fake.calls.filter((c) => c.kind === "start").length;
    app.agents.dropContext("alpha", "test");
    await app.agents.kick("alpha");
    assert.equal(app.store.outbox("alpha").length, 0);
    assert.equal(app.store.events("profile-skipped").length, 1);
    app.agents.setProfile("alpha", null, null);
    await app.agents.kick("alpha");
    assert.equal(app.fake.calls.filter((c) => c.kind === "start").length, starts, "no new context only to tell it");
    assert.equal(app.store.outbox("alpha").length, 0);
    assert.doesNotMatch(readFileSync(join(app.fx.home, "agents/alpha/RULES.md"), "utf8"), /Кеша|Иннокентий/);
  });
});

describe("time stamps and last_andrei_at", () => {
  let app: TestApp;
  afterEach(async () => {
    await app?.cleanup();
  });

  test("every header that carries Andrei's words or an event is stamped; last_andrei_at moves only with Andrei", async () => {
    app = makeApp();
    const { alpha } = await boot(app);
    await app.actions.andreiText("alpha", "a");
    const after = app.store.agent("alpha")!.last_andrei_at;
    assert.equal(after, "2026-12-01T10:00:00.000Z");
    app.fake.reply(alpha, "[[topic: t]]\nok");
    await app.supervisor.poll();
    app.clock.advance(MIN);
    const sub = await startSub(app, "alpha", { title: "S", brief: "b" });
    app.fake.reply(sub, "отчёт");
    await app.supervisor.poll();
    assert.equal(app.store.agent("alpha")!.last_andrei_at, after);
    const sent = app.fake.sentTo(alpha);
    assert.equal(sent[0], "[Andrei · text · Tue 2026-12-01 10:00]\na");
    assert.match(sent[1]!, /^\[Sub-agent \S+ «S» · turn ended · completed · Tue 2026-12-01 10:01\]\nотчёт$/);
    assert.equal(unstamp(sent[1]!), `[Sub-agent ${sub} «S» · turn ended · completed]\nотчёт`);
    assert.ok(app.fake.userMessages(alpha)[0]!.endsWith(BOOT_INPUT));
  });
});
