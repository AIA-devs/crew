import { strict as assert } from "node:assert";
import { describe, test } from "node:test";
import { everyLabel, untilShort, whenShort } from "../web/src/time.ts";

const now = new Date(2026, 11, 2, 15, 0).getTime();
const at = (month: number, day: number, h: number, m: number, year = 2026) => new Date(year, month, day, h, m).toISOString();

describe("whenShort", () => {
  test("today, tomorrow and yesterday by the local calendar day", () => {
    assert.equal(whenShort(at(11, 2, 18, 30), now), "Today 18:30");
    assert.equal(whenShort(at(11, 2, 9, 5), now), "Today 09:05");
    assert.equal(whenShort(at(11, 3, 0, 0), now), "Tomorrow 00:00");
    assert.equal(whenShort(at(11, 3, 10, 0), now), "Tomorrow 10:00");
    assert.equal(whenShort(at(11, 1, 23, 59), now), "Yesterday 23:59");
  });

  test("the weekday within the next six days, the date after that", () => {
    assert.equal(whenShort(at(11, 4, 10, 0), now), "Fri 10:00");
    assert.equal(whenShort(at(11, 8, 7, 45), now), "Tue 07:45");
    assert.equal(whenShort(at(11, 9, 10, 0), now), "Dec 9, 10:00");
    assert.equal(whenShort(at(11, 14, 10, 0), now), "Dec 14, 10:00");
    assert.equal(whenShort(at(10, 20, 8, 0), now), "Nov 20, 08:00");
  });

  test("the year only when it is not this year", () => {
    assert.equal(whenShort(at(0, 3, 10, 0, 2027), now), "Jan 3, 2027, 10:00");
    assert.equal(whenShort(at(11, 31, 23, 0), now), "Dec 31, 23:00");
  });

  test("nothing for a missing or broken time", () => {
    assert.equal(whenShort(null, now), "");
    assert.equal(whenShort(undefined, now), "");
    assert.equal(whenShort("not a date", now), "");
  });
});

describe("untilShort", () => {
  test("only the clock for today, lower case for tomorrow, otherwise as whenShort", () => {
    assert.equal(untilShort(at(11, 2, 17, 40), now), "17:40");
    assert.equal(untilShort(at(11, 3, 9, 0), now), "tomorrow 09:00");
    assert.equal(untilShort(at(11, 5, 14, 40), now), "Sat 14:40");
    assert.equal(untilShort(at(11, 20, 12, 0), now), "Dec 20, 12:00");
    assert.equal(untilShort(null, now), "");
  });
});

describe("everyLabel", () => {
  test("minutes, hours and days", () => {
    assert.equal(everyLabel(60_000), "every 1 min");
    assert.equal(everyLabel(5 * 60_000), "every 5 min");
    assert.equal(everyLabel(90 * 60_000), "every 90 min");
    assert.equal(everyLabel(2 * 3_600_000), "every 2 h");
    assert.equal(everyLabel(36 * 3_600_000), "every 36 h");
    assert.equal(everyLabel(86_400_000), "every 1 d");
    assert.equal(everyLabel(3 * 86_400_000), "every 3 d");
  });

  test("seconds below a minute, nothing without a positive interval", () => {
    assert.equal(everyLabel(30_000), "every 30 s");
    assert.equal(everyLabel(0), "");
    assert.equal(everyLabel(null), "");
    assert.equal(everyLabel(-5), "");
  });
});
