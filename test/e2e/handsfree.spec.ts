import { expect, test } from "@playwright/test";
import { chromiumArgs, expectFrame, frames, goOnline, open, speechWav, trackPage } from "./helpers.ts";

trackPage(test);

test.use({ viewport: { width: 1280, height: 800 }, launchOptions: { args: [...chromiumArgs, `--use-file-for-fake-audio-capture=${speechWav}`] } });

test("speech becomes utterance frames and speaking over the agent barges in", async ({ page, request }) => {
  test.setTimeout(90_000);
  await request.post("/__mock/config", { data: { callReplies: false } });
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const call = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(call.locator(".call-phase-label")).toHaveText("listening");
  const utter = await expectFrame(request, { t: "call.utterance", mime: "audio/wav" }, 45_000);
  expect(utter.binarySize).toBeGreaterThan(1000);
  await expectFrame(request, { t: "call.hearing", callId: utter.callId as string }, 5_000);
  expect(typeof utter.stream).toBe("string");
  const streamed = await expectFrame(request, { t: "call.stream", callId: utter.callId as string, stream: utter.stream as string }, 5_000);
  expect(streamed.binarySize).toBeGreaterThanOrEqual(3200);
  await expect(call.locator(".call-transcript")).toContainText("тестовая фраза");
  await expect(call.locator(".call-phase-label")).toHaveText("thinking");
  await request.post("/__mock/broadcast", { data: { t: "call.phase", callId: utter.callId, phase: "speaking" } });
  await expectFrame(request, { t: "call.bargein", callId: utter.callId as string }, 45_000);
  await expect(call.locator(".call-phase-label")).toHaveText(/listening|thinking/);
  await call.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId: utter.callId as string });
});

test("the agent's voice that arrives while he is already talking is stopped at once and the server is told", async ({ page, request }) => {
  test.setTimeout(90_000);
  await request.post("/__mock/config", { data: { callReplies: false } });
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const call = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(call.locator(".call-phase-label")).toHaveText("listening");
  const hearing = await expectFrame(request, { t: "call.hearing" }, 45_000);
  await request.post("/__mock/clear-frames");
  await request.post("/__mock/speak", { data: { callId: hearing.callId } });
  await expectFrame(request, { t: "call.bargein", callId: hearing.callId as string }, 3_000);
  const sent = await frames(request);
  const bargein = sent.findIndex((f) => f.t === "call.bargein");
  const utterance = sent.findIndex((f) => f.t === "call.utterance");
  expect(utterance === -1 || bargein < utterance, "stopped in the middle of his phrase, not at his next one").toBe(true);
  expect(sent.filter((f) => f.t === "call.bargein")).toHaveLength(1);
  await call.getByRole("button", { name: "End call" }).click();
});

test("utterances spoken while the connection is down are queued and sent once it returns", async ({ page, request }) => {
  test.setTimeout(150_000);
  await request.post("/__mock/config", { data: { callReplies: false } });
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const call = page.getByRole("dialog", { name: "Call with RVN" });
  const first = await expectFrame(request, { t: "call.utterance", mime: "audio/wav" }, 45_000);
  const callId = first.callId as string;
  await request.post("/__mock/offline", { data: { on: true } });
  await expect(call.locator(".call-phase-label")).toHaveText("offline");
  await expect(call.locator(".call-offline")).toContainText("phrases: ", { timeout: 45_000 });
  await request.post("/__mock/clear-frames");
  await request.post("/__mock/offline", { data: { on: false } });
  await goOnline(page);
  await expectFrame(request, { t: "call.utterance", callId }, 30_000);
  const all = await frames(request);
  const accept = all.findIndex((f) => f.t === "call.accept" && f.callId === callId);
  const utter = all.findIndex((f) => f.t === "call.utterance" && f.callId === callId);
  expect(accept).toBeGreaterThanOrEqual(0);
  expect(accept).toBeLessThan(utter);
  await expect(call.locator(".call-offline")).toHaveCount(0);
  await call.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId });
});

test("phrases buffered offline reach the agent as a voice message when the server restart dropped the call", async ({ page, request }) => {
  test.setTimeout(150_000);
  await request.post("/__mock/config", { data: { callReplies: false } });
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const call = page.getByRole("dialog", { name: "Call with RVN" });
  const first = await expectFrame(request, { t: "call.utterance", mime: "audio/wav" }, 45_000);
  const rvn = { agentId: "rvn", name: "RVN", state: "here", leftAt: null };
  await request.post("/__mock/broadcast", { data: { t: "call", call: {
    id: first.callId, agentId: "rvn", startedAt: new Date().toISOString(), direction: "in", status: "active", reason: null, endedAt: null, transcript: [], room: [rvn],
    floor: { roomId: first.callId, floorVersion: 1, revision: 1, activeSpeaker: rvn, pendingSpeaker: null, participants: [rvn] }
  } } });
  await request.post("/__mock/offline", { data: { on: true } });
  await expect(call.getByText("Reconnecting…")).toBeVisible();
  await page.waitForTimeout(15_000);
  await request.post("/__mock/restart");
  await request.post("/__mock/clear-frames");
  await request.post("/__mock/offline", { data: { on: false } });
  await goOnline(page);
  await expect(call).toBeHidden({ timeout: 15_000 });
  await expect(page.locator(".toast").first()).toHaveText("The call dropped. What you said was sent as a message.");
  const voice = await expectFrame(request, { t: "voice.message", agentId: "rvn", mime: "audio/wav" }, 15_000);
  expect(voice.binarySize).toBeGreaterThan(8000);
  expect(typeof voice.clientId).toBe("string");
  expect((await frames(request)).filter((f) => f.t === "call.utterance")).toHaveLength(0);
  await expect(page.locator(".bubble-me").last()).toContainText("тестовая фраза");
});

test("with the VAD files held back the call hears speech at once and the diagnostics show each stage", async ({ page, request }) => {
  test.setTimeout(120_000);
  await request.post("/__mock/config", { data: { callReplies: false } });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/vad/**", async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  try {
    await open(page, "#/rvn");
    const clicked = Date.now();
    await page.getByRole("button", { name: "Call RVN" }).click();
    const call = page.getByRole("dialog", { name: "Call with RVN" });
    await expect(call).toBeVisible();
    await expect(call.locator(".call-note")).toHaveCount(0, { timeout: 2500 });
    expect(Date.now() - clicked).toBeLessThan(3000);
    const firstFrame = await expectFrame(request, { t: "call.diag", event: "first-frame" });
    expect(Number(/ms=(\d+)/.exec(String(firstFrame.detail))![1])).toBeLessThan(1000);
    expect(String(firstFrame.detail)).toContain("detector=energy");
    const utter = await expectFrame(request, { t: "call.utterance", mime: "audio/wav" }, 20_000);
    expect(utter.binarySize).toBeGreaterThan(32000 * 3);
    expect(Date.now() - clicked).toBeLessThan(15_000);
    const early = (await frames(request)).filter((f) => f.t === "call.diag");
    expect(early.some((f) => f.event === "vad-ready")).toBe(false);
    expect(String(early.find((f) => f.event === "utterance")?.detail)).toContain("detector=energy");
    release();
    await expectFrame(request, { t: "call.diag", event: "vad-ready" }, 30_000);
    await expect.poll(async () => (await frames(request)).some((f) => f.t === "call.diag" && f.event === "detector" && String(f.detail).startsWith("silero")), { timeout: 30_000 }).toBe(true);
    const events = new Set((await frames(request)).filter((f) => f.t === "call.diag").map((f) => f.event));
    for (const event of ["browser", "vad-loading", "mic-open", "capture", "first-frame", "detector", "vad-model", "vad-wasm", "vad-ready"]) expect(events).toContain(event);
    await call.getByRole("button", { name: "End call" }).click();
    await expectFrame(request, { t: "call.end", callId: utter.callId as string });
  } finally {
    release();
  }
});
