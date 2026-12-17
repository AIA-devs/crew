import { strict as assert } from "node:assert";
import { afterEach, describe, test } from "node:test";
import { CallManager } from "../server/voice/call.ts";
import { BOOT_INPUT, boot, fakeVoice, makeApp, type TestApp, unstamp, userMessages, waitFor } from "./helpers.ts";

const GREETING = "Да, слушаю.";

let app: TestApp | null = null;

afterEach(async () => {
  await app?.cleanup();
  app = null;
});

function start(opts: { handoverMaxMs?: number; openWaitMs?: number; hold?: boolean } = {}): { app: TestApp; manager: CallManager; said(callId: string): string[]; spoken: string[] } {
  const audio: { callId: string; text: string }[] = [];
  const spoken: string[] = [];
  let manager: CallManager | null = null;
  app = makeApp({
    overrides: {
      calls: (deps) =>
        (manager = new CallManager({
          ...deps,
          fillerDelayMs: 60_000,
          handoverMaxMs: opts.handoverMaxMs ?? 400,
          openWaitMs: opts.openWaitMs ?? 20_000,
          voice: {
            transcribe: fakeVoice.transcribe,
            speak: async (text: string) => {
              spoken.push(text);
              if (opts.hold && text !== GREETING) await new Promise<void>(() => {});
              return Buffer.from(`AUDIO:${text}`);
            },
          },
          sendAudio: (callId, header, bytes) => {
            assert.equal(header.callId, callId);
            audio.push({ callId, text: bytes.toString("utf8").replace(/^AUDIO:/, "") });
            return deps.sendAudio(callId, header, bytes);
          },
        })),
    },
  });
  return { app, manager: manager!, spoken, said: (callId) => audio.filter((frame) => frame.callId === callId && frame.text !== GREETING).map((frame) => frame.text) };
}

async function inCall(t: { app: TestApp; manager: CallManager }, words: string) {
  const call = t.manager.start("alpha");
  t.manager.clientBound(call.id);
  await t.manager.settled(call.id);
  await t.manager.utterance(call.id, Buffer.from(`FAKE:${words}`), "audio/wav");
  await t.app.agents.kick("alpha");
  return call;
}

async function switched(t: { manager: CallManager }, oldId: string, nextId: string): Promise<void> {
  await waitFor(() => t.manager.get(oldId)?.status === "ended");
  t.manager.clientBound(nextId);
}

describe("call transfer on the fake T3 with the real CallManager", () => {
  test("alpha hands the live call to beta: beta gets the transfer turn in its thread, its answer is spoken on the new leg, alpha's later text is not, and both chats' call messages carry to and from", async () => {
    const t = start();
    const { alpha, beta } = await boot(t.app);
    const call = await inCall(t, "Переключи меня на Бету");
    t.app.fake.narrate(alpha, "Переключаю на Бету.");
    const next = await t.manager.transfer(call.id, { agentId: "beta", note: "Он хочет обсудить релиз." });
    assert.equal(next.agentId, "beta");
    const turn = userMessages(t.app, beta).at(-1)!;
    assert.ok(turn.startsWith("[Andrei · call]\n(Alpha transferred this live call to you: he hears you now, not them.)\n(their note: Он хочет обсудить релиз.)\n(his last words to them: «Переключи меня на Бету»)\nSpeak first:"), turn);
    assert.ok(turn.endsWith("\n(To hand the call on or back: crew transfer <agent> | crew transfer back.)"), turn);
    assert.equal(t.app.store.findCall(next.id), null, "no chat message before the switch");
    await switched(t, call.id, next.id);
    assert.deepEqual(t.said(call.id), ["Переключаю на Бету."], "what alpha wrote before crew transfer was handed over and spoken");
    t.app.fake.reply(beta, "Да, я Бета. Что с релизом?");
    await t.app.supervisor.pollCalls();
    await t.manager.settled(next.id);
    assert.deepEqual(t.said(next.id), ["Да, я Бета.", "Что с релизом?"]);
    t.app.fake.reply(alpha, "Готово, он теперь у Беты.");
    await t.app.supervisor.poll();
    await t.manager.settled(call.id);
    assert.deepEqual(t.said(call.id), ["Переключаю на Бету."]);
    assert.equal(t.spoken.includes("Готово, он теперь у Беты."), false);
    const ended = t.app.store.findCall(call.id)!;
    assert.equal(ended.agentId, "alpha");
    assert.equal(ended.body.status, "ended");
    assert.deepEqual(ended.body.to, { agentId: "beta", name: "Beta", callId: next.id });
    const opened = t.app.store.findCall(next.id)!;
    assert.equal(opened.agentId, "beta");
    assert.equal(opened.body.status, "active");
    assert.deepEqual(opened.body.from, { agentId: "alpha", name: "Alpha", callId: call.id, note: "Он хочет обсудить релиз." });
    assert.equal(userMessages(t.app, alpha).some((text) => text.startsWith("[Andrei · call ended]")), false, "alpha gets no call-ended message");
    const events = t.app.store.events("call-transfer");
    assert.equal(events.length, 1);
    assert.equal(events[0]!.agentId, "alpha");
    assert.deepEqual((events[0]!.detail as { toCall: string }).toCall, next.id);
    const typed = t.app.actions.intake({ t: "call.text", agentId: "alpha", callId: call.id, text: "И про тесты", clientId: "typed-1" });
    assert.equal(typed.error, null);
    assert.equal(typed.ack?.callId, call.id);
    await typed.run();
    assert.ok(userMessages(t.app, beta).at(-1)!.endsWith("\nИ про тесты"), "a frame naming the old call acts on the next leg");
  });

  test("an agent with no context yet gets the transfer turn once its first context is up, and its answer is spoken", async () => {
    const t = start();
    await t.app.supervisor.poll();
    await t.app.agents.sendToAgent("alpha", BOOT_INPUT, "other");
    const alpha = t.app.store.agent("alpha")!.current_thread_id!;
    t.app.fake.reply(alpha, "[[topic: general]]\n(silent)");
    await t.app.supervisor.poll();
    assert.equal(t.app.store.agent("beta")!.current_thread_id, null);
    const call = await inCall(t, "Дай мне Бету");
    const next = await t.manager.transfer(call.id, { agentId: "beta" });
    const beta = t.app.store.agent("beta")!.current_thread_id;
    assert.ok(beta, "the transfer turn started beta's first context");
    const first = userMessages(t.app, beta).join("\n");
    assert.ok(first.includes("(Alpha transferred this live call to you: he hears you now, not them.)"), first);
    assert.ok(first.includes("(his last words to them: «Дай мне Бету»)"), first);
    await switched(t, call.id, next.id);
    t.app.fake.reply(beta, "Бета на связи.");
    await t.app.supervisor.pollCalls();
    await t.manager.settled(next.id);
    assert.deepEqual(t.said(next.id), ["Бета на связи."]);
    assert.deepEqual(t.app.store.findCall(next.id)!.body.from, { agentId: "alpha", name: "Alpha", callId: call.id, note: null });
  });

  test("when T3 cannot start the target's first context within openWaitMs the turn is taken back, the transfer answers 502 and the call stays", async () => {
    const t = start({ openWaitMs: 700 });
    await t.app.supervisor.poll();
    await t.app.agents.sendToAgent("alpha", BOOT_INPUT, "other");
    const alpha = t.app.store.agent("alpha")!.current_thread_id!;
    t.app.fake.reply(alpha, "[[topic: general]]\n(silent)");
    await t.app.supervisor.poll();
    const call = await inCall(t, "Дай мне Бету");
    t.app.fake.failNextStart = "T3 is down";
    await assert.rejects(t.manager.transfer(call.id, { agentId: "beta" }), (error: Error & { status?: number }) => {
      assert.deepEqual([error.status, error.message], [502, "Could not reach Beta: it did not take the call in time."]);
      return true;
    });
    assert.equal(t.manager.get(call.id)!.status, "active");
    assert.equal(t.manager.activeCall("beta"), null);
    assert.equal(t.app.store.agent("beta")!.current_thread_id, null);
    assert.deepEqual(t.app.store.outbox("beta").map((item) => item.call_id), [], "the transfer turn was taken back");
    t.app.fake.reply(alpha, "Тогда расскажу сам.");
    await t.app.supervisor.pollCalls();
    await t.manager.settled(call.id);
    assert.deepEqual(t.said(call.id), ["Тогда расскажу сам."], "the call goes on with alpha");
  });

  test("a restart during the handover tells the agent of the pre-opened leg, once, that the call never reached it", async () => {
    const t = start({ handoverMaxMs: 60_000, hold: true });
    const { alpha, beta } = await boot(t.app);
    const call = await inCall(t, "Переключи меня на Бету");
    t.app.fake.narrate(alpha, "Переключаю на Бету.");
    const next = await t.manager.transfer(call.id, { agentId: "beta" });
    assert.equal(t.manager.get(call.id)!.status, "active", "still in the handover");
    assert.equal(t.app.store.findCall(next.id), null);
    await t.app.stop();
    const restarted = makeApp({ fx: t.app.fx, clock: t.app.clock, fake: t.app.fake });
    app = restarted;
    const told = (agent: TestApp, threadId: string) => [...agent.store.outbox("beta").map((item) => unstamp(item.text)), ...userMessages(agent, threadId)];
    assert.ok(told(restarted, beta).includes("[Andrei · call ended]\nThe call Alpha transferred to you never reached you: Crew restarted. Reply (silent)."), JSON.stringify(told(restarted, beta)));
    assert.equal(restarted.store.findCall(call.id)!.body.status, "ended");
    assert.equal(restarted.store.findCall(next.id), null);
    const closed = () => app!.store.eventsOfKinds(["stale-call-closed"], 10, { agentId: "beta", callId: next.id }).length;
    assert.equal(closed(), 1);
    await restarted.stop();
    app = makeApp({ fx: t.app.fx, clock: t.app.clock, fake: t.app.fake });
    assert.equal(closed(), 1, "a second restart does not tell it again");
  });

  test("the dev endpoint transfers a live call and answers the new leg", async () => {
    const t = start();
    await boot(t.app);
    const port = await t.app.listen();
    const call = await inCall(t, "Переключи");
    const dev = async (body: object) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/dev/transfer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, json: (await response.json()) as { ok: boolean; callId?: string; call?: { agentId: string; status: string; from?: { callId: string } }; error?: string } };
    };
    const same = await dev({ callId: call.id, agentId: "alpha" });
    assert.deepEqual([same.status, same.json.error], [400, "You already hold this call."]);
    const moved = await dev({ callId: call.id, agentId: "beta", note: "Тест" });
    assert.equal(moved.status, 200);
    assert.equal(moved.json.call!.agentId, "beta");
    assert.equal(moved.json.call!.from!.callId, call.id);
    await switched(t, call.id, moved.json.callId!);
    assert.equal(t.manager.get(moved.json.callId!)!.status, "active");
    const again = await dev({ callId: call.id, agentId: "beta" });
    assert.deepEqual([again.status, again.json.error], [409, "You are not in a live call: crew transfer moves a live call."]);
  });

  test("calls closed as stale at a restart keep from and to in their frames", async () => {
    const t = start();
    await boot(t.app);
    const call = await inCall(t, "Переключи");
    const next = await t.manager.transfer(call.id, { agentId: "beta" });
    await switched(t, call.id, next.id);
    await t.app.stop();
    app = makeApp({ fx: t.app.fx, clock: t.app.clock, fake: t.app.fake });
    const frames = app.actions.staleCallFrames() as { t: string; call?: { id: string; status: string; from?: { callId: string } } }[];
    const calls = frames.filter((frame) => frame.t === "call").map((frame) => frame.call!);
    assert.deepEqual(calls.map((stale) => [stale.id, stale.status, stale.from?.callId ?? null]), [[next.id, "ended", call.id]]);
    assert.equal(app.store.findCall(call.id)!.body.to.callId, next.id);
  });
});
