import { strict as assert } from "node:assert";
import { describe, test } from "node:test";
import { UserError } from "../server/errors.ts";
import type { CallManager, SwitchTarget } from "../server/voice/call.ts";
import type { RoomSeat } from "../server/voice/room.ts";
import { harness, MAC, pause, refused, remote, says, scripted, speech, waitFor } from "./call-harness.ts";

const BOX = { name: "Box", url: "http://box.example:4830" };
const LOOKS: Record<string, string> = { alpha: "round-pink-heart", beta: "tri-teal-gear", gamma: "round-blue-sail" };
const TASKS: Record<string, { threadId: string; title: string }> = { gamma: { threadId: "t-9", title: "Релиз 2.0" } };
const THREADS: Record<string, string> = { "t-9": "gamma" };
const SWITCHED_NOTE = "He switched to you himself.";
const CUT = " … (interrupted)";
const HE_SWITCHED = (to: string, said: string | null = null) => [`[Crew · he switched to ${to}]`, `He moved the call to ${to} himself: he no longer hears you, and nothing more you write in this call is spoken.`, ...(said ? [said] : []), "Write what matters from this call into memory, then reply (silent)."].join("\n");

const seatOf = (agentId: string) => ({ look: LOOKS[agentId] ?? null, task: TASKS[agentId] ?? null });

function seat(agentId: string, name: string, extra: Partial<RoomSeat> = {}): RoomSeat {
  const state = extra.state ?? "left";
  return { agentId, name, look: LOOKS[agentId] ?? null, environment: null, task: TASKS[agentId] ?? null, state, leftAt: state === "here" ? null : 0, ...extra };
}

function plain(room: RoomSeat[] | undefined): (Omit<RoomSeat, "leftAt"> & { left: boolean })[] {
  return (room ?? []).map(({ leftAt, ...rest }) => ({ ...rest, left: typeof leftAt === "number" }));
}

function loose(one: RoomSeat): Omit<RoomSeat, "leftAt"> & { left: boolean } {
  return plain([one])[0]!;
}

function shape(room: RoomSeat[] | undefined): (string | null)[][] {
  return (room ?? []).map((one) => [one.agentId, one.environment?.name ?? null, one.state]);
}

type Gates = { gate?: Promise<void> | null; post?: Promise<void> | null; refuse?: Error | null };

function owner(gates: Gates = {}) {
  const asked: { callId: string; to: SwitchTarget; note: string }[] = [];
  const moving = new Set<string>();
  const run = async (manager: CallManager, callId: string, to: SwitchTarget, note: string, ready: () => void) => {
    if (moving.has(callId)) throw new UserError("This call is already being transferred.", 409);
    moving.add(callId);
    try {
      asked.push({ callId, to, note });
      await gates.gate;
      const holder = manager.get(callId)!.agentId;
      if ("environment" in to) {
        ready();
        manager.holdWords(callId);
        await gates.post;
        if (gates.refuse) {
          manager.returnWords(callId);
          throw gates.refuse;
        }
        return await manager.transferAway(callId, { agentId: to.agentId ?? "front", name: "Front", environment: MAC, ticket: "ticket-1" });
      }
      const agentId = "threadId" in to ? THREADS[to.threadId] : to.agentId;
      if (!agentId) throw new UserError(`There is no T3 thread ${"threadId" in to ? to.threadId : ""} on this server.`, 404);
      manager.assertFree(agentId, holder);
      ready();
      return await manager.transfer(callId, { agentId, note, ...("threadId" in to ? { intro: ["Ты голосовой чат треда «Релиз 2.0»."] } : {}) });
    } finally {
      moving.delete(callId);
    }
  };
  return { asked, run };
}

function gated() {
  let open = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  return { gate, open: () => open() };
}

describe("the room: seats", () => {
  test("a partial stream can complete only on its own floor, and its final recording is never repeated", async () => {
    const h = harness();
    const { id } = await h.begin();
    const floor = (version: number) => h.manager.updateFloor(id, {
      roomId: id, floorVersion: version, revision: version,
      activeSpeaker: seat("alpha", "Alpha", { state: "here" }), pendingSpeaker: null, participants: [],
    });
    floor(1);
    h.manager.hearing(id, "old");
    h.manager.streamAudio(id, "old", speech("private 804"), 1);
    floor(2);
    h.manager.hearing(id, "next");
    h.manager.streamAudio(id, "next", speech("Review the report"), 2);
    h.manager.hearing(id, "final");
    h.manager.streamAudio(id, "final", speech("for Friday."), 2);
    await h.manager.utterance(id, speech("for Friday."), "audio/wav", "final");
    await h.manager.utterance(id, speech("Review the report"), "audio/wav", "next");
    await h.manager.utterance(id, speech("for Friday."), "audio/wav", "final");
    const sent = h.to("alpha");
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.text, /Review the report for Friday\./);
    assert.doesNotMatch(sent[0]!.text, /private 804/);
  });

  test("a run that becomes current through a new steer accepts the new answer after a floor switch", async () => {
    let turns = 0;
    const h = harness({ runId: () => ++turns === 1 ? "host" : "new" });
    const { id } = await h.begin();
    const floor = (version: number, agent: string) => h.manager.updateFloor(id, {
      roomId: id, floorVersion: version, revision: version,
      activeSpeaker: seat(agent, agent, { state: "here" }), pendingSpeaker: null, participants: [],
    });
    const run = (runId: string) => ({ runId, requestedAt: new Date().toISOString(), completedAt: null });
    floor(1, "alpha");
    await h.manager.typed(id, "First request.");
    floor(2, "beta");
    floor(3, "alpha");
    await h.manager.agentReply(id, "Stale answer.", run("host"), "old-answer");
    await h.manager.typed(id, "Next request.");
    await h.manager.agentMerged(id, run("new"), "host");
    await h.manager.agentReply(id, "Fresh answer.", run("host"), "new-answer");
    await h.manager.settled(id);
    assert.deepEqual(h.said(id), ["Fresh answer."]);
  });

  test("a plain call starts with one seat, its own agent here, and every saved call carries the room", async () => {
    const h = harness({ seatOf });
    const call = await h.begin("gamma");
    const expected = [seat("gamma", "Gamma", { state: "here" })];
    assert.deepEqual(h.manager.get(call.id)!.room, expected);
    assert.ok(h.saves(call.id).length > 0);
    for (const saved of h.saves(call.id)) assert.deepEqual(saved.room, expected);
    h.manager.get(call.id)!.room![0]!.name = "Changed";
    assert.equal(h.manager.get(call.id)!.room![0]!.name, "Gamma", "a view is a copy");
    assert.deepEqual(h.manager.ring("alpha", "Есть вопрос").room, [seat("alpha", "Alpha", { state: "here" })]);
  });

  test("each leg of a local chain copies the seats, marks the agent that left with the time and puts its own agent first", async () => {
    const h = harness({ seatOf });
    const first = await h.begin("alpha");
    const second = await h.manager.transfer(first.id, { agentId: "beta" });
    assert.deepEqual(shape(second.room), [["beta", null, "here"], ["alpha", null, "left"]], "the pre-opened leg already has its seats");
    await waitFor(() => h.switched(first.id));
    const third = await h.manager.transfer(second.id, { agentId: "gamma" });
    await waitFor(() => h.switched(second.id));
    const room = h.manager.get(third.id)!.room!;
    assert.deepEqual(plain(room), [
      loose(seat("gamma", "Gamma", { state: "here" })),
      loose(seat("beta", "Beta")),
      loose(seat("alpha", "Alpha")),
    ]);
    assert.ok(room[1]!.leftAt! > room[2]!.leftAt!, "newest first");
    assert.deepEqual(h.saves(third.id)[0]!.room, room, "the announced leg's call frame carries the seats");
    assert.deepEqual(shape(h.manager.get(second.id)!.room), [["beta", null, "here"], ["alpha", null, "left"]], "an ended leg keeps its own seats");
  });

  test("an agent that comes back takes its old seat again instead of a second one", async () => {
    const h = harness({ seatOf });
    const first = await h.begin("alpha");
    const second = await h.manager.transfer(first.id, { agentId: "beta" });
    await waitFor(() => h.switched(first.id));
    await h.manager.utterance(second.id, speech("Верни меня к Альфе"), "audio/wav");
    const third = await h.manager.transfer(second.id, { agentId: "alpha" });
    await waitFor(() => h.switched(second.id));
    assert.deepEqual(plain(h.manager.get(third.id)!.room), [
      loose(seat("alpha", "Alpha", { state: "here" })),
      loose(seat("beta", "Beta")),
    ]);
  });

  test("a room keeps at most 12 seats, newest first", async () => {
    const h = harness();
    let leg = await h.begin("a0");
    for (let index = 1; index <= 13; index += 1) {
      const next = await h.manager.transfer(leg.id, { agentId: `a${index}` });
      await waitFor(() => h.switched(leg.id));
      leg = next;
    }
    const room = h.manager.get(leg.id)!.room!;
    assert.deepEqual(
      room.map((one) => one.agentId),
      Array.from({ length: 12 }, (_, index) => `a${13 - index}`),
    );
    assert.deepEqual(
      room.map((one) => one.state),
      ["here", ...Array<string>(11).fill("left")],
    );
  });

  test("seats from another server: its state is never trusted, its seats of this server become local, names are cut and the agent that handed over is marked left", async () => {
    const h = harness({ seatOf, environment: BOX });
    const long = "Разведчик ".repeat(10).trim();
    const incoming: RoomSeat[] = [
      { agentId: "front", name: "Front", look: "round-green-tuft", environment: MAC, task: null, state: "here", leftAt: null },
      { agentId: "gamma", name: "Gamma", look: "round-blue-sail", environment: { name: "box", url: BOX.url }, task: { threadId: "t-9", title: "Релиз 2.0" }, state: "here", leftAt: 1_000 },
      { agentId: "beta", name: "Beta, earlier", look: null, environment: BOX, task: null, state: "left", leftAt: 500 },
      { agentId: "scout", name: long, look: null, environment: MAC, task: null, state: "left", leftAt: 700 },
    ];
    const leg = await h.manager.open("beta", remote({ room: incoming }));
    assert.deepEqual(plain(leg.room), [
      loose(seat("beta", "Beta", { state: "here" })),
      { agentId: "front", name: "Front", look: "round-green-tuft", environment: MAC, task: null, state: "left", left: true },
      { agentId: "gamma", name: "Gamma", look: "round-blue-sail", environment: null, task: { threadId: "t-9", title: "Релиз 2.0" }, state: "left", left: true },
      { agentId: "scout", name: long.slice(0, 60), look: null, environment: MAC, task: null, state: "left", left: true },
    ]);
    assert.deepEqual(
      leg.room!.slice(2).map((one) => one.leftAt),
      [1_000, 700],
    );
    h.manager.claim(leg.id);
    assert.deepEqual(h.saves(leg.id)[0]!.room, h.manager.get(leg.id)!.room);
    const bare = await h.manager.open("alpha", remote());
    assert.deepEqual(shape(bare.room), [["alpha", null, "here"], ["front", "Mac", "left"]], "a peer that sends no seats still shows who handed over");
  });

  test("the seats to send with a handoff carry this server for the seats local to it", async () => {
    const h = harness({ seatOf, environment: BOX });
    const first = await h.begin("alpha");
    const second = await h.manager.transfer(first.id, { agentId: "beta" });
    await waitFor(() => h.switched(first.id));
    const sent = h.manager.handoffRoom(second.id);
    assert.deepEqual(plain(sent), [
      loose(seat("beta", "Beta", { state: "here", environment: BOX })),
      loose(seat("alpha", "Alpha", { environment: BOX })),
    ]);
    sent[0]!.name = "Changed";
    assert.equal(h.manager.get(second.id)!.room![0]!.name, "Beta");
    const arrived = await h.manager.open("gamma", remote());
    h.manager.claim(arrived.id);
    assert.deepEqual(shape(h.manager.handoffRoom(arrived.id)), [["gamma", "Box", "here"], ["front", "Mac", "left"]]);
    assert.deepEqual(h.manager.handoffRoom("nope"), []);
  });
});

describe("the room: he switches himself", () => {
  test("switching to an agent cuts the agent on the line off at once with no farewell; the next agent gets the note, the one he left the event", async () => {
    const stub = owner();
    const h = harness({ seatOf, switchCall: stub.run, speechRate: 0.05, handoverMaxMs: 60_000, onFlush: says("Переключаю на Бету.") });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Расскажи про релиз"), "audio/wav");
    await h.manager.agentReply(call.id, "Релиз в пятницу, но есть один риск.");
    await waitFor(() => h.said(call.id).length > 0);
    const before = h.said(call.id);
    await h.manager.switchTo(call.id, { agentId: "beta" });
    assert.deepEqual(stub.asked, [{ callId: call.id, to: { agentId: "beta" }, note: SWITCHED_NOTE }]);
    assert.ok(h.stops().includes(call.id), "the old agent's audio is stopped as by a barge-in");
    await waitFor(() => h.switched(call.id));
    const next = h.manager.activeCall("beta")!;
    assert.deepEqual(next.from, { agentId: "alpha", name: "Alpha", callId: call.id, note: SWITCHED_NOTE });
    assert.ok(h.to("beta")[0]!.text.includes(`\n(their note: ${SWITCHED_NOTE})\n`), h.to("beta")[0]!.text);
    assert.deepEqual(h.of("flush"), [], "no farewell is handed over");
    h.manager.agentInterim(call.id, "Ещё одно.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said(call.id), before, "nothing of the old agent is spoken after his frame");
    assert.ok(h.manager.get(call.id)!.transcript.filter((line) => line.who === "agent").at(-1)!.text.endsWith(CUT));
    const told = h.to("alpha").at(-1)!;
    assert.deepEqual([told.text, told.source, told.callId], [HE_SWITCHED("Beta"), "call-control", call.id]);
    assert.equal(
      h.to("alpha").some((entry) => entry.text.startsWith("[Andrei · call ended]")),
      false,
    );
    assert.equal(h.events("call-transfer")[0]!.detail.switched, true);
    assert.deepEqual(shape(next.room), [["beta", null, "here"], ["alpha", null, "left"]]);
  });

  test("switching to another server leaves with a ticket and tells the agent he left where he went", async () => {
    const stub = owner();
    const h = harness({ switchCall: stub.run });
    const call = await h.begin();
    await h.manager.switchTo(call.id, { environment: "Mac", agentId: "front" });
    assert.deepEqual(stub.asked, [{ callId: call.id, to: { environment: "Mac", agentId: "front" }, note: SWITCHED_NOTE }]);
    await waitFor(() => h.switched(call.id));
    assert.deepEqual(h.manager.get(call.id)!.to, { agentId: "front", name: "Front", environment: MAC, ticket: "ticket-1" });
    assert.equal(h.to("alpha").at(-1)!.text, HE_SWITCHED("Front on Mac"));
  });

  test("switching to a task's thread reaches its voice chat with the intro and the note", async () => {
    const stub = owner();
    const h = harness({ seatOf, switchCall: stub.run });
    const call = await h.begin();
    await h.manager.switchTo(call.id, { threadId: "t-9" });
    await waitFor(() => h.switched(call.id));
    const turn = h.to("gamma")[0]!.text;
    assert.ok(turn.includes("\n(Ты голосовой чат треда «Релиз 2.0».)\n(their note: He switched to you himself.)\n"), turn);
    assert.deepEqual(plain(h.manager.activeCall("gamma")!.room), [
      loose(seat("gamma", "Gamma", { state: "here" })),
      loose(seat("alpha", "Alpha")),
    ]);
    assert.equal(h.to("alpha").at(-1)!.text, HE_SWITCHED("Gamma"));
  });

  test("switching straight back to the agent that just handed the call over is his own choice and goes through", async () => {
    const stub = owner();
    const h = harness({ seatOf, switchCall: stub.run });
    const first = await h.begin();
    const second = await h.manager.transfer(first.id, { agentId: "beta" });
    await waitFor(() => h.switched(first.id));
    await h.manager.switchTo(first.id, { agentId: "alpha" });
    await waitFor(() => h.switched(second.id));
    const back = h.manager.activeCall("alpha")!;
    assert.deepEqual(back.from, { agentId: "beta", name: "Beta", callId: second.id, note: SWITCHED_NOTE });
    assert.deepEqual(shape(back.room), [["alpha", null, "here"], ["beta", null, "left"]]);
  });

  test("a switch its checks refuse leaves the call as it was: nothing is cut, the reply being said and the one queued behind it are spoken", async () => {
    const voice = scripted({ hold: true });
    const stub = owner();
    const h = harness({ voice, switchCall: stub.run });
    await h.begin("beta");
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Расскажи про релиз"), "audio/wav");
    void h.manager.agentReply(call.id, "Первое предложение альфы. Второе предложение альфы.");
    await waitFor(() => voice.held().length > 0);
    h.manager.agentSays(call.id, "Событие в очереди за ответом.");
    const stops = h.stops().length;
    await refused(h.manager.switchTo(call.id, { agentId: "beta" }), 409, "Beta is already in a call.");
    assert.equal(h.stops().length, stops, "no call.stopAudio for a refused press");
    voice.release();
    await h.manager.settled(call.id);
    await waitFor(() => h.said(call.id).includes("Событие в очереди за ответом."));
    assert.deepEqual(h.said(call.id), ["Первое предложение альфы.", "Второе предложение альфы.", "Событие в очереди за ответом."]);
    assert.equal(
      h.manager.get(call.id)!.transcript.some((line) => line.text.endsWith(CUT)),
      false,
    );
    await h.manager.utterance(call.id, speech("И что дальше"), "audio/wav");
    assert.equal(h.to("alpha").at(-1)!.text.includes("(he interrupted your previous answer)"), false);
    assert.equal(h.events("call-switch-refused")[0]!.detail.error, "Beta is already in a call.");
  });

  test("a switch refused after the cut: what was cut is not said again, what came after the press is spoken, and his words meanwhile reach the agent he stays with once", async () => {
    const gate = gated();
    const stub = owner();
    const h = harness({ switchCall: stub.run, speechRate: 0.05, send: async (agentId, text) => (agentId === "beta" && text.includes("transferred this live call") ? gate.gate : undefined), failSendTo: (agentId) => agentId === "beta" });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Расскажи про релиз"), "audio/wav");
    await h.manager.agentReply(call.id, "Релиз в пятницу.");
    await waitFor(() => h.said(call.id).length > 0);
    const switching = h.manager.switchTo(call.id, { agentId: "beta" });
    await waitFor(() => h.stops().includes(call.id));
    const asked = h.to("alpha").length;
    h.manager.agentSays(call.id, "Пока ты переключаешься: тесты зелёные.");
    await h.manager.utterance(call.id, speech("И ещё про тесты"), "audio/wav");
    await h.manager.utterance(call.id, speech("и про деплой"), "audio/wav");
    assert.equal(h.to("alpha").length, asked, "nothing of his reaches the agent he is leaving");
    assert.deepEqual(h.andrei(h.manager.get(call.id)!).slice(-2), ["И ещё про тесты", "и про деплой"]);
    gate.open();
    await refused(switching, 502, "Could not reach Beta: T3 is down.");
    await h.manager.settled(call.id);
    await waitFor(() => h.said(call.id).length > 1);
    assert.deepEqual(h.said(call.id), ["Релиз в пятницу.", "Пока ты переключаешься: тесты зелёные."]);
    const back = h.to("alpha").slice(asked);
    assert.equal(back.length, 1, "his words go back as one utterance");
    assert.ok(back[0]!.text.endsWith("\nИ ещё про тесты и про деплой"), back[0]!.text);
    assert.equal(h.andrei(h.manager.get(call.id)!).filter((text) => text.includes("тесты")).length, 1, "the transcript has them once");
  });

  test("his words while a switch is opening the next leg reach only the next agent, a draft whose timer fires included", async () => {
    const gate = gated();
    const stub = owner();
    const h = harness({ switchCall: stub.run, draftHoldMs: 20, send: async (agentId, text) => (agentId === "beta" && text.includes("transferred this live call") ? gate.gate : undefined) });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Первый вопрос"), "audio/wav");
    await h.manager.agentReply(call.id, "Ответ альфы.");
    await h.manager.settled(call.id);
    const asked = h.to("alpha").length;
    const switching = h.manager.switchTo(call.id, { agentId: "beta" });
    await waitFor(() => h.stops().includes(call.id));
    await h.manager.utterance(call.id, speech("Удали ветку релиза"), "audio/wav");
    await h.manager.utterance(call.id, speech("Я хочу, чтобы"), "audio/wav");
    await pause(60);
    assert.equal(h.to("alpha").length, asked, "the agent he is leaving gets none of it");
    gate.open();
    await switching;
    await waitFor(() => h.switched(call.id));
    await h.manager.settled(h.manager.activeCall("beta")!.id);
    const beta = h.to("beta");
    assert.doesNotMatch(beta[0]!.text, /his last words|Первый вопрос/u);
    assert.ok(beta.slice(1).some((entry) => entry.text.endsWith("\nУдали ветку релиза Я хочу, чтобы")), JSON.stringify(beta.map((entry) => entry.text)));
    assert.equal(h.to("alpha").at(-1)!.text, HE_SWITCHED("Beta"));
    assert.equal(h.to("alpha").length, asked + 1);
  });

  test("a switch to another server: his words while it is asked stay in the transcript, are never spoken, and the agent he left gets them after the line that tells it he left", async () => {
    const post = gated();
    const stub = owner({ post: post.gate });
    const h = harness({ switchCall: stub.run });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Первый вопрос"), "audio/wav");
    await h.manager.agentReply(call.id, "Первый ответ.");
    await h.manager.settled(call.id);
    const asked = h.to("alpha").length;
    const switching = h.manager.switchTo(call.id, { environment: "Mac" });
    await waitFor(() => h.stops().includes(call.id));
    await h.manager.utterance(call.id, speech("И ещё удали старую ветку"), "audio/wav");
    assert.equal(h.to("alpha").length, asked);
    post.open();
    await switching;
    await waitFor(() => h.switched(call.id));
    assert.equal(h.to("alpha").length, asked + 1);
    assert.equal(h.to("alpha").at(-1)!.text, HE_SWITCHED("Front on Mac", "(said while the call moved to Mac) И ещё удали старую ветку"));
    assert.deepEqual(h.said(call.id), ["Первый ответ."]);
    assert.deepEqual(h.andrei(h.manager.get(call.id)!), ["Первый вопрос", "И ещё удали старую ветку"]);
  });

  test("a switch the other server refuses: his words while it was asked go once to the agent he stays with", async () => {
    const post = gated();
    const stub = owner({ post: post.gate, refuse: new UserError("Mac did not take the call: Front is already in a call.", 502) });
    const h = harness({ switchCall: stub.run });
    const call = await h.begin();
    const switching = h.manager.switchTo(call.id, { environment: "Mac" });
    await waitFor(() => h.stops().includes(call.id));
    await h.manager.utterance(call.id, speech("Ты ещё тут"), "audio/wav");
    assert.equal(h.to("alpha").length, 0);
    post.open();
    await refused(switching, 502, "Mac did not take the call: Front is already in a call.");
    await h.manager.settled(call.id);
    assert.equal(h.to("alpha").length, 1);
    assert.ok(h.to("alpha")[0]!.text.split("\n").includes("Ты ещё тут"), h.to("alpha")[0]!.text);
    await h.manager.agentReply(call.id, "Да, я тут.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said(call.id), ["Да, я тут."]);
  });

  test("the refusals of a switch are those of a transfer, with the same sentences", async () => {
    const stub = owner();
    const h = harness({ switchCall: stub.run });
    const call = await h.begin();
    const stops = h.stops().length;
    await refused(h.manager.switchTo(call.id, { agentId: "alpha" }), 400, "You already hold this call.");
    assert.equal(h.stops().length, stops, "nothing is cut for a switch to the agent on the line");
    assert.deepEqual(stub.asked, []);
    await refused(h.manager.switchTo(call.id, { threadId: "t-404" }), 404, "There is no T3 thread t-404 on this server.");
    assert.equal(h.manager.get(call.id)!.status, "active");
    await h.begin("beta");
    await refused(h.manager.switchTo(call.id, { agentId: "beta" }), 409, "Beta is already in a call.");
    assert.equal(h.stops().length, stops, "a target that is unknown or busy cuts nothing");
    await refused(h.manager.switchTo("nope", { agentId: "beta" }), 409, "You are not in a live call: crew transfer moves a live call.");
    const hidden = await h.manager.open("gamma", remote());
    await refused(h.manager.switchTo(hidden.id, { agentId: "beta" }), 409, "The call is still being connected to you: run crew transfer again in a few seconds.");
    const bare = harness();
    const other = await bare.begin();
    await refused(bare.manager.switchTo(other.id, { agentId: "beta" }), 503, "calls cannot be transferred here");
  });

  test("one transfer at a time: a second switch while one is decided, or a switch during a transfer, is refused", async () => {
    const gate = gated();
    const stub = owner({ gate: gate.gate });
    const voice = scripted({ hold: true });
    const h = harness({ voice, switchCall: stub.run });
    const call = await h.begin();
    const first = h.manager.switchTo(call.id, { agentId: "beta" });
    await refused(h.manager.switchTo(call.id, { agentId: "gamma" }), 409, "This call is already being transferred.");
    gate.open();
    await first;
    await waitFor(() => h.switched(call.id));
    const next = h.manager.activeCall("beta")!;
    await h.manager.agentReply(next.id, "Я Бета, переключаю на Гамму.");
    await h.manager.transfer(next.id, { agentId: "gamma" });
    await refused(h.manager.switchTo(next.id, { agentId: "alpha" }), 409, "This call is already being transferred.");
    voice.release();
    await waitFor(() => h.switched(next.id));
  });
});
