import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { loadConfig } from "../server/config.ts";
import { Store } from "../server/store.ts";
import {
  CLAUDE_USAGE_URL,
  claudeSignIn,
  ELEVENLABS_STATS_URL,
  ELEVENLABS_SUBSCRIPTION_URL,
  type Fetcher,
  paceOf,
  parseClaudeUsage,
  parseElevenLabsSubscription,
  retryAfterMs,
  spentFromSamples,
  sumCharacterStats,
  CLAUDE_READINGS_SETTING,
  Usage,
  USAGE_ERRORS,
  type UsageMeter,
  usageMeter,
  type UsagePoint,
} from "../server/usage.ts";
import { Clock, makeApp, tempDir, type TestApp, waitFor } from "./helpers.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse("2026-12-04T23:00:00.000Z");
const TOKEN = "sk-ant-oat01-test-access-token";
const REFRESH = "sk-ant-ort01-test-refresh-token";
const KEY = "elevenlabs-test-key";

const CLAUDE_ANSWER = {
  five_hour: null,
  seven_day: { utilization: 19.0, utilization_precise: 18.6, resets_at: "2026-12-11T07:00:00.451645+00:00", limit_dollars: null },
  seven_day_oauth_apps: null,
  seven_day_opus: null,
  seven_day_sonnet: null,
  extra_usage: { is_enabled: false, monthly_limit: null },
  limits: [
    { kind: "weekly_all", group: "weekly", percent: 19, severity: "normal", resets_at: "2026-12-11T07:00:00.451645+00:00", scope: null, is_active: true, percent_precise: 18.6 },
    { kind: "weekly_scoped", group: "weekly", percent: 0, severity: "normal", resets_at: "2026-12-11T07:00:00.451832+00:00", scope: { model: { id: null, display_name: "Fable" }, surface: null }, is_active: false, percent_precise: 0.0 },
  ],
  seven_day_breakdown: { as_of: "2026-12-04T22:51:54.485498+00:00", window_started_at: "2026-12-04T07:00:00.451645+00:00", rows: [{ key: "claude_code", display_name: "Claude Code", percent: 100, percent_of_limit: 19 }] },
};

const SUBSCRIPTION = {
  tier: "creator",
  character_count: 62061,
  character_limit: 131840,
  next_character_count_reset_unix: Date.parse("2026-12-20T10:00:00.000Z") / 1000,
  character_refresh_period: "monthly_period",
};

function stats(now: number): unknown {
  return { time: [now - 25 * HOUR, now - 24 * HOUR, now - 12 * HOUR, now - HOUR], usage: { All: [5000, 1000, 2000, 1184] } };
}

function claudeWithReset(resetsAt: string): unknown {
  return { ...CLAUDE_ANSWER, seven_day_breakdown: undefined, limits: [{ ...CLAUDE_ANSWER.limits[0], resets_at: resetsAt }] };
}

function claudeWeekly(used: number): unknown {
  return { ...CLAUDE_ANSWER, limits: [{ ...CLAUDE_ANSWER.limits[0], percent: Math.round(used), percent_precise: used }] };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function credentials(token = TOKEN, expiresAt = NOW + HOUR): string {
  return JSON.stringify({ claudeAiOauth: { accessToken: token, refreshToken: REFRESH, expiresAt, scopes: ["user:inference"] } });
}

type Call = { url: string; headers: Record<string, string> };

function fakeFetch(calls: Call[], route: (url: string) => Response | Promise<Response>): Fetcher {
  return async (url, init) => {
    calls.push({ url, headers: init.headers });
    return route(url);
  };
}

type Reply = () => Response | Promise<Response>;

type Harness = {
  usage: Usage;
  restart(on?: boolean): void;
  store: Store;
  calls: Call[];
  events: [string, unknown][];
  reads: string[];
  changes: () => number;
  state: { now: number; credentials: string | null; accounts: Record<string, string | null>; key: string | null; claude: Reply; subscription: Reply; stats: Reply };
  claudeCalls: () => number;
  close(): void;
};

const harnesses: Harness[] = [];

function harness(enabled = true, accounts: string[] = []): Harness {
  const dir = tempDir("crew-usage-");
  const store = new Store(join(dir, "crew.sqlite"));
  const calls: Call[] = [];
  const events: [string, unknown][] = [];
  const reads: string[] = [];
  let changes = 0;
  const state = {
    now: NOW,
    credentials: credentials() as string | null,
    accounts: {} as Record<string, string | null>,
    key: KEY as string | null,
    claude: (() => json(CLAUDE_ANSWER)) as Reply,
    subscription: (() => json(SUBSCRIPTION)) as Reply,
    stats: (() => json(stats(state.now))) as Reply,
  };
  const route = (url: string): Response | Promise<Response> => {
    if (url === CLAUDE_USAGE_URL) return state.claude();
    if (url === ELEVENLABS_SUBSCRIPTION_URL) return state.subscription();
    if (url.startsWith(`${ELEVENLABS_STATS_URL}?`)) return state.stats();
    return json({}, 404);
  };
  const create = (on = enabled) => new Usage({
    enabled: on,
    pollMs: 300_000,
    claudeCredentials: join(dir, "claude", ".credentials.json"),
    accounts: () => accounts,
    elevenLabsKey: () => state.key,
    store,
    onChange: () => {
      changes += 1;
    },
    log: (kind, detail) => events.push([kind, detail]),
    fetch: fakeFetch(calls, route),
    readCredentials: (path) => {
      reads.push(path);
      return Object.hasOwn(state.accounts, path) ? state.accounts[path]! : state.credentials;
    },
    now: () => state.now,
  });
  const h: Harness = {
    usage: create(),
    restart: (on) => {
      h.usage.stop();
      h.usage = create(on);
    },
    store,
    calls,
    events,
    reads,
    changes: () => changes,
    state,
    claudeCalls: () => calls.filter((call) => call.url === CLAUDE_USAGE_URL).length,
    close: () => {
      h.usage.stop();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  harnesses.push(h);
  return h;
}

afterEach(() => {
  for (const h of harnesses.splice(0)) h.close();
});

function meter(h: Harness, id: UsageMeter["id"]): UsageMeter {
  const found = h.usage.meters().find((item) => item.id === id);
  assert.ok(found, `${id} meter`);
  return found;
}

describe("usage: Claude's answer", () => {
  test("the real answer: only active limits, in the given order, percents to one decimal, the weekly limit is the main one and its window starts at the breakdown's start", () => {
    const reading = parseClaudeUsage(CLAUDE_ANSWER);
    assert.deepEqual(reading, {
      limits: [{ label: "Week, all models", usedPercent: 18.6, resetsAt: "2026-12-11T07:00:00.000Z", severity: "normal" }],
      main: { usedPercent: 18.6, resetsAt: "2026-12-11T07:00:00.000Z", windowStart: "2026-12-04T07:00:00.000Z" },
      detail: null,
    });
  });

  test("labels by kind: session, all models, scoped by model or surface, unknown kinds readable; a missing severity comes from the thresholds", () => {
    const row = (kind: string, extra: Record<string, unknown> = {}) => ({ kind, group: "weekly", percent: 10, percent_precise: 10.04, severity: "normal", resets_at: "2026-12-11T07:00:00Z", scope: null, is_active: true, ...extra });
    const reading = parseClaudeUsage({
      limits: [
        row("session", { group: "session", percent_precise: 76.25, severity: "warning", resets_at: "2026-12-05T01:00:00Z" }),
        row("weekly_all", { percent_precise: undefined, percent: 91, severity: undefined }),
        row("weekly_scoped", { scope: { model: { id: null, display_name: "Fable" }, surface: null } }),
        row("weekly_scoped", { scope: { model: null, surface: "claude_code" } }),
        row("weekly_scoped", { scope: null }),
        row("monthly_extra", { group: "monthly", severity: "loud" }),
        row("", { group: "daily" }),
        row("weekly_scoped", { is_active: false }),
        row("broken", { percent: null, percent_precise: null }),
      ],
    });
    assert.deepEqual(
      reading.limits.map((limit) => [limit.label, limit.usedPercent, limit.severity]),
      [
        ["Session (5 h)", 76.3, "warning"],
        ["Week, all models", 91, "critical"],
        ["Week, Fable only", 10, "normal"],
        ["Week, Claude code only", 10, "normal"],
        ["Week, scoped", 10, "normal"],
        ["Monthly extra", 10, "normal"],
        ["Daily", 10, "normal"],
      ],
    );
    assert.deepEqual(
      reading.limits.map((limit) => limit.scope ?? null),
      [null, null, "fable", "surface:claude_code", "surface:unknown", null, null],
      "a limit on one model or surface says so, so Crew's fallback counts it only for that model",
    );
    assert.deepEqual(reading.main, { usedPercent: 91, resetsAt: "2026-12-11T07:00:00.000Z", windowStart: "2026-12-04T07:00:00.000Z" }, "without the breakdown the window starts 7 days before the reset");
    assert.deepEqual(parseClaudeUsage(claudeWithReset("2026-12-11T06:59:59.552Z")).main!.resetsAt, "2026-12-11T07:00:00.000Z", "a reset a moment before the minute shows as that minute");
  });

  test("without limits the older fields are used, severity from the thresholds; an answer with neither is an error", () => {
    const reading = parseClaudeUsage({
      five_hour: { utilization: 80, resets_at: "2026-12-05T01:00:00+00:00" },
      seven_day: { utilization: 91, utilization_precise: 91.24, resets_at: "2026-12-11T07:00:00+00:00" },
      seven_day_opus: null,
      seven_day_sonnet: { utilization: 10, resets_at: null },
    });
    assert.deepEqual(reading.limits, [
      { label: "Session (5 h)", usedPercent: 80, resetsAt: "2026-12-05T01:00:00.000Z", severity: "warning" },
      { label: "Week, all models", usedPercent: 91.2, resetsAt: "2026-12-11T07:00:00.000Z", severity: "critical" },
      { label: "Week, Sonnet only", usedPercent: 10, resetsAt: null, severity: "normal", scope: "sonnet" },
    ]);
    assert.deepEqual(reading.main, { usedPercent: 91.2, resetsAt: "2026-12-11T07:00:00.000Z", windowStart: "2026-12-04T07:00:00.000Z" });
    assert.equal(parseClaudeUsage({ seven_day_opus: { utilization: 5, resets_at: null } }).main, null);
    assert.throws(() => parseClaudeUsage({ five_hour: null, seven_day: null }), /unexpected answer/);
    assert.throws(() => parseClaudeUsage([1, 2]), /unexpected answer/);
  });

  test("the sign-in: token and expiry from the credentials file; anything else is no sign-in", () => {
    assert.deepEqual(claudeSignIn(credentials(TOKEN, 123)), { token: TOKEN, expiresAt: 123 });
    assert.deepEqual(claudeSignIn(JSON.stringify({ claudeAiOauth: { accessToken: TOKEN } })), { token: TOKEN, expiresAt: null });
    for (const text of [null, "", "{", "{}", JSON.stringify({ claudeAiOauth: { accessToken: "" } })]) assert.equal(claudeSignIn(text), null);
  });

  test("retry-after in seconds or as a date, else 15 minutes", () => {
    assert.equal(retryAfterMs("120", NOW), 120_000);
    assert.equal(retryAfterMs(new Date(NOW + 90_000).toUTCString(), NOW), 90_000);
    assert.equal(retryAfterMs(null, NOW), 15 * MINUTE);
    assert.equal(retryAfterMs("soon", NOW), 15 * MINUTE);
  });
});

describe("usage: ElevenLabs' answer", () => {
  test("one monthly limit with its reset and the credits line; severity by what is left", () => {
    assert.deepEqual(parseElevenLabsSubscription(SUBSCRIPTION), {
      limits: [{ label: "Month", usedPercent: 47.1, resetsAt: "2026-12-20T10:00:00.000Z", severity: "normal" }],
      main: { usedPercent: 47.1, resetsAt: "2026-12-20T10:00:00.000Z", windowStart: null },
      detail: "62,061 of 131,840 credits used",
      characterLimit: 131840,
    });
    const at = (count: number) => parseElevenLabsSubscription({ ...SUBSCRIPTION, character_count: count }).limits[0]!.severity;
    assert.deepEqual([at(98000), at(98900), at(118000), at(118700)], ["normal", "warning", "warning", "critical"]);
    assert.equal(parseElevenLabsSubscription({ ...SUBSCRIPTION, character_refresh_period: "annual_period" }).limits[0]!.label, "Year");
    assert.equal(parseElevenLabsSubscription({ ...SUBSCRIPTION, character_refresh_period: undefined, next_character_count_reset_unix: null }).limits[0]!.resetsAt, null);
    assert.throws(() => parseElevenLabsSubscription({ character_count: 5, character_limit: 0 }), /unexpected answer/);
  });

  test("the stats sum the hourly buckets that start in the last 24 hours", () => {
    assert.equal(sumCharacterStats(stats(NOW), NOW - 24 * HOUR), 4184);
    assert.equal(sumCharacterStats({ time: [], usage: { All: [] } }, NOW), 0);
    assert.throws(() => sumCharacterStats({ time: [NOW] }, NOW), /unexpected answer/);
  });
});

describe("usage: spent in the last 24 hours and the pace", () => {
  const at = (ms: number) => new Date(ms).toISOString();
  const R1 = "2026-12-05T07:00:00.000Z";
  const R2 = "2026-12-12T07:00:00.000Z";

  test("increases add up from the sample at or before 24 h ago; a new window counts the newer value", () => {
    const samples: UsagePoint[] = [
      { at: at(NOW - 30 * HOUR), used: 50, resetsAt: R1 },
      { at: at(NOW - 24 * HOUR - 5 * MINUTE), used: 80, resetsAt: R1 },
      { at: at(NOW - 20 * HOUR), used: 85, resetsAt: R1 },
      { at: at(NOW - 10 * HOUR), used: 2, resetsAt: R2 },
      { at: at(NOW - 5 * HOUR), used: 5, resetsAt: R2 },
    ];
    assert.deepEqual(spentFromSamples(samples, { usedPercent: 7, resetsAt: R2, windowStart: "2026-12-05T07:00:00.000Z" }, NOW), { spent24h: 12, spentSince: null });
    const dropped: UsagePoint[] = [
      { at: at(NOW - 24 * HOUR), used: 40, resetsAt: null },
      { at: at(NOW - 12 * HOUR), used: 45, resetsAt: null },
      { at: at(NOW - 6 * HOUR), used: 1, resetsAt: null },
    ];
    assert.deepEqual(spentFromSamples(dropped, { usedPercent: 3, resetsAt: null, windowStart: null }, NOW), { spent24h: 8, spentSince: null }, "a drop is a new window even without a reset time");
    const moved: UsagePoint[] = [{ at: at(NOW - 24 * HOUR), used: 40, resetsAt: R1 }];
    assert.deepEqual(spentFromSamples(moved, { usedPercent: 41, resetsAt: R2, windowStart: null }, NOW), { spent24h: 41, spentSince: null }, "a reset time moved by more than an hour is a new window");
    const jitter: UsagePoint[] = [{ at: at(NOW - 24 * HOUR), used: 40, resetsAt: R1 }];
    assert.deepEqual(spentFromSamples(jitter, { usedPercent: 41.5, resetsAt: "2026-12-05T07:00:00.451Z", windowStart: null }, NOW), { spent24h: 1.5, spentSince: null });
  });

  test("with no sample from 24 h ago the start of the window counts as 0%; spentSince is the earliest known point unless it is within 10 minutes of 24 h ago", () => {
    const current = (windowStart: string | null, used = 4) => ({ usedPercent: used, resetsAt: R2, windowStart });
    assert.deepEqual(spentFromSamples([], current(at(NOW - 6 * HOUR)), NOW), { spent24h: 4, spentSince: at(NOW - 6 * HOUR) });
    assert.deepEqual(spentFromSamples([], current(at(NOW - 24 * HOUR + 5 * MINUTE)), NOW), { spent24h: 4, spentSince: null });
    assert.deepEqual(spentFromSamples([], current(at(NOW - 3 * 24 * HOUR)), NOW), { spent24h: null, spentSince: null });
    assert.deepEqual(spentFromSamples([], current(null), NOW), { spent24h: null, spentSince: null });
    const recent: UsagePoint[] = [{ at: at(NOW - 3 * HOUR), used: 10, resetsAt: R2 }];
    assert.deepEqual(spentFromSamples(recent, current(at(NOW - 3 * 24 * HOUR), 12), NOW), { spent24h: 2, spentSince: at(NOW - 3 * HOUR) });
    const oldWindow: UsagePoint[] = [
      { at: at(NOW - 20 * HOUR), used: 90, resetsAt: R1 },
      { at: at(NOW - 2 * HOUR), used: 3, resetsAt: R2 },
    ];
    assert.deepEqual(spentFromSamples(oldWindow, current(at(NOW - 8 * HOUR), 5), NOW), { spent24h: 5, spentSince: at(NOW - 20 * HOUR) });
  });

  test("a sample older than 25 hours is no baseline: the spend starts at the next known point", () => {
    const samples: UsagePoint[] = [
      { at: at(NOW - 30 * HOUR), used: 10, resetsAt: R2 },
      { at: at(NOW - 2 * HOUR), used: 25, resetsAt: R2 },
    ];
    assert.deepEqual(spentFromSamples(samples, { usedPercent: 30, resetsAt: R2, windowStart: at(NOW - 3 * 24 * HOUR) }, NOW), { spent24h: 5, spentSince: at(NOW - 2 * HOUR) });
    assert.deepEqual(spentFromSamples(samples.slice(0, 1), { usedPercent: 30, resetsAt: R2, windowStart: null }, NOW), { spent24h: null, spentSince: null });
  });

  test("the pace: the rate of the last 24 h (or since spentSince) until the reset runs past what is left", () => {
    const main = (hours: number) => ({ usedPercent: 50, resetsAt: at(NOW + hours * HOUR), windowStart: null });
    assert.equal(paceOf({ spent24h: 20, spentSince: null }, main(72), NOW), true);
    assert.equal(paceOf({ spent24h: 20, spentSince: null }, main(48), NOW), false);
    assert.equal(paceOf({ spent24h: 2, spentSince: at(NOW - 2 * HOUR) }, main(72), NOW), true);
    assert.equal(paceOf({ spent24h: 2, spentSince: at(NOW - 30 * MINUTE) }, main(72), NOW), false, "less than an hour covered");
    assert.equal(paceOf({ spent24h: 0, spentSince: null }, main(72), NOW), false);
    assert.equal(paceOf({ spent24h: null, spentSince: null }, main(72), NOW), false);
    assert.equal(paceOf({ spent24h: 20, spentSince: null }, { usedPercent: 50, resetsAt: null, windowStart: null }, NOW), false);
  });

  test("a meter: what is left of the limit that stops first, its reset, the worst severity", () => {
    const built = usageMeter({
      id: "claude",
      name: "Claude",
      reading: {
        limits: [
          { label: "Week, all models", usedPercent: 18.6, resetsAt: "2026-12-11T07:00:00.000Z", severity: "normal" },
          { label: "Session (5 h)", usedPercent: 80.04, resetsAt: "2026-12-05T01:00:00.000Z", severity: "warning" },
        ],
        main: { usedPercent: 18.6, resetsAt: "2026-12-11T07:00:00.000Z", windowStart: null },
        detail: null,
      },
      spent: { spent24h: 3, spentSince: null },
      now: NOW,
    });
    assert.deepEqual([built.leftPercent, built.severity, built.resetsAt, built.pace, built.checkedAt, built.error], [20, "warning", "2026-12-05T01:00:00.000Z", false, "2026-12-04T23:00:00.000Z", null]);
  });
});

describe("usage: checks", () => {
  test("a check reads the sign-in every time, sends each secret only to its own service, builds both meters and keeps one sample per meter", async () => {
    const h = harness();
    await h.usage.check();
    assert.deepEqual(h.usage.meters(), [
      {
        id: "claude",
        name: "Claude",
        leftPercent: 81.4,
        severity: "normal",
        resetsAt: "2026-12-11T07:00:00.000Z",
        spent24h: 18.6,
        spentSince: "2026-12-04T07:00:00.000Z",
        pace: true,
        limits: [{ label: "Week, all models", usedPercent: 18.6, resetsAt: "2026-12-11T07:00:00.000Z", severity: "normal" }],
        detail: null,
        checkedAt: "2026-12-04T23:00:00.000Z",
        error: null,
      },
      {
        id: "elevenlabs",
        name: "ElevenLabs",
        leftPercent: 52.9,
        severity: "normal",
        resetsAt: "2026-12-20T10:00:00.000Z",
        spent24h: 3.2,
        spentSince: null,
        pace: false,
        limits: [{ label: "Month", usedPercent: 47.1, resetsAt: "2026-12-20T10:00:00.000Z", severity: "normal" }],
        detail: "62,061 of 131,840 credits used",
        checkedAt: "2026-12-04T23:00:00.000Z",
        error: null,
      },
    ]);
    const claude = h.calls.find((call) => call.url === CLAUDE_USAGE_URL)!;
    assert.deepEqual(claude.headers, { authorization: `Bearer ${TOKEN}`, "anthropic-beta": "oauth-2025-04-20", "user-agent": "crew" });
    const eleven = h.calls.filter((call) => call.url !== CLAUDE_USAGE_URL);
    assert.deepEqual(eleven.map((call) => call.headers), [{ "xi-api-key": KEY }, { "xi-api-key": KEY }]);
    assert.equal(eleven[1]!.url, `${ELEVENLABS_STATS_URL}?start_unix=${NOW - 25 * HOUR}&end_unix=${NOW}&aggregation_interval=hour`);
    assert.equal(h.reads.length, 1);
    assert.equal(h.store.usageSamples("claude", "2000-01-01T00:00:00.000Z").length, 1);
    assert.deepEqual(h.store.usageSamples("elevenlabs", "2000-01-01T00:00:00.000Z"), [{ at: "2026-12-04T23:00:00.000Z", used: 47.1, resetsAt: "2026-12-20T10:00:00.000Z" }]);
    const changes = h.changes();
    assert.ok(changes >= 1);
    await h.usage.check();
    assert.equal(h.changes(), changes, "unchanged meters are not reported again");
    h.state.now += HOUR;
    h.state.credentials = credentials("sk-ant-oat01-renewed", NOW + 5 * HOUR);
    h.state.claude = () => json(claudeWeekly(20));
    await h.usage.check();
    assert.equal(h.calls.filter((call) => call.url === CLAUDE_USAGE_URL).at(-1)!.headers.authorization, "Bearer sk-ant-oat01-renewed");
    assert.deepEqual([meter(h, "claude").spent24h, meter(h, "claude").spentSince, meter(h, "claude").checkedAt], [20, "2026-12-04T07:00:00.000Z", "2026-12-05T00:00:00.000Z"]);
    assert.equal(h.reads.length, 3);
    assert.ok(h.changes() > changes);
  });

  test("another Claude account (a T3 instance with its own profile) is checked with its own sign-in and kept apart: no app meter, no samples, its own errors", async () => {
    const h = harness(true, ["/srv/claude-micro1", "/srv/claude-micro1/", "/srv/claude-empty"]);
    h.state.accounts["/srv/claude-micro1/.credentials.json"] = credentials("sk-ant-oat01-micro1");
    h.state.accounts["/srv/claude-empty/.credentials.json"] = null;
    await h.usage.check();
    assert.deepEqual(h.usage.meters().map((item) => item.id), ["claude", "elevenlabs"], "the apps keep their two meters");
    assert.deepEqual(h.calls.filter((call) => call.url === CLAUDE_USAGE_URL).map((call) => call.headers.authorization).sort(), ["Bearer sk-ant-oat01-micro1", `Bearer ${TOKEN}`], "one request per account, each with its own token");
    const micro = h.usage.accountMeter("/srv/claude-micro1/")!;
    assert.deepEqual([micro.leftPercent, micro.resetsAt, micro.spent24h, micro.limits.map((limit) => limit.label), micro.error], [81.4, "2026-12-11T07:00:00.000Z", null, ["Week, all models"], null]);
    assert.equal(h.usage.accountMeter("/srv/claude-empty"), null);
    assert.equal(h.usage.accountMeter("/srv/other"), null);
    assert.equal(h.store.usageSamples("claude", "2000-01-01T00:00:00.000Z").length, 1, "only the main account keeps samples");
    assert.deepEqual(h.events, [["usage-error", { meter: "claude", home: "/srv/claude-empty", error: USAGE_ERRORS.claudeSignInMissing }]]);
    h.state.now += 2 * MINUTE;
    h.state.claude = () => json({}, 500);
    await h.usage.refresh();
    assert.equal(h.usage.accountMeter("/srv/claude-micro1")!.error, USAGE_ERRORS.claudeHttp(500), "a failed check keeps the last values");
    assert.equal(h.usage.accountMeter("/srv/claude-micro1")!.leftPercent, 81.4);
  });

  test("whether a sign-in works is asked without a turn: accepted, refused, emptied, expired or not known, each account with its own file", async () => {
    const h = harness(true, ["/srv/claude-micro1"]);
    await h.usage.check();
    const home = dirname(h.reads[0]!);
    assert.equal(await h.usage.signIn(home), "ok");
    const mark = h.usage.signInMark(home)!;
    assert.match(mark, /^[0-9a-f]{64}$/);
    h.state.credentials = credentials("sk-ant-oat01-renewed");
    assert.notEqual(h.usage.signInMark(home), mark);
    for (const [status, expected] of [[401, "refused"], [403, "unsure"], [500, "unsure"]] as const) {
      h.state.claude = () => json({}, status);
      assert.equal(await h.usage.signIn(home), expected);
    }
    h.state.claude = () => json(CLAUDE_ANSWER);
    const asked = h.claudeCalls();
    h.state.credentials = JSON.stringify({ claudeAiOauth: { accessToken: "", refreshToken: "", expiresAt: 0 } });
    assert.equal(await h.usage.signIn(home), "missing");
    h.state.credentials = JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: REFRESH, expiresAt: h.state.now - MINUTE } });
    assert.equal(await h.usage.signIn(home), "expired");
    h.state.credentials = credentials(TOKEN, h.state.now + 4 * MINUTE);
    assert.equal(await h.usage.signIn(home), "expired", "due for renewal: one turn renews it, not all of them at once");
    h.state.credentials = "{ half a file";
    assert.equal(await h.usage.signIn(home), "unsure");
    h.state.credentials = null;
    assert.equal(await h.usage.signIn(home), "missing", "the file was there before");
    assert.equal(await h.usage.signIn("/srv/claude-other"), "unsure", "no file was ever read here: the sign-in may live elsewhere");
    assert.equal(h.usage.signInMark(home), null);
    assert.equal(h.claudeCalls(), asked, "none of these needs a request");
    h.state.accounts["/srv/claude-micro1/.credentials.json"] = credentials("sk-ant-oat01-micro1");
    assert.equal(await h.usage.signIn("/srv/claude-micro1"), "ok");
    assert.equal(h.calls.at(-1)!.headers.authorization, "Bearer sk-ant-oat01-micro1");
    h.state.claude = () => new Response("{}", { status: 429, headers: { "retry-after": "600" } });
    assert.equal(await h.usage.signIn("/srv/claude-micro1"), "unsure");
    const waits = h.claudeCalls();
    assert.equal(await h.usage.signIn("/srv/claude-micro1"), "unsure");
    assert.equal(h.claudeCalls(), waits, "a rate limit is respected");
  });

  test("a restart keeps the last reading of every Claude account until a check works again, with every limit and its reset; damaged ones are ignored, and off restores nothing", async () => {
    const h = harness(true, ["/srv/claude-micro1"]);
    h.state.claude = () => json({ ...CLAUDE_ANSWER, limits: [...CLAUDE_ANSWER.limits, { kind: "session", group: "session", percent: 98, severity: "critical", resets_at: "2026-12-05T02:00:00.000Z", scope: null, is_active: true }] });
    await h.usage.check();
    const claude = meter(h, "claude");
    const micro = h.usage.accountMeter("/srv/claude-micro1");
    assert.deepEqual(claude.limits.map((limit) => [limit.label, limit.usedPercent, limit.resetsAt]), [["Week, all models", 18.6, "2026-12-11T07:00:00.000Z"], ["Session (5 h)", 98, "2026-12-05T02:00:00.000Z"]]);
    h.state.now += HOUR;
    h.state.credentials = credentials(TOKEN, h.state.now - 1);
    h.restart();
    assert.deepEqual(h.usage.meters(), [claude]);
    assert.deepEqual(h.usage.accountMeter("/srv/claude-micro1"), micro);
    await h.usage.check();
    assert.deepEqual(meter(h, "claude"), { ...claude, error: USAGE_ERRORS.claudeExpired });
    assert.deepEqual(h.usage.accountMeter("/srv/claude-micro1"), { ...micro, error: USAGE_ERRORS.claudeExpired });
    h.state.credentials = credentials(TOKEN, h.state.now + HOUR);
    h.state.claude = () => json(claudeWeekly(2));
    await h.usage.check();
    h.restart();
    assert.deepEqual([meter(h, "claude").leftPercent, meter(h, "claude").checkedAt, h.usage.accountMeter("/srv/claude-micro1")!.leftPercent], [98, new Date(h.state.now).toISOString(), 98], "the newest reading is the one kept");
    h.restart(false);
    assert.deepEqual([h.usage.meters(), h.usage.accountMeter("/srv/claude-micro1")], [[], null]);
    h.store.setSetting(CLAUDE_READINGS_SETTING, { "/srv/claude-micro1": { at: "never", reading: { limits: [] } }, "/srv/other": { at: new Date(NOW).toISOString(), reading: { limits: [null] } }, "/srv/more": "x" });
    h.restart();
    assert.deepEqual(["/srv/claude-micro1", "/srv/other", "/srv/more"].map((home) => h.usage.accountMeter(home)), [null, null, null]);
  });

  test("with samples but no kept reading, as on the first start after an update, the last sample stands for the weekly limit", () => {
    const at = (ms: number) => new Date(ms).toISOString();
    const h = harness();
    h.store.addUsageSample("claude", at(NOW - 3 * HOUR), 96, "2026-12-11T07:00:00.000Z");
    h.store.addUsageSample("claude", at(NOW - HOUR), 97.1, "2026-12-11T07:00:00.000Z");
    h.restart();
    const { leftPercent, resetsAt, limits, spent24h, checkedAt } = meter(h, "claude");
    assert.deepEqual([leftPercent, resetsAt, spent24h, checkedAt], [2.9, "2026-12-11T07:00:00.000Z", 1.1, at(NOW - HOUR)]);
    assert.deepEqual(limits, [{ label: "Week, all models", usedPercent: 97.1, resetsAt: "2026-12-11T07:00:00.000Z", severity: "critical" }]);
  });

  test("samples older than 8 days are pruned at the next check", async () => {
    const h = harness();
    h.store.addUsageSample("claude", new Date(NOW - 9 * 24 * HOUR).toISOString(), 3, null);
    h.store.addUsageSample("claude", new Date(NOW - 7 * 24 * HOUR).toISOString(), 4, null);
    await h.usage.check();
    assert.deepEqual(h.store.usageSamples("claude", "2000-01-01T00:00:00.000Z").map((sample) => sample.used), [4, 18.6]);
  });

  test("a meter appears only after its first successful check; without an ElevenLabs key there is no ElevenLabs meter and no request", async () => {
    const h = harness();
    h.state.key = null;
    h.state.claude = () => json({}, 500);
    await h.usage.check();
    assert.deepEqual(h.usage.meters(), []);
    assert.equal(h.changes(), 0);
    assert.deepEqual(h.events, [["usage-error", { meter: "claude", error: "Claude's usage did not load (HTTP 500)." }]]);
    assert.ok(h.calls.every((call) => call.url === CLAUDE_USAGE_URL));
    h.state.claude = () => json(CLAUDE_ANSWER);
    await h.usage.check();
    assert.deepEqual(h.usage.meters().map((item) => item.id), ["claude"]);
    assert.deepEqual(h.events.at(-1), ["usage-ok", { meter: "claude" }]);
    h.state.key = KEY;
    await h.usage.check();
    assert.deepEqual(h.usage.meters().map((item) => item.id), ["claude", "elevenlabs"]);
    h.state.key = null;
    await h.usage.check();
    assert.deepEqual(h.usage.meters().map((item) => item.id), ["claude"], "a removed key removes the meter");
  });

  test("an expired sign-in sends no request; 401 and 403 say the same; a failed check keeps the last values, logs once and clears when it works again", async () => {
    const h = harness();
    await h.usage.check();
    const before = meter(h, "claude");
    h.state.now += 10 * MINUTE;
    h.state.credentials = credentials(TOKEN, h.state.now - 1);
    await h.usage.check();
    await h.usage.check();
    assert.equal(h.claudeCalls(), 1, "no request with an expired token");
    assert.deepEqual(meter(h, "claude"), { ...before, error: "Claude's sign-in has expired; Claude Code renews it on its next run." });
    assert.deepEqual(h.events, [["usage-error", { meter: "claude", error: USAGE_ERRORS.claudeExpired }]]);
    h.state.credentials = credentials(TOKEN, h.state.now + HOUR);
    for (const status of [401, 403]) {
      h.state.claude = () => json({ error: "unauthorized" }, status);
      await h.usage.check();
      assert.equal(meter(h, "claude").error, USAGE_ERRORS.claudeExpired);
    }
    assert.equal(h.events.length, 1);
    h.state.claude = () => json(CLAUDE_ANSWER);
    await h.usage.check();
    assert.equal(meter(h, "claude").error, null);
    assert.equal(meter(h, "claude").checkedAt, new Date(h.state.now).toISOString());
    assert.deepEqual(h.events.at(-1), ["usage-ok", { meter: "claude" }]);
    h.state.credentials = null;
    await h.usage.check();
    assert.equal(meter(h, "claude").error, "Claude's sign-in was not found.");
  });

  test("429 holds every Claude request until retry-after, or 15 minutes without it", async () => {
    const h = harness();
    h.state.claude = () => json({}, 429, { "retry-after": "120" });
    await h.usage.check();
    assert.equal(h.claudeCalls(), 1);
    assert.deepEqual(h.usage.meters().map((item) => item.id), ["elevenlabs"]);
    h.state.now += 60_000;
    await h.usage.check();
    h.state.now += 59_000;
    await h.usage.check();
    assert.equal(h.claudeCalls(), 1, "no request while it asked to wait");
    assert.deepEqual(h.events, [["usage-error", { meter: "claude", error: "Claude's usage endpoint asked to wait." }]]);
    h.state.now += 2_000;
    h.state.claude = () => json({}, 429);
    await h.usage.check();
    assert.equal(h.claudeCalls(), 2);
    h.state.now += 14 * MINUTE;
    await h.usage.check();
    assert.equal(h.claudeCalls(), 2);
    h.state.now += 2 * MINUTE;
    h.state.claude = () => json(CLAUDE_ANSWER);
    await h.usage.check();
    assert.equal(h.claudeCalls(), 3);
    assert.equal(meter(h, "claude").error, null);
  });

  test("every error is a short sentence without the token, the refresh token or the key", async () => {
    const h = harness();
    await h.usage.check();
    const seen: string[] = [];
    const claude: [Reply, string][] = [
      [() => json({}, 500), "Claude's usage did not load (HTTP 500)."],
      [() => Promise.reject(new Error(`connect ECONNREFUSED with Bearer ${TOKEN}`)), "No answer from Claude's usage endpoint."],
      [() => new Response(`<html>${TOKEN}</html>`, { status: 200 }), "Claude's usage did not load (unexpected answer)."],
      [() => json({ token: TOKEN }), "Claude's usage did not load (unexpected answer)."],
    ];
    const eleven: [Reply, string][] = [
      [() => json({ detail: KEY }, 401), "ElevenLabs refused the key."],
      [() => json({}, 502), "ElevenLabs usage did not load (HTTP 502)."],
      [() => Promise.reject(new Error(`timeout ${KEY}`)), "No answer from ElevenLabs."],
      [() => new Response(`{"key":"${KEY}"`, { status: 200 }), "ElevenLabs usage did not load (unexpected answer)."],
    ];
    for (let index = 0; index < claude.length; index += 1) {
      h.state.claude = claude[index]![0];
      h.state.subscription = eleven[index]![0];
      await h.usage.check();
      assert.deepEqual([meter(h, "claude").error, meter(h, "elevenlabs").error], [claude[index]![1], eleven[index]![1]]);
      seen.push(JSON.stringify(h.usage.meters()));
    }
    seen.push(JSON.stringify(h.events));
    for (const text of seen) for (const secret of [TOKEN, REFRESH, KEY]) assert.ok(!text.includes(secret), `${secret} leaked: ${text}`);
  });

  test("when ElevenLabs' stats fail, the spend comes from Crew's own samples", async () => {
    const h = harness();
    h.state.stats = () => json({}, 500);
    await h.usage.check();
    assert.deepEqual([meter(h, "elevenlabs").spent24h, meter(h, "elevenlabs").spentSince], [null, null]);
    h.state.now += 2 * HOUR;
    h.state.subscription = () => json({ ...SUBSCRIPTION, character_count: 62061 + 1318 });
    await h.usage.check();
    assert.deepEqual([meter(h, "elevenlabs").limits[0]!.usedPercent, meter(h, "elevenlabs").spent24h, meter(h, "elevenlabs").spentSince], [48.1, 1, "2026-12-04T23:00:00.000Z"]);
    assert.equal(meter(h, "elevenlabs").error, null);
  });

  test("refresh checks a meter only when its last check is more than 60 s old; off, nothing is ever checked", async () => {
    const h = harness();
    await h.usage.check();
    const calls = h.calls.length;
    assert.equal(h.usage.refresh(), null);
    h.state.now += 60_000;
    assert.equal(h.usage.refresh(), null);
    h.state.now += 1;
    await h.usage.refresh();
    assert.equal(h.calls.length, calls + 3);
    const off = harness(false);
    off.usage.start();
    assert.equal(off.usage.refresh(), null);
    await off.usage.check();
    off.usage.stop();
    assert.deepEqual([off.calls.length, off.reads.length, off.usage.meters()], [0, 0, []]);
  });

  test("one check at a time per meter", async () => {
    const h = harness();
    let release: () => void = () => {};
    h.state.claude = () => new Promise<Response>((resolve) => {
      release = () => resolve(json(CLAUDE_ANSWER));
    });
    const first = h.usage.checkMeter("claude");
    const second = h.usage.checkMeter("claude");
    assert.equal(first, second);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await first;
    assert.equal(h.claudeCalls(), 1);
  });
});

describe("usage: configuration", () => {
  test("on by default, off with CREW_USAGE=off, and off with CREW_T3=fake unless CREW_USAGE is set", () => {
    assert.deepEqual(
      [{}, { CREW_USAGE: "off" }, { CREW_USAGE: " OFF " }, { CREW_T3: "fake" }, { CREW_T3: "fake", CREW_USAGE: "on" }, { CREW_T3: "fake", CREW_USAGE: "off" }].map((env) => loadConfig(env).usage),
      [true, false, false, false, true, false],
    );
  });

  test("the poll is 5 minutes by default and at least a minute; the sign-in file is in Claude's config folder", () => {
    assert.equal(loadConfig({}).usagePollMs, 300_000);
    assert.equal(loadConfig({ CREW_USAGE_POLL_MS: "1000" }).usagePollMs, 60_000);
    assert.equal(loadConfig({ CREW_USAGE_POLL_MS: "120000" }).usagePollMs, 120_000);
    assert.equal(loadConfig({}).claudeCredentials, join(homedir(), ".claude", ".credentials.json"));
    assert.equal(loadConfig({ CLAUDE_CONFIG_DIR: "/srv/claude" }).claudeCredentials, "/srv/claude/.credentials.json");
    assert.equal(loadConfig({ CLAUDE_CONFIG_DIR: "/srv/claude" }).claudeTranscripts, "/srv/claude/projects");
  });

  test("CREW_USAGE=fake turns it on with sample meters and no network, also with CREW_T3=fake", async (t) => {
    assert.deepEqual(
      [{}, { CREW_USAGE: "on" }, { CREW_USAGE: " Fake " }, { CREW_T3: "fake", CREW_USAGE: "fake" }].map((env) => [loadConfig(env).usage, loadConfig(env).usageFake]),
      [[true, false], [true, false], [true, true], [true, true]],
    );
    const fetched: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => {
      fetched.push(String(url));
      throw new Error("no network in tests");
    });
    const app = makeApp({ env: { CREW_USAGE: "fake" } });
    try {
      await app.usage.check();
      const meters = app.usage.meters();
      assert.deepEqual(meters.map((meter) => [meter.id, meter.leftPercent, meter.error]), [["claude", 81.4, null], ["elevenlabs", 52.9, null]]);
      assert.equal(meters[0]!.spent24h, 18.6);
      assert.ok(meters[0]!.spentSince);
      assert.equal(meters[1]!.detail, "62,061 of 131,840 credits used");
      assert.ok(meters[1]!.spent24h! > 0);
      assert.deepEqual(fetched, []);
    } finally {
      await app.cleanup();
    }
  });
});

type Frame = { t: string; meters?: UsageMeter[]; usage?: UsageMeter[] };

type Client = { socket: WebSocket; frames: Frame[] };

describe("usage: frames", () => {
  let app: TestApp;
  let clients: Client[] = [];
  afterEach(async () => {
    for (const client of clients) client.socket.close();
    clients = [];
    await app?.cleanup();
  });

  async function connect(port: number): Promise<Client> {
    const client: Client = { socket: new WebSocket(`ws://127.0.0.1:${port}/ws`), frames: [] };
    clients.push(client);
    client.socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") client.frames.push(JSON.parse(event.data) as Frame);
    });
    await new Promise<void>((resolve) => client.socket.addEventListener("open", () => resolve()));
    await waitFor(() => client.frames.find((frame) => frame.t === "snapshot"));
    return client;
  }

  test("the snapshot carries the meters; a usage frame goes out only when they change; usage.refresh checks again after 60 s", async () => {
    const calls: Call[] = [];
    let claudeUsed = 18.6;
    const usageFetch = fakeFetch(calls, (url) => {
      if (url === CLAUDE_USAGE_URL) return json(claudeWeekly(claudeUsed));
      if (url === ELEVENLABS_SUBSCRIPTION_URL) return json(SUBSCRIPTION);
      return json(stats(app.clock.ms));
    });
    app = makeApp({ env: { CREW_USAGE: "on" }, clock: new Clock("2026-12-04T23:00:00.000Z"), overrides: { usageFetch } });
    assert.equal(app.cfg.usage, true);
    mkdirSync(join(app.fx.dir, "claude"), { recursive: true });
    writeFileSync(join(app.fx.dir, "claude", ".credentials.json"), credentials(TOKEN, app.clock.ms + HOUR));
    mkdirSync(dirname(app.cfg.elevenLabsKeyFile), { recursive: true });
    writeFileSync(app.cfg.elevenLabsKeyFile, `${KEY}\n`);
    const port = await app.listen();
    const first = await connect(port);
    assert.deepEqual(first.frames.find((frame) => frame.t === "snapshot")!.usage, []);
    const usageFrames = () => first.frames.filter((frame) => frame.t === "usage");
    await app.usage.check();
    const both = await waitFor(() => usageFrames().find((frame) => frame.meters?.length === 2));
    assert.deepEqual(both.meters!.map((item) => [item.id, item.leftPercent, item.spent24h, item.error]), [["claude", 81.4, 18.6, null], ["elevenlabs", 52.9, 3.2, null]]);
    const count = usageFrames().length;
    const fetched = calls.length;
    await app.usage.check();
    assert.equal(calls.length, fetched + 3);
    first.socket.send(JSON.stringify({ t: "usage.refresh" }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(usageFrames().length, count, "an unchanged list is not sent again");
    assert.equal(calls.length, fetched + 3, "usage.refresh within 60 s checks nothing");
    const second = await connect(port);
    assert.deepEqual(second.frames.find((frame) => frame.t === "snapshot")!.usage, app.usage.meters());
    app.clock.advance(61_000);
    claudeUsed = 25;
    first.socket.send(JSON.stringify({ t: "usage.refresh" }));
    const updated = await waitFor(() => usageFrames().find((frame) => frame.meters?.[0]?.leftPercent === 75));
    assert.equal(updated.meters![0]!.checkedAt, new Date(app.clock.ms).toISOString());
    assert.equal(calls.length, fetched + 6);
    await waitFor(() => second.frames.find((frame) => frame.t === "usage" && frame.meters?.[0]?.leftPercent === 75));
  });
});
