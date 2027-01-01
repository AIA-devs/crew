import { strict as assert } from "node:assert";
import { describe, test } from "node:test";
import { inRoom, joinedLine, joinedSpeech, leftAgo, roomLayout, roomTasks, seatsOf, underLine, type RoomInput, type RoomLayout } from "../web/src/room.ts";
import { TRANSFER_LINE_MS, withPeers } from "../web/src/transfer.ts";
import type { AgentView, CallView, RoomSeat, SubView } from "../web/src/types.ts";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const MAC = { name: "Mac", url: "https://mac.example.ts.net" };
const SERVERS = [
  { name: "Studio", url: "https://studio.example.ts.net", current: true },
  { name: "Mac", url: MAC.url, current: false },
  { name: "Helios", url: "https://helios.example.ts.net", current: false, front: "Hub" }
];

function sub(id: string, patch: Partial<SubView> = {}): SubView {
  return { id, title: `Task ${id}`, state: "active", runStatus: "completed", activity: null, activityAt: null, link: "", branch: null, ...patch };
}

function agent(id: string, name: string, patch: Partial<AgentView> = {}): AgentView {
  return { id, name, status: "idle", unread: 0, openQuestions: 0, attention: 0, contextTokens: null, model: "claude-opus-5-5", link: null, subagents: [], ...patch };
}

function seat(agentId: string, name: string, patch: Partial<RoomSeat> = {}): RoomSeat {
  return { agentId, name, look: null, environment: null, task: null, state: "left", leftAt: NOW - 40_000, ...patch };
}

const AGENTS = [
  agent("rvn", "RVN", { status: "waiting-for-you" }),
  agent("heartbit", "HeartBit", { status: "working", model: "claude-fable-5-2" }),
  agent("recapp", "RECAPP"),
  agent("life", "Жизнь", { status: "refreshing" })
];

function input(patch: Partial<RoomInput> = {}): RoomInput {
  return {
    room: [seat("rvn", "RVN", { state: "here", leftAt: null })],
    onLine: { agentId: "rvn", name: "RVN", environment: null },
    agents: AGENTS,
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

function headings(layout: RoomLayout): string[] {
  return layout.groups.map((group) => group.heading);
}

function names(layout: RoomLayout, index: number): string[] {
  return layout.groups[index]!.tiles.map((tile) => tile.name);
}

describe("the room: which tile is large and how the groups are made (section 27.11)", () => {
  test("a plain call: one seat, the agent on the line large, the other agents of this server and the other servers below", () => {
    const layout = roomLayout(input());
    assert.equal(layout.large.agentId, "rvn");
    assert.equal(layout.large.name, "RVN");
    assert.equal(layout.top.count, 1);
    assert.equal(inRoom(layout.top.count), "1 in the room");
    assert.equal(layout.top.label, "Studio");
    assert.deepEqual(headings(layout), ["On Studio", "Other servers"]);
    assert.deepEqual(names(layout, 0), ["HeartBit", "RECAPP", "Жизнь"]);
    assert.deepEqual(layout.groups[0]!.tiles.map((tile) => tile.caption), ["working", "idle", "refreshing memory"]);
    assert.deepEqual(layout.groups[0]!.tiles.map((tile) => tile.label), ["Bring HeartBit in", "Bring RECAPP in", "Bring Жизнь in"]);
    assert.deepEqual(layout.groups[0]!.tiles[0]!.to, { agentId: "heartbit" });
    assert.deepEqual(names(layout, 1), ["Mac", "Helios"]);
    assert.deepEqual(layout.groups[1]!.tiles.map((tile) => [tile.kind, tile.caption, tile.label, tile.to]), [
      ["server", "", "Go to Mac", { environment: "Mac" }],
      ["server", "Hub", "Go to Helios", { environment: "Helios" }]
    ]);
    assert.ok(layout.groups.every((group) => group.tiles.every((tile) => tile.press && !tile.pending)));
  });

  test("an agent in another call is captioned as the sidebar words it", () => {
    const layout = roomLayout(input({ inCall: new Set(["recapp"]) }));
    assert.equal(layout.groups[0]!.tiles.find((tile) => tile.agentId === "recapp")!.caption, "in a call");
  });

  test("the line under the large name: task, the server when more than one is known, the model when known", () => {
    const here = seat("heartbit", "Push iOS", { state: "here", leftAt: null, task: { threadId: "t-9", title: "Пуш-уведомления iOS: профиль подписи и тестовый стенд" } });
    const layout = roomLayout(input({ room: [here], onLine: { agentId: "heartbit", name: "Push iOS", environment: null } }));
    assert.equal(underLine(layout.large), "task · Studio · Fable 5.2");
    assert.equal(layout.large.task, "Пуш-уведомления iOS: профиль подписи и тестовый стенд");
    const alone = roomLayout(input({ servers: [] }));
    assert.equal(underLine(alone.large), "Opus 5.5");
    assert.equal(alone.top.label, null);
    assert.deepEqual(headings(alone), ["On this server"]);
    const stranger = roomLayout(input({ room: [seat("ghost", "Ghost", { state: "here", leftAt: null })], onLine: { agentId: "ghost", name: "Ghost", environment: null } }));
    assert.equal(underLine(stranger.large), "Studio");
  });

  test("were here: the seats that left, newest first, dimmed, with when they left and where; pressing brings them back", () => {
    const room = [
      seat("recapp", "RECAPP", { state: "here", leftAt: null }),
      seat("front", "Front", { environment: MAC, leftAt: NOW - 185_000, look: "round-green-tuft" }),
      seat("rvn", "RVN", { leftAt: NOW - 40_000 }),
      seat("heartbit", "HeartBit", { leftAt: NOW - 12 * 60_000 })
    ];
    const layout = roomLayout(input({ room, onLine: { agentId: "recapp", name: "RECAPP", environment: null } }));
    assert.equal(layout.top.count, 4);
    assert.deepEqual(headings(layout), ["Were here", "On Studio", "Other servers"]);
    const left = layout.groups[0]!.tiles;
    assert.deepEqual(left.map((tile) => tile.name), ["RVN", "Front", "HeartBit"]);
    assert.deepEqual(left.map((tile) => tile.caption), ["left 0:40 ago", "Mac · left 3:05 ago", "left 12 min ago"]);
    assert.deepEqual(left.map((tile) => tile.place), [null, "Mac", null], "the server of a seat is kept apart so a long one never pushes out when it left");
    assert.deepEqual(left.map((tile) => tile.brief), ["left 0:40 ago", "Mac · 3:05", "left 12 min ago"], "narrow tiles say only where and how long ago for a seat on another server");
    assert.deepEqual(left.map((tile) => tile.to), [{ agentId: "rvn" }, { environment: "Mac", agentId: "front" }, { agentId: "heartbit" }]);
    assert.deepEqual(left.map((tile) => tile.label), ["Bring RVN in", "Bring Front in", "Bring HeartBit in"]);
    assert.ok(left.every((tile) => tile.dim && tile.kind === "seat"));
    assert.deepEqual(left[1]!.look, { shape: "round", color: "green", crest: "tuft" });
    assert.deepEqual(left[0]!.look, null);
    assert.deepEqual(names(layout, 1), ["Жизнь"], "agents with a seat here are not offered twice");
  });

  test("left …: seconds up to ten minutes, minutes from then on", () => {
    assert.equal(leftAgo(NOW, NOW), "left 0:00 ago");
    assert.equal(leftAgo(NOW - 599_000, NOW), "left 9:59 ago");
    assert.equal(leftAgo(NOW - 600_000, NOW), "left 10 min ago");
    assert.equal(leftAgo(NOW - 75 * 60_000, NOW), "left 75 min ago");
    assert.equal(leftAgo(NOW + 5_000, NOW), "left 0:00 ago");
  });

  test("tasks: only threads the server takes for a switch, latest activity first, at most six, captioned with their state", () => {
    const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
    const agents = [
      agent("rvn", "RVN", {
        subagents: [
          sub("t-1", { title: "Миграция", runStatus: "running", activityAt: at(1) }),
          sub("t-2", { title: "Письмо", activityAt: at(26) }),
          sub("t-3", { title: "Аудит", state: "done", activityAt: at(300) }),
          sub("pending-7f3a", { title: "Сверка", state: "queued", runStatus: null, activityAt: at(2) }),
          sub("t-4", { title: "Остановлен", state: "stopped", activityAt: at(5) }),
          sub("t-5", { title: "Ждёт", waiting: "question", activityAt: at(4) })
        ]
      }),
      agent("heartbit", "HeartBit", {
        subagents: [sub("t-6", { title: "Онбординг", activityAt: at(3) }), sub("t-7", { title: "Упал", runStatus: "failed", activityAt: at(6) }), sub("mcp:launch:hb-12", { title: "Тарифы", linked: true, activityAt: at(12) })]
      })
    ];
    const tasks = roomTasks(agents);
    assert.deepEqual(
      tasks.map((task) => [task.threadId, task.state]),
      [
        ["t-6", "idle"],
        ["t-5", "needs you"],
        ["mcp:launch:hb-12", "idle"],
        ["t-2", "idle"],
        ["t-3", "done"]
      ]
    );
    const many = Array.from({ length: 9 }, (_, index) => sub(`m-${index}`, { title: `Задача ${index}`, activityAt: at(index) }));
    const seated = [seat("rvn", "RVN", { state: "here", leftAt: null }), seat("chat", "Voice chat", { task: { threadId: "m-0", title: "Задача 0" } })];
    const layout = roomLayout(input({ room: seated, agents: [agent("rvn", "RVN", { subagents: many })], tasks: roomTasks([agent("rvn", "RVN", { subagents: many })]) }));
    const offered = layout.groups.find((group) => group.id === "here")!.tiles;
    assert.deepEqual(
      offered.map((tile) => tile.name),
      ["Задача 1", "Задача 2", "Задача 3", "Задача 4", "Задача 5", "Задача 6"],
      "a task already in the room is not offered again"
    );
    assert.deepEqual(offered[0]!.to, { threadId: "m-1" });
    assert.equal(offered[0]!.label, "Bring Задача 1 in");
    assert.equal(offered[0]!.kind, "task");
    assert.equal(offered[0]!.caption, "idle");
    assert.equal(offered[0]!.owner, "RVN");
  });

  test("tasks the server marks callable: exactly those, whatever they are doing, captioned as the Sub-agents panel words them; without the mark the old rule holds", () => {
    const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
    const agents = [
      agent("rvn", "RVN", {
        subagents: [
          sub("t-1", { title: "Миграция", runStatus: "running", activityAt: at(1), callable: true }),
          sub("t-2", { title: "Письмо", activityAt: at(26), callable: false }),
          sub("t-7", { title: "Упал", runStatus: "failed", activityAt: at(6), callable: true }),
          sub("t-8", { title: "Прерван", runStatus: "interrupted", activityAt: at(7), callable: true }),
          sub("t-9", { title: "Ждёт", runStatus: "running", waiting: "question", activityAt: at(8), callable: true }),
          sub("t-3", { title: "Аудит", state: "done", activityAt: at(300) }),
          sub("t-4", { title: "Идёт без отметки", runStatus: "running", activityAt: at(2) })
        ]
      })
    ];
    assert.deepEqual(
      roomTasks(agents).map((task) => [task.threadId, task.state]),
      [
        ["t-1", "working"],
        ["t-7", "failed"],
        ["t-8", "interrupted"],
        ["t-9", "needs you"],
        ["t-3", "done"]
      ]
    );
  });

  test("a pressed tile is being brought in and no tile takes a press until the switch is decided", () => {
    const layout = roomLayout(input({ pending: "agent:heartbit" }));
    const tiles = layout.groups.flatMap((group) => group.tiles);
    assert.deepEqual(
      tiles.filter((tile) => tile.pending).map((tile) => tile.key),
      ["agent:heartbit"]
    );
    assert.ok(tiles.every((tile) => !tile.press));
    assert.ok(roomLayout(input({ locked: true })).groups.every((group) => group.tiles.every((tile) => !tile.press)));
  });

  test("a move to another server in progress: the arriving agent is large and joining, the one leaving is the newest of were here", () => {
    const room = [seat("rvn", "RVN", { state: "here", leftAt: null }), seat("recapp", "RECAPP", { leftAt: NOW - 90_000 })];
    const layout = roomLayout(input({ room, onLine: { agentId: "heartbit", name: "HeartBit", environment: MAC }, movedAt: NOW - 1_000, joining: true, locked: true }));
    assert.equal(layout.large.agentId, "heartbit");
    assert.equal(layout.large.joining, true);
    assert.equal(underLine(layout.large), "Mac");
    assert.equal(layout.top.count, 3);
    assert.deepEqual(names(layout, 0), ["RVN", "RECAPP"]);
    assert.deepEqual(layout.groups[0]!.tiles.map((tile) => tile.caption), ["left 0:01 ago", "left 1:30 ago"]);
    const back = roomLayout(input({ room: [...room, seat("front", "Front", { environment: MAC, look: "round-green-tuft" })], onLine: { agentId: "front", name: "Front", environment: MAC }, movedAt: NOW, joining: true }));
    assert.deepEqual([back.large.name, back.large.remote, back.large.look], ["Front", true, { shape: "round", color: "green", crest: "tuft" }], "an agent brought back keeps the look of their seat");
    assert.deepEqual(names(back, 0), ["RVN", "RECAPP"]);
    const far = roomLayout(input({ room: [seat("rvn", "RVN", { state: "here", leftAt: null }), seat("front", "Front", { environment: MAC, leftAt: NOW - 14 * 60_000 })] }));
    assert.deepEqual(far.groups[0]!.tiles.map((tile) => [tile.caption, tile.brief]), [["Mac · left 14 min ago", "Mac · 14 min"]]);
  });

  test("the page he leaves draws the arriving agent's bird from the look the ended leg carries", () => {
    const moving = { agentId: "heartbit", name: "HeartBit", environment: MAC };
    const drawn = roomLayout(input({ onLine: { ...moving, look: "round-green-tuft" }, movedAt: NOW, joining: true }));
    assert.deepEqual([drawn.large.agentId, drawn.large.remote, drawn.large.look], ["heartbit", true, { shape: "round", color: "green", crest: "tuft" }]);
    assert.equal(roomLayout(input({ onLine: { ...moving, look: null }, movedAt: NOW, joining: true })).large.look, null);
    assert.equal(roomLayout(input({ onLine: moving, movedAt: NOW, joining: true })).large.look, null);
  });

  test("a call frame with no seats yet shows the agent on the line alone", () => {
    const layout = roomLayout(input({ room: undefined, onLine: { agentId: "heartbit", name: "HeartBit", environment: null }, joining: true }));
    assert.equal(layout.large.agentId, "heartbit");
    assert.equal(layout.top.count, 1);
    assert.deepEqual(headings(layout), ["On Studio", "Other servers"]);
  });

  test("reports and presenting are inputs: a due report is the first tile of this server with a raised hand, and the top line says who presents", () => {
    const tasks = roomTasks([agent("rvn", "RVN", { subagents: [sub("t-1", { title: "Отчёт" }), sub("t-2", { title: "Другое", activityAt: new Date(NOW).toISOString() })] })]);
    const layout = roomLayout(input({ tasks, reports: ["t-1"], presenting: "rvn" }));
    const first = layout.groups.find((group) => group.id === "here")!.tiles[0]!;
    assert.deepEqual([first.name, first.caption, first.hand, first.to], ["Отчёт", "report ready", true, { threadId: "t-1" }]);
    assert.equal(layout.top.label, "RVN is presenting");
    const plain = roomLayout(input({ tasks }));
    assert.ok(plain.groups.every((group) => group.tiles.every((tile) => !tile.hand)));
  });

  test("the transfer line and what assistive tech hears: plain on one server, each name with its own server across servers", () => {
    const plain = { from: "RVN", fromServer: null, to: "HeartBit", server: null };
    assert.equal(joinedLine(plain), "RVN left · HeartBit joined");
    assert.equal(joinedSpeech(plain), "HeartBit joined, RVN left");
    const same = { from: "RVN", fromServer: "Studio", to: "HeartBit", server: "studio" };
    assert.equal(joinedLine(same), "RVN left · HeartBit joined");
    assert.equal(joinedSpeech(same), "HeartBit joined, RVN left");
    const across = { from: "RVN", fromServer: "Studio", to: "HeartBit", server: "Mac" };
    assert.equal(joinedLine(across), "RVN · Studio left · HeartBit · Mac joined");
    assert.equal(joinedSpeech(across), "HeartBit on Mac joined, RVN on Studio left");
    assert.equal(joinedLine({ ...across, fromServer: null }), "RVN left · HeartBit joined", "both servers must be known to name them");
  });

  test("seats from a call frame are read defensively: malformed ones dropped, at most 12, one here", () => {
    assert.equal(seatsOf(undefined), undefined);
    assert.equal(seatsOf("x"), undefined);
    const raw = [
      { agentId: "beta", name: "Beta", look: "tri-teal-gear", environment: null, task: null, state: "here", leftAt: null },
      { agentId: "", name: "Nobody", state: "left", leftAt: 1 },
      { agentId: "alpha", name: "Alpha", look: 7, environment: { name: "Mac" }, task: { threadId: "t-1" }, state: "left", leftAt: "soon" },
      { agentId: "gamma", name: "Gamma", environment: MAC, task: { threadId: "t-2", title: "Релиз" }, state: "here", leftAt: 5 },
      ...Array.from({ length: 12 }, (_, index) => ({ agentId: `a${index}`, name: `A${index}`, state: "left", leftAt: index }))
    ];
    const seats = seatsOf(raw)!;
    assert.equal(seats.length, 12);
    assert.deepEqual(seats[0], { agentId: "beta", name: "Beta", look: "tri-teal-gear", environment: null, task: null, state: "here", leftAt: null });
    assert.deepEqual(seats[1], { agentId: "alpha", name: "Alpha", look: null, environment: null, task: null, state: "left", leftAt: null });
    assert.deepEqual(seats[2], { agentId: "gamma", name: "Gamma", look: null, environment: MAC, task: { threadId: "t-2", title: "Релиз" }, state: "left", leftAt: 5 });
    assert.equal(seats.filter((one) => one.state === "here").length, 1);
  });

  test("the line stays six seconds, and a call frame's seats are read when the frame arrives", () => {
    assert.equal(TRANSFER_LINE_MS, 6000);
    const raw = [{ agentId: "beta", name: "Beta", look: null, environment: null, task: null, state: "here", leftAt: null }, { agentId: "alpha", name: "Alpha", state: "here", leftAt: 3 }, { name: "x" }];
    const call = { id: "c1", agentId: "beta", direction: "out", status: "active", reason: null, startedAt: "2026-12-17T12:00:00.000Z", endedAt: null, transcript: [], room: raw } as unknown as CallView;
    assert.deepEqual(withPeers(call).room, seatsOf(raw));
    assert.equal(withPeers(call).room!.length, 2);
    assert.equal("room" in withPeers({ ...call, room: undefined }), false);
  });
});
