import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { MODEL_SLUGS } from "../server/agents.ts";
import { MODEL_NOT_SENT, parseInstances } from "../server/t3/types.ts";
import type { Voice } from "../server/voice/voices.ts";
import { boot, makeApp, type TestApp } from "./helpers.ts";

const voices: Voice[] = ["one", "two", "three"].map((id) => ({
  id, name: `Voice ${id}`, gender: "neutral", description: "", samples: { en: "/private/example.mp3" },
}));
let app: TestApp;

afterEach(async () => { await app.cleanup(); });

async function open() {
  const threads = await boot(app);
  const port = await app.listen();
  const request = async (thread: string, command: string, body: object = {}, token = app.token) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/cli/${command}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-crew-thread": thread, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json() as Record<string, unknown>;
    assert.doesNotMatch(JSON.stringify(data), /private|sensitive/);
    return { status: response.status, data };
  };
  return { ...threads, request };
}

test("self-service applies to one current context and never accepts a caller-supplied target or grant", async () => {
  app = makeApp({ overrides: { voices } });
  const { alpha, beta, request } = await open();
  const previous = app.agents.voiceId("alpha");
  const target = voices.find((voice) => voice.id !== previous)!.id;
  assert.equal((await request(alpha, "voice")).data.allowSelfChanges, false);
  assert.equal((await request(alpha, "model", { model: "fable" }, "wrong")).status, 401);
  assert.equal((await request(alpha, "voice", { voiceId: target, allowSelfChanges: true })).status, 400);
  assert.equal((await request(alpha, "voice", { voiceId: target })).status, 403);
  app.agents.setAllowSelfChanges("alpha", true);
  assert.equal((await request(beta, "model", { model: "fable" })).status, 403);
  assert.equal((await request(alpha, "model", { model: "fable", agentId: "beta" })).status, 400);
  assert.equal((await request(alpha, "model", { model: "fable", provider: "codex" })).status, 400);
  assert.equal((await request(alpha, "voice", { voiceId: "sensitive" })).status, 400);
  for (const model of ["__proto__", "constructor", "sensitive", ["opus"], null]) {
    assert.equal((await request(alpha, "model", { model })).status, 400);
  }
  assert.equal(app.agents.voiceId("alpha"), previous);
  assert.equal(app.agents.row("alpha").model, null);
  assert.equal(app.agents.row("beta").model, null);
  assert.equal((await request(alpha, "voice", { voiceId: target })).data.voiceId, target);
  assert.equal((await request(alpha, "model", { model: "fable" })).data.model, MODEL_SLUGS.fable);
  const { data: models } = await request(alpha, "model");
  assert.equal(models.current, MODEL_SLUGS.opus);
  assert.equal(models.model, MODEL_SLUGS.fable);
  assert.deepEqual(models.choices, Object.values(MODEL_SLUGS));
  assert.deepEqual(app.fake.selectionSets, []);
  await app.agents.sendToAgent("alpha", "New turn", "other");
  assert.equal(app.fake.selections.at(-1)?.modelSelection?.model, MODEL_SLUGS.fable);
  const { fx, fake } = app;
  await app.stop();
  app = makeApp({ fx, fake, overrides: { voices } });
  assert.equal(app.agents.voiceId("alpha"), target);
  assert.equal(app.agents.allowSelfChanges("alpha"), true);
  assert.equal(app.agents.allowSelfChanges("beta"), false);
});

test("retired, archived and unverified threads cannot change the active bird", async () => {
  app = makeApp({ overrides: { voices } });
  const { alpha, request } = await open();
  app.agents.setAllowSelfChanges("alpha", true);
  const old = app.fake.createThread({ title: "Former context" });
  app.store.addAgentThread(old, "alpha", "old");
  const change = (thread: string) => request(thread, "model", { model: "fable" });
  assert.equal((await change(old)).status, 403);
  assert.equal((await change(app.fake.createThread({ title: "Unrelated" }))).status, 403);
  app.store.updateAgent("alpha", { stale: 1 });
  assert.equal((await change(alpha)).status, 403);
  app.store.updateAgent("alpha", { stale: 0 });
  app.fake.dbError = "sensitive";
  assert.equal((await change(alpha)).status, 503);
  app.fake.dbError = null;
  await app.fake.archive(alpha);
  assert.equal((await change(alpha)).status, 409);
  assert.equal(app.agents.row("alpha").model, null);
});

test("a linked copy can choose a local voice and cannot change or leak its T3 selection", async () => {
  app = makeApp({ overrides: { voices } });
  const { request } = await open();
  const source = app.fake.createThread({ projectRoot: app.fx.dir, title: "Work" });
  await app.fake.send(source, "Start");
  app.fake.reply(source, "Ready");
  const { agentId } = await app.roster.voiceChatFor("alpha", source);
  const fork = app.agents.row(agentId).current_thread_id!;
  await app.fake.setSelection(fork, { instanceId: "codex", model: "/private/model" });
  app.agents.setAllowSelfChanges(agentId, true);
  const { data } = await request(fork, "model");
  assert.deepEqual(data.choices, []);
  assert.equal(data.current, null);
  assert.equal(data.model, null);
  assert.equal((await request(fork, "model", { model: "opus" })).status, 409);
  const target = voices.find(({ id }) => id !== app.agents.voiceId(agentId))!.id;
  assert.equal((await request(fork, "voice", { voiceId: target })).status, 200);
  assert.equal(app.agents.voiceId(agentId), target);
  assert.equal(app.fake.thread(fork)?.selection?.model, "/private/model");
});

test("model changes require a supported route, including the active fallback provider", async () => {
  app = makeApp({ env: { CREW_PROVIDER: "missing", CREW_PROVIDER_FALLBACK: "claudeAgent" } });
  const { alpha } = await boot(app);
  assert.equal(app.fake.ranOn(alpha), "claudeAgent");
  assert.deepEqual(app.agents.modelChoices("alpha"), Object.values(MODEL_SLUGS));
  app.agents.setModel("alpha", "fable");
  const instance = { id: "claudeAgent", driver: "claudeAgent", name: "Example", home: null };
  for (const instances of [null, [], [{ ...instance, driver: "codex" }], [{ ...instance, enabled: false }]]) {
    app.fake.instanceList = instances;
    assert.deepEqual(app.agents.modelChoices("alpha"), []);
    assert.throws(() => app.agents.setModel("alpha", "opus"), /verify/);
    assert.equal(app.agents.row("alpha").model, MODEL_SLUGS.fable);
  }
});

test("both owner and bird respect project restrictions and hidden models", async () => {
  app = makeApp();
  const { alpha, request } = await open();
  const project = app.fake.thread(alpha)!.projectId;
  const instances = app.fake.instances.bind(app.fake);
  app.fake.instances = (id) => id === project
    ? instances()!.map((item) => ({ ...item, hiddenModels: [MODEL_SLUGS.fable] }))
    : instances();
  assert.deepEqual(app.agents.modelChoices("alpha"), [MODEL_SLUGS.opus]);
  assert.deepEqual(app.agents.modelChoices("beta"), Object.values(MODEL_SLUGS));
  assert.throws(() => app.agents.setModel("alpha", MODEL_SLUGS.fable), /verify/);
  app.agents.setAllowSelfChanges("alpha", true);
  assert.equal((await request(alpha, "model", { model: "fable" })).status, 409);
  assert.equal(app.agents.row("alpha").model, null);
});

test("after a limit, the active bird and its next context skip disabled and model-hidden fallbacks", async () => {
  app = makeApp({ env: { CREW_PROVIDER_FALLBACK: "disabled,hidden,available" } });
  const { projectId } = await app.fake.addProject(app.agents.config("alpha").projectRoot, "Example");
  for (const id of ["disabled", "hidden", "available"]) {
    app.fake.instanceList!.push({ id, driver: "claudeAgent", name: id, home: `${app.fx.dir}/${id}` });
  }
  const { alpha } = await boot(app);
  app.agents.setModel("alpha", "fable");
  const instances = app.fake.instances.bind(app.fake);
  app.fake.instances = (id, includeDisabled) => id !== projectId ? instances(id, includeDisabled) : instances(id, true)!.map(item => {
    if (item.id === "disabled") return { ...item, enabled: false };
    if (item.id === "hidden") return { ...item, hiddenModels: [MODEL_SLUGS.fable] };
    return item;
  });
  assert.deepEqual(app.agents.eligibleInstances("alpha", "agent"), ["claudeAgent", "available"]);
  await app.actions.andreiText("alpha", "Start");
  app.fake.hitLimit(alpha, new Date(app.clock.ms + 3600000).toISOString());
  await app.supervisor.poll();
  const next = app.agents.row("alpha").current_thread_id!;
  assert.notEqual(next, alpha);
  assert.equal(app.fake.thread(next)?.selection?.instanceId, "available");
  assert.equal(app.fake.thread(next)?.selection?.model, MODEL_SLUGS.fable);
  assert.deepEqual(app.fake.selectionSets, []);
});

test("a saved model that becomes unavailable stays queued with a clear error until a valid selection is available", async () => {
  app = makeApp();
  const { alpha } = await boot(app);
  app.agents.setModel("alpha", "fable");
  app.fake.instanceList = app.fake.instances()!.map(item => ({ ...item, hiddenModels: [MODEL_SLUGS.fable] }));
  const before = app.fake.selections.length;
  await app.actions.andreiText("alpha", "Pending");
  assert.equal(app.fake.selections.length, before);
  assert.equal(app.store.outboxSize("alpha"), 1);
  assert.ok(app.hub.bannerFrame().text?.includes(MODEL_NOT_SENT));
  assert.equal(app.agents.row("alpha").model, MODEL_SLUGS.fable);
  app.agents.setModel("alpha", "opus");
  await app.agents.kick("alpha", true);
  assert.equal(app.fake.thread(alpha)?.selection?.model, MODEL_SLUGS.opus);
  assert.equal(app.store.outboxSize("alpha"), 0);
  assert.equal(app.hub.bannerFrame().text, "");
});

test("a new context cannot start with a disabled provider or unverifiable saved model", async () => {
  app = makeApp();
  app.agents.setModel("alpha", "fable");
  const provider = app.fake.instances()!.find(item => item.id === "claudeAgent")!;
  app.fake.instanceList = [{ ...provider, enabled: false }];
  await app.actions.andreiText("alpha", "Pending");
  assert.ok(app.hub.bannerFrame().text?.includes(MODEL_NOT_SENT));
  app.fake.instanceList = null;
  await app.agents.kick("alpha", true);
  assert.equal(app.fake.calls.some(call => call.kind === "start"), false);
  assert.equal(app.store.outboxSize("alpha"), 1);
  app.fake.instanceList = [{ ...provider, enabled: true }];
  await app.agents.kick("alpha", true);
  assert.equal(app.fake.thread(app.agents.row("alpha").current_thread_id!)?.selection?.model, MODEL_SLUGS.fable);
  assert.equal(app.hub.bannerFrame().text, "");
});

test("the implicit default still works on older hosts with no provider inventory", async () => {
  app = makeApp();
  app.fake.instanceList = null;
  const { alpha } = await boot(app);
  assert.deepEqual(app.agents.modelChoices("alpha"), []);
  await app.actions.andreiText("alpha", "Ready");
  assert.equal(app.fake.thread(alpha)?.selection?.model, MODEL_SLUGS.opus);
  assert.equal(app.store.outboxSize("alpha"), 0);
});

test("an unknown project never inherits another project's enabling override", async () => {
  app = makeApp();
  const settings = {
    providerInstances: { claudeAgent: { enabled: false } },
    projectSettingsOverrides: { elsewhere: { providerInstances: { claudeAgent: { enabled: true } } } },
  };
  app.fake.instances = (id, all) => parseInstances(settings, value => value, id, all);
  assert.deepEqual(app.agents.eligibleInstances("alpha", "agent"), []);
  assert.deepEqual(app.agents.modelChoices("alpha"), []);
  await app.actions.andreiText("alpha", "Pending");
  assert.ok(app.hub.bannerFrame().text?.includes(MODEL_NOT_SENT));
  assert.equal(app.fake.calls.some(call => call.kind === "start"), false);
});
