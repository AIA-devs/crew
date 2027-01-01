import { strict as assert } from "node:assert";
import { test } from "node:test";
import { environmentsOf } from "../web/src/environments.ts";
import { captionAuthor, inviteChoices, liveCaptions, matchesFloor, meetingRoster, scopeRows } from "../web/src/meeting.ts";
import type { AgentView, MeetingFloor, RoomSeat } from "../web/src/types.ts";

const host: RoomSeat = { agentId: "owl", name: "Owl", environment: null, task: null, state: "here", leftAt: null, look: "round-orange-tuft" };
const guest: RoomSeat = { ...host, name: "Night owl", environment: { name: "Lab", url: "https://lab.invalid" }, look: "tri-pink-heart" };
const second: RoomSeat = { ...host, name: "Robin", agentId: "robin" };

function agent(id: string, name: string): AgentView {
  return { id, name, status: "idle", unread: 0, openQuestions: 0, attention: 0, contextTokens: null, model: "", link: null, subagents: [] };
}

function room(activeSpeaker: RoomSeat, participants: RoomSeat[]): MeetingFloor {
  return { roomId: "one", floorVersion: 4, revision: 7, activeSpeaker, pendingSpeaker: null, participants };
}

test("a server and agent pair is one seat, with its own artwork, role and switch target", () => {
  const local = agent("owl", "Home owl");
  const floor = room(guest, [host, guest, { ...guest, environment: { ...guest.environment!, name: "LAB" } }]);
  floor.pendingSpeaker = host;
  const [first, other, duplicate] = meetingRoster(floor, host.agentId, "Home", [local]);
  assert.equal(duplicate, undefined);
  assert.equal(first!.name, "Night owl");
  assert.equal(first!.server, "Lab");
  assert.equal(first!.host, false);
  assert.equal(first!.look!.color, "pink");
  assert.deepEqual(first!.to, { agentId: "owl", environment: "Lab" });
  assert.equal(other!.name, "Home owl");
  assert.equal(other!.look!.color, "orange");
  assert.equal(other!.host, true);
  assert.equal(other!.pending, true);
  assert.deepEqual(other!.to, { agentId: "owl" });
});

test("hand order is independent of participant order and tasks never become switch payloads", () => {
  const late = { ...second, state: "left" as const, handRaised: true, handOrder: 18 };
  const early = { ...guest, state: "left" as const, handRaised: true, handOrder: 4, task: { threadId: "private", title: "Not shared" } };
  const lineup = (active: RoomSeat) => meetingRoster(room(active, [late, host, early]), host.agentId, "Home", []);
  assert.deepEqual(lineup(host).map((m) => [m.name, m.hand]), [["Owl", null], ["Night owl", 1], ["Robin", 2]]);
  assert.deepEqual(lineup(second).map((m) => [m.name, m.hand]), [["Robin", null], ["Night owl", 1], ["Owl", null]]);
  assert.doesNotMatch(JSON.stringify(lineup(host)), /Not shared|private/);
});

test("invite names distinguish local namesakes even when one already has a seat", () => {
  const agents = [agent("owl", "Owl"), agent("second", "Owl")];
  const all = inviteChoices(room(guest, [guest]), agents, [], {});
  assert.deepEqual(all.map((c) => c.name), ["Owl (owl)", "Owl (second)"]);
  const [remaining] = inviteChoices(room(host, [host]), agents, [], {});
  assert.equal(remaining!.name, "Owl (second)");
  assert.deepEqual(remaining!.to, { agentId: "second" });
});

test("the invite list excludes the remote front bird already present and keeps unrelated destinations", () => {
  const servers = environmentsOf({ environments: [
    { name: "Home", url: "https://home.invalid" },
    { ...guest.environment, front: { agentId: "owl", name: "Night owl" } },
    { name: "West", url: "https://west.invalid" }
  ] }, "https://home.invalid");
  const options = inviteChoices(room(guest, [host, guest]), [agent("owl", "Owl"), agent("robin", "Robin")], servers, {});
  assert.deepEqual(options.map((o) => o.to), [{ agentId: "robin" }, { environment: "West" }]);
});

test("the transcript retains the speaker from each line across a return", () => {
  const line = { who: "agent" as const, text: "Hello", at: "" };
  assert.equal(captionAuthor({ ...line, speaker: guest }, "Owl"), "Night owl · Lab");
  assert.equal(captionAuthor({ ...line, speaker: second }, "Owl"), "Robin");
  assert.equal(captionAuthor({ ...line, who: "andrei", speaker: guest }, "Owl"), "You");
  assert.equal(captionAuthor(line, "Owl"), "Owl");
});

test("live captions and audio follow the committed version and server, keeping transcript indices", () => {
  const floor = room(guest, [host, guest]);
  floor.pendingSpeaker = host;
  assert.equal(matchesFloor(floor, guest, 4), true);
  assert.equal(matchesFloor(floor, host, 4), false);
  assert.equal(matchesFloor(floor, guest, 2), false);
  assert.equal(matchesFloor(floor, guest, undefined), false);
  const line = { who: "agent" as const, text: "Hello", at: "" };
  const transcript = [
    { ...line, speaker: guest, floorVersion: 2 },
    { ...line, speaker: host, floorVersion: 3 },
    { ...line, who: "andrei" as const, speaker: guest, floorVersion: 4 },
    { ...line, floorVersion: 4 },
    { ...line, speaker: host, floorVersion: 4 },
    line
  ];
  assert.deepEqual(liveCaptions(transcript, floor).map(({ line, index }) => [index, captionAuthor(line, "Owl")]), [[2, "You"], [3, "Night owl · Lab"]]);
  assert.deepEqual(liveCaptions(transcript, { ...floor, floorVersion: 5 }), []);
});

test("the designated contact is independent of the last speaker, host, direct requests and waiting hands", () => {
  const worker = { ...guest, agentId: "work", name: "Worker", handRaised: true, handOrder: 1 };
  const floor = room(host, [host, worker, guest, second]);
  floor.scopes = [
    { kind: "server", name: "Lab", environment: "Lab", agentId: guest.agentId, agentName: guest.name },
    { kind: "project", name: "Orbit", environment: "Lab", agentId: "lead", agentName: "Lead" },
    { kind: "project", name: "Home project", environment: "Home", local: true, agentId: second.agentId, agentName: second.name }
  ];
  assert.deepEqual(scopeRows(floor, "").map((r) => r.choice?.to), [
    { environment: "Lab", agentId: "owl" }, { environment: "Lab", agentId: "lead" }, { agentId: "robin" }
  ]);
  const lineup = meetingRoster(floor, "owl", "Home", []);
  assert.deepEqual(lineup.map((m) => m.orchestrator), [false, false, true, true]);
  assert.equal(lineup[1]!.hand, 1);
  assert.deepEqual(lineup[1]!.to, { environment: "Lab", agentId: "work" });
});

test("missing and conflicting designations disable their rows and never fall back to a front bird", () => {
  const floor = room(host, [host, guest]);
  floor.scopes = [
    { kind: "server", name: "Lab", environment: "Lab", agentId: null, agentName: null, error: "No orchestrator configured" },
    { kind: "project", name: "Orbit", environment: "Lab", agentId: "x", agentName: "A" },
    { kind: "project", name: "orbit", environment: "LAB", agentId: "y", agentName: "B" }
  ];
  const rows = scopeRows(floor, "Home");
  assert.deepEqual(rows.map((r) => r.detail), ["No orchestrator configured", "Multiple orchestrators"]);
  assert.ok(rows.every((r) => !r.choice));
  assert.deepEqual(inviteChoices(floor, [], [{ name: "Lab", url: "https://lab.invalid", current: false, front: "Wrong contact" }], {}), []);
});
