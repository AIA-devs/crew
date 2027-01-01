import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { chromiumArgs, liveTracks, open, speechWav, trackMedia, trackPage, type Frame } from "./helpers.ts";

trackPage(test);
test.setTimeout(60_000);
test.use({ launchOptions: { args: [...chromiumArgs, "--use-file-for-fake-audio-capture=" + speechWav] } });

const agents = ["Alpha", "Beta"].map((name) => ({
  id: name.toLowerCase(), name, status: "idle", unread: 0, openQuestions: 0, attention: 0,
  contextTokens: null, model: "fake", link: null, subagents: [], inCall: false
}));

function room(id: string) {
  const participants = agents.map(({ id: agentId, name }, index) => ({
    agentId, name, state: index ? "left" : "here", environment: null, look: null, task: null, leftAt: null
  }));
  return {
    id, agentId: "alpha", status: "active", direction: "in", startedAt: new Date().toISOString(), transcript: [],
    floor: { roomId: id, revision: 1, floorVersion: 1, participants, activeSpeaker: participants[0], pendingSpeaker: null }
  };
}

async function dialing(page: Page, roomId: string) {
  const sent: Frame[] = [];
  const sockets: WebSocketRoute[] = [];
  const call = room(roomId);
  const history = { id: 1, agentId: "alpha", role: "system", kind: "call", body: { ...call, callId: roomId }, createdAt: call.startedAt };
  await trackMedia(page);
  await page.route("**/api/meetings", (route) => route.fulfill({ json: { servers: [{ name: "Home", url: "", local: true, agents }] } }));
  await page.routeWebSocket("**/ws", (ws) => {
    sockets.push(ws);
    ws.onMessage((data) => {
      if (typeof data === "string") sent.push(JSON.parse(data));
    });
    ws.send(JSON.stringify({ t: "snapshot", agents, messages: { alpha: sockets.length === 1 ? [] : [history], beta: [] } }));
  });
  await open(page, "#/alpha");
  await page.getByRole("button", { name: "Meetings", exact: true }).click();
  for (const name of ["Alpha", "Beta"]) await page.getByRole("checkbox", { name: new RegExp(name) }).check();
  await page.getByRole("button", { name: "Start meeting" }).click();
  const starts = () => sent.filter((frame) => frame.t === "call.start");
  await expect.poll(() => starts().length).toBe(1);
  const start = starts()[0]!;
  expect(start.participants).toEqual([{ agentId: "alpha" }, { agentId: "beta" }]);
  await expect.poll(() => liveTracks(page)).toBe(1);
  const send = (frame: object) => sockets.at(-1)!.send(JSON.stringify(frame));
  const sync = async () => {
    const count = () => sent.filter((f) => f.t === "pong").length;
    const before = count();
    send({ t: "ping" });
    await expect.poll(count).toBeGreaterThan(before);
  };
  const disconnect = async () => {
    const count = sockets.length;
    await sockets.at(-1)!.close();
    await expect.poll(() => sockets.length).toBe(count + 1);
    await sync();
  };
  await disconnect();
  expect(starts()).toEqual([start, start]);
  send({ t: "call", call: room("other-broadcast") });
  send({ t: "ack", clientId: "different-start", callId: roomId });
  await sync();
  const addressed = () => sent.filter((f) => f.callId || f.t === "voice.message");
  expect(addressed()).toEqual([]);
  await expect(page.locator(".call-text-input")).toBeDisabled();
  return { send, sync, disconnect, starts, addressed, clientId: start.clientId };
}

for (const [outcome, ack] of [
  ["rejection", { error: "Host is busy" }],
  ["missing call ID", {}]
] as const) {
  test("a pending group ignores another device's meeting before a " + outcome, async ({ page }) => {
    const { send, sync, addressed, clientId } = await dialing(page, "theirs");
    send({ t: "ack", clientId, ...ack });
    await sync();
    await expect.poll(() => liveTracks(page)).toBe(0);
    await expect(page.getByRole("button", { name: "End call" })).toHaveCount(0);
    expect(addressed()).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem("crew.meetings.v1"))).toBeNull();
  });
}

test("a matching replay ack links once, keeps one microphone and rejoins only the verified room", async ({ page }) => {
  const { send, disconnect, starts, addressed, clientId } = await dialing(page, "ours");
  send({ t: "ack", clientId, callId: "ours" });
  await expect(page.locator(".meet-bird.is-active")).toContainText("Alpha");
  await expect.poll(() => addressed().some((f) => f.t === "call.utterance"), { timeout: 35_000 }).toBe(true);
  await disconnect();
  expect(starts()).toHaveLength(2);
  expect(addressed().filter((f) => f.t === "call.accept")).toHaveLength(1);
  expect(await liveTracks(page)).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { __streams: MediaStream[] }).__streams.length)).toBe(1);
  await page.getByRole("button", { name: "End call" }).click();
  await expect.poll(() => addressed().filter((f) => f.t === "call.end").length).toBe(1);
  expect(addressed().every((f) => f.callId === "ours")).toBe(true);
});

test("cancel before ack never ends a same-host broadcast or retries the cancelled group", async ({ page }) => {
  const { send, sync, disconnect, starts, addressed, clientId } = await dialing(page, "theirs");
  await page.getByRole("button", { name: "End call" }).click();
  await expect.poll(() => liveTracks(page)).toBe(0);
  send({ t: "call", call: room("new-on-another-device") });
  await sync();
  expect(addressed()).toEqual([]);
  await disconnect();
  expect(starts()).toHaveLength(2);
  send({ t: "ack", clientId, callId: "late-own-room" });
  await sync();
  expect(addressed()).toEqual([{ t: "call.end", callId: "late-own-room" }]);
});

test("an ended room in history stays closed after its cached success ack", async ({ page }) => {
  const { send, sync, addressed, clientId } = await dialing(page, "ended");
  send({ t: "call", call: { ...room("ended"), status: "ended" } });
  send({ t: "ack", clientId, callId: "ended" });
  await sync();
  await expect.poll(() => liveTracks(page)).toBe(0);
  expect(addressed()).toEqual([]);
});

test("a normal remote hang-up after a successful replay is not a connection loss", async ({ page }) => {
  const { send, clientId } = await dialing(page, "ours");
  send({ t: "ack", clientId, callId: "ours" });
  await expect(page.locator(".meet-bird.is-active")).toContainText("Alpha");
  send({ t: "call", call: { ...room("ours"), status: "ended" } });
  await expect(page.locator(".toast")).toHaveText("Call ended");
  await expect.poll(() => liveTracks(page)).toBe(0);
});
