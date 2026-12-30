import { strict as assert } from "node:assert";
import { describe, test } from "node:test";
import { environmentsOf } from "../web/src/environments.ts";
import { PRESS_ACK_MS, PRESS_LEG_MS, watchPress, type Timers } from "../web/src/pressWatch.ts";
import { roomLayout, type RoomInput } from "../web/src/room.ts";
import { stagePhase } from "../web/src/stagePhase.ts";
import { callFromBody, callSince } from "../web/src/transfer.ts";
import type { AgentView, CallView, Look, Message, RoomSeat } from "../web/src/types.ts";

const NOW = Date.parse("2026-12-18T12:00:00.000Z");
const MAC = { name: "Mac", url: "https://mac.example.ts.net" };
const GREEN: Look = { shape: "round", color: "green", crest: "tuft" };
const SERVERS = [
  { name: "Studio", url: "https://studio.example.ts.net", current: true },
  { name: "Mac", url: MAC.url, current: false, front: "Front" },
  { name: "Helios", url: "https://helios.example.ts.net", current: false, front: null }
];

function agent(id: string, name: string, patch: Partial<AgentView> = {}): AgentView {
  return { id, name, status: "idle", unread: 0, openQuestions: 0, attention: 0, contextTokens: null, model: "claude-opus-5-5", link: null, subagents: [], ...patch };
}

function seat(agentId: string, name: string, patch: Partial<RoomSeat> = {}): RoomSeat {
  return { agentId, name, look: null, environment: null, task: null, state: "left", leftAt: NOW - 40_000, ...patch };
}

function input(patch: Partial<RoomInput> = {}): RoomInput {
  return {
    room: [seat("rvn", "RVN", { state: "here", leftAt: null })],
    onLine: { agentId: "rvn", name: "RVN", environment: null },
    agents: [agent("rvn", "RVN"), agent("beta", "Beta"), agent("alpha", "Alpha Two", { look: GREEN })],
    tasks: [],
    servers: SERVERS,
    inCall: new Set(),
    movedAt: null,
    joining: false,
    pending: null,
    locked: false,
    presenting: null,
    reports: [],
    now: NOW,
    ...patch
  };
}

function fakeTimers(): Timers & { at: number; run(ms: number): void } {
  let queue: { id: number; due: number; fn: () => void }[] = [];
  let next = 0;
  const clock = {
    at: 0,
    set(fn: () => void, ms: number): number {
      next += 1;
      queue = [...queue, { id: next, due: clock.at + ms, fn }];
      return next;
    },
    clear(id: unknown): void {
      queue = queue.filter((one) => one.id !== id);
    },
    run(ms: number): void {
      const until = clock.at + ms;
      for (;;) {
        const due = queue.filter((one) => one.due <= until).sort((a, b) => a.due - b.due)[0];
        if (!due) break;
        queue = queue.filter((one) => one !== due);
        clock.at = due.due;
        due.fn();
      }
      clock.at = until;
    }
  };
  return clock;
}

describe("the room, rules of the third review (section 27.12)", () => {
  test("a seat on this server is drawn with its agent's current name and look; a seat's own name and look are for other servers and agents that are gone", () => {
    const room = [
      seat("rvn", "RVN", { state: "here", leftAt: null }),
      seat("beta", "Old Beta", { look: "round-green-tuft", leftAt: NOW - 10_000 }),
      seat("alpha", "Alpha", { leftAt: NOW - 20_000 }),
      seat("gone", "Gone", { look: "round-green-tuft", leftAt: NOW - 30_000 }),
      seat("far", "Far", { environment: MAC, look: "round-green-tuft", leftAt: NOW - 50_000 })
    ];
    const left = roomLayout(input({ room })).groups[0]!.tiles;
    assert.deepEqual(
      left.map((tile) => [tile.name, tile.look]),
      [
        ["Beta", null],
        ["Alpha Two", GREEN],
        ["Gone", GREEN],
        ["Far", GREEN]
      ]
    );
    const large = roomLayout(input({ room: [seat("beta", "Old Beta", { state: "here", leftAt: null, look: "round-green-tuft" })], onLine: { agentId: "beta", name: "Beta", environment: null } })).large;
    assert.deepEqual([large.name, large.look], ["Beta", null], "the large tile of a local agent is its sidebar face");
  });

  test("a Were here seat on this server whose agent is in another call says so and does not take a press; a seat on another server is not judged by this server's calls", () => {
    const room = [seat("rvn", "RVN", { state: "here", leftAt: null }), seat("beta", "Beta", { leftAt: NOW - 10_000 }), seat("alpha", "Alpha", { leftAt: NOW - 20_000 }), seat("beta", "Beta", { environment: MAC, leftAt: NOW - 30_000 })];
    const left = roomLayout(input({ room, inCall: new Set(["beta"]) })).groups[0]!.tiles;
    assert.deepEqual(
      left.map((tile) => [tile.name, tile.caption, tile.brief, tile.press]),
      [
        ["Beta", "in another call", "in another call", false],
        ["Alpha Two", "left 0:20 ago", "left 0:20 ago", true],
        ["Beta", "Mac · left 0:30 ago", "Mac · 0:30", true]
      ]
    );
  });

  test("a server tile is captioned with its environment's front agent, or nothing", () => {
    const servers = roomLayout(input()).groups.find((group) => group.id === "servers")!.tiles;
    assert.deepEqual(
      servers.map((tile) => [tile.name, tile.caption, tile.brief]),
      [
        ["Mac", "Front", "Front"],
        ["Helios", "", ""]
      ]
    );
  });

  test("/api/environments: each entry's front agent is read by its name, and a missing or unreadable one is nothing", () => {
    const links = environmentsOf(
      {
        environments: [
          { name: "Studio", url: "https://studio.example.ts.net", front: { agentId: "rvn", name: "RVN" } },
          { name: "Mac", url: MAC.url, front: null },
          { name: "Helios", url: "https://helios.example.ts.net", front: { agentId: "hub" } },
          { name: "Old", url: "https://old.example.ts.net" }
        ]
      },
      "https://studio.example.ts.net"
    );
    assert.deepEqual(
      links.map((link) => [link.name, link.current, link.front]),
      [
        ["Studio", true, "RVN"],
        ["Mac", false, null],
        ["Helios", false, null],
        ["Old", false, null]
      ]
    );
  });
});

describe("the call's time and the rebuilt call (section 27.12)", () => {
  const leg = (patch: Partial<CallView> = {}): CallView => ({ id: "c9", agentId: "rvn", direction: "in", status: "active", reason: null, startedAt: "2026-12-18T10:05:00.000Z", endedAt: null, transcript: [], ...patch });

  test("the call's time counts from firstAt across transfers and servers; a plain call and an unreadable firstAt keep the old rule", () => {
    const first = Date.parse("2026-12-18T10:00:00.000Z");
    assert.equal(callSince({ since: Date.parse("2026-12-18T10:05:01.000Z") }, leg({ firstAt: "2026-12-18T10:00:00.000Z" })), first);
    assert.equal(callSince({ since: 7, firstAt: 3 }, leg({ firstAt: "2026-12-18T10:00:00.000Z" })), first, "the server's firstAt wins over the page's own");
    assert.equal(callSince({ since: 7 }, leg({ firstAt: "soon" })), Date.parse("2026-12-18T10:05:00.000Z"));
    assert.equal(callSince({ since: 7 }, leg({ direction: "out", firstAt: "2026-12-18T10:05:00.000Z" })), 7, "an outgoing plain call still counts from when he picked up");
  });

  test("a call rebuilt from a call message keeps its room and its firstAt", () => {
    const body = { callId: "c9", direction: "in", status: "active", startedAt: "2026-12-18T10:05:00.000Z", endedAt: null, transcript: [], firstAt: "2026-12-18T10:00:00.000Z", room: [{ agentId: "beta", name: "Beta", look: null, environment: null, task: null, state: "here", leftAt: null }, { agentId: "alpha", name: "Alpha", look: null, environment: MAC, task: null, state: "left", leftAt: NOW }] };
    const message = { id: 1, agentId: "beta", role: "andrei", kind: "call", body, createdAt: "2026-12-18T10:05:00.000Z" } as unknown as Message;
    const call = callFromBody(message);
    assert.equal(call?.firstAt, "2026-12-18T10:00:00.000Z");
    assert.deepEqual(
      call?.room?.map((one) => [one.agentId, one.state, one.environment?.name ?? null]),
      [
        ["beta", "here", null],
        ["alpha", "left", "Mac"]
      ]
    );
    assert.equal("room" in (callFromBody({ ...message, body: { ...body, room: undefined } } as unknown as Message) ?? {}), false);
  });
});

describe("pending after a press (section 27.12)", () => {
  test("without an ack the press gives up after 30 s", () => {
    const timers = fakeTimers();
    let lost = 0;
    watchPress(timers, () => lost++);
    timers.run(PRESS_ACK_MS - 1);
    assert.equal(lost, 0);
    timers.run(1);
    assert.equal(lost, 1);
    assert.equal(PRESS_ACK_MS, 30_000);
  });

  test("after a good ack it waits 5 s more for the next leg, then gives up; a leg in time ends the wait", () => {
    const timers = fakeTimers();
    let lost = 0;
    const watch = watchPress(timers, () => lost++);
    timers.run(12_000);
    watch.acked();
    timers.run(PRESS_LEG_MS - 1);
    assert.equal(lost, 0);
    timers.run(1);
    assert.equal(lost, 1);
    assert.equal(PRESS_LEG_MS, 5_000);
    const settled = watchPress(timers, () => lost++);
    settled.acked();
    timers.run(1000);
    settled.stop();
    timers.run(60_000);
    assert.equal(lost, 1);
    watch.acked();
    timers.run(60_000);
    assert.equal(lost, 1, "an ack after it gave up starts nothing");
  });
});

describe("the pill while the next agent joins (section 27.12)", () => {
  const base = { agentId: "rvn", callId: "c2", muted: false, mic: "on" as const, micError: null, micNote: null, since: 0, queued: 0, unspoken: [], legs: ["c1"], joining: true };

  test("«joining…» until the next agent is heard; muted and no microphone are shown over it", () => {
    assert.equal(stagePhase(base, "listening", false), "joining");
    assert.equal(stagePhase({ ...base, muted: true }, "listening", false), "muted");
    assert.equal(stagePhase({ ...base, mic: "error" }, "listening", false), "nomic");
    assert.equal(stagePhase({ ...base, joining: false }, "speaking", false), "speaking");
    assert.equal(stagePhase(base, "listening", true), "offline");
  });

  test("a page whose call has left for another server says connecting once «joining…» is over", () => {
    assert.equal(stagePhase({ ...base, leaving: "Mac" }, "listening", false), "joining");
    assert.equal(stagePhase({ ...base, leaving: "Mac", joining: false }, "listening", false), "connecting");
  });
});
