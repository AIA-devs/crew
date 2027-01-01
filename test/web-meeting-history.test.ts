import { strict as assert } from "node:assert";
import { test } from "node:test";
import { birdKey, dialGroup, directoryOf, linkedGroup, recentMeetings, rememberMeeting, type Choice } from "../web/src/meetingHistory.ts";
import { meetingRoster, speakerLabel } from "../web/src/meeting.ts";
import type { CallView, RoomSeat } from "../web/src/types.ts";

const home = { name: "Home", url: "https://home.invalid" };
const lab = { name: "Lab", url: "https://lab.invalid" };
const agents = [{ id: "alpha", name: "Owl", inCall: false }, { id: "beta", name: "Owl", inCall: false }];
function directory(local = home) {
  const birds = directoryOf([home, lab].map((s) => ({ ...s, local: s === local, agents })), local.url).flatMap((s) => s.birds);
  return new Map<string, Choice>(birds.map((b) => [birdKey(b), b]));
}

test("the roster disambiguates two birds with one name on a server and retains each exact switch address", () => {
  const [activeSpeaker, guest] = agents.map(({ id, name }): RoomSeat => ({ name, agentId: id, environment: lab, task: null, state: "here", leftAt: null, look: null }));
  const floor = { roomId: "one", activeSpeaker, participants: [activeSpeaker, guest], pendingSpeaker: null, floorVersion: 1, revision: 1 };
  const roster = meetingRoster(floor, "host", home.name, []);
  assert.equal(speakerLabel(floor), "Owl (alpha) · Lab");
  assert.deepEqual(roster.map((m) => [m.name, m.to]), [
    ["Owl (alpha)", { environment: "Lab", agentId: "alpha" }],
    ["Owl (beta)", { environment: "Lab", agentId: "beta" }]
  ]);
});

test("redial verifies the exact server and bird, rejects stale, repeated, busy and task targets and forwards only addresses", () => {
  const choices = directory();
  const [alpha, beta, other] = [...choices.values()];
  assert.deepEqual(dialGroup([other, alpha, beta], choices), { host: "alpha", participants: [
    { environment: "Lab", agentId: "alpha" }, { agentId: "alpha" }, { agentId: "beta" }
  ] });
  assert.equal(dialGroup([alpha, alpha], choices), null);
  assert.equal(dialGroup([alpha, { ...other, task: true }], choices), null);
  assert.equal(dialGroup([alpha, { ...other, server: "Old" }], choices), null);
  assert.equal(dialGroup([alpha, { ...other, url: "https://old.invalid" }], choices), null);
  assert.equal(dialGroup([alpha, { ...other, agentId: "deleted" }], choices), null);
  other.busy = true;
  assert.equal(dialGroup([alpha, other], choices), null);
});

test("a group without a local host opens a picker on the chosen server and cannot invent a local anchor", () => {
  const choices = directory();
  const group = dialGroup([...choices.values()].slice(2), choices);
  assert.ok(group && "prepare" in group);
  const target = new URL(group.prepare);
  assert.equal(target.origin, lab.url);
  const selected = linkedGroup(target.hash);
  assert.ok(selected);
  assert.deepEqual(dialGroup(selected, directory(lab)), { host: "alpha", participants: [{ agentId: "alpha" }, { agentId: "beta" }] });
  assert.equal(linkedGroup("#/meetings?birds=%notvalid"), null);
});

test("one entry per real group call keeps its host first across switches and omits drafts, tasks, pending seats and transcripts", (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let raw = "bad";
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: () => raw, setItem: (_key: string, value: string) => { raw = value; }
  } });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const active: RoomSeat = { agentId: "alpha", name: "Owl", task: null, environment: null, state: "here", leftAt: null, look: null };
  const away = { ...active, environment: lab };
  const task = { ...active, agentId: "private-slug", name: "private task", task: { title: "private title", threadId: "private id" } };
  const call: CallView = {
    id: "one", agentId: "alpha", direction: "in", status: "active", startedAt: "now", endedAt: null, reason: null,
    transcript: [{ who: "andrei", text: "private text", at: "" }],
    floor: { roomId: "one", activeSpeaker: active, pendingSpeaker: { ...active, name: "private" }, participants: [active], floorVersion: 1, revision: 1 }
  };
  rememberMeeting(call, home);
  assert.deepEqual(recentMeetings(), []);
  call.floor!.participants.push(away);
  rememberMeeting(call, home);
  call.floor!.activeSpeaker = away;
  call.floor!.participants = [away, active, task];
  rememberMeeting(call, home);
  assert.deepEqual(recentMeetings().map((m) => m.birds.map((b) => [b.server, b.agentId])), [[["Home", "alpha"], ["Lab", "alpha"], ["Home", "task-3"]]]);
  assert.equal(dialGroup(recentMeetings()[0].birds, directory()), null);
  assert.doesNotMatch(raw, /private/);
  call.floor!.participants = [active, { ...task, environment: lab, task: null, taskOnly: true }];
  call.floor!.activeSpeaker = call.floor!.participants[1];
  rememberMeeting(call, home);
  assert.doesNotMatch(raw, /private/);
  assert.equal(recentMeetings()[0].birds[1].task, true);
  for (let i = 0; i < 21; i++) rememberMeeting({ ...call, id: String(i) }, home);
  assert.equal(recentMeetings().length, 20);
  assert.equal(recentMeetings()[0].id, "20");
});
