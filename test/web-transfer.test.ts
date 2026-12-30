import { strict as assert } from "node:assert";
import { describe, test } from "node:test";
import { arrivalStart, arrivalUrl, callRouteHash, callSince, chatHash, healthUrl, knownServer, lateTransfer, moveSession, onTheLine, originOf, otherDeviceCall, ownsLeg, parseCallRoute, peerOf, remoteTarget, sameDocument, startsWithGreeting, transferLeft, transferNotice, transferOf, TRANSFER_LINE_MS, wantsServers, withPeers, type Server } from "../web/src/transfer.ts";
import type { CallView } from "../web/src/types.ts";

function call(patch: Partial<CallView> & { id: string }): CallView {
  return { agentId: "rvn", direction: "in", status: "active", reason: null, startedAt: "2026-12-17T10:00:00.000Z", endedAt: null, transcript: [], ...patch };
}

const servers: Server[] = [
  { name: "Studio", url: "https://studio.example.ts.net", current: true },
  { name: "Mac", url: "https://mac.example.ts.net:8443/", current: false }
];

function on(callId: string | null, legs: string[] = []) {
  return { callId, legs };
}

const mac = { name: "Mac", url: "https://mac.example.ts.net:8443" };

describe("following a transfer (sections 27.8, 27.9)", () => {
  test("an active next leg moves the session to it", () => {
    const next = call({ id: "c2", agentId: "heartbit", from: { agentId: "rvn", name: "RVN", callId: "c1", note: null } });
    assert.deepEqual(transferOf(on("c1"), next, servers), { kind: "local", callId: "c2", agentId: "heartbit", from: "RVN", to: null });
    assert.equal(transferOf(on("c9"), next, servers), null);
    assert.equal(transferOf(on(null), next, servers), null);
    assert.equal(transferOf(null, next, servers), null);
  });

  test("a next leg that is no longer active is not followed by its from; the old leg's to covers it", () => {
    const gone = call({ id: "c2", agentId: "heartbit", status: "ended", from: { agentId: "rvn", name: "RVN", callId: "c1", note: null } });
    assert.equal(transferOf(on("c1"), gone, servers), null);
    const old = call({ id: "c1", status: "ended", to: { agentId: "heartbit", name: "HeartBit", callId: "c2" } });
    assert.deepEqual(transferOf(on("c1"), old, servers), { kind: "local", callId: "c2", agentId: "heartbit", from: null, to: "HeartBit" });
  });

  test("once moved, the old leg's ended frame and the next leg's own frames move nothing", () => {
    const old = call({ id: "c1", status: "ended", to: { agentId: "heartbit", name: "HeartBit", callId: "c2" } });
    const next = call({ id: "c2", agentId: "heartbit", from: { agentId: "rvn", name: "RVN", callId: "c1", note: null } });
    assert.equal(transferOf(on("c2", ["c1"]), old, servers), null);
    assert.equal(transferOf(on("c2", ["c1"]), next, servers), null);
  });

  test("a chain is followed when a middle leg was missed, and never back to a leg already left", () => {
    const middle = call({ id: "c2", agentId: "heartbit", status: "ended", from: { agentId: "rvn", name: "RVN", callId: "c1", note: null }, to: { agentId: "recapp", name: "RECAPP", callId: "c3" } });
    assert.deepEqual(transferOf(on("c2", ["c1"]), middle, servers), { kind: "local", callId: "c3", agentId: "recapp", from: null, to: "RECAPP" });
    const back = call({ id: "c3", agentId: "recapp", status: "ended", to: { agentId: "rvn", name: "RVN", callId: "c1" } });
    assert.deepEqual(transferOf(on("c3", ["c1", "c2"]), back, servers), { kind: "ended" });
  });

  test("what happens to the session's own leg when it ends", () => {
    assert.equal(transferOf(on("c1"), call({ id: "c1" }), servers), null);
    assert.equal(transferOf(on("c1"), call({ id: "c1", status: "ringing" }), servers), null);
    assert.deepEqual(transferOf(on("c1"), call({ id: "c1", status: "ended" }), servers), { kind: "ended" });
    assert.deepEqual(transferOf(on("c1"), call({ id: "c1", status: "ended", to: { agentId: "rvn", name: "RVN", callId: "c1" } }), servers), { kind: "ended" });
    const away = call({ id: "c1", status: "ended", to: { agentId: "front", name: "Front", environment: mac, ticket: "9f".repeat(16) } });
    assert.deepEqual(transferOf(on("c1"), away, servers), {
      kind: "remote",
      agentId: "front",
      name: "Front",
      server: "Mac",
      url: `https://mac.example.ts.net:8443/#/front/call/${"9f".repeat(16)}`,
      health: "https://mac.example.ts.net:8443/healthz",
      ticket: "9f".repeat(16),
      look: null
    });
    assert.deepEqual(transferOf(on("c1"), away, []), { kind: "ended" });
  });

  test("a remote move needs a ticket and an environment the page knows by origin", () => {
    const to = { agentId: "front", name: "Front", environment: mac, ticket: "t1" };
    assert.equal(remoteTarget(to, servers)?.server, "Mac");
    assert.equal(remoteTarget({ ...to, ticket: undefined }, servers), null);
    assert.equal(remoteTarget({ ...to, environment: undefined }, servers), null);
    for (const url of ["https://evil.example", "https://mac.example.ts.net", "https://mac.example.ts.net:9443", "http://mac.example.ts.net:8443", "https://user:pw@mac.example.ts.net:8443", "https://mac.example.ts.net:8443/other", "https://mac.example.ts.net:8443/?x=1", "javascript:alert(1)", "nonsense"]) {
      assert.equal(remoteTarget({ ...to, environment: { name: "Mac", url } }, servers), null, url);
    }
    assert.equal(remoteTarget({ ...to, environment: { name: "Renamed", url: "https://mac.example.ts.net:8443/" } }, servers)?.server, "Mac");
    assert.equal(remoteTarget({ ...to, look: "round-green-tuft" }, servers)?.look, "round-green-tuft");
    assert.equal(remoteTarget(to, servers)?.look, null);
    assert.equal(knownServer("https://studio.example.ts.net/", servers)?.name, "Studio");
    assert.equal(knownServer("https://studio.example.ts.net/#/x", servers), null);
  });

  test("a call.moved or audio for the current leg or a leg it left belongs to the session", () => {
    assert.equal(ownsLeg(on("c2", ["c1"]), "c2"), true);
    assert.equal(ownsLeg(on("c2", ["c1"]), "c1"), true);
    assert.equal(ownsLeg(on("c2", ["c1"]), "c3"), false);
    assert.equal(ownsLeg(on(null), "c1"), false);
    assert.equal(ownsLeg(null, "c1"), false);
  });

  test("a leg a transfer opened starts with speech, not a greeting", () => {
    assert.equal(startsWithGreeting(call({ id: "c1" })), true);
    assert.equal(startsWithGreeting(undefined), true);
    assert.equal(startsWithGreeting(call({ id: "c1", from: { agentId: "rvn", name: "RVN", environment: mac, note: null } })), false);
    assert.equal(startsWithGreeting(call({ id: "c1", from: { agentId: "rvn", name: "RVN", callId: "c0", note: null } })), false);
  });

  test("a moved session keeps its key, start and timer and remembers the legs it left", () => {
    const s = { agentId: "rvn", callId: "c1", since: 1000, legs: [], unspoken: [2], muted: true };
    const note = { from: "RVN", fromServer: null, to: "HeartBit", server: null, at: 5000 };
    const moved = moveSession(s, { callId: "c2", agentId: "heartbit" }, note, 900);
    assert.deepEqual(moved, { agentId: "heartbit", callId: "c2", since: 1000, legs: ["c1"], unspoken: [], muted: true, firstAt: 900, transfer: note });
    const again = moveSession(moved, { callId: "c3", agentId: "recapp" }, { ...note, at: 9000 }, 4000);
    assert.equal(again.firstAt, 900);
    assert.deepEqual(again.legs, ["c1", "c2"]);
    assert.deepEqual(s.legs, []);
  });

  test("the call timer counts from the first leg", () => {
    const leg = { direction: "in" as const, startedAt: "2026-12-17T10:00:05.000Z" };
    assert.equal(callSince({ since: 7 }, leg), Date.parse(leg.startedAt));
    assert.equal(callSince({ since: 7 }, { direction: "out", startedAt: leg.startedAt }), 7);
    assert.equal(callSince({ since: 7 }, null), 7);
    assert.equal(callSince({ since: 7, firstAt: 3 }, leg), 3);
  });

  test("the «on another device» strip ignores this page's call and the legs it left", () => {
    const live = call({ id: "c1" });
    assert.equal(otherDeviceCall(live, null), live);
    assert.equal(otherDeviceCall(live, { callId: "c1", legs: [] }), null);
    assert.equal(otherDeviceCall(live, { callId: "c2", legs: ["c1"] }), null);
    assert.equal(otherDeviceCall(live, { callId: "c7", legs: [] }), live);
    assert.equal(otherDeviceCall(call({ id: "c1", status: "ringing" }), null), null);
    assert.equal(otherDeviceCall(null, null), null);
  });

  test("the handover line shows for 4 s", () => {
    assert.equal(transferLeft({ at: 1000 }, 1000), TRANSFER_LINE_MS);
    assert.equal(transferLeft({ at: 1000 }, 1000 + TRANSFER_LINE_MS + 1), 0);
    assert.equal(transferLeft(undefined, 1000), 0);
  });
});

describe("transfer fields from the server", () => {
  test("from and to are read from a call frame or a message body and anything malformed is dropped", () => {
    assert.deepEqual(peerOf({ agentId: "front", name: "Front", environment: { name: "Mac", url: "https://mac.example" }, ticket: "t1", extra: 1 }), { agentId: "front", name: "Front", environment: { name: "Mac", url: "https://mac.example" }, ticket: "t1" });
    assert.deepEqual(peerOf({ agentId: "front", environment: { name: "Mac" }, callId: 3 }), { agentId: "front", name: "front" });
    assert.equal(peerOf({ name: "No id" }), undefined);
    assert.equal(peerOf("rvn"), undefined);
    assert.deepEqual(originOf({ agentId: "rvn", name: "RVN", callId: "c1", note: "billing" }), { agentId: "rvn", name: "RVN", callId: "c1", note: "billing" });
    assert.deepEqual(originOf({ agentId: "rvn", name: "RVN" }), { agentId: "rvn", name: "RVN", note: null });
    const plain = call({ id: "c1" });
    assert.deepEqual(withPeers(plain), plain);
    assert.equal("from" in withPeers({ ...plain, from: { note: "x" } as never }), false);
    assert.deepEqual(withPeers({ ...plain, to: { agentId: "heartbit", name: "HeartBit", callId: "c2" } }).to, { agentId: "heartbit", name: "HeartBit", callId: "c2" });
  });
});

describe("the call route of a remote transfer", () => {
  test("parses and formats #/<agentId>/call/<ticket>", () => {
    assert.deepEqual(parseCallRoute("#/heartbit/call/t-42"), { agentId: "heartbit", ticket: "t-42" });
    assert.deepEqual(parseCallRoute("#heartbit/call/t-42"), { agentId: "heartbit", ticket: "t-42" });
    assert.deepEqual(parseCallRoute(callRouteHash({ agentId: "voice chat", ticket: "a/b" })), { agentId: "voice chat", ticket: "a/b" });
    assert.equal(callRouteHash({ agentId: "heartbit", ticket: "t-42" }), "#/heartbit/call/t-42");
    for (const hash of ["", "#/", "#/heartbit", "#/heartbit/info", "#/heartbit/call", "#/heartbit/call/", "#//call/t1", "#/inbox", "#/a/call/t/x", "#/%E0/call/t"]) assert.equal(parseCallRoute(hash), null, hash);
    assert.equal(chatHash("heartbit"), "#/heartbit");
  });

  test("the address of the next server comes only from a plain http(s) server url", () => {
    assert.equal(arrivalUrl("https://mac.example.ts.net:8443", { agentId: "front", ticket: "t1" }), "https://mac.example.ts.net:8443/#/front/call/t1");
    assert.equal(arrivalUrl("http://box:4830/", { agentId: "front", ticket: "t1" }), "http://box:4830/#/front/call/t1");
    assert.equal(arrivalUrl("https://mac.example/crew", { agentId: "a b", ticket: "t1" }), "https://mac.example/crew#/a%20b/call/t1");
    for (const base of ["javascript:alert(1)", "not a url", "https://mac.example/#/old/hash", "https://u:p@mac.example", "https://mac.example/?q=1"]) assert.equal(arrivalUrl(base, { agentId: "front", ticket: "t1" }), null, base);
    assert.equal(healthUrl("https://mac.example.ts.net:8443/"), "https://mac.example.ts.net:8443/healthz");
    assert.equal(healthUrl("https://mac.example/crew/"), "https://mac.example/crew/healthz");
    assert.equal(healthUrl("ftp://mac.example"), null);
  });

  test("a call link starts by itself only when the page came from another known server", () => {
    assert.equal(arrivalStart("https://mac.example.ts.net:8443/", servers), "auto");
    assert.equal(arrivalStart("https://mac.example.ts.net:8443/#/rvn", servers), "auto");
    assert.equal(arrivalStart("https://studio.example.ts.net/", servers), "tap");
    assert.equal(arrivalStart("https://mac.example.ts.net/", servers), "tap");
    assert.equal(arrivalStart("https://evil.example/", servers), "tap");
    assert.equal(arrivalStart("", servers), "tap");
    assert.equal(arrivalStart("https://mac.example.ts.net:8443/", []), "tap");
  });

  test("a target that differs from this page only by its hash is the same document", () => {
    assert.equal(sameDocument("http://box:4830/#/front/call/t1", "http://box:4830/#/rvn"), true);
    assert.equal(sameDocument("http://box:4830/#/front/call/t1", "http://box:4831/#/rvn"), false);
    assert.equal(sameDocument("http://box:4830/crew#/front/call/t1", "http://box:4830/#/rvn"), false);
    assert.equal(sameDocument("nonsense", "http://box:4830/"), false);
  });
});

describe("rules added in the second review (section 27.10)", () => {
  test("«Tap to continue the call» names the agent and the server", () => {
    assert.equal(onTheLine("Gamma", "Mac"), "Gamma on Mac is on the line");
    assert.equal(onTheLine("Gamma", null), "Gamma is on the line");
  });

  test("a ticket that ran out is told apart from a transfer", () => {
    assert.equal(lateTransfer("Gamma"), "The transfer took too long: this is a new call with Gamma.");
  });

  test("the notice of a move that did not reach the other server does not claim the transfer", () => {
    const away = { text: "Call transferred to Gamma on Mac.", transfer: { from: { agentId: "beta", name: "Beta", callId: "c5" }, to: { agentId: "gamma", name: "Gamma", environment: mac } } };
    assert.equal(transferNotice(away, new Set()), "Call transferred to Gamma on Mac.");
    assert.equal(transferNotice(away, new Set(["c4"])), "Call transferred to Gamma on Mac.");
    assert.equal(transferNotice(away, new Set(["c5"])), "The call did not reach Gamma on Mac.");
    const here = { text: "Call transferred to Beta.", transfer: { from: { agentId: "alpha", name: "Alpha", callId: "c5" }, to: { agentId: "beta", name: "Beta", callId: "c6" } } };
    assert.equal(transferNotice(here, new Set(["c5"])), "Call transferred to Beta.");
    assert.equal(transferNotice({ text: "Context refreshed from memory" }, new Set(["c5"])), "Context refreshed from memory");
    assert.equal(transferNotice(null, new Set()), "");
  });

  test("a leg that ends towards another server while the server list is empty asks for the list again", () => {
    const away = call({ id: "c1", status: "ended", to: { agentId: "front", name: "Front", environment: mac, ticket: "t1" } });
    assert.equal(wantsServers(on("c1"), away, []), true);
    assert.equal(wantsServers(on("c1"), away, null), true);
    assert.equal(wantsServers(on("c1"), away, servers), false);
    assert.equal(wantsServers(on("c2"), away, []), false);
    assert.equal(wantsServers(null, away, []), false);
    assert.equal(wantsServers(on("c1"), call({ id: "c1", status: "ended" }), []), false);
    assert.equal(wantsServers(on("c1"), call({ id: "c1", status: "ended", to: { agentId: "beta", name: "Beta", callId: "c2" } }), []), false);
  });
});

describe("the next agent's look on the ended leg (section 27.11)", () => {
  test("a look the server sends with to is kept, a malformed one dropped, an absent one stays absent", () => {
    assert.deepEqual(peerOf({ agentId: "gamma", name: "Gamma", look: "round-green-tuft" }), { agentId: "gamma", name: "Gamma", look: "round-green-tuft" });
    assert.deepEqual(peerOf({ agentId: "gamma", name: "Gamma", look: null }), { agentId: "gamma", name: "Gamma", look: null });
    assert.deepEqual(peerOf({ agentId: "gamma", name: "Gamma", look: 7 }), { agentId: "gamma", name: "Gamma" });
    assert.deepEqual(peerOf({ agentId: "gamma", name: "Gamma" }), { agentId: "gamma", name: "Gamma" });
  });
});
