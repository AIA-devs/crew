import { strict as assert } from "node:assert";
import { test } from "node:test";
import { directInstance, instanceName, limitTitle, readingStatus, routeLines, SubscriptionRequests, subscriptionsOf, type SubscriptionAccount, type SubscriptionResponse } from "../web/src/subscriptions.ts";

const account: SubscriptionAccount = {
  id: "one", name: "Sample", driver: "Example", instances: [{ id: "demo", name: "Sample", enabled: true }],
  status: "current", checkedAt: "2026-03-03T11:00:00Z", plan: null, error: null,
  limits: [{ label: "Session", usedPercent: 35.5, scope: "model-1", resetsAt: "2026-03-03T11:10:00Z" }],
  projects: ["Orbit", "Branch"],
};

const response: SubscriptionResponse = {
  t: "subscriptions.result", nonce: "a", ok: true, accounts: [account], birds: [], voices: [],
};

test("a shared reading becomes stale in an open dialog after its reset or 15 minutes", () => {
  const now = Date.parse("2026-03-03T11:01:00Z");
  assert.equal(readingStatus(account, now), "current");
  assert.equal(readingStatus({ ...account, status: "unavailable" }, now), "unavailable");
  assert.equal(readingStatus({ ...account, status: "stale" }, now), "stale");
  assert.equal(readingStatus(account, now + 9 * 60_000), "stale");
  assert.equal(readingStatus({ ...account, limits: [] }, now + 15 * 60_000), "stale");
  assert.equal(limitTitle(account.limits[0]!), "Session · model-1");
  assert.equal(limitTitle({ ...account.limits[0]!, label: "Model-1 only" }), "Model-1 only");
});

test("incomplete results do not confirm a settings change", () => {
  assert.deepEqual(subscriptionsOf(response)?.accounts, [account]);
  assert.equal(subscriptionsOf({ ...response, voices: undefined }), null);
  assert.equal(subscriptionsOf({ ...response, accounts: [{ ...account, instances: null! }] }), null);
  assert.equal(subscriptionsOf({ ...response, birds: [null!] }), null);
});

test("subscription replies are scoped to a request and never replay on reconnect", async () => {
  const requests = new SubscriptionRequests();
  await assert.rejects(requests.request("off", () => false), /No connection/);
  const a = requests.request("a", () => true);
  const b = requests.request("b", () => true);
  requests.receive({ ...response, nonce: "other", ok: false });
  requests.receive({ ...response, nonce: "b", ok: false, error: "changed" });
  await assert.rejects(b, /changed/);
  requests.receive(response);
  assert.deepEqual((await a).accounts, [account]);
  const c = requests.request("c", () => true);
  requests.dropped();
  requests.receive({ ...response, nonce: "c" });
  await assert.rejects(c, /Connection lost/);
});

test("late replies cannot clear a timeout or land on another request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests = new SubscriptionRequests();
  const first = requests.request("a", () => true);
  t.mock.timers.tick(25_000);
  await assert.rejects(first, /No answer/);
  const next = requests.request("b", () => true);
  requests.receive(response);
  requests.receive({ ...response, nonce: "b", ok: false, error: "Not available" });
  await assert.rejects(next, /Not available/);
});

test("account routes group each eligible bird once per role, separately from current threads", () => {
  const birds = [{ agentId: "blue", name: "Blue" }, { agentId: "green", name: "Green" }];
  assert.deepEqual(routeLines(account, birds), []);
  const routed: SubscriptionAccount = { ...account, routes: [
    { agentId: "green", role: "sub" }, { agentId: "blue", role: "fallback" },
    { agentId: "green", role: "next" }, { agentId: "blue", role: "sub" },
    { agentId: "green", role: "sub" }, { agentId: "removed", role: "fallback" },
  ] };
  assert.deepEqual(subscriptionsOf({ ...response, accounts: [routed] })?.accounts, [routed]);
  assert.deepEqual(routeLines(routed, birds), ["Next turn · Green", "Fallback · Blue", "Sub-agents · Blue, Green"]);
});

test("a proxy lists possible users without attributing a current bird or instance name", () => {
  const proxy: SubscriptionAccount = {
    ...account, instances: [{ id: "demo", name: "Pool account", enabled: true, proxy: true }],
    routes: [{ agentId: "blue", role: "proxy" }],
  };
  assert.deepEqual(subscriptionsOf({ ...response, accounts: [proxy] })?.accounts, [proxy]);
  assert.deepEqual(routeLines(proxy, [{ agentId: "blue", name: "Blue" }]), ["Via proxy (possible) · Blue"]);
  assert.equal(directInstance(proxy, "demo"), undefined);
  assert.equal(instanceName([proxy], "demo"), "demo");
  assert.equal(instanceName([proxy, account], "demo"), "Sample (demo)");
});
