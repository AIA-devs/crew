import { strict as assert } from "node:assert";
import { describe, test } from "node:test";
import { CALL_LINE, type CallView } from "../server/voice/call.ts";
import { ENDED_DURING, ENDED_TAIL, HAND_ON, harness, MAC, NEVER_REACHED, pause, refused, remote, says, scripted, SPEAK_FIRST, speech, ticked, waitFor } from "./call-harness.ts";

describe("call transfer: the transfer turn and the pre-opened leg", () => {
  test("a local transfer sends the next agent the turn of 27.4 at once, with the explicit note and intro, keeping previous words private", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю на Бету.") });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Переключи меня на Бету"), "audio/wav");
    const next = await h.manager.transfer(call.id, { agentId: "beta", note: "Он хочет обсудить релиз.", intro: ["Ты голосовой чат треда «Релиз».", "Тред: t-1"] });
    const turn = h.to("beta");
    assert.equal(turn.length, 1);
    assert.equal(turn[0]!.source, "andrei-call");
    assert.equal(turn[0]!.callId, next.id);
    assert.equal(turn[0]!.steer, false);
    assert.equal(
      turn[0]!.text,
      [
        "[Andrei · call]",
        "(Alpha transferred this live call to you: he hears you now, not them.)",
        "(Ты голосовой чат треда «Релиз».)",
        "(Тред: t-1)",
        "(their note: Он хочет обсудить релиз.)",
        SPEAK_FIRST,
        CALL_LINE,
        HAND_ON,
      ].join("\n"),
    );
    assert.equal(next.agentId, "beta");
    assert.equal(next.direction, "in");
    assert.equal(next.status, "active");
    assert.deepEqual(next.from, { agentId: "alpha", name: "Alpha", callId: call.id, note: "Он хочет обсудить релиз." });
    assert.equal(next.to, undefined);
    assert.equal(h.manager.activeCall("beta")!.id, next.id, "activeCall returns the pre-opened leg");
    assert.equal(h.manager.get(next.id)!.status, "active");
    voice.release();
    await waitFor(() => h.switched(call.id));
  });

  test("a remote arrival names the server and leaves out the lines without a value", async () => {
    const h = harness();
    const leg = await h.manager.open("beta", remote());
    assert.equal(h.to("beta")[0]!.text, ["[Andrei · call]", "(Front on Mac transferred this live call to you: he hears you now, not them.)", SPEAK_FIRST, CALL_LINE, HAND_ON].join("\n"));
    assert.deepEqual(leg.from, { agentId: "front", name: "Front", environment: MAC, note: null });
    assert.equal(h.manager.claim(leg.id)!.id, leg.id);
  });

  test("nothing of a pre-opened leg reaches a client until it is announced; then its held speech goes out in order", async () => {
    const h = harness({ runId: () => "run-b" });
    const leg = await h.manager.open("beta", remote({ note: "Про релиз", lastWords: "Как там релиз?" }));
    assert.deepEqual(h.named(leg.id), [], "no save, no call frame, no phase");
    h.manager.agentInterim(leg.id, "Да, я Бета.", "run-b");
    h.manager.agentSays(leg.id, "Кстати, сборка зелёная.");
    await h.manager.agentReply(leg.id, "Релиз в пятницу.", { runId: "run-b", requestedAt: new Date().toISOString(), completedAt: null });
    h.manager.hearing(leg.id);
    h.manager.clientGone(leg.id);
    await h.manager.settled(leg.id);
    assert.deepEqual(h.named(leg.id), [], "speech, phases and stop frames all wait");
    assert.deepEqual(h.voice.spoken, [], "not even synthesised before the announcement");
    const claimed = h.manager.claim(leg.id)!;
    assert.equal(claimed.id, leg.id);
    const first = h.named(leg.id)[0]!;
    assert.equal(first.kind, "save");
    assert.deepEqual((first as { call: CallView }).call.from, { agentId: "front", name: "Front", environment: MAC, note: "Про релиз" });
    await h.manager.utterance(leg.id, speech("Понял"), "audio/wav");
    await h.manager.agentReply(leg.id, "Отлично.");
    await h.manager.settled(leg.id);
    assert.deepEqual(h.said(leg.id), ["Отлично."], "what was held while he talked is dropped as on any call");
    const said = h.to("beta").at(-1)!.text;
    assert.match(said, /^\[Andrei · call\]\n\(he kept talking before your answer was said aloud, so it was not spoken, nor will it be: «Да, я Бета\. Кстати, сборка зелёная\. Релиз в пятницу\.»/u);
  });

  test("held speech of an announced leg is spoken in the order it was handed over, with no greeting", async () => {
    const h = harness({ runId: () => "run-b" });
    const leg = await h.manager.open("beta", remote());
    h.manager.agentInterim(leg.id, "Да, я Бета.", "run-b");
    await h.manager.agentReply(leg.id, "Чем помочь?", { runId: "run-b", requestedAt: new Date().toISOString(), completedAt: null });
    h.manager.claim(leg.id);
    h.manager.clientBound(leg.id);
    await h.manager.settled(leg.id);
    assert.deepEqual(h.of("audio").filter((frame) => frame.callId === leg.id).map((frame) => frame.text), ["Да, я Бета.", "Чем помочь?"]);
    assert.deepEqual(
      h.events("call-say").map((entry) => entry.detail.held),
      [false, false],
      "speech that only waited for the announcement is not counted as held for his words",
    );
    const saveAt = h.index((entry) => entry.kind === "save" && entry.call.id === leg.id);
    const phaseAt = h.index((entry) => entry.kind === "broadcast" && entry.msg.t === "call.phase" && entry.msg.callId === leg.id);
    const audioAt = h.index((entry) => entry.kind === "audio" && entry.callId === leg.id);
    assert.ok(saveAt >= 0 && saveAt < phaseAt && phaseAt < audioAt, `${saveAt} ${phaseAt} ${audioAt}`);
  });

  test("open refuses an agent that has a ringing call, an active call or another pre-opened leg", async () => {
    const h = harness();
    h.manager.ring("beta", "Есть вопрос");
    await refused(h.manager.open("beta", remote()), 409, "Beta is already in a call.");
    await h.begin("gamma");
    await refused(h.manager.open("gamma", remote()), 409, "Gamma is already in a call.");
    await h.manager.open("alpha", remote());
    await refused(h.manager.open("alpha", remote()), 409, "Alpha is already in a call.");
  });

  test("when the turn cannot be sent the leg is removed, open answers 502, and the original call stays as it was", async () => {
    let down = true;
    const h = harness({ failSendTo: (agentId) => agentId === "beta" && down });
    const call = await h.begin();
    await refused(h.manager.open("beta", remote()), 502, "Could not reach Beta: T3 is down.");
    assert.equal(h.manager.activeCall("beta"), null);
    await refused(h.manager.transfer(call.id, { agentId: "beta" }), 502, "Could not reach Beta: T3 is down.");
    assert.equal(h.manager.activeCall("beta"), null);
    assert.equal(h.manager.get(call.id)!.status, "active");
    assert.deepEqual(h.of("move"), []);
    assert.deepEqual(h.of("flush"), [], "no handover started");
    await h.manager.utterance(call.id, speech("Ладно, тогда ты"), "audio/wav");
    assert.equal(h.to("alpha").at(-1)!.text.includes("\nЛадно, тогда ты\n"), true, "his words still reach the agent he talks to");
    await h.manager.agentReply(call.id, "Хорошо.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said(call.id), ["Хорошо."]);
    down = false;
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.switched(call.id));
    assert.equal(h.manager.get(next.id)!.status, "active");
  });

  test("a send that never answers runs into openWaitMs: 502, the leg is removed, the agent gets the abandoned line, and the call stays usable", async () => {
    const never = new Promise<void>(() => {});
    const h = harness({ openWaitMs: 80, send: (agentId, text) => (agentId === "beta" && text.includes("transferred this live call") ? never : undefined) });
    const call = await h.begin();
    const first = h.manager.transfer(call.id, { agentId: "beta" });
    await refused(h.manager.transfer(call.id, { agentId: "gamma" }), 409, "This call is already being transferred.");
    await refused(first, 502, "Could not reach Beta: it did not take the call in time.");
    assert.equal(h.manager.activeCall("beta"), null);
    assert.equal(h.manager.get(call.id)!.status, "active");
    assert.deepEqual(h.of("flush"), [], "no handover started");
    assert.equal(h.to("beta").at(-1)!.text, NEVER_REACHED("Alpha"), "without withdrawTurn the turn may have gone out, so the agent is told");
    const abandoned = h.events("call-transfer-abandoned");
    assert.deepEqual(abandoned.map((entry) => [entry.agentId, entry.detail.why]), [["beta", "not taken"]]);
    const next = await h.manager.transfer(call.id, { agentId: "gamma" });
    await waitFor(() => h.switched(call.id));
    assert.equal(h.manager.get(next.id)!.status, "active");
  });

  test("a queued turn: open resolves only when turnSent says it went out, and the handover starts after that", async () => {
    const polls: { callId: string; flushes: number; old: string }[] = [];
    let call: CallView | null = null;
    const h = harness({
      queued: (agentId) => agentId === "beta",
      turnSent(agentId, callId) {
        assert.equal(agentId, "beta");
        polls.push({ callId, flushes: h.of("flush").length, old: h.manager.get(call!.id)!.status });
        return polls.length >= 3;
      },
    });
    call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    assert.deepEqual(polls, [1, 2, 3].map(() => ({ callId: next.id, flushes: 0, old: "active" })));
    await waitFor(() => h.switched(call!.id));
    assert.equal(h.manager.get(next.id)!.status, "active");
  });

  test("a queued turn that never goes out is withdrawn at openWaitMs: 502, no leg, and nothing more for the agent", async () => {
    const withdrawn: string[] = [];
    const h = harness({ openWaitMs: 300, queued: (agentId) => agentId === "beta", turnSent: () => false, withdrawTurn: (agentId, callId) => withdrawn.push(`${agentId} ${callId}`) > 0 });
    const call = await h.begin();
    await refused(h.manager.transfer(call.id, { agentId: "beta" }), 502, "Could not reach Beta: it did not take the call in time.");
    const turn = h.to("beta");
    assert.equal(turn.length, 1, "only the turn itself, which was taken back");
    assert.deepEqual(withdrawn, [`beta ${turn[0]!.callId}`]);
    assert.equal(h.manager.get(turn[0]!.callId), null);
    assert.equal(h.manager.activeCall("beta"), null);
    assert.equal(h.manager.get(call.id)!.status, "active");
    await h.manager.utterance(call.id, speech("Ладно, тогда ты"), "audio/wav");
    assert.ok(h.to("alpha").at(-1)!.text.includes("\nЛадно, тогда ты\n"));
  });

  test("the claim timer runs only for a leg from another server: a local handover longer than claimTimeoutMs still switches", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, claimTimeoutMs: 30, handoverMaxMs: 300, onFlush: says("Переключаю.") });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.switched(call.id), 2000);
    assert.equal(h.manager.get(next.id)!.status, "active");
    assert.deepEqual(h.saves(call.id).at(-1)!.to, { agentId: "beta", name: "Beta", callId: next.id });
    assert.deepEqual(h.events("call-transfer-abandoned"), []);
    voice.release();
  });

  test("transfer refuses what is not a live call of the caller's own, a leg still being connected, a call already moving, and the agent that holds it", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю.") });
    const notLive = "You are not in a live call: crew transfer moves a live call.";
    const connecting = "The call is still being connected to you: run crew transfer again in a few seconds.";
    await refused(h.manager.transfer("nope", { agentId: "beta" }), 409, notLive);
    const rung = h.manager.ring("gamma", "Вопрос");
    await refused(h.manager.transfer(rung.id, { agentId: "beta" }), 409, notLive);
    const hidden = await h.manager.open("gamma2", remote());
    await refused(h.manager.transfer(hidden.id, { agentId: "beta" }), 409, connecting);
    await refused(h.manager.transferAway(hidden.id, { agentId: "x", name: "X", environment: MAC, ticket: "t" }), 409, connecting);
    await refused(() => h.manager.assertMovable(hidden.id), 409, connecting);
    const call = await h.begin();
    await refused(h.manager.transfer(call.id, { agentId: "alpha" }), 400, "You already hold this call.");
    const pending = h.manager.transfer(call.id, { agentId: "beta" });
    await refused(h.manager.transfer(call.id, { agentId: "delta" }), 409, "This call is already being transferred.");
    const next = await pending;
    await refused(h.manager.transfer(next.id, { agentId: "delta" }), 409, connecting);
    await refused(h.manager.transfer(call.id, { agentId: "delta" }), 409, "This call is already being transferred.");
    await refused(h.manager.transferAway(call.id, { agentId: "x", name: "X", environment: MAC, ticket: "t" }), 409, "This call is already being transferred.");
    assert.equal(h.manager.activeCall("delta"), null);
    voice.release();
    await waitFor(() => h.switched(call.id));
    await refused(h.manager.transfer(call.id, { agentId: "delta" }), 409, notLive);
  });
});

describe("call transfer: the handover and the switch", () => {
  test("transfer resolves before the handover; at the switch: moveClient, the next leg saved with from, the old one ended with to; no stop frame, no call-ended message", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю на Бету.") });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Переключи на Бету"), "audio/wav");
    const next = await h.manager.transfer(call.id, { agentId: "beta", note: "Релиз" });
    assert.equal(h.manager.get(call.id)!.status, "active", "resolved while the old leg still talks");
    assert.deepEqual(h.of("move"), []);
    assert.deepEqual(h.named(next.id), [], "the next leg is hidden until the switch");
    await waitFor(() => voice.held().length === 1);
    assert.deepEqual(h.of("flush").map((entry) => entry.agentId), ["alpha"]);
    await h.manager.agentReply(next.id, "Да, я Бета. Слушаю.");
    await h.manager.settled(next.id);
    assert.deepEqual(h.named(next.id), [], "an early answer of the next agent still waits");
    voice.release();
    await waitFor(() => h.switched(call.id));
    await h.manager.settled(next.id);
    const moveAt = h.index((entry) => entry.kind === "move");
    const nextSaveAt = h.index((entry) => entry.kind === "save" && entry.call.id === next.id);
    const oldEndAt = h.index((entry) => entry.kind === "save" && entry.call.id === call.id && entry.call.status === "ended");
    const lastOldAudio = h.log.findLastIndex((entry) => entry.kind === "audio" && entry.callId === call.id);
    const firstNextAudio = h.index((entry) => entry.kind === "audio" && entry.callId === next.id);
    assert.ok(lastOldAudio < moveAt && moveAt < nextSaveAt && nextSaveAt < oldEndAt && oldEndAt < firstNextAudio, `${lastOldAudio} ${moveAt} ${nextSaveAt} ${oldEndAt} ${firstNextAudio}`);
    assert.deepEqual(h.of("move")[0], { kind: "move", from: call.id, to: next.id });
    assert.deepEqual(h.saves(next.id)[0]!.from, { agentId: "alpha", name: "Alpha", callId: call.id, note: "Релиз" });
    assert.equal(h.saves(next.id)[0]!.status, "active");
    const ended = h.saves(call.id).at(-1)!;
    assert.equal(ended.status, "ended");
    assert.ok(ended.endedAt);
    assert.deepEqual(ended.to, { agentId: "beta", name: "Beta", callId: next.id });
    assert.equal(ended.from, undefined);
    assert.deepEqual(h.said(call.id), ["Переключаю на Бету."]);
    assert.deepEqual(h.said(next.id), ["Да, я Бета.", "Слушаю."]);
    assert.deepEqual(h.stops(), []);
    assert.equal(h.to("alpha").some((entry) => entry.text.includes("call ended")), false);
    assert.equal(h.events("call-transfer").length, 1);
    const event = h.events("call-transfer")[0]!;
    assert.equal(event.agentId, "alpha");
    assert.deepEqual({ ...event.detail, waitMs: typeof event.detail.waitMs }, { fromCall: call.id, toCall: next.id, to: { agentId: "beta", name: "Beta", callId: next.id }, noteChars: 5, waitMs: "number" });
    assert.equal(h.manager.activeCall("alpha"), null);
    assert.equal(h.manager.activeCall("beta")!.id, next.id);
  });

  test("the old leg's queued speech and its estimated playback end before the switch", async () => {
    const h = harness({ speechRate: 1 });
    const call = await h.begin();
    await h.manager.agentReply(call.id, "Переключаю на Бету.");
    const started = Date.now();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await h.manager.agentReply(next.id, "Бета на связи.");
    await waitFor(() => h.switched(call.id), 6000);
    const waited = Date.now() - started;
    assert.ok(waited >= 1200, `waited ${waited} ms for about 1.4 s of playback`);
    assert.deepEqual(h.said(call.id), ["Переключаю на Бету."]);
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), ["Бета на связи."]);
  });

  test("handoverMaxMs caps the wait for the old leg's speech", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, handoverMaxMs: 80, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю.") });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.switched(call.id), 1000);
    const waitMs = h.events("call-transfer")[0]!.detail.waitMs as number;
    assert.ok(waitMs >= 70 && waitMs < 1000, `waitMs ${waitMs}`);
    assert.deepEqual(h.said(call.id), [], "the speech that never came out is not sent after the switch");
    voice.release();
    await h.manager.agentReply(next.id, "Бета слушает.");
    await h.manager.settled(next.id);
    await h.manager.settled(call.id);
    assert.deepEqual(h.said(call.id), []);
    assert.deepEqual(h.said(next.id), ["Бета слушает."]);
  });

  test("what the old agent writes after the hand-over is not spoken, before or after the switch", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю.") });
    const call = await h.begin();
    await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => voice.held().length === 1);
    h.manager.agentInterim(call.id, "Готово, переключил.");
    h.manager.agentSays(call.id, "Событие.");
    await h.manager.agentReply(call.id, "Пока!");
    voice.release();
    await waitFor(() => h.switched(call.id));
    await h.manager.agentReply(call.id, "Ещё одно.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said(call.id), ["Переключаю."]);
  });

  test("while it moves, his words naming the old call go to the next agent, steered into its turn", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю на Бету.") });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => voice.held().length === 1);
    await h.manager.utterance(call.id, speech("И ещё про тесты"), "audio/wav");
    await h.manager.typed(call.id, "и про логи");
    const words = h.to("beta").slice(1);
    assert.equal(words.length, 2);
    assert.ok(words.every((entry) => entry.callId === next.id && entry.source === "andrei-call" && entry.steer), JSON.stringify(words));
    assert.ok(words[0]!.text.startsWith("[Andrei · call]\n") && words[0]!.text.endsWith("\nИ ещё про тесты"));
    assert.ok(words[1]!.text.endsWith("\nи про логи"));
    assert.equal(h.to("alpha").length, 0, "the old agent gets none of it");
    assert.deepEqual(h.named(next.id), []);
    voice.release();
    await waitFor(() => h.switched(call.id));
    assert.deepEqual(h.said(call.id), ["Переключаю на Бету."]);
    assert.deepEqual(h.saves(next.id)[0]!.transcript.filter((line) => line.who === "andrei").map((line) => line.text), ["И ещё про тесты", "и про логи"]);
    assert.deepEqual(h.saves(call.id).at(-1)!.transcript.filter((line) => line.who === "andrei").map((line) => line.text), []);
  });

  test("a barge-in naming the old call while it moves cuts the old speech and holds the next answer until his words come", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю на Бету.") });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => voice.held().length === 1);
    h.manager.bargeIn(call.id);
    assert.deepEqual(h.stops(), [call.id], "the barge-in acts on the old leg");
    await h.manager.agentReply(next.id, "Бета на связи.");
    voice.release();
    await waitFor(() => h.switched(call.id));
    await h.manager.settled(call.id);
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(call.id), [], "the old speech was cut");
    assert.deepEqual(h.said(next.id), [], "the next answer waits for his words");
    await h.manager.utterance(call.id, speech("Так что с тестами?"), "audio/wav");
    const last = h.to("beta").at(-1)!;
    assert.equal(last.callId, next.id);
    assert.match(last.text, /it was not spoken, nor will it be: «Бета на связи\.»/u);
    await h.manager.agentReply(next.id, "С тестами всё хорошо.");
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), ["С тестами всё хорошо."]);
  });

  test("a hearing frame naming the old call while it moves holds the next answer until his words come", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю.") });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => voice.held().length === 1);
    h.manager.hearing(call.id);
    await h.manager.agentReply(next.id, "Слушаю.");
    voice.release();
    await waitFor(() => h.switched(call.id));
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), []);
    await h.manager.utterance(call.id, speech("Ничего"), "audio/wav");
    await h.manager.agentReply(next.id, "Понял.");
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), ["Понял."]);
  });

  test("a draft the old leg held goes to the next leg as an utterance", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю.") });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("И ещё, это"), "audio/wav");
    assert.equal(h.to("alpha").length, 0, "held as unfinished");
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    voice.release();
    await waitFor(() => h.to("beta").length === 2);
    const words = h.to("beta")[1]!;
    assert.equal(words.callId, next.id);
    assert.ok(words.text.endsWith("\nИ ещё, это"), words.text);
    assert.equal(h.to("alpha").length, 0);
  });

  test("after the switch every frame naming the old call acts on the next leg, also along a chain of transfers", async () => {
    const h = harness();
    const call = await h.begin();
    const b = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.switched(call.id));
    h.manager.clientBound(call.id);
    await h.manager.utterance(call.id, speech("Привет, Бета"), "audio/wav");
    assert.equal(h.to("beta").at(-1)!.callId, b.id);
    assert.ok(h.to("beta").at(-1)!.text.endsWith("\nПривет, Бета"));
    assert.equal(h.to("beta").at(-1)!.text.includes("(he just called you)"), false);
    await h.manager.typed(call.id, "напечатал");
    assert.ok(h.to("beta").at(-1)!.text.endsWith("\nнапечатал"));
    h.manager.hearing(call.id);
    const phases = h.of("broadcast").filter((entry) => entry.msg.t === "call.phase" && entry.msg.callId === b.id);
    assert.equal(phases.at(-1)!.msg.phase, "listening");
    await h.manager.utterance(call.id, speech("Ок"), "audio/wav");
    h.manager.bargeIn(call.id);
    assert.deepEqual(h.stops(), [b.id]);
    await h.manager.accept(call.id);
    const c = await h.manager.transfer(b.id, { agentId: "gamma" });
    await waitFor(() => h.switched(b.id));
    assert.deepEqual(h.saves(c.id)[0]!.from, { agentId: "beta", name: "Beta", callId: b.id, note: null });
    await h.manager.utterance(call.id, speech("Теперь Гамма"), "audio/wav");
    assert.equal(h.to("gamma").at(-1)!.callId, c.id);
    assert.ok(h.to("gamma").at(-1)!.text.endsWith("\nТеперь Гамма"));
    h.manager.end(call.id);
    assert.equal(h.manager.get(c.id)!.status, "ended");
    assert.ok(h.to("gamma").at(-1)!.text.startsWith("[Andrei · call ended]"));
    assert.equal(h.manager.get(call.id)!.status, "ended");
    assert.deepEqual(h.manager.get(call.id)!.to, { agentId: "beta", name: "Beta", callId: b.id });
  });

  test("the follow check ends the next leg when no client followed, and a client frame naming either id disarms it", async () => {
    const h = harness({ followTimeoutMs: 60 });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta", note: "Про релиз" });
    await waitFor(() => h.switched(call.id));
    await waitFor(() => h.manager.get(next.id)!.status === "ended");
    assert.equal(h.saves(next.id).at(-1)!.status, "ended");
    assert.deepEqual(h.stops(), [next.id]);
    assert.equal(h.to("beta").at(-1)!.text, `[Andrei · call ended]\nHis app did not follow the transfer from Alpha, so the call ended. ${ENDED_TAIL}`);
    assert.equal(h.to("beta").at(-1)!.source, "call-control");
    assert.deepEqual(h.of("notice"), [{ kind: "notice", agentId: "beta", text: "Alpha transferred a call here, but the app did not follow it: call Beta to go on." }]);
    const abandoned = h.events("call-transfer-abandoned");
    assert.equal(abandoned.length, 1);
    assert.equal(abandoned[0]!.agentId, "beta");
    assert.deepEqual(abandoned[0]!.detail, { callId: next.id, from: { agentId: "alpha", name: "Alpha", callId: call.id, note: "Про релиз" }, why: "not followed" });

    const followed = harness({ followTimeoutMs: 60 });
    const outlast = async (agentId: string, target: string) => {
      const control = await followed.begin(agentId);
      const unfollowed = await followed.manager.transfer(control.id, { agentId: target });
      await waitFor(() => followed.manager.get(unfollowed.id)?.status === "ended");
      return unfollowed.id;
    };
    const first = await followed.begin();
    const second = await followed.manager.transfer(first.id, { agentId: "beta" });
    await waitFor(() => followed.switched(first.id));
    followed.manager.clientBound(first.id);
    const one = await outlast("delta", "epsilon");
    assert.equal(followed.manager.get(second.id)!.status, "active", "a follow check armed later has fired, this one did not");
    const third = await followed.manager.transfer(second.id, { agentId: "gamma" });
    await waitFor(() => followed.switched(second.id));
    followed.manager.clientBound(third.id);
    const two = await outlast("zeta", "eta");
    assert.equal(followed.manager.get(third.id)!.status, "active");
    assert.deepEqual(
      followed.events("call-transfer-abandoned").map((entry) => entry.detail.callId),
      [one, two],
    );
  });

  test("when he hangs up during the handover the old leg ends as usual and the pre-opened leg is dropped", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю.") });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => voice.held().length === 1);
    h.manager.end(call.id);
    assert.equal(h.manager.get(call.id)!.status, "ended");
    assert.ok(h.to("alpha").at(-1)!.text.startsWith("[Andrei · call ended]"));
    assert.equal(h.manager.get(next.id), null);
    assert.equal(h.manager.activeCall("beta"), null);
    assert.deepEqual(h.named(next.id), []);
    assert.equal(h.to("beta").at(-1)!.text, ENDED_DURING);
    assert.deepEqual(h.events("call-transfer-abandoned").map((entry) => entry.detail.why), ["ended"]);
    voice.release();
    await h.manager.settled(call.id);
    await ticked();
    assert.deepEqual(h.of("move"), []);
    assert.equal(h.saves(call.id).at(-1)!.to, undefined);
  });

  test("what the microphone picks up of the old agent's last sentence is dropped as an echo on the next leg, during the handover and right after the switch", async () => {
    const h = harness({ speechRate: 1, onFlush: says("Переключаю на Бету.") });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.said(call.id).includes("Переключаю на Бету."));
    assert.equal(h.manager.get(call.id)!.status, "active", "still waiting for about 1.4 s of playback");
    await h.manager.utterance(call.id, speech("Переключаю на Бету."), "audio/wav");
    await waitFor(() => h.switched(call.id), 6000);
    await h.manager.utterance(call.id, speech("переключаю на бету"), "audio/wav");
    assert.deepEqual(h.to("beta").slice(1), [], "no echo reached the next agent as his words");
    await h.manager.utterance(call.id, speech("Привет, Бета, что с релизом?"), "audio/wav");
    assert.equal(h.to("beta").at(-1)!.callId, next.id);
    assert.ok(h.to("beta").at(-1)!.text.endsWith("\nПривет, Бета, что с релизом?"), "his own words still go through");
  });

  test("words still being transcribed when the old leg stops go on to the next leg, or into the transcript of a leg that left for another server", async () => {
    const voice = scripted();
    const h = harness({ voice });
    const call = await h.begin();
    voice.hearLater();
    const heard = h.manager.utterance(call.id, speech("Спроси у Беты про релиз в пятницу."), "audio/wav");
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.switched(call.id));
    voice.hearNow();
    await heard;
    const words = h.to("beta").slice(1);
    assert.deepEqual(words.map((entry) => entry.callId), [next.id]);
    assert.ok(words[0]!.text.endsWith("\nСпроси у Беты про релиз в пятницу."), words[0]!.text);
    assert.equal(h.to("alpha").length, 0);

    const away = scripted();
    const r = harness({ voice: away });
    const left = await r.begin();
    away.hearLater();
    const late = r.manager.utterance(left.id, speech("Алло, ты там?"), "audio/wav");
    await r.manager.transferAway(left.id, { agentId: "front", name: "Front", environment: MAC, ticket: "t-1" });
    await waitFor(() => r.switched(left.id));
    away.hearNow();
    await late;
    assert.deepEqual(r.andrei(r.saves(left.id).at(-1)!), ["Алло, ты там?"]);
    assert.equal(r.to("alpha").length, 0);
    assert.deepEqual(r.events("call-speech").filter((entry) => entry.detail.kind === "moved-away").map((entry) => entry.detail.callId), [left.id]);
  });

  test("a held draft, words still transcribing and typed words reach the next leg once in the order he spoke", async () => {
    const voice = scripted();
    const h = harness({ voice, draftHoldMs: 20 });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("И ещё, это"), "audio/wav");
    voice.hearLater();
    const heard = h.manager.utterance(call.id, speech("Про релиз"), "audio/wav");
    await pause(120);
    const typed = h.manager.typed(call.id, "и про тесты");
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.switched(call.id));
    voice.hearNow();
    await heard;
    await typed;
    await h.manager.settled(next.id);
    assert.deepEqual(h.to("beta").slice(1).map((entry) => [entry.callId, entry.text.split("\n").at(-1)]), [
      [next.id, "И ещё, это"],
      [next.id, "Про релиз"],
      [next.id, "и про тесты"],
    ]);
    assert.equal(h.to("alpha").length, 0);
  });

  test("a chain back to the first agent: frames naming the first id act on its new leg, and its late text for the first leg is not spoken", async () => {
    const h = harness();
    const first = await h.begin();
    const b = await h.manager.transfer(first.id, { agentId: "beta" });
    await waitFor(() => h.switched(first.id));
    h.manager.clientBound(b.id);
    const back = await h.manager.transfer(b.id, { agentId: "alpha", note: "назад" });
    await waitFor(() => h.switched(b.id));
    assert.notEqual(back.id, first.id);
    assert.equal(h.manager.activeCall("alpha")!.id, back.id);
    assert.deepEqual(h.saves(back.id)[0]!.from, { agentId: "beta", name: "Beta", callId: b.id, note: "назад" });
    await h.manager.agentReply(first.id, "Готово, записал.");
    h.manager.agentInterim(first.id, "Ещё кое-что.");
    await h.manager.agentReply(back.id, "Да, снова я.");
    await h.manager.settled(back.id);
    assert.deepEqual(h.said(back.id), ["Да, снова я."]);
    assert.deepEqual(h.said(first.id), []);
    await h.manager.utterance(first.id, speech("Ты снова тут?"), "audio/wav");
    assert.equal(h.to("alpha").at(-1)!.callId, back.id);
    h.manager.bargeIn(b.id);
    assert.equal(h.stops().at(-1), back.id);
    h.manager.end(first.id);
    assert.equal(h.manager.get(back.id)!.status, "ended");
  });

  test("a barge-in while the old leg only waits for its playback ends the wait at once", async () => {
    const long = "Переключаю тебя на Бету, она ведёт этот релиз и ответит подробно.";
    const h = harness({ speechRate: 1, handoverMaxMs: 12_000, onFlush: says(long) });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.said(call.id).includes(long));
    h.manager.bargeIn(call.id);
    await waitFor(() => h.switched(call.id), 2000);
    assert.ok((h.events("call-transfer")[0]!.detail.waitMs as number) < 2000, `the sentence alone is estimated at ${long.length * 75} ms`);
    await h.manager.agentReply(next.id, "Слушаю.");
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), [], "the next answer waits for his words, as after any barge-in");
  });

  test("when he was already speaking as the transfer began, the next leg starts out hearing", async () => {
    const h = harness();
    const call = await h.begin();
    h.manager.hearing(call.id);
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await h.manager.agentReply(next.id, "Бета на связи.");
    await waitFor(() => h.switched(call.id));
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), [], "not spoken over him");
    await h.manager.utterance(call.id, speech("Что с релизом?"), "audio/wav");
    assert.match(h.to("beta").at(-1)!.text, /it was not spoken, nor will it be: «Бета на связи\.»/u);
  });

  test("a hearing mark carried to the next leg is released when his utterance brings no words, so the next answer is spoken at once", async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const voice = scripted();
    const h = harness({ voice, send: (agentId, text) => (agentId === "beta" && text.includes("transferred this live call") ? gate : undefined) });
    const call = await h.begin();
    const moving = h.manager.transfer(call.id, { agentId: "beta" });
    voice.hearLater();
    h.manager.hearing(call.id);
    const cough = h.manager.utterance(call.id, speech("э"), "audio/wav");
    open();
    const next = await moving;
    await waitFor(() => h.switched(call.id));
    await h.manager.agentReply(next.id, "Я Бета, слушаю тебя.");
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), [], "held while he talks");
    voice.hearNow();
    await cough;
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), ["Я Бета, слушаю тебя."]);
  });

  test("a carried hearing mark is released when his utterance fails to transcribe during the handover, so the next answer goes out at the switch", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: says("Переключаю.") });
    const call = await h.begin();
    h.manager.hearing(call.id);
    voice.hearLater();
    voice.failNext();
    const lost = h.manager.utterance(call.id, speech("Алло"), "audio/wav");
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await h.manager.agentReply(next.id, "Бета на связи.");
    voice.hearNow();
    await lost;
    voice.release();
    await waitFor(() => h.switched(call.id));
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), ["Бета на связи."]);
  });

  test("a barge-in on the farewell while the next agent is being reached carries his hearing over; when his utterance brings no words the next answer goes at once", async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const voice = scripted();
    const h = harness({ voice, speechRate: 1, send: (agentId, text) => (agentId === "beta" && text.includes("transferred this live call") ? gate : undefined) });
    const call = await h.begin();
    h.manager.agentInterim(call.id, "Переключаю тебя на Бету, она ведёт релиз.");
    await waitFor(() => h.said(call.id).length === 1);
    const moving = h.manager.transfer(call.id, { agentId: "beta" });
    h.manager.bargeIn(call.id);
    voice.hearLater();
    const cough = h.manager.utterance(call.id, speech("э"), "audio/wav");
    open();
    const next = await moving;
    await waitFor(() => h.switched(call.id));
    await h.manager.agentReply(next.id, "Слушаю.");
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), [], "held while he talks");
    voice.hearNow();
    await cough;
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), ["Слушаю."]);
  });

  test("a transcript that arrives late never clears or releases a hearing mark set by his newer speech", async () => {
    const voice = scripted();
    const h = harness({ voice });
    const call = await h.begin();
    voice.hearLater();
    h.manager.hearing(call.id);
    const first = h.manager.utterance(call.id, speech("И ещё спроси про релиз"), "audio/wav");
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.switched(call.id));
    h.manager.hearing(call.id);
    voice.hearNow();
    await first;
    assert.ok(h.to("beta").at(-1)!.text.endsWith("\nИ ещё спроси про релиз"));
    await h.manager.agentReply(next.id, "Я Бета.");
    await h.manager.agentReply(next.id, "Про релиз: он завтра.");
    await h.manager.settled(next.id);
    assert.deepEqual(h.said(next.id), [], "he is still talking");
    await h.manager.utterance(call.id, speech("и про тесты"), "audio/wav");
    assert.match(h.to("beta").at(-1)!.text, /it was not spoken, nor will it be: «Про релиз: он завтра\.»/u);

    const quiet = scripted();
    const r = harness({ voice: quiet });
    const other = await r.begin();
    quiet.hearLater();
    r.manager.hearing(other.id);
    const cough = r.manager.utterance(other.id, speech("э"), "audio/wav");
    const leg = await r.manager.transfer(other.id, { agentId: "beta" });
    await waitFor(() => r.switched(other.id));
    r.manager.hearing(other.id);
    quiet.hearNow();
    await cough;
    await r.manager.agentReply(leg.id, "Я Бета.");
    await r.manager.settled(leg.id);
    assert.deepEqual(r.said(leg.id), [], "the cough came before his newer speech");
  });

  test("what he says while the next agent is being reached goes on to it, steered into its turn without copying the previous question", async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const h = harness({ send: (agentId, text) => (agentId === "beta" && text.includes("transferred this live call") ? gate : undefined) });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Переключи меня на Бету"), "audio/wav");
    const moving = h.manager.transfer(call.id, { agentId: "beta" });
    await h.manager.utterance(call.id, speech("И скажи ей про релиз в пятницу."), "audio/wav");
    open();
    const next = await moving;
    await h.manager.settled(next.id);
    assert.equal(h.to("alpha").filter((entry) => entry.text.includes("И скажи ей про релиз")).length, 0);
    const beta = h.to("beta");
    assert.doesNotMatch(beta[0]!.text, /his last words|Переключи меня на Бету/u);
    assert.deepEqual(
      beta.slice(1).map((entry) => [entry.callId, entry.steer, entry.text.split("\n").at(-1)]),
      [[next.id, true, "И скажи ей про релиз в пятницу."]],
    );
    await waitFor(() => h.switched(call.id));
    assert.deepEqual(h.andrei(h.saves(next.id)[0]!), ["И скажи ей про релиз в пятницу."]);
  });

  test("a throw in the switch drops the next leg, leaves the call with the old agent and lets it transfer again", async () => {
    let full = false;
    const h = harness({ saveFails: (call) => full && call.agentId === "beta" });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Переключи меня на Бету"), "audio/wav");
    full = true;
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.events("call-transfer-failed").length > 0);
    full = false;
    const failed = h.events("call-transfer-failed")[0]!;
    assert.equal(failed.agentId, "alpha");
    assert.deepEqual(failed.detail, { fromCall: call.id, toCall: next.id, to: { agentId: "beta", name: "Beta", callId: next.id }, why: "disk full" });
    assert.equal(h.manager.get(call.id)!.status, "active");
    assert.equal(h.manager.get(call.id)!.to, undefined);
    assert.equal(h.manager.get(next.id), null);
    assert.equal(h.manager.activeCall("alpha")!.id, call.id);
    assert.equal(h.manager.activeCall("beta"), null);
    assert.deepEqual(h.of("move").map((entry) => [entry.from, entry.to]), [[call.id, next.id], [next.id, call.id]]);
    assert.deepEqual(h.saves(next.id), []);
    assert.equal(h.to("beta").at(-1)!.text, NEVER_REACHED("Alpha"));
    await h.manager.agentReply(call.id, "Не получилось, я ещё тут.");
    await h.manager.settled(call.id);
    assert.deepEqual(h.said(call.id), ["Не получилось, я ещё тут."], "the old agent is heard again");
    await h.manager.utterance(call.id, speech("Алло?"), "audio/wav");
    assert.equal(h.to("alpha").at(-1)!.callId, call.id);
    const again = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.switched(call.id));
    assert.equal(h.manager.get(again.id)!.status, "active");
  });

  test("agent transfer rollback never replays an instruction already delivered to the destination", async () => {
    for (const failsBeforeDelivery of [true, false]) {
      let release!: () => void;
      const gate = new Promise<void>((ok) => { release = ok; });
      const h = harness({
        send: (id, text) => id === "beta" && text.includes("transferred this live call") ? gate : undefined,
        failSendTo: (id) => id === "beta" && failsBeforeDelivery,
        saveFails: (view) => view.agentId === "beta" && !failsBeforeDelivery,
      });
      const call = await h.begin();
      const move = h.manager.transfer(call.id, { agentId: "beta" });
      await h.manager.utterance(call.id, speech("instruction 5243"), "audio/wav");
      release();
      await move.catch(() => null);
      await waitFor(() => h.manager.activeCall("beta") === null);
      await h.manager.settled(call.id);
      const recipients = ["alpha", "beta"].flatMap((id) => h.to(id).filter((entry) => entry.text.includes("instruction 5243")).map(() => id));
      assert.deepEqual(recipients, [failsBeforeDelivery ? "alpha" : "beta"]);
      assert.equal(h.manager.activeCall("alpha")!.id, call.id);
    }
  });

  test("no filler is played on a leg that is moving", async () => {
    const sentence = "Переключаю на Бету, она ведёт релиз.";
    const h = harness({ speechRate: 1, fillerDelayMs: 100, onFlush: says(sentence) });
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("Переключи меня на Бету."), "audio/wav");
    await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.switched(call.id), 6000);
    assert.deepEqual(h.audio(call.id), ["Да, слушаю.", sentence]);
  });

  test("the handover still finishes when flushEarly or moveClient throws", async () => {
    const h = harness({
      onFlush() {
        throw new Error("the supervisor is down");
      },
      onMove() {
        throw new Error("the hub is gone");
      },
    });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => h.switched(call.id));
    assert.deepEqual(h.of("move"), [{ kind: "move", from: call.id, to: next.id }]);
    assert.equal(h.saves(next.id)[0]!.status, "active");
    assert.equal(h.manager.get(next.id)!.status, "active");
    assert.deepEqual(h.saves(call.id).at(-1)!.to, { agentId: "beta", name: "Beta", callId: next.id });
  });

  test("when his app goes away during the handover the orphan timer ends the call and drops the pre-opened leg", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, orphanTimeoutMs: 40, onFlush: says("Переключаю.") });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    h.manager.clientGone(call.id);
    await waitFor(() => h.manager.get(call.id)!.status === "ended");
    assert.equal(h.manager.get(next.id), null);
    assert.equal(h.to("beta").at(-1)!.text, ENDED_DURING);
    assert.ok(h.to("alpha").at(-1)!.text.startsWith("[Andrei · call ended]"));
    voice.release();
    await h.manager.settled(call.id);
    await ticked();
    assert.deepEqual(h.of("move"), []);
  });

  test("call.stream audio naming the old call is transcribed on the next leg, during the move and after the switch", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: says("Переключаю.") });
    const call = await h.begin();
    const next = await h.manager.transfer(call.id, { agentId: "beta" });
    await waitFor(() => voice.held().length === 1);
    h.manager.streamAudio(call.id, "s1", Buffer.from("FAKE:Пока ты переключаешь"));
    await h.manager.utterance(call.id, Buffer.from("not used"), "audio/wav", "s1");
    assert.deepEqual([h.to("beta").at(-1)!.callId, h.to("beta").at(-1)!.text.split("\n").at(-1)], [next.id, "Пока ты переключаешь"]);
    voice.release();
    await waitFor(() => h.switched(call.id));
    h.manager.streamAudio(call.id, "s2", Buffer.from("FAKE:А теперь уже тебе"));
    await h.manager.utterance(call.id, Buffer.from("not used"), "audio/wav", "s2");
    assert.deepEqual([h.to("beta").at(-1)!.callId, h.to("beta").at(-1)!.text.split("\n").at(-1)], [next.id, "А теперь уже тебе"]);
    assert.equal(h.to("alpha").length, 0);
  });
});

describe("call transfer: to another server", () => {
  test("transferAway ends the leg with the peer once its speech drained; his words meanwhile only reach the transcript", async () => {
    const voice = scripted({ hold: true });
    const h = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Передаю на Мак.") });
    const call = await h.begin();
    const peer = { agentId: "front", name: "Front", environment: MAC, ticket: "c-remote-1" };
    await h.manager.transferAway(call.id, peer);
    assert.equal(h.manager.get(call.id)!.status, "active", "resolved at once");
    await waitFor(() => voice.held().length === 1);
    await h.manager.utterance(call.id, speech("Алло, ты там?"), "audio/wav");
    assert.equal(h.to("alpha").length, 0, "not sent to its agent");
    const moved = h.events("call-speech").filter((entry) => entry.detail.kind === "moved-away");
    assert.equal(moved.length, 1);
    assert.equal(moved[0]!.detail.callId, call.id);
    voice.release();
    await waitFor(() => h.switched(call.id));
    const ended = h.saves(call.id).at(-1)!;
    assert.deepEqual(ended.to, peer);
    assert.deepEqual(ended.transcript.filter((line) => line.who === "andrei").map((line) => line.text), ["Алло, ты там?"]);
    assert.deepEqual(h.said(call.id), ["Передаю на Мак."]);
    assert.deepEqual(h.stops(), []);
    assert.equal(h.to("alpha").length, 0, "no call-ended message");
    assert.deepEqual(h.of("move"), []);
    const event = h.events("call-transfer")[0]!;
    assert.equal(event.agentId, "alpha");
    assert.equal(event.detail.fromCall, call.id);
    assert.equal(event.detail.toEnvironment, "Mac");
    assert.deepEqual(event.detail.to, { agentId: "front", name: "Front", environment: MAC }, "the ticket stays out of events");
    await h.manager.utterance(call.id, speech("Ещё"), "audio/wav");
    assert.equal(h.to("alpha").length, 0, "the ended leg takes nothing more");
  });

  test("a draft the leg held at transferAway goes into its transcript and to nobody", async () => {
    const h = harness();
    const call = await h.begin();
    await h.manager.utterance(call.id, speech("И ещё, это"), "audio/wav");
    assert.equal(h.to("alpha").length, 0, "held as unfinished");
    await h.manager.transferAway(call.id, { agentId: "front", name: "Front", environment: MAC, ticket: "t-2" });
    await waitFor(() => h.switched(call.id));
    assert.deepEqual(h.andrei(h.saves(call.id).at(-1)!), ["И ещё, это"]);
    assert.equal(h.to("alpha").length, 0);
  });

  test("a leg opened for another server waits claimTimeoutMs + handoverMaxMs from open before it is abandoned", async () => {
    const h = harness({ claimTimeoutMs: 40, handoverMaxMs: 200 });
    const started = Date.now();
    const leg = await h.manager.open("beta", remote());
    await waitFor(() => h.manager.get(leg.id) === null);
    const waited = Date.now() - started;
    assert.ok(waited >= 235, `abandoned after ${waited} ms`);
    assert.deepEqual(h.events("call-transfer-abandoned").map((entry) => entry.detail.why), ["unclaimed"]);
  });

  test("claim announces a remote pre-opened leg and returns it; anything else gives null", async () => {
    const h = harness();
    assert.equal(h.manager.claim("nope"), null);
    const leg = await h.manager.open("beta", remote());
    const claimed = h.manager.claim(leg.id)!;
    assert.equal(claimed.id, leg.id);
    assert.equal(claimed.status, "active");
    assert.equal(h.saves(leg.id).length, 1);
    assert.equal(h.manager.claim(leg.id), null, "already announced");
    const voice = scripted({ hold: true });
    const local = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю.") });
    const call = await local.begin();
    const next = await local.manager.transfer(call.id, { agentId: "beta" });
    assert.equal(local.manager.claim(next.id), null, "a local pre-opened leg is announced by its switch only");
    assert.deepEqual(local.named(next.id), []);
    voice.release();
    await waitFor(() => local.switched(call.id));
  });

  test("a pre-opened leg nobody claims within claimTimeoutMs is abandoned without ever being saved", async () => {
    const h = harness({ claimTimeoutMs: 40, handoverMaxMs: 10 });
    const leg = await h.manager.open("beta", remote({ note: "Про релиз" }));
    await waitFor(() => h.manager.get(leg.id) === null);
    assert.deepEqual(h.saves(), []);
    assert.deepEqual(h.named(leg.id), []);
    assert.equal(h.manager.activeCall("beta"), null);
    assert.equal(h.to("beta").at(-1)!.text, "[Andrei · call ended]\nThe call Front transferred to you never reached you: his app did not follow. Reply (silent).");
    assert.equal(h.to("beta").at(-1)!.source, "call-control");
    assert.deepEqual(h.of("notice"), [{ kind: "notice", agentId: "beta", text: "Front transferred a call here, but the app did not follow it." }]);
    const event = h.events("call-transfer-abandoned")[0]!;
    assert.equal(event.agentId, "beta");
    assert.deepEqual(event.detail, { callId: leg.id, from: { agentId: "front", name: "Front", environment: MAC, note: "Про релиз" }, why: "unclaimed" });
    assert.equal(h.manager.claim(leg.id), null);
    const claimed = harness({ claimTimeoutMs: 40, handoverMaxMs: 10 });
    const kept = await claimed.manager.open("beta", remote());
    claimed.manager.claim(kept.id);
    const control = await claimed.manager.open("gamma", remote());
    await waitFor(() => claimed.manager.get(control.id) === null);
    assert.equal(claimed.manager.get(kept.id)!.status, "active", "a claim timer armed later has fired, this one was cleared");
  });

  test("abandon drops a pre-opened leg: its waiting turn is withdrawn or the agent gets the abandoned line, no notice when cancelled; anything else gives false", async () => {
    const taken = new Set<string>();
    const h = harness({ withdrawTurn: (agentId, callId) => taken.has(callId) });
    const sent = await h.manager.open("beta", remote({ note: "Про релиз" }));
    h.manager.ring("beta", "Срочный вопрос");
    assert.equal(h.manager.abandon(sent.id, "cancelled"), true);
    assert.equal(h.manager.get(sent.id), null);
    assert.equal(h.manager.activeCall("beta"), null);
    assert.equal(h.manager.claim(sent.id), null);
    assert.deepEqual(h.saves(), []);
    assert.equal(h.to("beta").at(-1)!.text, NEVER_REACHED("Front"));
    assert.deepEqual(h.of("notice"), []);
    assert.deepEqual(h.of("posted"), [{ kind: "posted", agentId: "beta", reason: "Срочный вопрос" }]);
    assert.deepEqual(h.events("call-transfer-abandoned").map((entry) => entry.detail), [{ callId: sent.id, from: { agentId: "front", name: "Front", environment: MAC, note: "Про релиз" }, why: "cancelled" }]);
    assert.equal(h.manager.abandon(sent.id, "cancelled"), false, "already dropped");

    const waiting = await h.manager.open("gamma", remote());
    taken.add(waiting.id);
    const told = h.to("gamma").length;
    assert.equal(h.manager.abandon(waiting.id, "replaced"), true);
    assert.equal(h.to("gamma").length, told, "a withdrawn turn needs no line");
    assert.deepEqual(h.events("call-transfer-abandoned").map((entry) => entry.detail.why), ["cancelled", "replaced"]);

    assert.equal(h.manager.abandon("nope", "cancelled"), false);
    const claimed = await h.manager.open("delta", remote());
    h.manager.claim(claimed.id);
    assert.equal(h.manager.abandon(claimed.id, "cancelled"), false, "an announced leg");
    const call = await h.begin();
    assert.equal(h.manager.abandon(call.id, "cancelled"), false, "a plain call");
    assert.equal(h.manager.get(call.id)!.status, "active");
    assert.equal(h.manager.get(claimed.id)!.status, "active");
    assert.equal(h.events("call-transfer-abandoned").length, 2);
  });
});

describe("call transfer: other call paths while a leg is hidden or moving", () => {
  test("ring for an agent with a pre-opened leg speaks the reason on it once announced; a leg that is abandoned or moving posts the reason as a missed call does", async () => {
    const h = harness({ claimTimeoutMs: 50, handoverMaxMs: 10 });
    const leg = await h.manager.open("beta", remote());
    const rung = h.manager.ring("beta", "Срочный вопрос");
    assert.equal(rung.id, leg.id);
    assert.equal(h.manager.get(leg.id)!.status, "active");
    assert.deepEqual(h.named(leg.id), []);
    h.manager.claim(leg.id);
    await h.manager.settled(leg.id);
    assert.deepEqual(h.said(leg.id), ["Срочный вопрос"]);
    assert.deepEqual(h.of("posted"), []);

    const lost = await h.manager.open("gamma", remote());
    assert.equal(h.manager.ring("gamma", "Срочно: упал прод").id, lost.id);
    await waitFor(() => h.manager.get(lost.id) === null);
    assert.deepEqual(h.of("posted"), [{ kind: "posted", agentId: "gamma", reason: "Срочно: упал прод" }]);
    assert.equal(h.to("gamma").at(-1)!.text, NEVER_REACHED("Front"));

    const voice = scripted({ hold: true });
    const m = harness({ voice, onFlush: says("Переключаю.") });
    const call = await m.begin();
    await m.manager.transfer(call.id, { agentId: "beta" });
    const again = m.manager.ring("alpha", "Ещё вопрос");
    assert.equal(again.id, call.id);
    assert.equal(m.manager.get(call.id)!.status, "active");
    assert.deepEqual(m.of("posted"), [{ kind: "posted", agentId: "alpha", reason: "Ещё вопрос" }]);
    voice.release();
    await waitFor(() => m.switched(call.id));
    assert.deepEqual(m.said(call.id), ["Переключаю."]);
  });

  test("a plain start never takes a pre-opened leg: one from another server is abandoned as replaced and the call starts with its greeting; a local one is refused", async () => {
    const h = harness();
    const leg = await h.manager.open("beta", remote());
    const started = h.manager.start("beta");
    assert.notEqual(started.id, leg.id);
    assert.equal(h.manager.get(leg.id), null);
    assert.equal(h.manager.claim(leg.id), null);
    assert.equal(h.manager.activeCall("beta")!.id, started.id);
    await h.manager.settled(started.id);
    assert.deepEqual(h.audio(started.id), ["Да, слушаю."]);
    assert.deepEqual(h.named(leg.id), []);
    assert.equal(h.to("beta").at(-1)!.text, NEVER_REACHED("Front"));
    const abandoned = h.events("call-transfer-abandoned");
    assert.deepEqual(abandoned.map((entry) => [entry.agentId, entry.detail.callId, entry.detail.why]), [["beta", leg.id, "replaced"]]);
    assert.deepEqual(h.of("notice"), []);

    const voice = scripted({ hold: true });
    const m = harness({ voice, onFlush: says("Переключаю.") });
    const call = await m.begin();
    const next = await m.manager.transfer(call.id, { agentId: "beta" });
    await refused(() => m.manager.start("beta"), 409, "Beta is taking a transferred call: try again in a moment.");
    assert.deepEqual(m.named(next.id), []);
    assert.equal(m.manager.activeCall("beta")!.id, next.id);
    voice.release();
    await waitFor(() => m.switched(call.id));
    assert.equal(m.manager.get(next.id)!.status, "active");
  });

  test("endSignal aborts when a leg ends for any reason; it is null for anything that is not an active leg", async () => {
    const h = harness({ claimTimeoutMs: 20, handoverMaxMs: 10 });
    assert.equal(h.manager.endSignal("nope"), null);
    const call = await h.begin();
    const ended = h.manager.endSignal(call.id)!;
    assert.equal(ended.aborted, false);
    h.manager.end(call.id);
    assert.equal(ended.aborted, true);
    assert.equal(h.manager.endSignal(call.id), null);
    const leg = await h.manager.open("beta", remote());
    const unclaimed = h.manager.endSignal(leg.id)!;
    assert.equal(unclaimed.aborted, false);
    await waitFor(() => unclaimed.aborted);
    const away = await h.begin("gamma");
    const moved = h.manager.endSignal(away.id)!;
    await h.manager.transferAway(away.id, { agentId: "front", name: "Front", environment: MAC, ticket: "t-3" });
    await waitFor(() => moved.aborted);
    assert.equal(h.manager.endSignal(h.manager.ring("delta", "Вопрос").id), null, "a ringing call");
  });

  test("quiet is false for a hidden or moving leg; idle and orphan timers and pruning leave a hidden leg alone", async () => {
    const h = harness({ idleTimeoutMs: 40, orphanTimeoutMs: 40 });
    const leg = await h.manager.open("beta", remote());
    h.manager.clientBound(leg.id);
    h.manager.clientGone(leg.id);
    assert.equal(h.manager.quiet("beta"), false);
    for (let index = 0; index < 25; index += 1) h.manager.end(h.manager.start(`agent-${index}`).id);
    const control = h.manager.start("gamma");
    h.manager.clientGone(control.id);
    await waitFor(() => h.saves(control.id).at(-1)?.status === "ended", 1000);
    assert.equal(h.manager.get(leg.id)!.status, "active", "no idle, orphan or prune end for a hidden leg");
    assert.deepEqual(h.named(leg.id), []);
    h.manager.claim(leg.id);
    h.manager.clientBound(leg.id);
    await waitFor(() => h.saves(leg.id).at(-1)?.status === "ended", 1000);
    const voice = scripted({ hold: true });
    const m = harness({ voice, onFlush: (manager, agentId) => manager.agentInterim(manager.activeCall(agentId)!.id, "Переключаю.") });
    const call = await m.begin("gamma");
    await waitFor(() => m.manager.quiet("gamma"), 3000);
    await m.manager.transfer(call.id, { agentId: "delta" });
    assert.equal(m.manager.quiet("gamma"), false);
    voice.release();
    await waitFor(() => m.switched(call.id));
  });
});
