import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";
import WebSocket from "ws";
import { MODEL_SLUGS } from "../server/agents.ts";
import type { SubscriptionResult } from "../server/subscriptions.ts";
import { RealT3 } from "../server/t3/real.ts";
import { FAKE_CLAUDE_CREDENTIALS, fakeUsageFetch } from "../server/usage.ts";
import { boot, makeApp, startSub, tempDir, type TestApp, waitFor } from "./helpers.ts";

let app: TestApp;
const clients: WebSocket[] = [];
afterEach(async () => {
  for (const socket of clients.splice(0)) socket.close();
  await app?.cleanup();
});

async function connect(port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  clients.push(socket);
  const frames: (SubscriptionResult & { t: string; nonce?: string })[] = [];
  socket.on("message", data => frames.push(JSON.parse(data.toString())));
  await waitFor(() => frames.some(frame => frame.t === "snapshot"));
  assert.ok(frames.every(frame => !("accounts" in frame)));
  let sequence = 0;
  async function request(edit?: object, refresh = false) {
    const nonce = String(++sequence);
    socket.send(JSON.stringify(edit ? { t: "subscriptions.set", nonce, ...edit } : { t: "subscriptions.get", nonce, refresh }));
    return waitFor(() => frames.find(frame => frame.t === "subscriptions.result" && frame.nonce === nonce));
  }
  async function success(edit?: object, refresh = false) {
    const result = await request(edit, refresh);
    assert.ok(result.ok, JSON.stringify(result));
    return result;
  }
  return { frames, success, request };
}

test("owner edits are scoped, confirmed, and rejected on another device's stale revision", async () => {
  app = makeApp({ env: { CREW_USAGE: "fake" } });
  const { alpha } = await boot(app);
  const port = await app.listen();
  const first = await connect(port);
  const second = await connect(port);
  const data = await first.success(undefined, true);
  const bird = data.birds.find(b => b.agentId === "alpha")!;
  assert.equal(bird.allowSelfChanges, false);
  assert.equal(bird.instanceId, "claudeAgent");
  assert.equal(bird.model, MODEL_SLUGS.opus);
  assert.deepEqual(bird.modelChoices, Object.values(MODEL_SLUGS));
  const edit = { agentId: bird.agentId, revision: bird.revision };
  const changed = await first.success({ ...edit, model: MODEL_SLUGS.fable });
  const selected = changed.birds.find(b => b.agentId === "alpha")!;
  assert.equal(selected.model, MODEL_SLUGS.opus);
  assert.equal(selected.nextModel, MODEL_SLUGS.fable);
  assert.notEqual(selected.revision, bird.revision);
  await waitFor(() => second.frames.some(frame => frame.t === "subscriptions.changed"));
  assert.ok(!second.frames.some(frame => frame.t === "subscriptions.result"));
  const stale = await second.request({ ...edit, allowSelfChanges: true });
  assert.ok(!stale.ok && /refresh/i.test(stale.error));
  assert.equal(app.agents.allowSelfChanges("alpha"), false);
  const current = { ...edit, revision: selected.revision };
  for (const invalid of [
    { model: "constructor" }, { voiceId: "not-in-the-catalog" }, { allowSelfChanges: "true" },
    { allowSelfChanges: true, model: MODEL_SLUGS.opus }, { model: MODEL_SLUGS.opus, provider: "codex" },
    { agentId: "beta", allowSelfChanges: true }, { agentId: "unknown", voiceId: "bad" }, { revision: "", allowSelfChanges: true },
  ]) assert.equal((await first.request({ ...current, ...invalid })).ok, false);
  assert.equal(app.agents.allowSelfChanges("beta"), false);
  const voice = data.voices.find(v => v.id !== bird.voiceId)!;
  const voiced = await first.success({ ...current, voiceId: voice.id });
  assert.equal(voiced.birds.find(b => b.agentId === "alpha")!.voiceId, voice.id);
  assert.deepEqual(voiced.birds.find(b => b.agentId === "beta"), data.birds.find(b => b.agentId === "beta"));
  await app.agents.sendToAgent("alpha", "Next turn", "other");
  assert.equal(app.fake.thread(alpha)?.selection?.model, MODEL_SLUGS.fable);
  assert.equal((await first.success()).birds.find(b => b.agentId === "alpha")!.model, MODEL_SLUGS.fable);
  assert.deepEqual(app.fake.selectionSets, []);
});

test("shared subscriptions combine Crew primary, fallback, sub-agent and T3 project routes without exposing paths", async () => {
  app = makeApp({
    env: { CREW_USAGE: "fake" },
    agents: ([a, b]) => [{ ...a, provider: ["owl", "backup"], subProvider: "owl" }, b],
  });
  const home = join(app.fx.dir, "private-profile");
  app.fake.instanceList!.push(
    { id: "owl", driver: "claudeAgent", name: "Owl", home: null },
    { id: "backup", driver: "claudeAgent", name: "Backup", home },
    { id: "spare", driver: "claudeAgent", name: "Spare", home },
    { id: "extra", driver: "claudeAgent", name: "Extra", home: join(app.fx.dir, "extra") },
  );
  app.t3.projectRoutes = () => [{ root: "/private/test", name: "Sandbox", instanceId: "spare" }];
  await boot(app);
  await startSub(app, "beta", { title: "Work", brief: "Local check", instance: "extra", noWorktree: true });
  const client = await connect(await app.listen());
  const data = await client.success(undefined, true);
  const account = (id: string) => data.accounts.find(a => a.instances.some(i => i.id === id))!;
  assert.equal(account("owl"), account("claudeAgent"));
  assert.equal(account("backup"), account("spare"));
  assert.notEqual(account("backup"), account("owl"));
  assert.deepEqual(account("owl").projects, ["Alpha", "Beta"]);
  assert.deepEqual(account("spare").projects, ["Alpha", "Sandbox"]);
  assert.deepEqual(account("extra").projects, ["Beta"]);
  assert.deepEqual(account("spare").routes, [{ agentId: "alpha", role: "fallback" }]);
  assert.deepEqual(account("extra").routes, [{ agentId: "beta", role: "sub" }]);
  assert.equal(account("owl").limits[0]?.usedPercent, 18.6);
  assert.ok(account("backup").limits[0]?.resetsAt);
  assert.equal(account("codex").status, "unavailable");
  assert.ok(!JSON.stringify(data).includes(app.fx.dir));
  assert.ok(!JSON.stringify(data).includes("/private"));
  app.t3.projectRoutes = () => { throw new Error("do not send database details"); };
  const partial = await client.success();
  assert.match(partial.projectsError!, /unavailable/i);
  assert.ok(!JSON.stringify(partial).includes("database details"));
});

test("linked copies report their T3 selection and stay read-only for models even when usage is off", async () => {
  app = makeApp();
  const thread = app.fake.createThread({ projectRoot: app.fx.dir, title: "Linked" });
  await app.fake.setSelection(thread, { instanceId: "claudeAgent", model: MODEL_SLUGS.opus });
  await app.fake.send(thread, "Test");
  app.fake.reply(thread, "Ready");
  const { agentId } = await app.roster.voiceChatFor("alpha", thread);
  const fork = app.agents.row(agentId).current_thread_id!;
  await app.fake.setSelection(fork, { instanceId: "codex", model: "example" });
  const client = await connect(await app.listen());
  const data = await client.success();
  const bird = data.birds.find(b => b.agentId === agentId)!;
  assert.equal(bird.instanceId, "codex");
  assert.equal(bird.model, "example");
  assert.equal(bird.nextModel, null);
  assert.deepEqual(bird.modelChoices, []);
  assert.ok(!data.accounts.some(a => a.status === "current"));
  assert.equal((await client.request({ agentId, revision: bird.revision, model: MODEL_SLUGS.opus })).ok, false);
  app.fake.dbError = "private failure";
  const offline = await client.success();
  const missing = offline.birds.find(b => b.agentId === agentId)!;
  assert.equal(missing.model, null);
  assert.equal(missing.instanceId, null);
  assert.ok(!JSON.stringify(offline).includes("private failure"));
});

test("T3 project defaults honor settings migration, overrides and open selections", async () => {
  const dir = tempDir();
  const file = join(dir, "projects.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE projection_projects (project_id TEXT, title TEXT, workspace_root TEXT, default_model_selection_json TEXT, deleted_at TEXT, created_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads (project_id TEXT, archived_at TEXT, deleted_at TEXT, payload_json TEXT);
    INSERT INTO projection_projects VALUES ('p','Sandbox','/test','{"instanceId":"primary","model":"standard"}',NULL,'a'),
      ('old','Old','/old','{"instanceId":"gone","model":"standard"}','deleted','b');
    INSERT INTO orchestration_v2_projection_threads VALUES
      ('p', NULL,NULL,'{"modelSelection":{"instanceId":"other","model":"sample"}}'),
      ('p', NULL,NULL,'{"modelSelection":{"instanceId":"other","model":"sample"}}'),
      ('p', 'archived',NULL,'{"modelSelection":{"instanceId":"gone"}}'),
      ('p', NULL,'deleted','{"modelSelection":{"instanceId":"gone"}}'),
      ('old',NULL,NULL,'{"modelSelection":{"instanceId":"gone"}}');
  `);
  db.close();
  const t3 = new RealT3({ db: file, bin: null });
  const primary = { instanceId: "primary", model: "standard" };
  const secondary = { instanceId: "codex", model: "other" };
  const check = (settings: object, selected: typeof primary | null) => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ providerInstances: { primary: { driver: "claudeAgent" } }, ...settings }));
    assert.deepEqual(t3.defaultSelection("/test"), selected);
    assert.deepEqual(t3.projectRoutes(), [
      { root: "/test", name: "Sandbox", ...(selected ?? { instanceId: null, model: null }) },
      { root: "/test", name: "Sandbox", instanceId: "other", model: "sample" },
    ]);
  };
  try {
    check({}, primary);
    check({ projectSettingsFolded: true }, null);
    check({ projectSettingsFolded: true, defaultModelSelection: secondary }, secondary);
    check({ projectSettingsOverrides: { p: { defaultModelSelection: secondary } } }, secondary);
    check({ projectSettingsOverrides: { p: { defaultModelSelection: null } } }, null);
    check({ defaultModelSelection: secondary, projectSettingsOverrides: { p: { defaultModelSelection: null } } }, null);
    check({ projectSettingsOverrides: { p: { providerInstances: { primary: { enabled: false } } } } }, null);
  } finally {
    await t3.close();
  }
});

test("shared projects retain their title, redacted instance routes and eligible proxy accounts", async () => {
  const rawId = "provider".repeat(7);
  app = makeApp({
    env: { CREW_USAGE: "on" },
    agents: ([a, b]) => [{ ...a, provider: rawId }, { ...b, projectRoot: a.projectRoot }],
    overrides: { usageFetch: fakeUsageFetch(Date.now), readCredentials: () => FAKE_CLAUDE_CREDENTIALS },
  });
  const root = app.agents.config("alpha").projectRoot;
  app.fake.instanceList!.push({ id: rawId, name: "Studio", driver: "claudeAgent", home: null });
  app.t3.projectRoutes = () => [{ root, name: "Repository", instanceId: rawId, model: MODEL_SLUGS.opus }];
  const endpoint = "https://internal.example.invalid";
  const usageLimits = { checkedAt: app.clock.now().toISOString(), windows: [{ label: "Session", usedPercent: 41 }] };
  app.t3.cachedProviderUsage = async () => ({
    providers: [{ instanceId: rawId, enabled: true, driver: "claudeAgent", auth: { endpoint, label: "Studio" }, usageLimits }],
    sources: [{
      kind: "cliproxy", origin: endpoint, label: "Pool",
      accounts: [
        { driver: "claudeAgent", models: [MODEL_SLUGS.opus], plan: "Plan A", usageLimits },
        { driver: "claudeAgent", models: [MODEL_SLUGS.fable], plan: "Plan B", usageLimits },
      ],
    }],
  });
  await boot(app);
  const client = await connect(await app.listen());
  const view = await client.success();
  const alpha = view.birds.find(b => b.agentId === "alpha")!;
  assert.ok(view.birds.every(b => b.project === "Repository"));
  assert.match(alpha.instanceId!, /^~/);
  const plan = (name: string) => view.accounts.find(a => a.plan === name)!;
  assert.equal(alpha.instanceId, plan("Studio").instances[0].id);
  assert.deepEqual(plan("Studio").projects, ["Repository"]);
  assert.deepEqual(plan("Plan A").projects, ["Repository"]);
  assert.deepEqual(plan("Plan A").routes, [{ agentId: "alpha", role: "proxy" }]);
  assert.deepEqual(plan("Plan B").projects, []);
  assert.deepEqual(plan("Plan B").routes, []);
  assert.ok(!JSON.stringify(view).includes(rawId));
  assert.doesNotMatch(JSON.stringify(view), /internal\.example|endpoint|\bmodels\b/);
});

test("the next account reflects an eligible fallback even if the primary now hides the chosen model", async () => {
  app = makeApp({ env: { CREW_PROVIDER_FALLBACK: "backup" } });
  app.fake.instanceList!.push({ id: "backup", driver: "claudeAgent", name: "Backup", home: join(app.fx.dir, "backup") });
  const { alpha } = await boot(app);
  app.agents.setModel("alpha", "fable");
  app.fake.instanceList = app.fake.instances()!.map(item => item.id === "claudeAgent" ? { ...item, hiddenModels: [MODEL_SLUGS.fable] } : item);
  const client = await connect(await app.listen());
  const view = await client.success();
  const bird = view.birds.find(b => b.agentId === "alpha")!;
  assert.equal(bird.instanceId, "claudeAgent");
  assert.equal(bird.nextModel, MODEL_SLUGS.fable);
  assert.ok(!bird.modelChoices.includes(MODEL_SLUGS.fable));
  assert.equal(bird.nextInstanceId, "backup");
  const routes = view.accounts.find(a => a.instances.some(i => i.id === "backup"))!.routes;
  assert.deepEqual(routes.filter(r => r.agentId === "alpha"), [{ agentId: "alpha", role: "next" }]);
  await app.actions.andreiText("alpha", "Continue");
  const next = app.agents.row("alpha").current_thread_id!;
  assert.notEqual(next, alpha);
  assert.equal(app.fake.thread(next)?.selection?.instanceId, bird.nextInstanceId);
  assert.equal(app.fake.thread(next)?.selection?.model, bird.nextModel);
});

test("qualified model limits and proxy routes match internally without disclosing raw values", async () => {
  app = makeApp({
    env: { CREW_USAGE: "on" },
    overrides: { usageFetch: fakeUsageFetch(Date.now), readCredentials: () => FAKE_CLAUDE_CREDENTIALS },
  });
  const { alpha } = await boot(app);
  const model = "openai/gpt-sample";
  const endpoint = "https://pool.invalid";
  const usageLimits = {
    checkedAt: app.clock.now().toISOString(),
    windows: [
      { label: "Week", usedPercent: 6, modelIds: [model] },
      { label: "Session", usedPercent: 2, modelIds: ["/private/model", "openai/sk-test"] },
    ],
  };
  app.t3.cachedProviderUsage = async () => ({
    providers: [{ instanceId: "proxy", driver: "opencode", enabled: true, auth: { endpoint }, usageLimits }],
    sources: [{ kind: "cliproxy", origin: endpoint, accounts: [{ driver: "opencode", models: [model], plan: "Example", usageLimits }] }],
  });
  await app.fake.setSelection(alpha, { instanceId: "proxy", model });
  const client = await connect(await app.listen());
  const read = async () => {
    const data = await client.success();
    const account = data.accounts.find(a => a.plan === "Example")!;
    assert.equal(account.limits[0].scope, model);
    assert.deepEqual(account.projects, ["Alpha"]);
    assert.deepEqual(account.routes, [{ agentId: "alpha", role: "proxy" }]);
    assert.doesNotMatch(JSON.stringify(data), /private|sk-test|pool\.invalid|\[1m\]/);
    return data.birds.find(b => b.agentId === "alpha")!;
  };
  assert.equal((await read()).model, model);
  await app.fake.setSelection(alpha, { instanceId: "proxy", model: model + "(high)[1m]" });
  assert.equal((await read()).model, null);
});

const ASTRA = "gpt-6.3-astra";
const OTHER_CODEX = "gpt-6.2-sol";
const codexProvider = (instanceId: string, slugs: string[]) => ({
  instanceId, driver: "codex", enabled: true, installed: true, status: "ready",
  auth: { status: "authenticated", label: "Example plan" },
  models: slugs.map(slug => ({
    slug, capabilities: { optionDescriptors: [{
      id: "reasoningEffort", type: "select", options: (slug === ASTRA ? ["xhigh", "medium"] : ["high"]).map(id => ({ id })),
    }] },
  })),
});

test("configured Astra starts and continues with Codex reasoning effort, independent of Claude fallback settings", async () => {
  app = makeApp({ agents: ([a, b]) => [{ ...a, provider: ["codex", "claudeAgent"] }, b] });
  app.store.updateAgent("alpha", { model: ASTRA });
  const { alpha, beta } = await boot(app);
  const expected = (value: string) => ({ instanceId: "codex", model: ASTRA, options: [{ id: "reasoningEffort", value }] });
  assert.deepEqual(app.fake.thread(alpha)?.selection, expected("xhigh"));
  assert.equal(app.fake.thread(beta)?.selection?.instanceId, "claudeAgent");
  await app.actions.andreiText("alpha", "Again");
  assert.deepEqual(app.fake.selections.at(-1)?.modelSelection, expected("xhigh"));
  app.fake.reply(alpha, "Done");
  await app.supervisor.poll();
  const call = app.stub.start("alpha");
  await app.stub.utterance(call.id, Buffer.from("Continue"), "audio/wav");
  assert.deepEqual(app.fake.selections.at(-1)?.modelSelection, expected("medium"));
  assert.deepEqual(app.agents.eligibleInstances("alpha", "agent"), ["codex"]);
  assert.deepEqual(app.agents.eligibleInstances("alpha", "sub"), ["claudeAgent"]);
  assert.deepEqual(app.fake.selectionSets, []);
});

test("owner and bird select only verified same-instance Codex models and keep their selection after restart", async () => {
  app = makeApp({
    env: { CREW_USAGE: "on" },
    agents: ([a, b]) => [{ ...a, provider: ["codex"] }, b],
    overrides: { usageFetch: fakeUsageFetch(Date.now), readCredentials: () => FAKE_CLAUDE_CREDENTIALS },
  });
  const reset = new Date(app.clock.ms + 3600000).toISOString();
  const provider = codexProvider("codex", [ASTRA, OTHER_CODEX, "o3"]);
  const snapshot = () => Promise.resolve({ providers: [
    { ...provider, usageLimits: { checkedAt: app.clock.now().toISOString(), windows: [{ label: "Session", usedPercent: 38, resetsAt: reset }] } },
    codexProvider("elsewhere", ["gpt-6-luna"]),
  ], sources: [] });
  app.t3.cachedProviderUsage = snapshot;
  app.t3.cachedProviderModels = snapshot;
  app.fake.instanceList = app.fake.instances()!.map(item => item.id === "codex" ? { ...item, hiddenModels: ["o3"] } : item);
  app.store.updateAgent("alpha", { model: ASTRA });
  const { alpha } = await boot(app);
  const port = await app.listen();
  const owner = await connect(port);
  const self = async (body: object) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/cli/model`, {
      method: "POST", headers: { authorization: `Bearer ${app.token}`, "x-crew-thread": alpha, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() as { choices?: string[]; text: string } };
  };
  const initial = await owner.success();
  const account = initial.accounts.find(a => a.instances.some(i => i.id === "codex"))!;
  assert.equal(account.plan, "Example plan");
  assert.equal(account.status, "current");
  assert.equal(account.limits[0].resetsAt, reset);
  assert.equal(account.limits[0].usedPercent, 38);
  assert.deepEqual(account.projects, ["Alpha"]);
  const bird = initial.birds.find(b => b.agentId === "alpha")!;
  assert.deepEqual(bird.modelChoices, [ASTRA, OTHER_CODEX]);
  assert.equal(bird.nextInstanceId, "codex");
  const ownerEdit = { agentId: "alpha", revision: bird.revision };
  for (const model of ["gpt-6-luna", "gpt-invented", "o3", MODEL_SLUGS.opus]) {
    assert.equal((await owner.request({ ...ownerEdit, model })).ok, false);
  }
  assert.equal((await self({ model: OTHER_CODEX })).status, 403);
  const changed = await owner.success({ ...ownerEdit, model: OTHER_CODEX });
  const selected = changed.birds.find(b => b.agentId === "alpha")!;
  assert.deepEqual([selected.model, selected.nextModel, selected.nextInstanceId], [ASTRA, OTHER_CODEX, "codex"]);
  await owner.success({ agentId: "alpha", revision: selected.revision, allowSelfChanges: true });
  const listed = await self({});
  assert.deepEqual(listed.data.choices, [ASTRA, OTHER_CODEX]);
  assert.match(listed.data.text, /crew model gpt-6\.3-astra/);
  for (const model of ["opus", "o3", "gpt-6-luna"]) assert.equal((await self({ model })).status, 409);
  await app.actions.andreiText("alpha", "Use the new model");
  assert.deepEqual(app.fake.thread(alpha)?.selection, { instanceId: "codex", model: OTHER_CODEX, options: [{ id: "reasoningEffort", value: "high" }] });
  app.fake.reply(alpha, "Done");
  await app.supervisor.poll();
  assert.equal((await self({ model: ASTRA })).status, 200);
  assert.equal(app.agents.row("alpha").model, ASTRA);
  assert.equal(app.agents.row("beta").model, null);
  const { fx, fake } = app;
  await app.stop();
  app = makeApp({ fx, fake, overrides: { usageFetch: fakeUsageFetch(Date.now), readCredentials: () => FAKE_CLAUDE_CREDENTIALS } });
  await app.actions.andreiText("alpha", "Continue");
  assert.deepEqual(app.fake.thread(alpha)?.selection, { instanceId: "codex", model: ASTRA, options: [{ id: "reasoningEffort", value: "xhigh" }] });
});

test("unavailable Codex catalogs, disabled projects and mismatched harnesses fail closed", async () => {
  app = makeApp({ agents: ([a, b]) => [{ ...a, provider: ["codex"] }, b] });
  app.store.updateAgent("alpha", { model: ASTRA });
  const { alpha, beta } = await boot(app);
  const owner = await connect(await app.listen());
  app.t3.cachedProviderModels = async () => { throw new Error("private provider error"); };
  const missing = await owner.success();
  assert.deepEqual(missing.birds.find(b => b.agentId === "alpha")!.modelChoices, []);
  assert.doesNotMatch(JSON.stringify(missing), /private provider error/);
  app.t3.cachedProviderModels = async () => ({ providers: [codexProvider("codex", [ASTRA, OTHER_CODEX])], sources: [] });
  const current = (await owner.success()).birds.find(b => b.agentId === "alpha")!;
  const instances = app.fake.instances.bind(app.fake);
  app.fake.instances = (id, all) => instances(id, all)!.map(i => id === app.fake.thread(alpha)?.projectId && i.id === "codex" ? { ...i, enabled: false } : i);
  assert.equal((await owner.request({ agentId: "alpha", revision: current.revision, model: OTHER_CODEX })).ok, false);
  await app.actions.andreiText("alpha", "Not on a disabled provider");
  assert.equal(app.store.outboxSize("alpha"), 1);
  assert.equal(app.fake.selections.length, 0);
  app.fake.instances = instances;
  app.store.updateAgent("alpha", { model: MODEL_SLUGS.fable });
  app.store.updateAgent("beta", { model: ASTRA });
  await app.agents.kick("alpha", true);
  await app.actions.andreiText("beta", "Not on Claude");
  assert.equal(app.fake.selections.length, 0);
  assert.equal(app.fake.thread(beta)?.selection?.model, MODEL_SLUGS.opus);
});

test("a named Codex instance can start with an owner selection while usage is off, without inventing options or crossing instances", async () => {
  app = makeApp({ agents: ([a, b]) => [{ ...a, provider: ["studio"] }, b] });
  app.fake.instanceList!.push({ id: "studio", name: "Studio", driver: "codex", home: null });
  const provider = { ...codexProvider("studio", []), models: [{ slug: OTHER_CODEX }] };
  app.t3.cachedProviderModels = async () => ({ providers: [codexProvider("codex", [ASTRA]), provider], sources: [] });
  const owner = await connect(await app.listen());
  const initial = (await owner.success()).birds.find(b => b.agentId === "alpha")!;
  assert.equal(initial.nextModel, null);
  assert.deepEqual(initial.modelChoices, [OTHER_CODEX]);
  const edit = { agentId: "alpha", revision: initial.revision };
  assert.equal((await owner.request({ ...edit, model: ASTRA })).ok, false);
  await owner.success({ ...edit, model: OTHER_CODEX });
  const { alpha } = await boot(app);
  assert.deepEqual(app.fake.thread(alpha)?.selection, { instanceId: "studio", model: OTHER_CODEX, options: [] });
  app.fake.instanceList = app.fake.instanceList!.map(i => i.id === "studio" ? { ...i, hiddenModels: [OTHER_CODEX] } : i);
  await app.actions.andreiText("alpha", "Blocked");
  assert.equal(app.store.outboxSize("alpha"), 1);
  assert.equal(app.fake.selections.length, 0);
});

test("a linked copy remains read-only even when a verified Codex catalog is present", async () => {
  app = makeApp();
  const source = app.fake.createThread({ projectRoot: app.fx.dir, title: "Bound source" });
  await app.fake.send(source, "Test");
  app.fake.reply(source, "Ready");
  const { agentId } = await app.roster.voiceChatFor("alpha", source);
  const fork = app.agents.row(agentId).current_thread_id!;
  await app.fake.setSelection(fork, { instanceId: "codex", model: ASTRA });
  app.t3.cachedProviderModels = async () => ({ providers: [codexProvider("codex", [ASTRA, OTHER_CODEX])], sources: [] });
  app.agents.setAllowSelfChanges(agentId, true);
  const port = await app.listen();
  const owner = await connect(port);
  const bird = (await owner.success()).birds.find(b => b.agentId === agentId)!;
  assert.equal(bird.model, ASTRA);
  assert.deepEqual(bird.modelChoices, []);
  assert.equal((await owner.request({ agentId, revision: bird.revision, model: OTHER_CODEX })).ok, false);
  const response = await fetch(`http://127.0.0.1:${port}/api/cli/model`, {
    method: "POST", headers: { authorization: `Bearer ${app.token}`, "x-crew-thread": fork },
    body: JSON.stringify({ model: OTHER_CODEX }),
  });
  assert.equal(response.status, 409);
  await app.actions.andreiText(agentId, "Continue");
  assert.equal(app.fake.selections.at(-1)?.modelSelection, null);
  assert.equal(app.fake.thread(fork)?.selection?.model, ASTRA);
});
