import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type CheckResult, runShellCheck } from "../server/schedules.ts";
import { nextAfter, nextWeekly, parseAt, parseDuration, parseEvery, parseWhen, repeatText, type Rule } from "../server/when.ts";
import { boot, makeApp, sentTo, type TestApp } from "./helpers.ts";

const NOW = new Date("2026-12-01T10:00:00.000Z");
const MIN = 60_000;

function at(text: string, timeZone = "UTC", now = NOW): string {
  const parsed = parseAt(text, now, timeZone);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value.toISOString();
}

function atError(text: string, timeZone = "UTC"): string {
  const parsed = parseAt(text, NOW, timeZone);
  assert.equal(parsed.ok, false, text);
  return parsed.ok ? "" : parsed.error;
}

function every(text: string): Rule {
  const parsed = parseEvery(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

describe("when: times and rules in the owner's time zone", () => {
  test("--at reads dates, weekdays, clock times and offsets, in the time zone", () => {
    assert.equal(at("thu 10:00"), "2026-12-03T10:00:00.000Z");
    assert.equal(at("Thursday 10:00"), "2026-12-03T10:00:00.000Z");
    assert.equal(at("tue 10:00"), "2026-12-08T10:00:00.000Z", "today at this very minute has passed: next week");
    assert.equal(at("tue 10:01"), "2026-12-01T10:01:00.000Z");
    assert.equal(at("18:30"), "2026-12-01T18:30:00.000Z");
    assert.equal(at("09:00"), "2026-12-02T09:00:00.000Z", "a clock time already gone today is tomorrow");
    assert.equal(at("tomorrow 9:30"), "2026-12-02T09:30:00.000Z");
    assert.equal(at("today 23:59"), "2026-12-01T23:59:00.000Z");
    assert.equal(at("2026-12-04 10:00"), "2026-12-04T10:00:00.000Z");
    assert.equal(at("2026-12-04 10:00", "Asia/Tbilisi"), "2026-12-04T06:00:00.000Z");
    assert.equal(at("thu 10:00", "Asia/Tbilisi"), "2026-12-03T06:00:00.000Z");
    assert.equal(at("2026-12-03T10:00:00Z", "Asia/Tbilisi"), "2026-12-03T10:00:00.000Z");
    assert.equal(at("+2h"), "2026-12-01T12:00:00.000Z");
    assert.equal(at("+1h30m"), "2026-12-01T11:30:00.000Z");
    assert.equal(at("in 90 min"), "2026-12-01T11:30:00.000Z");
    assert.equal(at("+1d"), "2026-12-02T10:00:00.000Z");
    assert.equal(at("01:00", "Asia/Tbilisi"), "2026-12-01T21:00:00.000Z", "14:00 in Tbilisi now: 01:00 is tomorrow there");
  });

  test("--at refuses the past, more than a year ahead and what it cannot read", () => {
    assert.match(atError("2026-11-30 10:00"), /has already passed/);
    assert.match(atError("2028-01-01 10:00"), /more than a year ahead/);
    assert.match(atError("2026-02-30 10:00"), /^cannot read "2026-02-30 10:00": use /);
    assert.match(atError("funday 10:00"), /^cannot read/);
    assert.match(atError("25:00"), /^cannot read/);
    assert.match(atError("+0m"), /^cannot read/);
    assert.match(atError(""), /^--at is empty/);
  });

  test("--since and --until of crew app-log read times ago, the last clock time, dates and ISO, in the time zone", () => {
    const when = (text: string, timeZone = "UTC") => {
      const parsed = parseWhen(text, NOW, timeZone);
      if (!parsed.ok) throw new Error(parsed.error);
      return parsed.value.toISOString();
    };
    assert.equal(when("90s"), "2026-12-01T09:58:30.000Z");
    assert.equal(when("30m"), "2026-12-01T09:30:00.000Z");
    assert.equal(when("2h"), "2026-12-01T08:00:00.000Z");
    assert.equal(when("3d"), "2026-11-28T10:00:00.000Z");
    assert.equal(when("09:15"), "2026-12-01T09:15:00.000Z");
    assert.equal(when("09:15:42"), "2026-12-01T09:15:42.000Z");
    assert.equal(when("10:00"), "2026-12-01T10:00:00.000Z", "this very minute is today");
    assert.equal(when("10:00:01"), "2026-11-30T10:00:01.000Z", "a time still ahead today is yesterday's");
    assert.equal(when("13:30", "Asia/Tbilisi"), "2026-12-01T09:30:00.000Z", "14:00 in Tbilisi now");
    assert.equal(when("15:00", "Asia/Tbilisi"), "2026-11-30T11:00:00.000Z");
    assert.equal(when("2026-11-30 23:05", "Asia/Tbilisi"), "2026-11-30T19:05:00.000Z");
    assert.equal(when("2026-11-30T23:05:09", "Asia/Tbilisi"), "2026-11-30T19:05:09.000Z");
    assert.equal(when("2026-11-30T23:05:09Z", "Asia/Tbilisi"), "2026-11-30T23:05:09.000Z");
    assert.equal(when("2026-11-30T23:05:09.250+02:00", "Asia/Tbilisi"), "2026-11-30T21:05:09.250Z");
    assert.equal(when("2026-03-29 03:30:15", "Europe/Berlin"), "2026-03-29T01:30:15.000Z");
    for (const bad of ["", "yesterday", "-30m", "1h30m", "25:00", "10:60", "10:00:60", "2026-02-30 10:00", "2026-11-30", "2026-11-30T23:05+0x", "99999999999d"]) {
      const parsed = parseWhen(bad, NOW, "UTC");
      assert.equal(parsed.ok, false, bad);
      assert.ok(!parsed.ok && parsed.error.startsWith(`cannot read "${bad}": use "90s", "30m", "2h" or "3d" (that long ago)`), bad);
    }
  });

  test("--every reads weekdays, lists, ranges, daily, weekdays, weekends and intervals", () => {
    assert.deepEqual(every("mon 10:00"), { type: "weekly", days: [1], time: "10:00" });
    assert.deepEqual(every("mon,thu 9:30"), { type: "weekly", days: [1, 4], time: "09:30" });
    assert.deepEqual(every("every mon, thu 09:30"), { type: "weekly", days: [1, 4], time: "09:30" });
    assert.deepEqual(every("mon-fri 08:00"), { type: "weekly", days: [1, 2, 3, 4, 5], time: "08:00" });
    assert.deepEqual(every("fri-mon 10:00"), { type: "weekly", days: [0, 1, 5, 6], time: "10:00" });
    assert.deepEqual(every("daily 9:00"), { type: "weekly", days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" });
    assert.deepEqual(every("weekdays 09:00"), { type: "weekly", days: [1, 2, 3, 4, 5], time: "09:00" });
    assert.deepEqual(every("weekends 10:00"), { type: "weekly", days: [0, 6], time: "10:00" });
    assert.deepEqual(every("2h"), { type: "interval", everyMs: 2 * 60 * MIN });
    assert.deepEqual(every("every 30m"), { type: "interval", everyMs: 30 * MIN });
    for (const bad of ["", "mon", "someday 10:00", "mon 24:00", "10:00"]) assert.equal(parseEvery(bad).ok, false, bad);
    assert.equal(parseDuration("1h 30m"), 90 * MIN);
    assert.equal(parseDuration("3 days"), 3 * 24 * 60 * MIN);
    assert.equal(parseDuration("soon"), null);
  });

  test("the rule as a phrase, and the next time it comes", () => {
    assert.equal(repeatText(every("thu,mon 09:30")), "every Mon, Thu 09:30");
    assert.equal(repeatText(every("sun,mon 10:00")), "every Mon, Sun 10:00");
    assert.equal(repeatText(every("daily 09:00")), "daily 09:00");
    assert.equal(repeatText(every("mon-fri 09:00")), "weekdays 09:00");
    assert.equal(repeatText(every("sat,sun 10:00")), "weekends 10:00");
    assert.equal(repeatText(every("2h")), "every 2 h");
    assert.equal(repeatText(every("90m")), "every 90 min");
    assert.equal(repeatText(every("1d")), "every 1 d");
    assert.equal(repeatText({ type: "once", at: NOW.toISOString() }), null);
    const monday = { days: [1], time: "10:00" };
    assert.equal(nextWeekly(monday, new Date("2027-03-20T12:00:00Z"), "Europe/Berlin").toISOString(), "2027-03-22T09:00:00.000Z", "winter time: UTC+1");
    assert.equal(nextWeekly(monday, new Date("2027-03-27T12:00:00Z"), "Europe/Berlin").toISOString(), "2027-03-29T08:00:00.000Z", "after the change to summer time: UTC+2");
    assert.equal(nextWeekly(monday, new Date("2026-12-07T10:00:00Z"), "UTC").toISOString(), "2026-12-14T10:00:00.000Z", "exactly at the time: the next week");
    const hourly: Rule = { type: "interval", everyMs: 60 * MIN };
    assert.equal(nextAfter(hourly, new Date("2026-12-01T10:00:00Z"), new Date("2026-12-01T13:20:00Z"), "UTC")!.toISOString(), "2026-12-01T14:00:00.000Z", "missed hours are skipped, the grid kept");
    assert.equal(nextAfter({ type: "once", at: NOW.toISOString() }, NOW, NOW, "UTC"), null);
  });
});

function scripted(results: (CheckResult | Promise<CheckResult>)[]) {
  const calls: { command: string; cwd: string; timeoutMs: number }[] = [];
  const runCheck = (command: string, cwd: string, timeoutMs: number) => {
    calls.push({ command, cwd, timeoutMs });
    const next = results.shift();
    if (!next) throw new Error("no scripted result left");
    return Promise.resolve(next);
  };
  return { calls, runCheck };
}

async function settle(app: TestApp, agentId = "alpha"): Promise<void> {
  await app.schedules.tick();
  await app.schedules.idle();
  await app.agents.kick(agentId);
}

async function answer(app: TestApp, threadId: string): Promise<void> {
  app.fake.reply(threadId, "[[topic: general]]\n(silent)");
  await app.supervisor.poll();
}

describe("reminders", () => {
  test("a one-time reminder wakes the agent at its time through the outbox, then leaves the list", async () => {
    const app = makeApp();
    try {
      const { alpha } = await boot(app);
      const before = sentTo(app, alpha).length;
      const added = app.schedules.addReminder("alpha", { at: "thu 10:00", task: "pay", text: "Напомнить Андрею\n про  оплату" });
      assert.equal(added.text, "r1 set for Thu 2026-12-03 10:00");
      const view = app.supervisor.agentView("alpha").schedules;
      assert.deepEqual(view, [{ id: "r1", kind: "reminder", text: "Напомнить Андрею про оплату", task: "pay", createdAt: "2026-12-01T10:00:00.000Z", nextAt: "2026-12-03T10:00:00.000Z", repeat: null, every: null, until: null, check: null, lastCheckAt: null, failing: false }]);
      assert.equal(app.schedules.addReminder("alpha", { at: "thu 10:00", text: "Напомнить Андрею про оплату" }).text, "r1 already set: Thu 2026-12-03 10:00", "the same reminder twice is one");
      app.clock.set("2026-12-03T09:59:00Z");
      await settle(app);
      assert.equal(sentTo(app, alpha).length, before, "not before its time");
      app.clock.set("2026-12-03T10:00:10Z");
      await settle(app);
      assert.equal(sentTo(app, alpha).length, before + 1);
      assert.equal(sentTo(app, alpha).at(-1), "[Crew · reminder r1 · task «pay»]\nНапомнить Андрею про оплату\n(You set it Tue 2026-12-01 10:00. It was a one-time reminder and is now off your list.)");
      assert.deepEqual(app.supervisor.agentView("alpha").schedules, []);
      assert.equal(app.store.schedule(1)!.doneBy, "fired");
      assert.match(String((app.store.events("forwarded")[0]!.detail as { line: string }).line), /^reminder r1: Напомнить Андрею про оплату$/);
      await answer(app, alpha);
      app.clock.set("2026-12-10T10:00:00Z");
      await settle(app);
      assert.equal(sentTo(app, alpha).length, before + 1, "it fires once");
    } finally {
      await app.cleanup();
    }
  });

  test("a repeating reminder fires at each time, names the next one, and comes once and late after Crew was down", async () => {
    const app = makeApp();
    try {
      const { alpha } = await boot(app);
      assert.equal(app.schedules.addReminder("alpha", { every: "mon,thu 09:30", text: "Проверить зависимости" }).text, "r1 set: every Mon, Thu 09:30, first Thu 2026-12-03 09:30");
      assert.equal(app.supervisor.agentView("alpha").schedules[0]!.repeat, "every Mon, Thu 09:30");
      app.clock.set("2026-12-03T09:30:05Z");
      await settle(app);
      assert.equal(sentTo(app, alpha).at(-1), "[Crew · reminder r1]\nПроверить зависимости\n(You set it Tue 2026-12-01 10:00. It repeats every Mon, Thu 09:30; next Mon 2026-12-07 09:30. crew later cancel r1 stops it.)");
      await answer(app, alpha);
      const count = sentTo(app, alpha).length;
      app.clock.set("2026-12-09T12:00:00Z");
      await settle(app);
      assert.equal(sentTo(app, alpha).length, count + 1, "one firing for the missed time");
      assert.equal(sentTo(app, alpha).at(-1), "[Crew · reminder r1]\nПроверить зависимости\n(It was due Mon 2026-12-07 09:30; Crew was not running then, so it comes late. You set it Tue 2026-12-01 10:00. It repeats every Mon, Thu 09:30; next Thu 2026-12-10 09:30. crew later cancel r1 stops it.)");
      assert.equal(app.supervisor.agentView("alpha").schedules[0]!.nextAt, "2026-12-10T09:30:00.000Z");
      assert.equal(app.store.schedule(1)!.runs, 2);
    } finally {
      await app.cleanup();
    }
  });

  test("--until ends a repeating reminder after its last time", async () => {
    const app = makeApp();
    try {
      const { alpha } = await boot(app);
      assert.equal(app.schedules.addReminder("alpha", { every: "daily 09:00", until: "2026-12-03 12:00", text: "Утренний обход" }).text, "r1 set: daily 09:00 until Thu 2026-12-03 12:00, first Wed 2026-12-02 09:00");
      app.clock.set("2026-12-02T09:00:00Z");
      await settle(app);
      assert.match(sentTo(app, alpha).at(-1)!, /next Thu 2026-12-03 09:00\. crew later cancel r1 stops it\.\)$/);
      await answer(app, alpha);
      app.clock.set("2026-12-03T09:00:00Z");
      await settle(app);
      assert.match(sentTo(app, alpha).at(-1)!, /It repeated daily 09:00 until Thu 2026-12-03 12:00; this was the last time, and it is now off your list\.\)$/);
      assert.equal(app.store.schedule(1)!.doneBy, "ended");
      assert.deepEqual(app.supervisor.agentView("alpha").schedules, []);
    } finally {
      await app.cleanup();
    }
  });

  test("refusals: both or neither of --at and --every, a short interval, the past, an --until before the first time, empty or long text, too many", async () => {
    const app = makeApp();
    try {
      await boot(app);
      const refused = (input: Parameters<TestApp["schedules"]["addReminder"]>[1]) => {
        try {
          app.schedules.addReminder("alpha", input);
        } catch (error) {
          return (error as Error).message;
        }
        return "accepted";
      };
      assert.match(refused({ at: "10:00", every: "2h", text: "x" }), /^give exactly one of --at and --every/);
      assert.match(refused({ text: "x" }), /^give exactly one of --at and --every/);
      assert.match(refused({ every: "10m", text: "x" }), /^a repeating reminder runs at most every 15 min; to wait for something, use crew watch$/);
      assert.match(refused({ at: "2026-11-01 10:00", text: "x" }), /has already passed/);
      assert.match(refused({ at: "thu 10:00", until: "fri 10:00", text: "x" }), /^--until goes with --every only$/);
      assert.match(refused({ every: "mon 10:00", until: "sat 10:00", text: "x" }), /^--until Sat 2026-12-05 10:00 comes before the first time, Mon 2026-12-07 10:00$/);
      assert.match(refused({ at: "thu 10:00", text: "   " }), /^the text is empty/);
      assert.equal(refused({ at: "thu 10:00", text: "x".repeat(201) }), "the text is 201 characters; keep it to one line of at most 200");
      for (let i = 0; i < 50; i += 1) app.schedules.addReminder("alpha", { at: `+${i + 1}h`, text: `n${i}` });
      assert.match(refused({ at: "thu 10:00", text: "one more" }), /^you already have 50 open reminders and watchers/);
      assert.equal(app.supervisor.agentView("beta").schedules.length, 0, "each agent has its own list");
    } finally {
      await app.cleanup();
    }
  });

  test("a reminder for an agent without a usable thread starts a new context that carries it", async () => {
    const app = makeApp();
    try {
      const { alpha } = await boot(app);
      app.schedules.addReminder("alpha", { at: "+1h", text: "Посмотреть релиз" });
      app.agents.dropContext("alpha", "test");
      app.clock.advance(61 * MIN);
      await settle(app);
      const fresh = app.store.agent("alpha")!.current_thread_id!;
      assert.notEqual(fresh, alpha);
      const first = app.fake.userMessages(fresh)[0]!;
      assert.match(first, /\nNow handle this message in this same turn:\n\n\[Crew · reminder r1 · Tue 2026-12-01 11:01\]\nПосмотреть релиз\n/);
      assert.match(first, /\n## Your reminders and watchers in Crew \(crew later, crew watch\)\n\(none\)\n## Other super agents \(crew tell <id>\)\nbeta · Beta · [^\n]*\/projects\/beta\n## Your conversations with other super agents, last 3 days \(crew reply <id>\)\n\(none\)\n## What reached you/);
    } finally {
      await app.cleanup();
    }
  });
});

describe("watchers", () => {
  test("Crew runs the check in the project folder; exit 1 waits, exit 0 wakes the agent with the output and closes it", async () => {
    const script = scripted([{ exit: 1, timedOut: false, output: "1.0 (7) · PROCESSING\n" }, { exit: 0, timedOut: false, output: "noise\n1.0 (7) · VALID\n\n" }]);
    const app = makeApp({ overrides: { runCheck: script.runCheck, checkTimeoutMs: 1234 } });
    try {
      const { alpha } = await boot(app);
      const root = join(app.fx.dir, "projects/alpha");
      mkdirSync(root, { recursive: true });
      const before = sentTo(app, alpha).length;
      const added = app.schedules.addWatch("alpha", { check: "node scripts/asc.ts builds --limit 1 | grep -q VALID", task: "tf", text: "Сборка TestFlight обработана" });
      assert.equal(added.text, "w1 watching: every 5 min until Tue 2026-12-08 10:00, first check now");
      await app.schedules.idle();
      assert.deepEqual(script.calls, [{ command: "node scripts/asc.ts builds --limit 1 | grep -q VALID", cwd: root, timeoutMs: 1234 }]);
      const view = app.supervisor.agentView("alpha").schedules;
      assert.deepEqual(view, [{ id: "w1", kind: "watch", text: "Сборка TestFlight обработана", task: "tf", createdAt: "2026-12-01T10:00:00.000Z", nextAt: "2026-12-01T10:05:00.000Z", repeat: null, every: 5 * MIN, until: "2026-12-08T10:00:00.000Z", check: "node scripts/asc.ts builds --limit 1 | grep -q VALID", lastCheckAt: "2026-12-01T10:00:00.000Z", failing: false }]);
      assert.equal(sentTo(app, alpha).length, before, "not yet: nothing for the agent");
      app.clock.advance(4 * MIN);
      await settle(app);
      assert.equal(script.calls.length, 1, "not before the next check is due");
      app.clock.advance(MIN);
      await settle(app);
      assert.equal(script.calls.length, 2);
      assert.equal(sentTo(app, alpha).at(-1), "[Crew · watch w1 · condition met · task «tf»]\nСборка TestFlight обработана\n(Crew checked every 5 min since Tue 2026-12-01 10:00; check 2 exited 0. The watcher is now off your list.)\nOutput, last lines:\n> noise\n> 1.0 (7) · VALID");
      assert.deepEqual(app.supervisor.agentView("alpha").schedules, []);
      assert.equal(app.store.schedule(1)!.doneBy, "met");
    } finally {
      await app.cleanup();
    }
  });

  test("three failed checks in a row tell the agent once; a 'not yet' clears it; the end of --for reports expiry", async () => {
    const fail = { exit: 127, timedOut: false, output: "bash: asc: command not found\n" };
    const notYet = { exit: 1, timedOut: false, output: "" };
    const script = scripted([fail, fail, fail, { exit: null, timedOut: true, output: "" }, notYet, notYet]);
    const app = makeApp({ overrides: { runCheck: script.runCheck } });
    try {
      const { alpha } = await boot(app);
      const before = sentTo(app, alpha).length;
      app.schedules.addWatch("alpha", { check: "asc builds", every: "10m", for: "1h", text: "Сборка обработана" });
      await app.schedules.idle();
      for (let i = 0; i < 2; i += 1) {
        app.clock.advance(10 * MIN);
        await settle(app);
      }
      assert.equal(sentTo(app, alpha).length, before + 1);
      assert.equal(sentTo(app, alpha).at(-1), "[Crew · watch w1 · check failing]\nСборка обработана\n(The last 3 checks failed; the latest exited 127. Exit 0 means it happened, 1 not yet; anything else counts as a failed check. Crew keeps checking every 10 min until Tue 2026-12-01 11:00. To fix it: crew watch cancel w1, then a new crew watch. The check: asc builds)\nOutput, last lines:\n> bash: asc: command not found");
      assert.equal(app.supervisor.agentView("alpha").schedules[0]!.failing, true);
      await answer(app, alpha);
      app.clock.advance(10 * MIN);
      await settle(app);
      assert.equal(sentTo(app, alpha).length, before + 1, "the fourth failure is not reported again");
      app.clock.advance(10 * MIN);
      await settle(app);
      assert.equal(app.supervisor.agentView("alpha").schedules[0]!.failing, false, "a 'not yet' ends the failing streak");
      app.clock.advance(10 * MIN);
      await settle(app);
      assert.equal(app.store.schedule(1)!.nextAt, "2026-12-01T11:00:00.000Z", "the last check before --for runs out is at its end");
      app.clock.advance(10 * MIN);
      await settle(app);
      assert.equal(script.calls.length, 6, "no check once --for has run out");
      assert.equal(sentTo(app, alpha).at(-1), "[Crew · watch w1 · expired]\nСборка обработана\n(The condition never held: Crew checked 6 times from Tue 2026-12-01 10:00, every 10 min. The last check exited 1 (not yet). The watcher is now off your list; set a new one with crew watch if it still matters.)");
      assert.equal(app.store.schedule(1)!.doneBy, "expired");
    } finally {
      await app.cleanup();
    }
  });

  test("refusals: no check, a bad interval, --for too long or shorter than --every", async () => {
    const app = makeApp({ overrides: { runCheck: scripted([]).runCheck } });
    try {
      await boot(app);
      const refused = (input: Parameters<TestApp["schedules"]["addWatch"]>[1]) => {
        try {
          app.schedules.addWatch("alpha", input);
        } catch (error) {
          return (error as Error).message;
        }
        return "accepted";
      };
      assert.match(refused({ check: " ", text: "x" }), /^--check is required/);
      assert.match(refused({ check: "true", every: "30s", text: "x" }), /^cannot read --every "30s"/);
      assert.match(refused({ check: "true", every: "2d", text: "x" }), /^--every must be between 1 min and 1 d$/);
      assert.match(refused({ check: "true", for: "31d", text: "x" }), /^--for is at most 30 d$/);
      assert.match(refused({ check: "true", every: "2h", for: "1h", text: "x" }), /^--for is shorter than --every/);
      assert.match(refused({ check: "x".repeat(2001), text: "x" }), /^the check is 2001 characters/);
    } finally {
      await app.cleanup();
    }
  });

  test("a watcher cancelled while its check runs does not wake the agent", async () => {
    let release: (result: CheckResult) => void = () => {};
    const pending = new Promise<CheckResult>((resolve) => (release = resolve));
    const app = makeApp({ overrides: { runCheck: scripted([pending]).runCheck } });
    try {
      const { alpha } = await boot(app);
      const before = sentTo(app, alpha).length;
      app.schedules.addWatch("alpha", { check: "slow", text: "Медленная проверка" });
      assert.equal(app.schedules.cancel("alpha", "w1", "agent"), "done");
      release({ exit: 0, timedOut: false, output: "done" });
      await settle(app);
      assert.equal(sentTo(app, alpha).length, before);
      assert.equal(app.store.schedule(1)!.doneBy, "agent");
      assert.equal(app.schedules.cancel("alpha", "w1", "agent"), "already");
      assert.equal(app.schedules.cancel("alpha", "r1", "agent"), "unknown", "w1 is not r1");
      assert.equal(app.schedules.cancel("beta", "w1", "agent"), "unknown", "another agent's item");
    } finally {
      await app.cleanup();
    }
  });
});

describe("removing an item", () => {
  test("Andrei's removal tells the agent in a short event; the agent's own does not; without a usable thread nothing starts", async () => {
    const app = makeApp();
    try {
      const { alpha } = await boot(app);
      app.schedules.addReminder("alpha", { at: "thu 10:00", task: "pay", text: "Оплата" });
      app.schedules.addReminder("alpha", { at: "fri 10:00", text: "Релиз" });
      app.schedules.addReminder("alpha", { at: "sat 10:00", text: "Ретро" });
      const before = sentTo(app, alpha).length;
      assert.equal(app.schedules.cancel("alpha", "r2", "agent"), "done");
      await app.agents.kick("alpha");
      assert.equal(sentTo(app, alpha).length, before);
      assert.equal(app.schedules.cancel("alpha", "r1", "andrei"), "done");
      await app.agents.kick("alpha");
      assert.equal(sentTo(app, alpha).at(-1), "[Crew · reminder r1 · removed by Andrei]\nОплата\n(Andrei removed it from your list in Crew, so it will not fire. Update your memory if it counts on it; otherwise reply (silent).)");
      assert.equal(app.store.schedule(1)!.doneBy, "andrei");
      await answer(app, alpha);
      app.agents.dropContext("alpha", "test");
      assert.equal(app.schedules.cancel("alpha", "r3", "andrei"), "done");
      await app.agents.kick("alpha");
      assert.equal(app.store.agent("alpha")!.current_thread_id, alpha, "no new context for a removal");
      assert.equal(app.store.outbox("alpha").length, 0);
      assert.deepEqual(app.supervisor.agentView("alpha").schedules, []);
    } finally {
      await app.cleanup();
    }
  });

  test("a removal still waiting when the context goes is dropped, not used to start one", async () => {
    const app = makeApp();
    try {
      const { alpha } = await boot(app);
      app.schedules.addReminder("alpha", { at: "thu 10:00", text: "Оплата" });
      await app.agents.sendToAgent("alpha", "[Andrei · text]\nпривет", "andrei-text");
      app.schedules.cancel("alpha", "r1", "andrei");
      assert.equal(app.store.outbox("alpha").length, 1, "held while the agent's turn runs");
      app.agents.dropContext("alpha", "test");
      await app.agents.kick("alpha");
      assert.equal(app.store.agent("alpha")!.current_thread_id, alpha);
      assert.equal(app.store.outbox("alpha").length, 0);
      assert.equal(app.store.events("schedule-removed-skipped").length, 1);
    } finally {
      await app.cleanup();
    }
  });
});

describe("the bootstrap and the order of the list", () => {
  test("a new context lists reminders by time, then watchers, with their state", async () => {
    const app = makeApp({ overrides: { runCheck: scripted([{ exit: 1, timedOut: false, output: "" }]).runCheck } });
    try {
      await boot(app);
      app.schedules.addWatch("alpha", { check: "gh run list | grep -q success", task: "ci", text: "CI зелёный" });
      await app.schedules.idle();
      app.schedules.addReminder("alpha", { every: "mon 09:00", text: "Обзор недели" });
      app.schedules.addReminder("alpha", { at: "thu 10:00", task: "pay", text: "Оплата" });
      assert.deepEqual(app.supervisor.agentView("alpha").schedules.map((item) => item.id), ["r3", "r2", "w1"]);
      app.agents.dropContext("alpha", "test");
      await app.agents.sendToAgent("alpha", "[Sub-agent s1 «A» · turn ended · completed]\nготово", "subagent-event");
      const fresh = app.store.agent("alpha")!.current_thread_id!;
      const first = app.fake.userMessages(fresh)[0]!;
      const section = first.split("## Your reminders and watchers in Crew (crew later, crew watch)\n")[1]!.split("\n## ")[0];
      assert.equal(section, ["r3 · pay · Thu 2026-12-03 10:00 · Оплата", "r2 · - · every Mon 09:00, next Mon 2026-12-07 09:00 · Обзор недели", "w1 · ci · every 5 min until Tue 2026-12-08 10:00, last check Tue 2026-12-01 10:00: not yet · CI зелёный"].join("\n"));
    } finally {
      await app.cleanup();
    }
  });
});

describe("the shell check", () => {
  test("exit codes and output, stdout and stderr together, in the folder given", async () => {
    const met = await runShellCheck("echo found; echo warn >&2; pwd; exit 0", "/tmp", 10_000);
    assert.equal(met.exit, 0);
    assert.equal(met.timedOut, false);
    assert.match(met.output, /found/);
    assert.match(met.output, /warn/);
    assert.match(met.output, /^\/tmp$/m);
    assert.equal((await runShellCheck("exit 1", "/tmp", 10_000)).exit, 1);
    assert.equal((await runShellCheck("exit 3", "/tmp", 10_000)).exit, 3);
    assert.equal((await runShellCheck("command -v node", "/tmp", 10_000)).exit, 0, "node is on the PATH of a check");
  });

  test("a check that runs too long is killed with its children", async () => {
    const started = Date.now();
    const result = await runShellCheck("sleep 20 & sleep 20; wait", "/tmp", 300);
    assert.equal(result.timedOut, true);
    assert.equal(result.exit, null);
    assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  });

  test("stopping Crew kills a running check and records nothing for it", async () => {
    const app = makeApp({ overrides: { runCheck: runShellCheck, checkTimeoutMs: 60_000 } });
    try {
      await boot(app);
      app.schedules.addWatch("alpha", { check: "sleep 30; exit 0", text: "Долгая проверка" });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const started = Date.now();
      app.schedules.stop();
      await app.schedules.idle();
      assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
      assert.equal(app.store.schedule(1)!.runs, 0);
      assert.equal(app.store.schedule(1)!.doneAt, null);
    } finally {
      await app.cleanup();
    }
  });

  test("Crew's own secrets and thread id are not in the check's environment", async () => {
    const saved = { key: process.env.ELEVENLABS_API_KEY, thread: process.env.T3CODE_THREAD_ID };
    process.env.ELEVENLABS_API_KEY = "secret-value";
    process.env.T3CODE_THREAD_ID = "thread-x";
    try {
      const result = await runShellCheck('echo "[$ELEVENLABS_API_KEY|$T3CODE_THREAD_ID]"', "/tmp", 10_000);
      assert.equal(result.output.trim(), "[|]");
    } finally {
      if (saved.key === undefined) delete process.env.ELEVENLABS_API_KEY;
      else process.env.ELEVENLABS_API_KEY = saved.key;
      if (saved.thread === undefined) delete process.env.T3CODE_THREAD_ID;
      else process.env.T3CODE_THREAD_ID = saved.thread;
    }
  });
});
