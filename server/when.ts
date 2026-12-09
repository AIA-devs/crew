export type Rule = { type: "once"; at: string } | { type: "weekly"; days: number[]; time: string } | { type: "interval"; everyMs: number };

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const AT_MAX_AHEAD_MS = 366 * DAY;

const SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_NAMES: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

type Local = { y: number; m: number; d: number; hh: number; mm: number; weekday: number };

const formats = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    formats.set(timeZone, format);
  }
  return format;
}

export function validZone(timeZone: string): string {
  try {
    formatter(timeZone);
    return timeZone;
  } catch {
    return "UTC";
  }
}

export function localParts(date: Date, timeZone: string): Local & { ss: number } {
  const parts = formatter(validZone(timeZone)).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    y: Number(get("year")),
    m: Number(get("month")),
    d: Number(get("day")),
    hh: Number(get("hour")) % 24,
    mm: Number(get("minute")),
    ss: Number(get("second")),
    weekday: SHORT.indexOf(get("weekday")),
  };
}

function offsetMs(date: Date, timeZone: string): number {
  const p = localParts(date, timeZone);
  const wall = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
  return wall - Math.floor(date.getTime() / 1000) * 1000;
}

export function zoned(y: number, m: number, d: number, hh: number, mm: number, timeZone: string): Date {
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wall - offsetMs(new Date(wall), timeZone);
  guess = wall - offsetMs(new Date(guess), timeZone);
  return new Date(guess);
}

function shiftDay(y: number, m: number, d: number, days: number): { y: number; m: number; d: number; weekday: number } {
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate(), weekday: date.getUTCDay() };
}

function clock(text: string): { hh: number; mm: number } | null {
  const match = /^(\d{1,2})[:.](\d{2})$/.exec(text);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  return hh < 24 && mm < 60 ? { hh, mm } : null;
}

export function hhmm(time: { hh: number; mm: number }): string {
  return `${String(time.hh).padStart(2, "0")}:${String(time.mm).padStart(2, "0")}`;
}

export function parseDuration(text: string): number | null {
  const flat = text.trim().toLowerCase().replace(/\s+/g, "");
  const match = /^(?:(\d+)(?:d|days?))?(?:(\d+)(?:h|hrs?|hours?))?(?:(\d+)(?:m|mins?|minutes?))?$/.exec(flat);
  if (!match || (!match[1] && !match[2] && !match[3])) return null;
  const ms = Number(match[1] ?? 0) * DAY + Number(match[2] ?? 0) * HOUR + Number(match[3] ?? 0) * MINUTE;
  return ms > 0 ? ms : null;
}

export function durationText(ms: number): string {
  if (ms % DAY === 0) return `${ms / DAY} d`;
  if (ms % HOUR === 0) return `${ms / HOUR} h`;
  return `${Math.round(ms / MINUTE)} min`;
}

function dayList(text: string): number[] | null {
  const days = new Set<number>();
  for (const part of text.split(/[\s,]+/).filter(Boolean)) {
    const range = /^([a-z]+)-([a-z]+)$/.exec(part);
    if (range) {
      const from = DAY_NAMES[range[1]!];
      const to = DAY_NAMES[range[2]!];
      if (from === undefined || to === undefined) return null;
      for (let day = from; ; day = (day + 1) % 7) {
        days.add(day);
        if (day === to) break;
      }
      continue;
    }
    const day = DAY_NAMES[part];
    if (day === undefined) return null;
    days.add(day);
  }
  return days.size > 0 ? [...days].sort((a, b) => a - b) : null;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const AT_HELP = 'use "2026-12-04 10:00", "thu 10:00", "tomorrow 09:30", "18:00" (all in your time zone) or "+2h", "+90m", "+1d"';

export function parseAt(input: string, now: Date, timeZone: string): Parsed<Date> {
  const text = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return { ok: false, error: `--at is empty: ${AT_HELP}` };
  let at: Date | null = null;
  const relative = /^(?:\+|in )(.+)$/.exec(text);
  if (relative) {
    const ms = parseDuration(relative[1]!);
    if (ms === null) return { ok: false, error: `cannot read "${input}": ${AT_HELP}` };
    at = new Date(now.getTime() + ms);
  } else if (/^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(:\d{2}(\.\d+)?)?(z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const ms = Date.parse(text.toUpperCase());
    if (Number.isNaN(ms)) return { ok: false, error: `cannot read "${input}": ${AT_HELP}` };
    at = new Date(ms);
  } else {
    const dated = /^(\d{4})-(\d{2})-(\d{2})[ t](\d{1,2}[:.]\d{2})$/.exec(text);
    const named = /^([a-z]+) (\d{1,2}[:.]\d{2})$/.exec(text);
    const today = localParts(now, timeZone);
    if (dated) {
      const time = clock(dated[4]!);
      const y = Number(dated[1]);
      const m = Number(dated[2]);
      const d = Number(dated[3]);
      const check = new Date(Date.UTC(y, m - 1, d));
      if (!time || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return { ok: false, error: `cannot read "${input}": ${AT_HELP}` };
      at = zoned(y, m, d, time.hh, time.mm, timeZone);
    } else if (named) {
      const time = clock(named[2]!);
      if (!time) return { ok: false, error: `cannot read "${input}": ${AT_HELP}` };
      const word = named[1]!;
      if (word === "today" || word === "tomorrow") {
        const day = shiftDay(today.y, today.m, today.d, word === "today" ? 0 : 1);
        at = zoned(day.y, day.m, day.d, time.hh, time.mm, timeZone);
      } else {
        const weekday = DAY_NAMES[word];
        if (weekday === undefined) return { ok: false, error: `cannot read "${input}": ${AT_HELP}` };
        for (let i = 0; i < 8 && !at; i += 1) {
          const day = shiftDay(today.y, today.m, today.d, i);
          if (day.weekday !== weekday) continue;
          const candidate = zoned(day.y, day.m, day.d, time.hh, time.mm, timeZone);
          if (candidate.getTime() > now.getTime()) at = candidate;
        }
      }
    } else {
      const time = clock(text);
      if (!time) return { ok: false, error: `cannot read "${input}": ${AT_HELP}` };
      const candidate = zoned(today.y, today.m, today.d, time.hh, time.mm, timeZone);
      if (candidate.getTime() > now.getTime()) at = candidate;
      else {
        const day = shiftDay(today.y, today.m, today.d, 1);
        at = zoned(day.y, day.m, day.d, time.hh, time.mm, timeZone);
      }
    }
  }
  if (!at) return { ok: false, error: `cannot read "${input}": ${AT_HELP}` };
  if (at.getTime() <= now.getTime()) return { ok: false, error: `"${input}" has already passed` };
  if (at.getTime() - now.getTime() > AT_MAX_AHEAD_MS) return { ok: false, error: `"${input}" is more than a year ahead` };
  return { ok: true, value: at };
}

const WHEN_HELP = 'use "90s", "30m", "2h" or "3d" (that long ago), "14:05" or "14:05:30" (today, or yesterday while that time is still ahead), "2026-12-04 14:05[:30]" or "2026-12-04T14:05[:30]" (all in your time zone), or ISO with Z or an offset ("2026-12-04T10:05:00Z")';

const AGO_UNITS: Record<string, number> = { s: 1000, m: MINUTE, h: HOUR, d: DAY };

function wallClock(hh: string, mm: string, ss: string | undefined): { hh: number; mm: number; ss: number } | null {
  const time = { hh: Number(hh), mm: Number(mm), ss: Number(ss ?? 0) };
  return time.hh < 24 && time.mm < 60 && time.ss < 60 ? time : null;
}

function zonedSeconds(y: number, m: number, d: number, time: { hh: number; mm: number; ss: number }, timeZone: string): Date {
  return new Date(zoned(y, m, d, time.hh, time.mm, timeZone).getTime() + time.ss * 1000);
}

export function parseWhen(input: string, now: Date, timeZone: string): Parsed<Date> {
  const text = input.trim().toLowerCase();
  const fail: Parsed<Date> = { ok: false, error: `cannot read "${input}": ${WHEN_HELP}` };
  const ago = /^(\d+)([smhd])$/.exec(text);
  if (ago) {
    const value = new Date(now.getTime() - Number(ago[1]) * AGO_UNITS[ago[2]!]!);
    return Number.isNaN(value.getTime()) ? fail : { ok: true, value };
  }
  if (/^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(:\d{2}(\.\d+)?)?(z|[+-]\d{2}:?\d{2})$/.test(text)) {
    const ms = Date.parse(text.toUpperCase());
    return Number.isNaN(ms) ? fail : { ok: true, value: new Date(ms) };
  }
  const dated = /^(\d{4})-(\d{2})-(\d{2})[ t](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (dated) {
    const time = wallClock(dated[4]!, dated[5]!, dated[6]);
    const y = Number(dated[1]);
    const m = Number(dated[2]);
    const d = Number(dated[3]);
    const check = new Date(Date.UTC(y, m - 1, d));
    if (!time || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return fail;
    return { ok: true, value: zonedSeconds(y, m, d, time, timeZone) };
  }
  const bare = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  const time = bare ? wallClock(bare[1]!, bare[2]!, bare[3]) : null;
  if (!time) return fail;
  const today = localParts(now, timeZone);
  const candidate = zonedSeconds(today.y, today.m, today.d, time, timeZone);
  if (candidate.getTime() <= now.getTime()) return { ok: true, value: candidate };
  const day = shiftDay(today.y, today.m, today.d, -1);
  return { ok: true, value: zonedSeconds(day.y, day.m, day.d, time, timeZone) };
}

const EVERY_HELP = 'use "mon 10:00", "mon,thu 09:30", "mon-fri 09:00", "daily 09:00", "weekdays 09:00", "weekends 10:00" (in your time zone) or an interval such as "2h", "30m", "1d"';

export function parseEvery(input: string): Parsed<Rule> {
  const text = input
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^every /, "");
  if (!text) return { ok: false, error: `--every is empty: ${EVERY_HELP}` };
  const interval = parseDuration(text);
  if (interval !== null) return { ok: true, value: { type: "interval", everyMs: interval } };
  const match = /^(.+?) (\d{1,2}[:.]\d{2})$/.exec(text);
  const time = match ? clock(match[2]!) : null;
  if (!match || !time) return { ok: false, error: `cannot read "${input}": ${EVERY_HELP}` };
  const which = match[1]!.trim();
  const days = which === "daily" || which === "day" || which === "every day" ? [0, 1, 2, 3, 4, 5, 6] : which === "weekdays" ? [1, 2, 3, 4, 5] : which === "weekends" ? [0, 6] : dayList(which);
  if (!days) return { ok: false, error: `cannot read "${input}": ${EVERY_HELP}` };
  return { ok: true, value: { type: "weekly", days, time: hhmm(time) } };
}

export function nextWeekly(rule: { days: number[]; time: string }, after: Date, timeZone: string): Date {
  const time = clock(rule.time) ?? { hh: 0, mm: 0 };
  const today = localParts(after, timeZone);
  for (let i = 0; i <= 8; i += 1) {
    const day = shiftDay(today.y, today.m, today.d, i);
    if (!rule.days.includes(day.weekday)) continue;
    const candidate = zoned(day.y, day.m, day.d, time.hh, time.mm, timeZone);
    if (candidate.getTime() > after.getTime()) return candidate;
  }
  return new Date(after.getTime() + 7 * DAY);
}

export function firstAt(rule: Rule, now: Date, timeZone: string): Date {
  if (rule.type === "once") return new Date(rule.at);
  if (rule.type === "weekly") return nextWeekly(rule, now, timeZone);
  return new Date(now.getTime() + rule.everyMs);
}

export function nextAfter(rule: Rule, due: Date, now: Date, timeZone: string): Date | null {
  if (rule.type === "once") return null;
  if (rule.type === "weekly") return nextWeekly(rule, now, timeZone);
  let next = due.getTime() + rule.everyMs;
  if (next <= now.getTime()) next += Math.ceil((now.getTime() - next + 1) / rule.everyMs) * rule.everyMs;
  return new Date(next);
}

export function repeatText(rule: Rule): string | null {
  if (rule.type === "once") return null;
  if (rule.type === "interval") return `every ${durationText(rule.everyMs)}`;
  const days = [...rule.days].sort((a, b) => a - b);
  const key = days.join(",");
  if (key === "0,1,2,3,4,5,6") return `daily ${rule.time}`;
  if (key === "1,2,3,4,5") return `weekdays ${rule.time}`;
  if (key === "0,6") return `weekends ${rule.time}`;
  const ordered = [...days.filter((day) => day !== 0), ...days.filter((day) => day === 0)];
  return `every ${ordered.map((day) => SHORT[day]).join(", ")} ${rule.time}`;
}
