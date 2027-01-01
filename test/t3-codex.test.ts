import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocketServer } from "ws";
import { T3Cli } from "../server/t3/cli.ts";
import { codexCatalog, isCodexModelId } from "../server/t3/codex.ts";
import { FakeT3 } from "../server/t3/fake.ts";
import { T3Organizer } from "../server/t3/organize.ts";
import { RealT3 } from "../server/t3/real.ts";
import { wantedSelection, type StartInput } from "../server/t3/types.ts";

const slug = "gpt-6.3-astra";
const instanceId = "codexWork";
const provider = { driver: "codex", instanceId, enabled: true, installed: true, status: "ready", auth: { status: "authenticated" } };
const reasoning = { id: "reasoningEffort", type: "select", options: [{ id: "medium" }, { id: "xhigh" }] };

test("Codex choices are per instance, only from the active model list and its own effort descriptors", () => {
  const snapshot = {
    providers: [
      { ...provider, models: [
        { slug, capabilities: { optionDescriptors: [{ id: "serviceTier", type: "select", options: [{ id: "fast" }] }, reasoning] } },
        { slug: "gpt-6.2-sol", capabilities: { optionProfileId: "small" } },
        { slug: "gpt-6-luna", capabilities: { optionProfileId: "missing" } },
        { slug },
      ] },
      { ...provider, instanceId: "codexOther", models: [{ slug: "o3", capabilities: null }] },
    ],
    modelCapabilityProfiles: { small: [{ ...reasoning, options: [{ id: "low" }, { id: "low" }, { id: "invalid" }] }] },
    sources: [],
  };
  assert.deepEqual([...codexCatalog(snapshot)], [
    [instanceId, [{ slug, efforts: ["medium", "xhigh"] }, { slug: "gpt-6.2-sol", efforts: ["low"] }, { slug: "gpt-6-luna" }]],
    ["codexOther", [{ slug: "o3" }]],
  ]);
  assert.equal(codexCatalog(null).size, 0);
});

test("missing, unusable, retained and unrelated catalogs or slugs never create Codex choices", () => {
  const unusable = [
    { driver: "claudeAgent" }, { installed: false }, { enabled: false }, { status: "error" }, { auth: { status: "unknown" } },
    { auth: { status: "unauthenticated" } }, { availability: "unavailable" }, { modelsRetained: true }, { modelsIncomplete: true },
    { supportsTextGeneration: false }, { updateRequiredModels: [{ slug }] },
  ];
  for (const flags of unusable) {
    assert.equal(codexCatalog({ providers: [{ ...provider, models: [{ slug }], ...flags }], sources: [] }).size, 0);
  }
  for (const id of ["claude-opus-5-6", "gpt-6-claude", "gpt-4o-realtime", "gpt-image-1", "--option", "o3/sk-example", "gpt-5\n", "gpt-6@invalid"]) {
    assert.equal(isCodexModelId(id), false, id);
  }
  const models = [null, { slug: "claude-fable-5-2" }, { slug, isCustom: true }, { slug, supportsTextGeneration: false }];
  assert.equal(codexCatalog({ providers: [{ ...provider, models }], sources: [] }).size, 0);
});

test("model catalog reads use the existing bounded subscription without requesting quota sources or a refresh", async t => {
  const dir = mkdtempSync(join(tmpdir(), "crew-catalog-"));
  const runtimeFile = join(dir, "server-runtime.json");
  const server = createServer((req, res) => {
    if (req.url === "/api/auth/websocket-ticket/rpc") res.end(JSON.stringify({ ticket: "fake" }));
    else res.writeHead(403).end();
  });
  const wss = new WebSocketServer({ server });
  const calls: unknown[] = [];
  wss.on("connection", (ws, req) => {
    assert.doesNotMatch(req.url!, /httpUsageLimitSources/);
    ws.on("message", data => {
      const { tag, payload } = JSON.parse(data.toString());
      calls.push({ tag, payload });
      const config = {
        providers: [{ ...provider, auth: { ...provider.auth, email: "sample@example.invalid" }, usageLimits: { windows: [] }, models: [{ slug, capabilities: { optionProfileId: "select" } }] }],
        modelCapabilityProfiles: { select: [reasoning] },
        usageLimitSources: [{ id: "ignored" }],
        environment: { capabilities: { usageLimitSources: true } },
        settings: { usageLimitSources: { missing: { enabled: true } } },
      };
      ws.send(JSON.stringify({ _tag: "Chunk", requestId: "1", values: [
        { type: "compactSnapshot", config },
        { type: "usageLimitSourcesUpdated", payload: { sources: [{ id: "ignored" }] } },
      ] }));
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
  const snapshot = await organizer.cachedProviderModels();
  assert.deepEqual(snapshot.sources, []);
  assert.doesNotMatch(JSON.stringify(snapshot), /@|usageLimits|ignored/);
  assert.deepEqual(codexCatalog(snapshot).get(instanceId), [{ slug, efforts: ["medium", "xhigh"] }]);
  assert.deepEqual(calls, [{ tag: "subscribeServerConfig", payload: { usageLimitSources: false, omitKeybindings: true, workspaceSnapshotsOnDemand: true } }]);
});

test("real RPC, CLI fallback and fake starts agree on explicit Codex options, including an omitted effort", async t => {
  const dir = mkdtempSync(join(tmpdir(), "crew-dispatch-"));
  const t3 = new RealT3({ db: join(dir, "unused"), bin: "/never-executed" });
  const fake = new FakeT3();
  t.after(async () => {
    await t3.close();
    fake.close();
    rmSync(dir, { recursive: true, force: true });
  });
  t3.reader.projectIdForRoot = () => "sample";
  t3.reader.runForMessage = () => ({ runId: "run", status: "running", steerInto: null });
  const created: unknown[] = [];
  let refuse = false;
  t3.organizer.createThread = async ({ modelSelection }) => {
    if (refuse) throw new Error("offline");
    created.push(modelSelection);
  };
  t3.organizer.sendMessage = async () => ({ attached: 0 });
  const starts: string[][] = [];
  t3.cli.run = async args => {
    starts.push(args);
    return { threadId: "from-cli", runId: "run" };
  };
  const input: StartInput = { projectRoot: dir, message: "test", title: "Test", provider: instanceId, model: slug, effortOption: "reasoningEffort" };
  for (const effort of ["xhigh", undefined]) {
    const start = { ...input, effort };
    const expected = { instanceId, model: slug, options: effort ? [{ id: "reasoningEffort", value: effort }] : [] };
    refuse = false;
    await t3.startThread(start);
    assert.deepEqual(created.at(-1), expected);
    assert.deepEqual(fake.thread((await fake.startThread(start)).threadId)?.selection, expected);
    refuse = true;
    const fallback = await t3.startThread(start);
    assert.equal(fallback.threadId, "from-cli");
    assert.deepEqual(starts.at(-1)?.slice(4, -2), ["--provider=codexWork", "--model=" + slug, ...(effort ? ["--option=reasoningEffort=xhigh"] : [])]);
  }
  const claude = { ...input, provider: "claudeAgent", model: "claude-opus-5-6", effortOption: undefined, effort: "high" };
  assert.deepEqual(wantedSelection(claude)?.options, [{ id: "effort", value: "high" }]);
  assert.equal(wantedSelection({ ...claude, effort: undefined }), null);
});
