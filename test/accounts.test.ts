import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { WebSocketServer } from "ws";
import { displayInstanceId, instanceApplies, subscriptionAccounts } from "../server/accounts.ts";
import { Store } from "../server/store.ts";
import { T3Cli } from "../server/t3/cli.ts";
import { FakeT3 } from "../server/t3/fake.ts";
import { T3Organizer } from "../server/t3/organize.ts";
import { parseInstances } from "../server/t3/types.ts";
import { FAKE_CLAUDE_CREDENTIALS, fakeUsageFetch, Usage } from "../server/usage.ts";

const checkedAt = "2026-01-02T03:04:05.000Z";
const resetsAt = "2026-01-02T06:00:00.000Z";
const now = () => Date.parse(checkedAt);
const window = { label: "Session", usedPercent: 73.5, resetsAt };
const reading = { checkedAt, windows: [window] };
const provider = { driver: "codex", enabled: true, installed: true, auth: { email: "sample@example.invalid", label: "ChatGPT Plus" }, usageLimits: reading };

function meters(t: TestContext, enabled = true): Usage {
  const store = new Store(":memory:");
  t.after(() => store.close());
  return new Usage({
    enabled, store, pollMs: 300_000, now, claudeCredentials: "/fake/default/.credentials.json",
    elevenLabsKey: () => null, readCredentials: () => FAKE_CLAUDE_CREDENTIALS, fetch: fakeUsageFetch(now),
    onChange() {}, log() {},
  });
}

test("T3 shared account windows merge across instances but never across workspaces or ambiguous identities", async t => {
  const t3 = Object.assign(new FakeT3(), {
    cachedProviderUsage: async () => ({
      providers: [
        { ...provider, instanceId: "codex", auth: { ...provider.auth, workspaceId: "workspace-a" } },
        { ...provider, instanceId: "alt", auth: { email: "SAMPLE@example.invalid", workspaceId: "workspace-a" }, usageLimits: { checkedAt: "2026-01-02T03:03:00Z", windows: [{ ...window, usedPercent: 5 }] } },
        { ...provider, instanceId: "work", auth: { ...provider.auth, workspaceId: "workspace-b" } },
        { ...provider, instanceId: "unknown" },
        { ...provider, instanceId: "claudeAgent", driver: "claudeAgent", auth: { label: "Claude Pro" }, usageLimits: { ...reading, credentialFingerprint: "only-for-grouping", windows: [{ ...window, modelIds: ["fable"] }] } },
      ],
      sources: [{ label: "Other", accounts: [{ driver: "claudeAgent", usageLimits: { ...reading, credentialFingerprint: "only-for-grouping" } }] }],
    }),
  });
  const result = await subscriptionAccounts(t3, meters(t));
  assert.equal(result.length, 4);
  const primary = result.find(a => a.instances.some(i => i.id === "codex"))!;
  assert.deepEqual(primary.instances.map(i => i.id), ["codex", "alt"]);
  assert.deepEqual(primary.limits, [window]);
  assert.equal(primary.plan, "ChatGPT Plus");
  assert.equal(primary.status, "current");
  assert.equal(result.find(a => a.driver === "claudeAgent")!.limits[0].scope, "fable");
  assert.doesNotMatch(JSON.stringify(result), /workspace-|@|only-for-grouping/);
});

test("limits retain their real reset timestamps, mark stale and denied readings, and redact provider internals", async t => {
  const t3 = Object.assign(new FakeT3(), {
    cachedProviderUsage: async () => ({
      providers: [
        { ...provider, instanceId: "codex", usageLimits: { ...reading, checkedAt: "2026-01-01T22:00:00Z" } },
        { ...provider, instanceId: "claudeAgent", driver: "claudeAgent", auth: { label: "sk-example" }, usageLimits: { ...reading, usageAccessDenied: true } },
        { ...provider, instanceId: "expired", auth: {}, usageLimits: { checkedAt, windows: [{ ...window, resetsAt: checkedAt }] } },
        { ...provider, instanceId: "malformed", auth: {}, usageLimits: { checkedAt, windows: [{ usedPercent: "3" }] } },
        { ...provider, instanceId: "broken", auth: {}, usageLimits: { unavailable: { reason: "probeFailed", message: "do not leak" } } },
        { ...provider, instanceId: "last", auth: {}, usageLimits: { ...reading, unavailable: { reason: "probeFailed" } } },
      ],
      sources: [{ label: "Proxy", kind: "http", checkedAt, endpoint: "https://example.invalid", quotaAccounts: [{ label: "Routed usage", providerInstanceId: "codex", windows: [window] }] }],
    }),
  });
  t3.instanceList!.push({ id: "off", name: "/private/path", driver: "codex", home: "/private/home", enabled: false });
  const result = await subscriptionAccounts(t3, meters(t));
  const get = (id: string) => result.find(a => a.instances.some(i => i.id === id))!;
  assert.equal(get("codex").status, "stale");
  assert.equal(get("codex").limits[0].resetsAt, resetsAt);
  assert.equal(get("expired").status, "stale");
  assert.equal(get("last").status, "stale");
  assert.deepEqual(get("last").limits, [window]);
  for (const id of ["malformed", "broken", "off", "claudeAgent"]) {
    assert.equal(get(id).status, "unavailable");
    assert.deepEqual(get(id).limits, []);
  }
  assert.equal(get("off").instances[0].enabled, false);
  assert.equal(result.find(a => a.name === "Routed usage")!.instances[0].id, "codex");
  assert.doesNotMatch(JSON.stringify(result), /do not leak|private|@|sk-example|example.invalid/);
});

test("disabled or simulated usage never calls T3; Crew reuses shared Claude profile meters on compatible instances only", async t => {
  let calls = 0;
  const t3 = Object.assign(new FakeT3(), { cachedProviderUsage: async () => { calls++; throw new Error("unavailable"); } });
  t3.instanceList!.push(
    { id: "same", name: "Same", driver: "claudeAgent", home: "/fake/default" },
    { id: "other", name: "Other", driver: "claudeAgent", home: "/fake/other" },
    { id: "denied", name: "Denied", driver: "claudeAgent", home: null, usageDenied: true },
    { id: "custom", name: "Custom", driver: "claudeAgent", home: null, customAuth: true },
  );
  assert.ok((await subscriptionAccounts(t3, meters(t, false))).every(a => a.status === "unavailable"));
  const usage = meters(t);
  await usage.check();
  const simulated = await subscriptionAccounts(t3, usage, { fake: true });
  assert.equal(calls, 0);
  assert.deepEqual(await subscriptionAccounts(t3, usage), simulated);
  assert.equal(calls, 1);
  assert.deepEqual(simulated.filter(a => a.status === "current").map(a => a.instances.map(i => i.id)), [["claudeAgent", "same"]]);
  assert.doesNotMatch(JSON.stringify(simulated), /fake\//);
});

test("disabled built-ins, project overrides and model preferences use T3 settings", () => {
  const settings = {
    providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: false }, codex: { driver: "codex", config: { enabled: false } }, extra: { driver: "claudeAgent" } },
    projectSettingsOverrides: { demo: { providerInstances: { claudeAgent: { enabled: true }, extra: { enabled: false } } } },
    providerModelPreferences: { claudeAgent: { hiddenModels: ["fable"] } },
  };
  assert.deepEqual(parseInstances(settings, String).map(i => i.id), ["extra"]);
  const project = parseInstances(settings, String, "demo");
  assert.deepEqual(project.map(i => i.id), ["claudeAgent"]);
  assert.deepEqual(project[0].hiddenModels, ["fable"]);
  const all = parseInstances(settings, String, null, true);
  assert.deepEqual(all.filter(i => i.enabled === false).map(i => i.id), ["claudeAgent", "codex"]);
  assert.deepEqual(all.filter(i => i.activeInProject).map(i => i.id), ["claudeAgent"]);
});

test("redacted T3 IDs still honor provider access and quota links before creating the display alias", async t => {
  const denied = "claude-" + "x".repeat(50);
  const linked = "codex-" + "y".repeat(50);
  const t3 = Object.assign(new FakeT3(), {
    cachedProviderUsage: async () => ({
      providers: [
        { instanceId: denied, driver: "claudeAgent", enabled: true, usageLimits: { needsUsageAccess: true } },
        { ...provider, instanceId: linked },
      ],
      sources: [{ kind: "http", checkedAt, quotaAccounts: [{ label: "Routed", providerInstanceId: linked, windows: [window] }] }],
    }),
  });
  t3.instanceList = [{ id: denied, driver: "claudeAgent", name: denied, home: null }];
  const usage = meters(t);
  await usage.check();
  const accounts = await subscriptionAccounts(t3, usage);
  assert.equal(accounts.length, 3);
  assert.deepEqual(accounts.map(a => a.instances[0]?.id), [displayInstanceId(denied), displayInstanceId(linked), displayInstanceId(linked)]);
  assert.equal(accounts[0].status, "unavailable");
  assert.match(accounts[0].error!, /access/i);
  assert.deepEqual(accounts[0].limits, []);
  assert.doesNotMatch(JSON.stringify(accounts), /xxxxx|yyyyy/);
});

test("project-only providers stay visible for usage without becoming globally selectable", async t => {
  const settings = {
    providerInstances: { codex: { driver: "codex", enabled: false, config: { enabled: false } } },
    projectSettingsOverrides: { demo: { providerInstances: { codex: { enabled: true } } } },
  };
  const t3 = Object.assign(new FakeT3(), {
    instances: (projectId?: string | null, includeDisabled = false) => parseInstances(settings, String, projectId, includeDisabled),
    cachedProviderUsage: async () => ({ providers: [{ ...provider, instanceId: "codex" }], sources: [] }),
  });
  assert.ok(!t3.instances()!.some(i => i.id === "codex"));
  assert.equal(t3.instances(null, true)!.find(i => i.id === "codex")!.enabled, false);
  assert.ok(!t3.instances("other")!.some(i => i.id === "codex"));
  assert.ok(t3.instances("demo")!.some(i => i.id === "codex"));
  const account = (await subscriptionAccounts(t3, meters(t))).find(a => a.driver === "codex")!;
  assert.equal(account.instances[0].enabled, true);
  assert.equal(account.status, "current");
  assert.deepEqual(account.limits, [window]);
});

test("CLIProxy links only eligible routes at the same endpoint, without revealing its host or claiming actual use", async t => {
  const origin = "https://proxy.example.invalid";
  const t3 = Object.assign(new FakeT3(), {
    cachedProviderUsage: async () => ({
      providers: [
        { instanceId: "codex", driver: "codex", enabled: true, auth: { endpoint: origin }, models: [{ slug: "model-a", aliases: ["alias-a"] }] },
        { instanceId: "other", driver: "codex", enabled: true, auth: { endpoint: origin + ".other" } },
        { instanceId: "denied", driver: "codex", enabled: true, auth: { endpoint: origin }, usageLimits: { needsUsageAccess: true } },
      ],
      sources: [{
        kind: "cliproxy", origin, label: "proxy.example.invalid", accounts: [
          { driver: "codex", models: ["model-a"], plan: "Eligible", usageLimits: reading },
          { driver: "claudeAgent", models: ["alias-a"], plan: "Cross", usageLimits: reading },
          { driver: "codex", models: ["model-b"], plan: "Unavailable", usageLimits: reading },
          { driver: "codex", plan: "Unscoped", usageLimits: reading },
          { driver: "claudeAgent", plan: "Wrong driver", usageLimits: reading },
          { driver: "codex", models: [], plan: "Empty", usageLimits: reading },
        ],
      }],
    }),
  });
  const result = await subscriptionAccounts(t3, meters(t));
  const links = (plan: string) => result.find(a => a.plan === plan)!.instances;
  assert.deepEqual(links("Eligible").map(i => i.id), ["codex"]);
  const instance = links("Eligible")[0];
  assert.equal(instance.proxy, true);
  assert.ok(instanceApplies(instance, "model-a(high)[1m]"));
  assert.ok(!instanceApplies(instance, "model-b"));
  assert.ok(!instanceApplies(instance, null));
  assert.ok(instanceApplies(links("Cross")[0], "alias-a"));
  assert.ok(instanceApplies(links("Unscoped")[0], null));
  for (const plan of ["Unavailable", "Empty", "Wrong driver"]) assert.deepEqual(links(plan), []);
  assert.doesNotMatch(JSON.stringify(result), /example.invalid|https|endpoint/);
});

test("an environment override cannot inherit a home profile's reading or put its variables into an account", async t => {
  const t3 = new FakeT3();
  t3.instanceList = parseInstances({ providerInstances: {
    custom: { driver: "claudeAgent", environment: [{ name: "CLAUDE_CONFIG_DIR", value: "/fake/custom" }] },
    legacy: { driver: "grok" },
  } }, String, null, true);
  const usage = meters(t);
  await usage.check();
  const accounts = await subscriptionAccounts(t3, usage);
  assert.equal(accounts.find(a => a.instances.some(i => i.id === "custom"))?.status, "unavailable");
  assert.equal(accounts.find(a => a.instances.some(i => i.id === "legacy"))?.instances[0].enabled, false);
  assert.doesNotMatch(JSON.stringify(accounts), /CLAUDE_CONFIG_DIR|fake\//);
});

test("the read-only T3 stream waits for enabled quota sources and leaves dispatch health untouched", async t => {
  const dir = mkdtempSync(join(tmpdir(), "crew-quotas-"));
  const runtimeFile = join(dir, "server-runtime.json");
  const server = createServer((req, res) => {
    if (req.url === "/api/auth/websocket-ticket/rpc" && req.headers.authorization === "Bearer fake") res.end(JSON.stringify({ ticket: "fake" }));
    else res.writeHead(403).end();
  });
  const wss = new WebSocketServer({ server });
  const calls: string[] = [];
  let refuse = false;
  wss.on("connection", (ws, req) => {
    assert.match(req.url!, /clientCapabilities=httpUsageLimitSources/);
    ws.on("message", data => {
      const frame = JSON.parse(data.toString());
      if (frame._tag === "Request") {
        calls.push(frame.tag);
        assert.equal(frame.payload.usageLimitSources, true);
        if (refuse) return ws.send(JSON.stringify({ _tag: "Exit", requestId: "1", exit: { _tag: "Failure" } }));
        const config = {
          providers: [provider], environment: { capabilities: { usageLimitSources: true } },
          settings: { usageLimitSources: { sample: { enabled: true } }, marker: "private" },
        };
        ws.send(JSON.stringify({ _tag: "Chunk", requestId: "1", values: [{ type: "snapshot", config }] }));
      } else if (frame._tag === "Ack") {
        ws.send(JSON.stringify({ _tag: "Chunk", requestId: "1", values: [{ type: "usageLimitSourcesUpdated", payload: { sources: [{ id: "sample" }] } }] }));
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  writeFileSync(runtimeFile, JSON.stringify({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
  const cli = new T3Cli("/never-executed");
  cli.issueSession = async () => ({ sessionId: "mock", token: "fake", expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  cli.revokeSession = async () => {};
  const organizer = new T3Organizer({ cli, runtimeFile });
  t.after(async () => {
    await organizer.close();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.deepEqual(await organizer.cachedProviderUsage(), { providers: [provider], sources: [{ id: "sample" }] });
  refuse = true;
  await assert.rejects(organizer.cachedProviderUsage());
  assert.equal(organizer.healthy, true);
  assert.deepEqual(calls, ["subscribeServerConfig", "subscribeServerConfig"]);
});
