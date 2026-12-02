import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { buildInbox, type InboxSources } from "../server/inbox.ts";
import type { Message } from "../server/store.ts";
import { boot, makeApp, type TestApp, waitFor } from "./helpers.ts";

function message(id: number, agentId: string, kind: Message["kind"], createdAt: string, body: Record<string, unknown> = {}): Message {
  return { id, agentId, role: "agent", kind, body, createdAt } as Message;
}

describe("waiting for you: order", () => {
  test("urgent cards, then secrets and T3 prompts, then cards, missed calls and the lists to discuss; oldest first inside each", () => {
    const src: InboxSources = {
      agentIds: ["alpha", "beta"],
      questions: (agentId) =>
        agentId === "alpha"
          ? [message(5, "alpha", "question", "2026-12-02T09:00:00.000Z", { urgent: false }), message(9, "alpha", "question", "2026-12-02T11:00:00.000Z", { urgent: true })]
          : [message(3, "beta", "question", "2026-12-01T08:00:00.000Z")],
      secrets: (agentId) => (agentId === "beta" ? [message(7, "beta", "secret", "2026-12-02T10:30:00.000Z")] : []),
      prompts: (agentId) => (agentId === "alpha" ? [{ id: "turn-item:x", text: "Sub-agent “Build” is waiting in T3: a command to approve", kind: "command", link: "https://t3/x", at: "2026-12-02T10:00:00.000Z" }] : []),
      missedCalls: (agentId) => (agentId === "beta" ? [message(11, "beta", "call", "2026-12-02T07:00:00.000Z", { status: "missed" })] : []),
      agenda: (agentId) =>
        agentId === "alpha"
          ? [{ id: "a4", text: "Release plan", task: "release", createdAt: "2026-12-02T06:00:00.000Z", updatedAt: "2026-12-02T06:00:00.000Z" }]
          : [{ id: "a2", text: "Budget", task: null, createdAt: "2026-12-01T06:00:00.000Z", updatedAt: "2026-12-01T06:00:00.000Z" }],
    };
    const items = buildInbox(src);
    assert.deepEqual(
      items.map((item) => [item.id, item.agentId, item.kind, item.urgent]),
      [
        ["q9", "alpha", "question", true],
        ["pturn-item:x", "alpha", "prompt", false],
        ["s7", "beta", "secret", false],
        ["q3", "beta", "question", false],
        ["q5", "alpha", "question", false],
        ["c11", "beta", "missed-call", false],
        ["a2", "beta", "agenda", false],
        ["a4", "alpha", "agenda", false],
      ],
    );
    assert.deepEqual(items[1]!.prompt, { text: "Sub-agent “Build” is waiting in T3: a command to approve", kind: "command", link: "https://t3/x" });
    assert.equal(items[0]!.message!.id, 9);
    assert.deepEqual(items.at(-1)!.agenda, { id: "a4", text: "Release plan", task: "release", createdAt: "2026-12-02T06:00:00.000Z", updatedAt: "2026-12-02T06:00:00.000Z" });
  });
});

type Frame = { t: string; [key: string]: any };

describe("waiting for you: frames", () => {
  let app: TestApp;
  let socket: WebSocket | null = null;
  afterEach(async () => {
    socket?.close();
    socket = null;
    await app?.cleanup();
  });

  test("the snapshot carries the list; every change sends the whole list once; answering a card, removing an item and reading the chat take items off", async () => {
    app = makeApp();
    await boot(app);
    const old = app.actions.ask("beta", { task: "Old", context: "", question: "Still open?", recommendation: "Yes", ifNoAnswer: "" });
    for (let i = 0; i < 210; i += 1) app.actions.say("beta", `filler ${i}`);
    const port = await app.listen();
    const frames: Frame[] = [];
    socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") frames.push(JSON.parse(event.data) as Frame);
    });
    await new Promise<void>((resolve) => socket!.addEventListener("open", () => resolve()));
    const snapshot = await waitFor(() => frames.find((f) => f.t === "snapshot"));
    assert.ok(!snapshot.messages.beta.some((m: Message) => m.id === old.id), "the card is older than the snapshot's messages");
    assert.deepEqual(snapshot.inbox.map((item: { id: string; message: Message }) => [item.id, item.message.body.question]), [[`q${old.id}`, "Still open?"]]);

    const inboxFrames = () => frames.filter((f) => f.t === "inbox");
    const card = app.actions.ask("alpha", { task: "Pay", context: "", question: "Pay now?", recommendation: "Pay", ifNoAnswer: "", urgent: true });
    const added = await waitFor(() => inboxFrames().find((f) => f.items.length === 2));
    assert.deepEqual(added.items.map((item: { id: string; urgent: boolean }) => [item.id, item.urgent]), [[`q${card.id}`, true], [`q${old.id}`, false]]);
    const { item } = app.agents.addAgenda("alpha", "Release plan", "release");
    const withAgenda = await waitFor(() => inboxFrames().find((f) => f.items.length === 3));
    assert.deepEqual(withAgenda.items.at(-1), { id: `a${item.id}`, agentId: "alpha", kind: "agenda", urgent: false, at: item.createdAt, agenda: { id: `a${item.id}`, text: "Release plan", task: "release", createdAt: item.createdAt, updatedAt: item.updatedAt } });
    const count = inboxFrames().length;
    await app.supervisor.poll();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(inboxFrames().length, count, "an unchanged list is not sent again");

    await app.actions.answer("alpha", card.body.questionId, "yes");
    await waitFor(() => inboxFrames().at(-1)!.items.length === 2);
    app.agents.doneAgenda("alpha", `a${item.id}`, "andrei");
    await waitFor(() => inboxFrames().at(-1)!.items.length === 1);
    const missed = app.store.addMessage("alpha", "agent", "call", { callId: "cx", direction: "out", status: "missed", reason: "Build is red", startedAt: "", transcript: [] });
    app.supervisor.pushAgent("alpha");
    const call = await waitFor(() => inboxFrames().find((f) => f.items.some((i: { kind: string }) => i.kind === "missed-call")));
    assert.equal(call.items.find((i: { kind: string }) => i.kind === "missed-call").message.id, missed.id);
    app.actions.markRead("alpha");
    await waitFor(() => !inboxFrames().at(-1)!.items.some((i: { kind: string }) => i.kind === "missed-call"));
  });
});
