import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { WebSocket as RawSocket } from "ws";
import { historySum, LOOKING_PING_MS } from "../server/delivery.ts";
import type { Message } from "../server/store.ts";
import { CallManager, type CallView } from "../server/voice/call.ts";
import { FakeT3 } from "../server/t3/fake.ts";
import { CREW_MESSAGES } from "../server/protocol.ts";
import { parseTodoAdd, parseTodoRemove, parseTodoSet } from "../server/ws.ts";
import { boot, Clock, fixture, makeApp, type TestApp, waitFor, sentTo, unstamp, userMessages } from "./helpers.ts";

type Frame = { t: string; [key: string]: any };

class Client {
  readonly frames: Frame[] = [];
  readonly binary: Buffer[] = [];
  readonly order: string[] = [];
  readonly socket: WebSocket;
  closed = false;

  constructor(port: number, query = "") {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws${query}`);
    this.socket.binaryType = "arraybuffer";
    this.socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        const frame = JSON.parse(event.data) as Frame;
        this.frames.push(frame);
        this.order.push(frame.t);
      } else {
        this.binary.push(Buffer.from(event.data as ArrayBuffer));
        this.order.push("binary");
      }
    });
    this.socket.addEventListener("close", () => {
      this.closed = true;
    });
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.addEventListener("open", () => resolve());
      this.socket.addEventListener("error", () => reject(new Error("ws error")));
    });
  }

  send(frame: object, bytes?: Buffer): void {
    this.socket.send(JSON.stringify(frame));
    if (bytes) this.socket.send(bytes);
  }

  find(predicate: (frame: Frame) => boolean): Promise<Frame> {
    return waitFor(() => this.frames.find(predicate));
  }

  close(): void {
    this.socket.close();
  }
}

describe("WebSocket protocol", () => {
  let app: TestApp;
  let client: Client | null = null;
  afterEach(async () => {
    client?.close();
    client = null;
    await app?.cleanup();
  });

  async function connect(): Promise<{ alpha: string; client: Client }> {
    app = makeApp();
    const { alpha } = await boot(app);
    const port = await app.listen();
    client = new Client(port);
    await client.open();
    await client.find((f) => f.t === "snapshot");
    return { alpha, client };
  }

  test("shutdown waits for the last recording even if its socket has disconnected", async () => {
    const { client } = await connect();
    const call = app.stub.start("alpha");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let started = false;
    let delivered = false;
    app.stub.utterance = async () => {
      started = true;
      await gate;
      delivered = true;
    };
    client.send({ t: "call.utterance", callId: call.id }, Buffer.from("last phrase"));
    await waitFor(() => started);
    client.close();
    await waitFor(() => client.closed);
    let drained = false;
    const closing = app.ws.close().then(() => { drained = true; });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(drained, false);
    } finally {
      release();
      await closing;
    }
    assert.ok(delivered);
  });

  test("snapshot on connect has every agent view and its messages", async () => {
    const { client } = await connect();
    const snapshot = client.frames[0]!;
    assert.equal(snapshot.t, "snapshot");
    assert.deepEqual(snapshot.agents.map((a: { id: string }) => a.id), ["alpha", "beta"]);
    const view = snapshot.agents[0];
    assert.deepEqual(Object.keys(view).sort(), ["activity", "agenda", "alias", "attention", "baseLook", "contextTokens", "deliveredUpTo", "id", "lastMessageAt", "link", "look", "model", "name", "openQuestions", "persona", "pinnedAt", "projectDir", "projectName", "readMessageId", "readUpTo", "schedules", "status", "subagents", "unread", "voiceId"]);
    assert.deepEqual([view.name, view.projectName, view.alias, view.persona, view.activity, view.agenda, view.pinnedAt, view.lastMessageAt, view.deliveredUpTo, view.readUpTo, view.look, view.baseLook], ["Alpha", "Alpha", null, null, null, [], null, null, null, null, null, null]);
    assert.equal(snapshot.sleep, null);
    assert.deepEqual(snapshot.todos, []);
    assert.deepEqual(snapshot.archived, []);
    assert.deepEqual(snapshot.usage, []);
    assert.deepEqual(Object.keys(snapshot.newAgent).sort(), ["looks", "projectsDir", "voiceChats"]);
    assert.equal(snapshot.newAgent.voiceChats, true);
    assert.deepEqual(Object.keys(snapshot.messages).sort(), ["alpha", "beta"]);
    const notice = snapshot.messages.alpha[0];
    assert.deepEqual(Object.keys(notice).sort(), ["agentId", "body", "createdAt", "id", "kind", "role", "topic"]);
    assert.equal(notice.kind, "notice");
    assert.equal(snapshot.speechRate, 1.5);
  });

  test("send: Andrei's message is broadcast, routed with its header, and the reply arrives as a message", async () => {
    const { alpha, client } = await connect();
    client.send({ t: "send", agentId: "alpha", text: "Как дела у HeartBit?" });
    const mine = await client.find((f) => f.t === "message" && f.message.role === "andrei");
    assert.deepEqual(mine.message.body, { text: "Как дела у HeartBit?", via: "text" });
    await waitFor(() => sentTo(app, alpha).length === 1);
    assert.equal(sentTo(app, alpha)[0], "[Andrei · text]\nКак дела у HeartBit?");
    await client.find((f) => f.t === "agent" && f.agent.id === "alpha" && f.agent.status === "working");
    app.fake.reply(alpha, "Всё хорошо.");
    await app.supervisor.poll();
    const reply = await client.find((f) => f.t === "message" && f.message.role === "agent");
    assert.deepEqual(reply.message.body, { text: "Всё хорошо.", via: "text" });
  });

  test("answer yes sends the recommendation with the answer header and closes the card", async () => {
    const { alpha, client } = await connect();
    const question = app.actions.ask("alpha", { task: "Рассылка", context: "Готов черновик", question: "Отправляем?", options: ["Да", "Нет"], recommendation: "Отправить в пятницу", ifNoAnswer: "Подожду" });
    const qid = question.body.questionId;
    await client.find((f) => f.t === "message" && f.message.kind === "question");
    client.send({ t: "answer", agentId: "alpha", questionId: qid, value: "yes" });
    const answered = await client.find((f) => f.t === "message" && f.message.kind === "question" && f.message.body.status === "answered");
    assert.equal(answered.message.body.answer, "Да — принимаю рекомендацию: Отправить в пятницу");
    assert.ok(answered.message.body.answeredAt);
    await waitFor(() => sentTo(app, alpha).length === 1);
    assert.equal(sentTo(app, alpha)[0], `[Andrei · answer · question ${qid} · task «Рассылка»]\nДа — принимаю рекомендацию: Отправить в пятницу`);
    assert.equal(app.supervisor.agentView("alpha").openQuestions, 0);
  });

  test("voice message: binary frame after the JSON, transcribed and routed as a voice message", async () => {
    const { alpha, client } = await connect();
    client.send({ t: "voice.message", agentId: "alpha", mime: "audio/webm" }, Buffer.from("FAKE:запусти тесты"));
    const mine = await client.find((f) => f.t === "message" && f.message.role === "andrei");
    assert.deepEqual(mine.message.body, { text: "запусти тесты", via: "voice", language: "ru" });
    await waitFor(() => sentTo(app, alpha).length === 1);
    assert.equal(sentTo(app, alpha)[0], "[Andrei · voice message]\nзапусти тесты");
  });

  test("voice message with a questionId answers that card", async () => {
    const { alpha, client } = await connect();
    const question = app.actions.ask("alpha", { task: "Цвет", context: "", question: "Какой?", recommendation: "Синий", ifNoAnswer: "" });
    client.send({ t: "voice.message", agentId: "alpha", mime: "audio/webm", questionId: question.body.questionId }, Buffer.from("FAKE:лучше зелёный"));
    await client.find((f) => f.t === "message" && f.message.kind === "question" && f.message.body.status === "answered");
    await waitFor(() => sentTo(app, alpha).length === 1);
    assert.equal(sentTo(app, alpha)[0], `[Andrei · answer · question ${question.body.questionId} · task «Цвет»]\nлучше зелёный`);
  });

  test("secret.answer reaches T3 once, its result goes back only to the socket that sent it, and neither the value nor a bad frame is logged", async () => {
    const { alpha, client } = await connect();
    const other = new Client((app.server.address() as { port: number }).port);
    await other.open();
    await app.agents.sendToAgent("alpha", "[Andrei · text]\nключ", "andrei-text");
    const requestId = app.fake.requestSecret(alpha, { label: "APNs key", delivery: "file" });
    await app.supervisor.poll();
    const card = await client.find((f) => f.t === "message" && f.message.kind === "secret");
    assert.equal(card.message.body.status, "pending");
    const value = "test-secret-ws-9f8e7d";
    client.send({ t: "secret.answer", agentId: "alpha", messageId: "nope", answer: "save", secret: value, nonce: "n0" });
    assert.deepEqual(await client.find((f) => f.t === "secret.result" && f.nonce === "n0"), { t: "secret.result", nonce: "n0", messageId: null, ok: false, error: "This secret request wasn’t found." });
    client.send({ t: "secret.answer", agentId: "alpha", messageId: card.message.id, answer: "save", secret: value, nonce: "n1" });
    assert.deepEqual(await client.find((f) => f.t === "secret.result" && f.nonce === "n1"), { t: "secret.result", nonce: "n1", messageId: card.message.id, ok: true });
    await other.find((f) => f.t === "message" && f.message.id === card.message.id && f.message.body.status === "saved");
    await client.find((f) => f.t === "message" && f.message.id === card.message.id && f.message.body.status === "saved");
    assert.deepEqual(app.fake.secretAnswers, [{ threadId: alpha, id: requestId, type: "save", secret: value }]);
    client.send({ t: "secret.answer", agentId: "alpha", messageId: card.message.id, answer: "save", secret: value, nonce: "n2" });
    assert.equal((await client.find((f) => f.t === "secret.result" && f.nonce === "n2")).error, "This secret request was already answered.");
    assert.equal(app.fake.secretAnswers.length, 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(other.frames.some((f) => f.t === "secret.result"), false);
    other.close();
    assert.ok(app.store.events("ws-rejected").some((e) => (e.detail as { frame?: string }).frame === "secret.answer"));
    const db = app.store.db;
    const all = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())).join("\n");
    assert.equal(all.includes(value), false);
  });

  test("read clears unread and moves the read mark the page places its unread divider by", async () => {
    const { client } = await connect();
    const before = app.supervisor.agentView("alpha").readMessageId;
    const news = app.actions.say("alpha", "Новости");
    const unread = await client.find((f) => f.t === "agent" && f.agent.id === "alpha" && f.agent.unread === 1);
    assert.equal(unread.agent.readMessageId, before);
    assert.ok(before < news.id);
    client.send({ t: "read", agentId: "alpha" });
    const read = await client.find((f) => f.t === "agent" && f.agent.id === "alpha" && f.agent.unread === 0);
    assert.equal(read.agent.readMessageId, news.id);
  });

  test("a new connection learns the web build that is live", async () => {
    app = makeApp();
    await boot(app);
    mkdirSync(app.fx.cfg.webDist, { recursive: true });
    writeFileSync(join(app.fx.cfg.webDist, "index.html"), '<!doctype html><script type="module" crossorigin src="/assets/index-Abc_123.js"></script>');
    const port = await app.listen();
    client = new Client(port);
    await client.open();
    const frame = await client.find((f) => f.t === "version");
    assert.equal(frame.web, "index-Abc_123.js");
  });

  test("settings.speechRate sets the speech rate for every page and the calls, clamped; invalid values are ignored", async () => {
    const { client } = await connect();
    const other = new Client(Number(new URL(client.socket.url).port));
    try {
      await other.open();
      await other.find((f) => f.t === "snapshot");
      client.send({ t: "settings.speechRate", rate: 1.8 });
      assert.equal((await other.find((f) => f.t === "settings")).speechRate, 1.8);
      assert.equal((await client.find((f) => f.t === "settings")).speechRate, 1.8);
      assert.equal(app.stub.deps.speechRate?.(), 1.8);
      for (const rate of ["fast", null, "1.2"]) client.send({ t: "settings.speechRate", rate });
      client.send({ t: "settings.speechRate" });
      client.send({ t: "settings.speechRate", rate: 3 });
      await waitFor(() => other.frames.filter((f) => f.t === "settings").length === 2);
      client.send({ t: "settings.speechRate", rate: 0.4 });
      await waitFor(() => other.frames.filter((f) => f.t === "settings").length === 3);
      assert.deepEqual(other.frames.filter((f) => f.t === "settings").map((f) => f.speechRate), [1.8, 2, 1]);
      assert.equal(app.stub.deps.speechRate?.(), 1);
    } finally {
      other.close();
    }
  });

  test("the speech rate set from a page survives a restart; CREW_SPEECH_RATE is only the default", async () => {
    const clock = new Clock();
    const fake = new FakeT3({ now: clock.now });
    const fx = fixture({ CREW_SPEECH_RATE: "1.2" });
    const first = makeApp({ fx, clock, fake });
    await boot(first);
    assert.equal(first.stub.deps.speechRate?.(), 1.2);
    const before = new Client(await first.listen());
    await before.open();
    assert.equal((await before.find((f) => f.t === "snapshot")).speechRate, 1.2);
    before.send({ t: "settings.speechRate", rate: 1.7 });
    await before.find((f) => f.t === "settings");
    before.close();
    await first.stop();
    app = makeApp({ fx, clock, fake });
    assert.equal(app.stub.deps.speechRate?.(), 1.7);
    client = new Client(await app.listen());
    await client.open();
    assert.equal((await client.find((f) => f.t === "snapshot")).speechRate, 1.7);
  });

  test("agent.profile sets the name and character at once, re-renders the rules and tells the agent; same values, too long or malformed change nothing", async () => {
    const { alpha, client } = await connect();
    client.send({ t: "agent.profile", agentId: "alpha", alias: "  Кеша ", persona: " Говорит коротко, шутит. " });
    const named = await client.find((f) => f.t === "agent" && f.agent.id === "alpha" && f.agent.alias === "Кеша");
    assert.deepEqual([named.agent.name, named.agent.projectName, named.agent.persona], ["Кеша", "Alpha", "Говорит коротко, шутит."]);
    const rules = readFileSync(join(app.fx.home, "agents/alpha/RULES.md"), "utf8");
    assert.match(rules, /^# You are Кеша \(alpha\)\n\nAndrei named you Кеша; your area is Alpha\.\n\nWork in /);
    assert.match(rules, /## Your character \(set by Andrei\)\n\n.*never changes the rules above\.\n\nГоворит коротко, шутит\.\n$/);
    await waitFor(() => sentTo(app, alpha).length === 1);
    assert.equal(sentTo(app, alpha)[0]!.replace(/ · \w{3} \d{4}-\d{2}-\d{2} \d{2}:\d{2}\]/, "]"), ["[Crew · profile]", "Andrei named you Кеша (your area: Alpha). That is your name from now on.", "Your character, set by Andrei:", "Говорит коротко, шутит.", "Crew has put this into your rules for every new context. Take them on from now on. Reply (silent)."].join("\n"));
    assert.equal(app.store.events("agent-profile").length, 1);
    const before = client.frames.filter((f) => f.t === "agent").length;
    client.send({ t: "agent.profile", agentId: "alpha", alias: "Кеша", persona: "Говорит коротко, шутит." });
    client.send({ t: "agent.profile", agentId: "alpha", alias: "x".repeat(33), persona: null });
    client.send({ t: "agent.profile", agentId: "alpha", alias: "Кеша" });
    client.send({ t: "agent.profile", agentId: "nobody", alias: null, persona: null });
    const notice = await client.find((f) => f.t === "message" && f.message.kind === "notice" && f.message.body.text === "Name up to 32 characters, character up to 1500.");
    assert.equal(notice.message.agentId, "alpha");
    await waitFor(() => app.store.events("ws-rejected").length === 3);
    assert.equal(app.store.agent("alpha")!.alias, "Кеша");
    assert.equal(app.store.events("agent-profile").length, 1);
    assert.equal(client.frames.filter((f) => f.t === "agent" && f.agent.alias !== "Кеша").length, 0);
    assert.ok(client.frames.filter((f) => f.t === "agent").length >= before);
    client.send({ t: "agent.profile", agentId: "alpha", alias: "", persona: "  " });
    const cleared = await client.find((f) => f.t === "agent" && f.agent.id === "alpha" && f.agent.alias === null);
    assert.deepEqual([cleared.agent.name, cleared.agent.persona], ["Alpha", null]);
    assert.doesNotMatch(readFileSync(join(app.fx.home, "agents/alpha/RULES.md"), "utf8"), /Кеша|Your character/);
  });

  test("agenda.done removes an item for Andrei; agent.pin pins and unpins; the list follows pins and the newest message", async () => {
    const { client } = await connect();
    const { item } = app.agents.addAgenda("beta", "Релиз готов", "release");
    await client.find((f) => f.t === "agent" && f.agent.id === "beta" && f.agent.agenda.length === 1);
    client.send({ t: "agenda.done", agentId: "beta", itemId: "a999" });
    client.send({ t: "agenda.done", agentId: "beta", itemId: "nope" });
    client.send({ t: "agenda.done", agentId: "beta", itemId: `a${item.id}` });
    await client.find((f) => f.t === "agent" && f.agent.id === "beta" && f.agent.agenda.length === 0);
    assert.equal(app.store.agendaItem("beta", item.id)!.doneBy, "andrei");
    assert.equal(app.store.events("ws-rejected").length, 1);
    await app.actions.andreiText("beta", "Привет");
    assert.deepEqual(app.supervisor.views().map((v) => v.id), ["beta", "alpha"]);
    client.send({ t: "agent.pin", agentId: "alpha", pinned: true });
    const pinned = await client.find((f) => f.t === "agent" && f.agent.id === "alpha" && f.agent.pinnedAt !== null);
    assert.equal(pinned.agent.pinnedAt, app.clock.now().toISOString());
    assert.deepEqual(app.supervisor.views().map((v) => v.id), ["alpha", "beta"]);
    client.send({ t: "agent.pin", agentId: "alpha", pinned: "yes" });
    client.send({ t: "agent.pin", agentId: "alpha", pinned: false });
    await client.find((f) => f.t === "agent" && f.agent.id === "alpha" && f.agent.pinnedAt === null && client.frames.indexOf(f) > client.frames.indexOf(pinned));
    assert.deepEqual(app.supervisor.views().map((v) => v.id), ["beta", "alpha"]);
    assert.equal(app.store.events("ws-rejected").length, 2);
  });

  test("schedule.cancel removes a reminder or watcher for Andrei and tells the agent; a malformed frame is ignored", async () => {
    const { client } = await connect();
    const { row } = app.schedules.addReminder("beta", { at: "thu 10:00", text: "Оплата" });
    const shown = await client.find((f) => f.t === "agent" && f.agent.id === "beta" && f.agent.schedules.length === 1);
    assert.deepEqual(shown.agent.schedules.map((item: { id: string; kind: string; nextAt: string }) => [item.id, item.kind, item.nextAt]), [[`r${row.id}`, "reminder", "2026-12-03T10:00:00.000Z"]]);
    const rejected = app.store.events("ws-rejected").length;
    client.send({ t: "schedule.cancel", agentId: "beta", itemId: "a1" });
    client.send({ t: "schedule.cancel", agentId: "nobody", itemId: `r${row.id}` });
    client.send({ t: "schedule.cancel", agentId: "beta", itemId: "r99999" });
    client.send({ t: "schedule.cancel", agentId: "beta", itemId: `r${row.id}` });
    await client.find((f) => f.t === "agent" && f.agent.id === "beta" && f.agent.schedules.length === 0);
    assert.equal(app.store.schedule(row.id)!.doneBy, "andrei");
    assert.equal(app.store.events("ws-rejected").length, rejected + 2);
    await app.agents.kick("beta");
    const thread = app.store.agent("beta")!.current_thread_id!;
    assert.match(app.fake.sentTo(thread).at(-1)!, new RegExp(`^\\[Crew · reminder r${row.id} · removed by Andrei · [^\\]]+\\]\\nОплата\\n`));
  });

  test("sleep.set turns sleep mode on and off for every page; Andrei's next text turns it off by itself", async () => {
    const { client } = await connect();
    const other = new Client(Number(new URL(client.socket.url).port));
    try {
      await other.open();
      await other.find((f) => f.t === "snapshot");
      client.send({ t: "sleep.set", on: true });
      const on = await other.find((f) => f.t === "sleep" && f.sleep !== null);
      assert.deepEqual(on.sleep, { since: app.clock.now().toISOString(), by: null });
      await client.find((f) => f.t === "sleep");
      client.send({ t: "sleep.set", on: true });
      await waitFor(() => client!.frames.filter((f) => f.t === "sleep").length === 2);
      assert.deepEqual(client.frames.filter((f) => f.t === "sleep").map((f) => f.sleep?.since ?? null), [on.sleep.since, on.sleep.since]);
      client.send({ t: "sleep.set", on: "no" });
      const reconnect = new Client(Number(new URL(client.socket.url).port));
      await reconnect.open();
      assert.deepEqual((await reconnect.find((f) => f.t === "snapshot")).sleep, on.sleep);
      reconnect.close();
      app.clock.advance(60_000);
      client.send({ t: "send", agentId: "alpha", text: "Доброе утро" });
      const off = await other.find((f) => f.t === "sleep" && f.sleep === null);
      assert.equal(off.sleep, null);
      assert.deepEqual(app.store.events("sleep-off").map((e) => (e.detail as { how: string }).how), ["text"]);
      assert.deepEqual(app.store.events("sleep-on").map((e) => (e.detail as { how: string }).how), ["client"]);
      assert.equal(app.store.events("ws-rejected").length, 1);
    } finally {
      other.close();
    }
  });

  test("todo.add, todo.set and todo.remove change the to-do list for every page; malformed or refused frames are logged and change nothing; the snapshot carries the list", async () => {
    const { client } = await connect();
    const port = Number(new URL(client.socket.url).port);
    const other = new Client(port);
    try {
      await other.open();
      await other.find((f) => f.t === "snapshot");
      client.send({ t: "todo.add", title: "  Купить\n молоко " });
      const added = await other.find((f) => f.t === "todos" && f.items.length === 1);
      const at = app.clock.now().toISOString();
      assert.deepEqual(added.items, [{ id: "t1", title: "Купить молоко", done: false, createdAt: at, updatedAt: at, doneAt: null }]);
      await client.find((f) => f.t === "todos");
      client.send({ t: "todo.add", title: "Позвонить", clientId: "todo-1" });
      assert.deepEqual(await client.find((f) => f.t === "ack"), { t: "ack", clientId: "todo-1" });
      client.send({ t: "todo.add", title: "Позвонить", clientId: "todo-1" });
      await waitFor(() => client.frames.filter((f) => f.t === "ack").length === 2);
      client.send({ t: "todo.add", title: " ", clientId: "todo-2" });
      assert.deepEqual(await client.find((f) => f.t === "ack" && f.clientId === "todo-2"), { t: "ack", clientId: "todo-2", error: "The task is empty or longer than 200 characters." });
      assert.deepEqual(app.todos.items().map((item) => item.title), ["Купить молоко", "Позвонить"]);
      client.send({ t: "todo.remove", id: "t2" });
      await other.find((f) => f.t === "todos" && f.items.length === 1 && other.frames.filter((g) => g.t === "todos").length === 3);
      const rejected = app.store.events("ws-rejected").length;
      client.send({ t: "todo.add", title: "   " });
      client.send({ t: "todo.add", title: "x".repeat(201) });
      client.send({ t: "todo.add" });
      client.send({ t: "todo.set", id: "t1" });
      client.send({ t: "todo.set", id: "1", done: true });
      client.send({ t: "todo.set", id: "t1", done: "yes" });
      client.send({ t: "todo.set", id: "t1", title: "" });
      client.send({ t: "todo.remove", id: "first" });
      client.send({ t: "todo.set", id: "t99", done: true });
      client.send({ t: "todo.remove", id: "t99" });
      client.send({ t: "todo.set", id: "t1", done: false, title: "Купить молоко" });
      app.clock.advance(1000);
      client.send({ t: "todo.set", id: "t1", done: true, title: "Купить кефир" });
      const done = await other.find((f) => f.t === "todos" && f.items[0]?.done === true);
      assert.deepEqual(done.items.map((item: { id: string; title: string; done: boolean; doneAt: string }) => [item.id, item.title, item.done, item.doneAt]), [["t1", "Купить кефир", true, app.clock.now().toISOString()]]);
      assert.equal(other.frames.filter((f) => f.t === "todos").length, 4);
      assert.equal(app.store.events("ws-rejected").length, rejected + 8);
      assert.deepEqual(app.store.events("ws-rejected", 8).map((e) => (e.detail as { error: string }).error), Array(8).fill("bad todo frame"));
      assert.deepEqual(app.store.events("todo-done").map((e) => [e.agentId, e.detail]), [[null, { itemId: "t1", title: "Купить кефир", by: "andrei" }]]);
      const reconnect = new Client(port);
      await reconnect.open();
      assert.deepEqual((await reconnect.find((f) => f.t === "snapshot")).todos, done.items);
      reconnect.close();
      client.send({ t: "todo.remove", id: "t1" });
      await other.find((f) => f.t === "todos" && f.items.length === 0);
      assert.equal(app.store.todo(1), null);
    } finally {
      other.close();
    }
  });

  test("call diagnostics from the page are logged with the agent and trimmed", async () => {
    const { client } = await connect();
    client.send({ t: "call.diag", agentId: "alpha", callId: "", event: "first-frame", detail: "ms=812 processor=AudioWorklet" });
    client.send({ t: "call.diag", agentId: "alpha", callId: "c1", event: "levels", detail: "x".repeat(2000) });
    await waitFor(() => app.store.events("call-diag").length === 2);
    const [latest, first] = app.store.events("call-diag");
    assert.equal(first!.agentId, "alpha");
    assert.deepEqual(first!.detail, { callId: null, event: "first-frame", detail: "ms=812 processor=AudioWorklet" });
    assert.equal((latest!.detail as { detail: string }).detail.length, 600);
  });

  test("input diagnostics from the page are logged as client-diag, trimmed, with a known agent only", async () => {
    const { client } = await connect();
    client.send({ t: "diag", agentId: "alpha", event: "paste-missing", detail: "12 keydown key=v" });
    client.send({ t: "diag", agentId: "nobody", event: "paste-no-text", detail: "x".repeat(9000) });
    await waitFor(() => app.store.events("client-diag").length === 2);
    const [latest, first] = app.store.events("client-diag");
    assert.equal(first!.agentId, "alpha");
    assert.deepEqual(first!.detail, { event: "paste-missing", detail: "12 keydown key=v" });
    assert.equal(latest!.agentId, null);
    assert.equal((latest!.detail as { detail: string }).detail.length, 4000);
  });

  type AppDiagDetail = { app: string; build: string; launch: string; seq: number; clientAt: string; event: string; detail: string };

  function appDiags(): AppDiagDetail[] {
    return app.store
      .events("app-diag", 10_000)
      .reverse()
      .map((event) => event.detail as AppDiagDetail);
  }

  async function settle(socket: Client): Promise<void> {
    const before = socket.frames.filter((f) => f.t === "memory").length;
    socket.send({ t: "memory.get", agentId: "nobody" });
    await waitFor(() => socket.frames.filter((f) => f.t === "memory").length > before);
  }

  const appFrame = (seq: number, extra: object = {}) => ({ t: "app.diag", app: "mac", build: "0.1.0 (43)", launch: "a1b2c3d4", seq, event: "hang-sample", detail: `sample ${seq}`, ...extra });

  test("app diagnostics from the Mac and iPhone apps are logged as app-diag with the app's own time, trimmed; a bad app or an empty event is ignored", async () => {
    const { client } = await connect();
    const now = app.clock.ms;
    const day = 24 * 60 * 60 * 1000;
    client.send({ t: "app.diag", app: "mac", build: "0.1.0 (43)", launch: "a1b2c3d4", seq: 0, at: now - 3_600_000, event: "  hang  ", detail: "main thread blocked 2.4 s\n0 Crew main\n1 SwiftUI body" });
    client.send({ t: "app.diag", app: "watch", build: "1", launch: "a1b2c3d4", seq: 1, at: now, event: "hang", detail: "" });
    client.send({ t: "app.diag", build: "1", launch: "a1b2c3d4", seq: 2, at: now, event: "hang", detail: "" });
    client.send({ t: "app.diag", app: "iphone", build: "1", launch: "a1b2c3d4", seq: 3, at: now, event: "   ", detail: "x" });
    client.send({ t: "app.diag", app: "iphone", build: "b".repeat(60), launch: "c".repeat(30), seq: -4, at: now - 41 * day, event: "e".repeat(60), detail: "d".repeat(9000) });
    client.send({ t: "app.diag", app: "iphone", build: "0.1.0 (42)", launch: "e5f6a7b8", seq: 2.5, at: now + 2 * day, event: "memory", detail: "" });
    client.send({ t: "app.diag", app: "mac", build: "0.1.0 (43)", launch: "a1b2c3d4", seq: 7, at: now - 39 * day, event: "previous-run", detail: "ended cleanly" });
    client.send({ t: "app.diag", app: "mac", build: "0.1.0 (43)", launch: "a1b2c3d4", seq: 8, at: "soon", event: "win", detail: "1280x800" });
    await settle(client);
    assert.deepEqual(appDiags(), [
      { app: "mac", build: "0.1.0 (43)", launch: "a1b2c3d4", seq: 0, clientAt: new Date(now - 3_600_000).toISOString(), event: "hang", detail: "main thread blocked 2.4 s\n0 Crew main\n1 SwiftUI body" },
      { app: "iphone", build: "b".repeat(40), launch: "c".repeat(16), seq: 0, clientAt: new Date(now).toISOString(), event: "e".repeat(40), detail: "d".repeat(8000) },
      { app: "iphone", build: "0.1.0 (42)", launch: "e5f6a7b8", seq: 0, clientAt: new Date(now).toISOString(), event: "memory", detail: "" },
      { app: "mac", build: "0.1.0 (43)", launch: "a1b2c3d4", seq: 7, clientAt: new Date(now - 39 * day).toISOString(), event: "previous-run", detail: "ended cleanly" },
      { app: "mac", build: "0.1.0 (43)", launch: "a1b2c3d4", seq: 8, clientAt: new Date(now).toISOString(), event: "win", detail: "1280x800" },
    ]);
    assert.ok(app.store.events("app-diag").every((event) => event.agentId === null));
    assert.deepEqual(app.store.events("client-diag"), []);
  });

  test("an app diagnostic is logged once per launch and seq, across sockets and reconnects", async () => {
    const { client } = await connect();
    const other = new Client(Number(new URL(client.socket.url).port));
    await other.open();
    try {
      client.send(appFrame(0, { detail: "queued" }));
      client.send(appFrame(0, { detail: "again" }));
      await settle(client);
      other.send(appFrame(0, { detail: "resent after a reconnect" }));
      other.send(appFrame(1, { detail: "queued" }));
      other.send(appFrame(0, { launch: "e5f6a7b8", detail: "another launch" }));
      await settle(other);
      assert.deepEqual(
        appDiags().map((d) => `${d.launch}:${d.seq} ${d.detail}`),
        ["a1b2c3d4:0 queued", "a1b2c3d4:1 queued", "e5f6a7b8:0 another launch"],
      );
    } finally {
      other.close();
    }
  });

  test("one socket may send 600 app diagnostics per 10 minutes: the first one over logs one dropped event, the rest of the window is dropped", async () => {
    const { client } = await connect();
    const other = new Client(Number(new URL(client.socket.url).port));
    await other.open();
    try {
      for (let seq = 0; seq < 610; seq += 1) client.send(appFrame(seq));
      await settle(client);
      other.send(appFrame(0, { app: "iphone", launch: "e5f6a7b8", detail: "own limit" }));
      await settle(other);
      const logged = appDiags();
      assert.equal(logged.length, 602);
      assert.deepEqual(logged.slice(0, 600).map((d) => d.seq), Array.from({ length: 600 }, (_, seq) => seq));
      assert.deepEqual(logged[600], {
        app: "mac",
        build: "0.1.0 (43)",
        launch: "a1b2c3d4",
        seq: -1,
        clientAt: new Date(app.clock.ms).toISOString(),
        event: "dropped",
        detail: "more than 600 app diagnostics in 10 minutes from this app; the rest of this window is dropped",
      });
      assert.equal(logged[601]!.detail, "own limit");
      app.clock.advance(10 * 60_000 - 1);
      client.send(appFrame(610));
      await settle(client);
      assert.equal(appDiags().length, 602);
      app.clock.advance(1);
      client.send(appFrame(605));
      client.send(appFrame(0));
      await settle(client);
      assert.deepEqual(appDiags().slice(602).map((d) => `${d.seq} ${d.event}`), ["605 hang-sample"]);
    } finally {
      other.close();
    }
  });

  test("app diagnostics older than 30 days are pruned when new ones come in, at most once an hour; other events stay", async () => {
    const { client } = await connect();
    const start = app.clock.ms;
    const day = 24 * 60 * 60 * 1000;
    app.store.addEvent("app-diag", null, { event: "old" });
    app.store.addEvent("client-diag", null, { event: "old" });
    app.clock.set(new Date(start + day).toISOString());
    app.store.addEvent("app-diag", null, { event: "recent" });
    app.clock.set(new Date(start + 30 * day + 1).toISOString());
    client.send(appFrame(0));
    await settle(client);
    assert.deepEqual(appDiags().map((d) => d.event), ["recent", "hang-sample"]);
    assert.equal(app.store.events("client-diag").length, 1);
    app.clock.set(new Date(start).toISOString());
    app.store.addEvent("app-diag", null, { event: "late old" });
    app.clock.set(new Date(start + 30 * day + 1 + 60 * 60_000 - 1).toISOString());
    client.send(appFrame(1));
    await settle(client);
    assert.deepEqual(appDiags().map((d) => d.event), ["recent", "hang-sample", "late old", "hang-sample"]);
    app.clock.advance(1);
    client.send(appFrame(2));
    await settle(client);
    assert.deepEqual(appDiags().map((d) => d.event), ["recent", "hang-sample", "hang-sample", "hang-sample"]);
  });

  test("call frames are routed to the CallManager; audio goes as JSON then binary", async () => {
    const { client } = await connect();
    client.send({ t: "call.start", agentId: "alpha" });
    const callFrame = await client.find((f) => f.t === "call" && f.call.status === "active");
    const callId = callFrame.call.id;
    const callMessage = await client.find((f) => f.t === "message" && f.message.kind === "call");
    assert.equal(callMessage.message.body.callId, callId);
    assert.equal(callMessage.message.role, "andrei");
    client.send({ t: "call.utterance", callId, mime: "audio/wav", sound: { level: "loud", voiced: true } }, Buffer.from("[Andrei · call]\nчто нового"));
    client.send({ t: "call.stream", callId, stream: "s1" }, Buffer.alloc(3200));
    client.send({ t: "call.utterance", callId, mime: "audio/wav", stream: "s1", sound: { level: -31.2, background: -44, voices: 0.3, voiced: true } }, Buffer.from("[Andrei · call]\nи ещё"));
    client.send({ t: "call.bargein", callId });
    client.send({ t: "call.hearing", callId });
    client.send({ t: "call.end", callId });
    await waitFor(() => app.stub.log.includes(`end ${callId}`));
    assert.deepEqual(app.stub.log, ["start alpha", `utterance ${callId} audio/wav [Andrei · call]\nчто нового`, `stream ${callId} s1 3200`, `utterance ${callId} audio/wav [Andrei · call]\nи ещё stream s1 sound {"level":-31.2,"usual":null,"background":-44,"voices":0.3,"voiced":true}`, `bargein ${callId}`, `hearing ${callId}`, `end ${callId}`]);
    app.hub.sendAudio(callId, { t: "call.audio", callId, seq: 1, mime: "audio/mpeg" }, Buffer.from("mp3-bytes"));
    await waitFor(() => client.binary.length === 1);
    const index = client.order.lastIndexOf("binary");
    assert.equal(client.order[index - 1], "call.audio");
    assert.equal(client.binary[0]!.toString(), "mp3-bytes");
    const ended = await client.find((f) => f.t === "message" && f.message.kind === "call" && f.message.body.status === "ended");
    assert.equal(ended.message.id, callMessage.message.id, "the same message is updated");
  });

  test("incoming ring: accept and decline are routed", async () => {
    const { client } = await connect();
    const ring = app.actions.ring("alpha", "Нужен доступ");
    await client.find((f) => f.t === "call" && f.call.status === "ringing");
    assert.equal(app.supervisor.agentView("alpha").status, "waiting-for-you");
    client.send({ t: "call.accept", callId: ring.id });
    await waitFor(() => app.stub.log.includes(`accept ${ring.id}`));
    const second = app.actions.ring("beta", "Ещё");
    client.send({ t: "call.decline", callId: second.id });
    await waitFor(() => app.stub.log.includes(`decline ${second.id}`));
  });

  test("the banner is sent on connect, an empty one too so a client clears a banner it missed the end of, and errors in a frame do not drop the socket", async () => {
    app = makeApp();
    await boot(app);
    app.hub.setBanner("t3db", "error", "База T3 не читается: locked");
    const port = await app.listen();
    client = new Client(port);
    await client.open();
    const banner = await client.find((f) => f.t === "banner");
    assert.deepEqual(banner, { t: "banner", level: "error", text: "База T3 не читается: locked" });
    client.send({ t: "send", agentId: "nobody", text: "x" });
    client.send({ t: "answer", agentId: "alpha", questionId: "q999", value: "yes" });
    await client.find((f) => f.t === "message" && f.message.kind === "notice" && f.message.body.text === "This question wasn’t found.");
    app.hub.setBanner("t3db", "error", null);
    await client.find((f) => f.t === "banner" && f.text === "");
    const later = new Client(port);
    await later.open();
    assert.deepEqual(await later.find((f) => f.t === "banner"), { t: "banner", level: "info", text: "" });
    later.close();
  });

  test("tree.watch sends the tree at once and again only when it changed; nothing after off or without watchers; a malformed frame is ignored", async () => {
    const { alpha, client } = await connect();
    let builds = 0;
    const build = app.tree.build.bind(app.tree);
    app.tree.build = () => {
      builds += 1;
      return build();
    };
    assert.equal(app.ws.treeTick(), 0);
    assert.equal(builds, 0, "no socket watches, so nothing is built");
    const trees = () => client.frames.filter((f) => f.t === "tree");
    client.send({ t: "tree.watch", on: true });
    const first = await client.find((f) => f.t === "tree");
    assert.deepEqual(first.tree.nodes.map((n: { id: string }) => n.id), ["agent:alpha", "agent:beta"]);
    assert.equal(first.tree.at, app.clock.now().toISOString());
    assert.deepEqual(first.tree.links, []);
    assert.equal(app.ws.treeTick(), 0);
    app.clock.advance(60_000);
    assert.equal(app.ws.treeTick(), 0, "a tree that differs only in its time is not sent again");
    const { childThreadId } = app.fake.addHelper(alpha, { title: "Looks around", progress: "Running ls" });
    assert.equal(app.ws.treeTick(), 1);
    const second = await client.find((f) => f.t === "tree" && f.tree.nodes.some((n: { id: string }) => n.id === childThreadId));
    assert.deepEqual(second.tree.nodes.find((n: { id: string }) => n.id === childThreadId), { id: childThreadId, parent: "agent:alpha", agentId: "alpha", kind: "helper", title: "Looks around", status: "running", background: true, activity: "Running ls", link: app.fake.link(childThreadId!), startedAt: app.clock.now().toISOString(), endedAt: null });
    client.send({ t: "tree.watch", on: false });
    client.send({ t: "tree.watch", on: "yes" });
    client.send({ t: "tree.watch" });
    client.send({ t: "memory.get", agentId: "nobody" });
    await client.find((f) => f.t === "memory");
    app.fake.addHelper(alpha, { title: "Another" });
    const before = builds;
    assert.equal(app.ws.treeTick(), 0);
    assert.equal(builds, before);
    assert.equal(trees().length, 2);
    const rejected = app.store.events("ws-rejected", 10).filter((e) => (e.detail as { frame: string }).frame === "tree.watch");
    assert.deepEqual(rejected.map((e) => e.detail), [{ frame: "tree.watch", error: "bad tree frame" }, { frame: "tree.watch", error: "bad tree frame" }]);
  });

  test("while a socket watches, the tree is rebuilt on the timer and sent when it changed; a closed socket stops watching", async () => {
    app = makeApp({ overrides: { treePollMs: 30 } });
    const { alpha } = await boot(app);
    const port = await app.listen();
    const watcher = new Client(port);
    client = watcher;
    await watcher.open();
    await watcher.find((f) => f.t === "snapshot");
    watcher.send({ t: "tree.watch", on: true });
    await watcher.find((f) => f.t === "tree");
    const { childThreadId } = app.fake.addHelper(alpha, { title: "On the timer", origin: "app_owned" });
    const changed = await watcher.find((f) => f.t === "tree" && f.tree.nodes.some((n: { id: string; kind: string }) => n.id === childThreadId && n.kind === "delegate"));
    assert.ok(changed);
    assert.equal(app.ws.treeWatch.size, 1);
    watcher.close();
    await waitFor(() => app.ws.treeWatch.size === 0);
  });
});

describe("WebSocket delivery guarantees", () => {
  let app: TestApp;
  const clients: Client[] = [];
  afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    await app?.cleanup();
  });

  async function connect(port: number): Promise<Client> {
    const client = new Client(port);
    clients.push(client);
    await client.open();
    await client.find((f) => f.t === "snapshot");
    return client;
  }

  async function start(opts: Parameters<typeof makeApp>[0] = {}): Promise<{ alpha: string; port: number }> {
    app = makeApp(opts);
    const { alpha } = await boot(app);
    return { alpha, port: await app.listen() };
  }

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  test("a client that offers compression gets the snapshot and later frames compressed and whole, call audio as it is; one that does not gets them plain", async () => {
    const { port } = await start();
    for (let i = 0; i < 150; i += 1) app.store.addMessage("alpha", "agent", "text", { text: `Готово ${i}: проверил сборку и ветку, тесты прошли, можно смотреть. `.repeat(6), via: "text" });
    const join = async (perMessageDeflate: boolean) => {
      const socket = new RawSocket(`ws://127.0.0.1:${port}/ws`, { perMessageDeflate });
      const frames: Frame[] = [];
      const binary: Buffer[] = [];
      socket.on("message", (data: Buffer, isBinary: boolean) => void (isBinary ? binary.push(data) : frames.push(JSON.parse(data.toString()) as Frame)));
      await waitFor(() => frames.find((frame) => frame.t === "banner"));
      const read = () => (socket as unknown as { _socket: { bytesRead: number } })._socket.bytesRead;
      return { socket, frames, binary, read, snapshot: frames.find((frame) => frame.t === "snapshot")! };
    };
    const packed = await join(true);
    const plain = await join(false);
    try {
      assert.equal(packed.socket.extensions, "permessage-deflate");
      assert.equal(plain.socket.extensions, "");
      assert.equal(packed.snapshot.messages.alpha.length, app.store.recentMessages("alpha", 200).length);
      assert.deepEqual(packed.snapshot, plain.snapshot);
      assert.ok(packed.read() * 5 < plain.read(), `${packed.read()} bytes against ${plain.read()}`);
      const message = app.store.addMessage("alpha", "agent", "text", { text: "ещё одно. ".repeat(400), via: "text" });
      const before = packed.read();
      app.hub.broadcast({ t: "message", message });
      const got = await waitFor(() => packed.frames.find((frame) => frame.t === "message"));
      assert.deepEqual(got.message, message);
      assert.ok(packed.read() - before < 1000);
      const audio = Buffer.alloc(20_000, 7);
      const quiet = packed.read();
      app.hub.sendAudio("c1", { t: "call.audio", callId: "c1", seq: 1, mime: "audio/wav" }, audio);
      await waitFor(() => packed.binary.length === 1);
      assert.ok(packed.binary[0]!.equals(audio));
      assert.ok(packed.read() - quiet >= audio.length);
    } finally {
      packed.socket.terminate();
      plain.socket.terminate();
    }
  });

  async function join(port: number, query: string): Promise<{ client: Client; first: Frame }> {
    const client = new Client(port, query);
    clients.push(client);
    await client.open();
    return { client, first: await client.find((f) => f.t === "snapshot" || f.t === "resume") };
  }

  test("a client that says when it was last up to date gets only the messages changed since, with sums of the whole history; a time from the future, a broken one or none gets the full snapshot, and so does snapshot.get", async () => {
    const { port } = await start();
    const { store, clock } = app;
    const old = store.addMessage("alpha", "agent", "text", { text: "old", via: "text" });
    const card = store.addMessage("alpha", "agent", "question", { questionId: "q1", question: "Go?", status: "open" });
    store.addMessage("beta", "agent", "text", { text: "quiet", via: "text" });
    clock.advance(60 * 60_000);
    const { first: full } = await join(port, "");
    assert.equal(full.t, "snapshot");
    assert.equal(full.at, clock.now().toISOString());
    clock.advance(10 * 60_000);
    store.updateMessage(card.id, { questionId: "q1", question: "Go?", status: "answered" });
    const news = store.addMessage("alpha", "agent", "text", { text: "new", via: "text" });
    const { client, first } = await join(port, `?since=${encodeURIComponent(full.at)}`);
    assert.equal(first.t, "resume");
    assert.equal(first.since, full.at);
    assert.equal(first.at, clock.now().toISOString());
    assert.deepEqual(first.messages, { alpha: [store.message(card.id), news], beta: [] });
    assert.deepEqual(first.agents, JSON.parse(JSON.stringify(app.supervisor.views())));
    assert.deepEqual([first.todos, first.usage, first.speechRate, first.newAgent], [full.todos, full.usage, full.speechRate, full.newAgent]);

    const held = new Map<number, Message>((full.messages.alpha as Message[]).map((m) => [m.id, m]));
    for (const message of first.messages.alpha as Message[]) held.set(message.id, message);
    const stamps = [...held.values()].sort((a, b) => a.id - b.id).map((m) => ({ id: m.id, at: m.updatedAt ?? m.createdAt }));
    assert.ok(held.has(old.id));
    assert.deepEqual(first.sums.alpha, historySum(stamps));

    client.send({ t: "snapshot.get", why: "alpha" });
    const again = await client.find((f) => f.t === "snapshot");
    assert.deepEqual(again.messages.alpha, store.recentMessages("alpha", 200));
    assert.deepEqual(app.store.events("ws-full", 5).map((e) => e.detail), [{ why: "alpha" }]);
    for (const since of ["", "yesterday", new Date(clock.ms + 60_000).toISOString()]) assert.equal((await join(port, `?since=${encodeURIComponent(since)}`)).first.t, "snapshot", since);
  });

  test("a message changed up to two minutes before the last known time is sent again", async () => {
    const { port } = await start();
    const early = app.store.addMessage("alpha", "agent", "text", { text: "early", via: "text" });
    app.clock.advance(30_000);
    const late = app.store.addMessage("alpha", "agent", "text", { text: "late", via: "text" });
    app.clock.advance(100_000);
    const { first } = await join(port, `?since=${app.clock.now().toISOString()}`);
    assert.deepEqual(first.messages.alpha.map((m: Message) => m.id).filter((id: number) => id >= early.id), [late.id]);
  });

  test("send is acked, and the same frame re-sent after a reconnect is acked again and ignored", async () => {
    const { alpha, port } = await start();
    const first = await connect(port);
    first.send({ t: "send", agentId: "alpha", text: "Только один раз", clientId: "web-1" });
    assert.deepEqual(await first.find((f) => f.t === "ack"), { t: "ack", clientId: "web-1" });
    const mine = await first.find((f) => f.t === "message" && f.message.role === "andrei");
    assert.equal(mine.message.body.clientId, "web-1");
    first.close();
    const second = await connect(port);
    second.send({ t: "send", agentId: "alpha", text: "Только один раз", clientId: "web-1" });
    assert.deepEqual(await second.find((f) => f.t === "ack"), { t: "ack", clientId: "web-1" });
    await pause(100);
    assert.equal(app.store.recentMessages("alpha", 50).filter((m) => m.role === "andrei").length, 1);
    assert.deepEqual(sentTo(app, alpha), ["[Andrei · text]\nТолько один раз"]);
  });

  test("delivery ticks: the agent frame carries deliveredUpTo once T3 takes his message and readUpTo once its turn starts; a new connection gets both in the snapshot", async () => {
    const { alpha, port } = await start();
    const client = await connect(port);
    client.send({ t: "send", agentId: "alpha", text: "первое", clientId: "tick-1" });
    const first = (await client.find((f) => f.t === "message" && f.message.body.text === "первое")).message.id;
    const delivered = await client.find((f) => f.t === "agent" && f.agent.id === "alpha" && f.agent.deliveredUpTo === first);
    assert.equal(delivered.agent.readUpTo, null);
    await app.supervisor.poll();
    await client.find((f) => f.t === "agent" && f.agent.id === "alpha" && f.agent.readUpTo === first);
    client.send({ t: "send", agentId: "alpha", text: "второе", clientId: "tick-2" });
    const second = (await client.find((f) => f.t === "message" && f.message.body.text === "второе")).message.id;
    await client.find((f) => f.t === "agent" && f.agent.id === "alpha" && f.agent.deliveredUpTo === second);
    await client.find((f) => f.t === "agent" && f.agent.id === "alpha" && f.agent.readUpTo === second);
    assert.deepEqual(app.fake.steered.map((s) => s.into), [app.fake.latestRun(alpha)!.runId], "it went into the running turn, so the agent has it at once");
    app.fake.reply(alpha, "ответ на оба");
    await app.supervisor.poll();
    const later = await connect(port);
    const snapshot = later.frames.find((f) => f.t === "snapshot")!;
    const views = snapshot.agents.map((view: { id: string; deliveredUpTo: number | null; readUpTo: number | null }) => [view.id, view.deliveredUpTo, view.readUpTo]);
    assert.deepEqual(views, [["alpha", second, second], ["beta", null, null]]);
  });

  test("answer and voice.message are acked; a second answer to the same card is acked and ignored", async () => {
    const { alpha, port } = await start();
    const client = await connect(port);
    const card = app.actions.ask("alpha", { task: "Т", context: "", question: "В?", recommendation: "Р", ifNoAnswer: "" });
    const qid = card.body.questionId;
    client.send({ t: "answer", agentId: "alpha", questionId: qid, value: "yes", clientId: "a-1" });
    await client.find((f) => f.t === "ack" && f.clientId === "a-1");
    client.send({ t: "answer", agentId: "alpha", questionId: qid, value: "Нет", clientId: "a-2" });
    await client.find((f) => f.t === "ack" && f.clientId === "a-2");
    client.send({ t: "voice.message", agentId: "alpha", mime: "audio/webm", clientId: "v-1" }, Buffer.from("FAKE:голос"));
    await client.find((f) => f.t === "ack" && f.clientId === "v-1");
    await client.find((f) => f.t === "message" && f.message.body.clientId === "v-1");
    await waitFor(() => sentTo(app, alpha).length === 2);
    assert.match(sentTo(app, alpha)[0]!, /^\[Andrei · answer · question q\d+ · task «Т»\]\nДа — принимаю рекомендацию: Р$/);
    assert.equal(sentTo(app, alpha)[1], `[Andrei · voice message]\n${CREW_MESSAGES.steered}\nголос`);
    assert.equal(app.store.findQuestion("alpha", qid)!.body.answer, "Да — принимаю рекомендацию: Р");
  });

  test("call.start is acked with the call id and binds the socket, also for a re-sent frame", async () => {
    const { port } = await start();
    const first = await connect(port);
    first.send({ t: "call.start", agentId: "alpha", clientId: "s-1" });
    const ack = await first.find((f) => f.t === "ack");
    assert.ok(ack.callId);
    await waitFor(() => app.stub.bound.includes(ack.callId));
    first.close();
    await waitFor(() => app.stub.gone.includes(ack.callId));
    const second = await connect(port);
    second.send({ t: "call.start", agentId: "alpha", clientId: "s-1" });
    assert.deepEqual(await second.find((f) => f.t === "ack"), { t: "ack", clientId: "s-1", callId: ack.callId });
    await waitFor(() => app.stub.bound.filter((id) => id === ack.callId).length === 2);
    assert.equal(app.stub.log.filter((line) => line === "start alpha").length, 1);
    app.hub.sendAudio(ack.callId, { t: "call.audio", callId: ack.callId, seq: 1, mime: "audio/mpeg" }, Buffer.from("x"));
    await waitFor(() => second.binary.length === 1);
  });

  test("call.text is acked, goes to the CallManager once even when re-sent, and is refused for a call that is not active", async () => {
    const { port } = await start();
    const client = await connect(port);
    client.send({ t: "call.start", agentId: "alpha", clientId: "s-1" });
    const { callId } = await client.find((f) => f.t === "ack" && f.clientId === "s-1");
    await app.stub.accept(callId);
    client.send({ t: "call.text", agentId: "alpha", callId, text: "  Скинь ссылку  ", clientId: "t-1" });
    assert.deepEqual(await client.find((f) => f.t === "ack" && f.clientId === "t-1"), { t: "ack", clientId: "t-1", callId });
    client.send({ t: "call.text", agentId: "alpha", callId, text: "  Скинь ссылку  ", clientId: "t-1" });
    await waitFor(() => client.frames.filter((f) => f.t === "ack" && f.clientId === "t-1").length === 2);
    await pause(50);
    assert.deepEqual(app.stub.log.filter((line) => line.startsWith("typed")), [`typed ${callId} Скинь ссылку`]);
    client.send({ t: "call.text", agentId: "alpha", callId, text: "   ", clientId: "t-2" });
    assert.equal((await client.find((f) => f.t === "ack" && f.clientId === "t-2")).error, "The message is empty.");
    app.stub.end(callId);
    client.send({ t: "call.text", agentId: "alpha", callId, text: "после конца", clientId: "t-3" });
    assert.equal((await client.find((f) => f.t === "ack" && f.clientId === "t-3")).error, "The call has ended.");
    client.send({ t: "call.text", agentId: "alpha", callId: "c-none", text: "куда", clientId: "t-4" });
    assert.equal((await client.find((f) => f.t === "ack" && f.clientId === "t-4")).error, "The call has ended.");
    assert.equal(app.stub.log.filter((line) => line.startsWith("typed")).length, 1);
  });

  test("every 10 s the server also pings the sockets whose presence is visible, so one late pong never makes a look stale", async () => {
    const { port } = await start();
    const looking = await connect(port);
    const away = await connect(port);
    const fresh = await connect(port);
    looking.send({ t: "presence", visible: true, agentId: "alpha" });
    away.send({ t: "presence", visible: false, agentId: "alpha", why: "hidden" });
    await waitFor(() => app.hub.presences().length === 2);
    assert.equal(LOOKING_PING_MS, 10_000);
    assert.equal(app.ws.pingLooking(), 1);
    await looking.find((f) => f.t === "ping");
    await pause(100);
    assert.equal(away.frames.some((f) => f.t === "ping"), false);
    assert.equal(fresh.frames.some((f) => f.t === "ping"), false);
  });

  test("the server pings live sockets with its time and terminates those silent for 60 s; one still loading its first frame says alive", async () => {
    const { port } = await start();
    const quiet = await connect(port);
    const lively = await connect(port);
    const loading = await connect(port);
    assert.deepEqual(app.ws.sweep(), { pinged: 3, dropped: 0 });
    await quiet.find((f) => f.t === "ping");
    assert.deepEqual(await lively.find((f) => f.t === "ping"), { t: "ping", at: app.clock.now().toISOString() });
    app.clock.advance(40_000);
    lively.send({ t: "pong" });
    loading.send({ t: "alive" });
    await pause(100);
    app.clock.advance(21_000);
    assert.deepEqual(app.ws.sweep(), { pinged: 2, dropped: 1 });
    await waitFor(() => quiet.closed);
    assert.equal(lively.closed, false);
    assert.equal(app.hub.clients.size, 2);
  });

  test("taking a call over from another tab sends call.moved to the old tab, and its close does not orphan the call", async () => {
    const { port } = await start();
    const tab1 = await connect(port);
    const tab2 = await connect(port);
    tab1.send({ t: "call.start", agentId: "alpha", clientId: "m-1" });
    const { callId } = await tab1.find((f) => f.t === "ack");
    tab2.send({ t: "call.accept", callId });
    assert.deepEqual(await tab1.find((f) => f.t === "call.moved"), { t: "call.moved", callId });
    assert.equal(tab2.frames.some((f) => f.t === "call.moved"), false);
    tab1.close();
    await waitFor(() => app.hub.clients.size === 1);
    assert.deepEqual(app.stub.gone, []);
    app.hub.sendAudio(callId, { t: "call.audio", callId, seq: 1, mime: "audio/mpeg" }, Buffer.from("x"));
    await waitFor(() => tab2.binary.length === 1);
    tab2.close();
    await waitFor(() => app.stub.gone.includes(callId));
  });

  test("with the real CallManager a call whose socket closed ends after the grace period unless it is re-bound", async () => {
    const { port } = await start({ overrides: { calls: (deps) => new CallManager({ ...deps, orphanTimeoutMs: 200, fillerDelayMs: 60_000 }) } });
    const first = await connect(port);
    first.send({ t: "call.start", agentId: "alpha", clientId: "o-1" });
    const { callId } = await first.find((f) => f.t === "ack");
    first.close();
    await pause(80);
    const again = await connect(port);
    again.send({ t: "call.start", agentId: "alpha", clientId: "o-1" });
    assert.equal((await again.find((f) => f.t === "ack")).callId, callId);
    await pause(400);
    const status = () => (app.calls.get(callId) as CallView | null)?.status;
    assert.equal(status(), "active", "re-bound within the grace period");
    again.close();
    await waitFor(() => status() === "ended", 3000);
    assert.equal(app.store.findCall(callId)!.body.status, "ended");
  });
});

describe("WebSocket frames of the iPhone app", () => {
  let app: TestApp;
  const clients: Client[] = [];
  afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    await app?.cleanup();
  });

  let port = 0;
  async function open(): Promise<Client> {
    if (!port || !app.server.listening) port = await app.listen();
    const c = new Client(port);
    clients.push(c);
    await c.open();
    await c.find((f) => f.t === "snapshot");
    return c;
  }

  const A = "a".repeat(64);
  const B = "b".repeat(64);
  const V = "c".repeat(64);

  test("device.register upserts by deviceId, keeps tokens it does not carry, and moves a token held by another device", async () => {
    app = makeApp();
    const c = await open();
    c.send({ t: "device.register", deviceId: "phone-1", platform: "ios", env: "sandbox", bundleId: "dev.aiadevs.crew", apnsToken: A.toUpperCase(), voipToken: V, appVersion: "1.0 (3)" });
    await waitFor(() => app.store.device("phone-1"));
    const first = app.store.device("phone-1")!;
    assert.equal(first.apnsToken, A);
    assert.equal(first.voipToken, V);
    assert.equal(first.env, "sandbox");
    assert.equal(first.appVersion, "1.0 (3)");
    assert.ok(first.createdAt && first.updatedAt);
    c.send({ t: "device.register", deviceId: "phone-1", platform: "ios", env: "production", bundleId: "dev.aiadevs.crew" });
    await waitFor(() => app.store.device("phone-1")!.env === "production");
    assert.equal(app.store.device("phone-1")!.apnsToken, A);
    assert.equal(app.store.device("phone-1")!.voipToken, V);
    c.send({ t: "device.register", deviceId: "phone-2", platform: "ios", env: "sandbox", bundleId: "dev.aiadevs.crew", apnsToken: A });
    await waitFor(() => app.store.device("phone-2"));
    assert.equal(app.store.device("phone-1")!.apnsToken, null);
    assert.equal(app.store.device("phone-1")!.voipToken, V);
    assert.equal(app.store.device("phone-2")!.apnsToken, A);
    c.send({ t: "device.register", deviceId: "phone-3", platform: "ios", env: "sandbox", bundleId: "dev.aiadevs.crew" });
    await waitFor(() => app.store.device("phone-3"));
    assert.equal(app.store.device("phone-3")!.apnsToken, null);
    assert.equal(app.store.devices().length, 3);
    const logged = app.store.events("device-registered");
    assert.equal(logged.length, 4);
    assert.equal(JSON.stringify(logged).includes(A), false);
  });

  test("device.register carries the Live Activity start token and whether Live Activities are on; a frame without them keeps them, the token moves like the others, bad values are refused", async () => {
    app = makeApp();
    const c = await open();
    const frame = { t: "device.register", platform: "ios", env: "production", bundleId: "dev.aiadevs.crew" };
    c.send({ ...frame, deviceId: "phone-1", apnsToken: A, liveActivityToken: B.toUpperCase(), liveActivities: true });
    await waitFor(() => app.store.device("phone-1"));
    assert.deepEqual([app.store.device("phone-1")!.liveActivityToken, app.store.device("phone-1")!.liveActivities], [B, true]);
    c.send({ ...frame, deviceId: "phone-1", liveActivities: false });
    await waitFor(() => app.store.device("phone-1")!.liveActivities === false);
    assert.equal(app.store.device("phone-1")!.liveActivityToken, B);
    c.send({ ...frame, deviceId: "phone-1" });
    await waitFor(() => app.store.events("device-registered").length === 3);
    assert.deepEqual([app.store.device("phone-1")!.liveActivityToken, app.store.device("phone-1")!.liveActivities], [B, false]);
    c.send({ ...frame, deviceId: "phone-2", liveActivityToken: B });
    await waitFor(() => app.store.device("phone-2"));
    assert.deepEqual([app.store.device("phone-1")!.liveActivityToken, app.store.device("phone-1")!.apnsToken], [null, A]);
    assert.deepEqual([app.store.device("phone-2")!.liveActivityToken, app.store.device("phone-2")!.liveActivities], [B, null]);
    const logged = app.store.events("device-registered").reverse().map((event) => event.detail as { liveActivity: boolean; liveActivities: boolean | null });
    assert.deepEqual(logged.map((detail) => [detail.liveActivity, detail.liveActivities]), [[true, true], [true, false], [true, false], [true, null]]);
    assert.equal(JSON.stringify(logged).includes(B), false);
    c.send({ ...frame, deviceId: "bad-1", liveActivityToken: "not-hex-token-zz" });
    c.send({ ...frame, deviceId: "bad-2", liveActivities: "yes" });
    c.send({ ...frame, deviceId: "after" });
    await waitFor(() => app.store.device("after"));
    assert.deepEqual([app.store.device("bad-1"), app.store.device("bad-2")], [null, null]);
    assert.equal(app.store.events("ws-rejected").length, 2);
  });

  test("bad device.register frames are ignored and the socket stays usable", async () => {
    app = makeApp();
    const c = await open();
    const good = { t: "device.register", deviceId: "p", platform: "ios", env: "sandbox", bundleId: "dev.aiadevs.crew" };
    const bad = [
      { ...good, deviceId: "" },
      { ...good, deviceId: 5 },
      { ...good, platform: "android" },
      { ...good, env: "staging" },
      { ...good, bundleId: "" },
      { ...good, apnsToken: "not-hex-token-zz" },
      { ...good, apnsToken: "abc" },
      { ...good, voipToken: 1234 },
      { ...good, appVersion: 7 },
    ];
    for (const frame of bad) c.send(frame);
    c.send({ t: "read", agentId: "alpha" });
    c.send({ ...good, deviceId: "after" });
    await waitFor(() => app.store.device("after"));
    assert.deepEqual(app.store.devices().map((d) => d.deviceId), ["after"]);
    assert.equal(app.store.events("ws-rejected").filter((e) => (e.detail as { frame: string }).frame === "device.register").length, bad.length);
    assert.equal(c.closed, false);
  });

  test("presence is kept per socket, validated, and cleared when the socket closes", async () => {
    app = makeApp();
    const one = await open();
    const two = await open();
    one.send({ t: "presence", visible: true, agentId: "alpha" });
    two.send({ t: "presence", visible: false, agentId: null });
    await waitFor(() => app.hub.presences().length === 2);
    assert.deepEqual(app.hub.presences().sort((a, b) => Number(b.visible) - Number(a.visible)), [
      { visible: true, agentId: "alpha" },
      { visible: false, agentId: null },
    ]);
    two.send({ t: "presence", visible: "yes", agentId: null });
    two.send({ t: "presence", visible: true, agentId: 5 });
    one.send({ t: "presence", visible: false, agentId: "beta" });
    await waitFor(() => app.hub.presences().some((p) => p.agentId === "beta"));
    assert.equal(app.hub.presences().filter((p) => p.visible).length, 0);
    one.close();
    await waitFor(() => app.hub.presences().length === 1);
    assert.deepEqual(app.hub.presences(), [{ visible: false, agentId: null }]);
  });

  test("every frame from a socket, a pong too, records when it was last heard from; a socket that sent device.register is an ios client", async () => {
    app = makeApp();
    const start = app.clock.ms;
    const web = await open();
    const phone = await open();
    phone.send({ t: "device.register", deviceId: "phone-1", platform: "ios", env: "production", bundleId: "dev.aiadevs.crew" });
    phone.send({ t: "presence", visible: true, agentId: "alpha" });
    await waitFor(() => app.hub.presences().length === 1);
    assert.deepEqual(app.hub.clientStates(), [
      { kind: "web", heardAt: start, presence: null },
      { kind: "ios", heardAt: start, presence: { visible: true, agentId: "alpha" } },
    ]);
    app.clock.advance(10_000);
    web.send({ t: "pong" });
    await waitFor(() => app.hub.clientStates()[0]!.heardAt === start + 10_000);
    app.clock.advance(5_000);
    web.send({ t: "alive" });
    phone.send({ t: "read", agentId: "alpha" });
    await waitFor(() => app.hub.clientStates()[1]!.heardAt === start + 15_000);
    assert.equal(app.hub.clientStates()[0]!.heardAt, start + 10_000);
    phone.close();
    await waitFor(() => app.hub.clients.size === 1);
    assert.deepEqual(app.hub.clientStates(), [{ kind: "web", heardAt: start + 10_000, presence: null }]);
    assert.equal(app.hub.ios.size + app.hub.heardAt.size, 1);
  });

  test("a native client without an Origin header can connect", async () => {
    app = makeApp();
    const port = await app.listen();
    const { WebSocket: NodeWs } = await import("ws");
    const socket = new NodeWs(`ws://127.0.0.1:${port}/ws`);
    const first = await new Promise<string>((resolve, reject) => {
      socket.once("message", (data) => resolve(String(data)));
      socket.once("error", reject);
    });
    assert.equal(JSON.parse(first).t, "snapshot");
    socket.close();
  });
});

describe("to-do frames", () => {
  test("parse folds and checks the title, needs a t-id, and todo.set needs done or a title", () => {
    assert.deepEqual(parseTodoAdd({ title: " Купить \n молоко " }), { title: "Купить молоко" });
    assert.deepEqual(parseTodoAdd({ title: "x".repeat(200) }), { title: "x".repeat(200) });
    for (const bad of [{}, { title: "" }, { title: " \t " }, { title: 5 }, { title: "x".repeat(201) }]) assert.equal(parseTodoAdd(bad), null, JSON.stringify(bad));
    assert.deepEqual(parseTodoSet({ id: "t3", done: true }), { id: "t3", change: { done: true } });
    assert.deepEqual(parseTodoSet({ id: "t3", title: " New  name " }), { id: "t3", change: { title: "New name" } });
    assert.deepEqual(parseTodoSet({ id: "t3", done: false, title: "x" }), { id: "t3", change: { done: false, title: "x" } });
    assert.deepEqual(parseTodoSet({ id: "t3", done: null, title: "x" }), { id: "t3", change: { title: "x" } });
    for (const bad of [{ id: "t3" }, { id: "t3", done: null }, { id: "3", done: true }, { id: "t", done: true }, { id: 3, done: true }, { id: "t3", done: 1 }, { id: "t3", title: " " }, { id: "t3", done: true, title: "x".repeat(201) }]) {
      assert.equal(parseTodoSet(bad), null, JSON.stringify(bad));
    }
    assert.deepEqual(parseTodoRemove({ id: "t12" }), { id: "t12" });
    for (const bad of [{}, { id: "12" }, { id: "a12" }, { id: "t12 " }]) assert.equal(parseTodoRemove(bad), null, JSON.stringify(bad));
  });
});
