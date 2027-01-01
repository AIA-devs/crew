import { expect, test } from "@playwright/test";
import { expectFrame, frames, goOnline, liveTracks, notes, open, shot, stubNotifications, trackMedia, trackPage } from "./helpers.ts";

trackPage(test);

test.use({ viewport: { width: 1280, height: 860 } });

test("recording a voice message disables the call button and an accepted call cancels the recording", async ({ page, request }) => {
  await open(page, "#/heartbit");
  const callButton = page.getByRole("button", { name: "Call HeartBit" });
  await expect(callButton).toBeEnabled();
  await page.getByRole("button", { name: "Record a voice message" }).click();
  const rec = page.locator(".composer .recording");
  await expect(rec).toBeVisible();
  await expect(callButton).toBeDisabled();
  const ring = await (await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Срочно" } })).json();
  await page.getByRole("alertdialog", { name: "HeartBit is calling" }).getByRole("button", { name: "Accept call" }).click();
  await expectFrame(request, { t: "call.accept", callId: ring.id });
  await expect(page.getByRole("dialog", { name: "Call with HeartBit" })).toBeVisible();
  await expect(rec).toBeHidden();
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "voice.message")).toHaveLength(0);
  await page.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId: ring.id });
});

test("a call ended by the server closes the overlay and releases the microphone", async ({ page, request }) => {
  test.setTimeout(90_000);
  await trackMedia(page);
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const start = await expectFrame(request, { t: "call.start", agentId: "rvn" });
  expect(typeof start.clientId).toBe("string");
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  await expect.poll(() => liveTracks(page), { timeout: 45_000 }).toBeGreaterThan(0);
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  await request.post("/__mock/end-call", { data: { callId } });
  await expect(dialog).toBeHidden();
  await expect(page.locator(".toast")).toHaveText("Call ended");
  await expect.poll(() => liveTracks(page)).toBe(0);
  await expect(page.locator(`[data-call="${callId}"] .callrow-status`)).toHaveText(/^\d+:\d\d$/);
});

test("a ring that becomes missed closes the overlay and its notification", async ({ page, request }) => {
  await stubNotifications(page);
  await open(page, "#/rvn");
  const ring = await (await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Нужен профиль подписи", missAfterMs: 1500 } })).json();
  const dialog = page.getByRole("alertdialog", { name: "HeartBit is calling" });
  await expect(dialog).toBeVisible();
  await expect.poll(async () => (await notes(page)).filter((n) => n.title === "HeartBit is calling").length).toBe(1);
  expect((await notes(page)).find((n) => n.title === "HeartBit is calling")?.closed).toBe(false);
  await expect(dialog).toBeHidden({ timeout: 5_000 });
  await expect.poll(async () => (await notes(page)).find((n) => n.title === "HeartBit is calling")?.closed).toBe(true);
  await page.locator('[data-agent="heartbit"]').click();
  await expect(page.locator(`[data-call="${ring.id}"] .callrow-label`)).toHaveText("Missed call");
  await expect(page.locator(".bubble-agent").last()).toContainText("Missed call. Reason: Нужен профиль подписи");
});

test("the call screen takes focus and makes only the covered workspace inert, then focus comes back", async ({ page, request }) => {
  await open(page, "#/rvn");
  const input = page.getByRole("textbox", { name: "Message RVN" });
  await input.click();
  await expect(input).toBeFocused();
  await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Вопрос" } });
  const incoming = page.getByRole("alertdialog", { name: "HeartBit is calling" });
  await expect(incoming.getByRole("button", { name: "Accept call" })).toBeFocused();
  await expect(page.locator(".layout")).not.toHaveAttribute("inert", "");
  await incoming.getByRole("button", { name: "Decline call" }).click();
  await expect(incoming).toBeHidden();
  await expect(page.locator(".layout")).not.toHaveAttribute("inert", "");
  await expect(input).toBeFocused();
  const callButton = page.getByRole("button", { name: "Call RVN" });
  await callButton.click();
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.getByRole("button", { name: "End call" })).toBeFocused();
  await expect(page.locator(".layout")).not.toHaveAttribute("inert", "");
  await expect(page.locator(".workspace-detail")).toHaveAttribute("inert", "");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expectFrame(request, { t: "call.end" });
  await expect(callButton).toBeFocused();
});

test("another agent ringing during a call shows a line to hang up and answer", async ({ page, request }) => {
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const first = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(first.locator(".call-phase-label")).toHaveText("listening");
  const rvnCall = await page.locator(".callrow").last().getAttribute("data-call");
  await first.getByRole("button", { name: "Minimize call" }).click();
  await expect(first).toBeHidden();
  const ring = await (await request.post("/__mock/ring", { data: { agentId: "recapp", reason: "Готов эпизод" } })).json();
  await expect(first).toBeVisible();
  const line = first.locator(".call-other");
  await expect(line).toContainText("RECAPP is calling");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await shot(page, "desktop-light-call-other-ring");
  await line.getByRole("button", { name: "End and answer" }).click();
  await expectFrame(request, { t: "call.end", callId: rvnCall as string });
  await expectFrame(request, { t: "call.accept", callId: ring.id });
  const second = page.getByRole("dialog", { name: "Call with RECAPP" });
  await expect(second).toBeVisible();
  await expect(second.locator(".call-transcript")).toContainText("Готов эпизод");
  await second.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId: ring.id });
});

test("starting a call in a second tab ends the call in the first tab", async ({ page, request }) => {
  await open(page, "#/rvn");
  const other = await page.context().newPage();
  await open(other, "#/heartbit");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const first = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(first.locator(".call-phase-label")).toHaveText("listening");
  const rvnCall = await page.locator(".callrow").last().getAttribute("data-call");
  await other.getByRole("button", { name: "Call HeartBit" }).click();
  await expect(other.getByRole("dialog", { name: "Call with HeartBit" })).toBeVisible();
  await expect(first).toBeHidden();
  await expectFrame(request, { t: "call.end", callId: rvnCall as string });
  await other.getByRole("button", { name: "End call" }).click();
  await expect.poll(async () => (await frames(request)).filter((f) => f.t === "call.end").length).toBe(2);
  await other.close();
});

test("a call that joins the agent's own ring is linked by the ack's callId and outlives the connect timeout", async ({ page, request }) => {
  await page.clock.install();
  await open(page, "#/rvn");
  await request.post("/__mock/config", { data: { raceRing: true } });
  await page.getByRole("button", { name: "Call RVN" }).click();
  const start = await expectFrame(request, { t: "call.start", agentId: "rvn" });
  expect(typeof start.clientId).toBe("string");
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  await expect(dialog.locator(".call-timer")).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  const row = page.locator(".row-agent .callrow").last();
  await expect(row.locator(".callrow-label")).toHaveText("Call in progress");
  const callId = await row.getAttribute("data-call");
  await page.clock.fastForward("00:20");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  expect((await frames(request)).filter((f) => f.t === "call.end")).toHaveLength(0);
  await dialog.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId: callId as string });
});

test("call.moved releases the microphone without ending the call", async ({ page, request }) => {
  test.setTimeout(90_000);
  await trackMedia(page);
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  await expect.poll(() => liveTracks(page), { timeout: 45_000 }).toBeGreaterThan(0);
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  await request.post("/__mock/move", { data: { callId } });
  await expect(dialog).toBeHidden();
  await expect.poll(() => liveTracks(page)).toBe(0);
  await expect(page.locator(".toast")).toContainText("The call continues on another device");
  await expect(page.locator(".call-strip")).toContainText("Call in progress");
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "call.end")).toHaveLength(0);
});

test("joining the same call from a second tab releases the first tab without ending the call", async ({ page, request }) => {
  await request.post("/__mock/config", { data: { noMoved: true } });
  await open(page, "#/rvn");
  const other = await page.context().newPage();
  await open(other, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const first = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(first.locator(".call-phase-label")).toHaveText("listening");
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  const strip = other.locator(".call-strip");
  await expect(strip).toContainText("Call in progress");
  await strip.getByRole("button", { name: "Join" }).click();
  await expect(other.getByRole("dialog", { name: "Call with RVN" })).toBeVisible();
  await expect(first).toBeHidden();
  await expect(page.locator(".toast")).toContainText("The call continues in another tab");
  await expectFrame(request, { t: "call.accept", callId: callId as string });
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "call.end")).toHaveLength(0);
  await other.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId: callId as string });
  await other.close();
});

test("the call screen shows «offline» while offline and resets the phase after reconnecting", async ({ page, request }) => {
  await open(page, "#/heartbit");
  await page.getByRole("button", { name: "Call HeartBit" }).click();
  const dialog = page.getByRole("dialog", { name: "Call with HeartBit" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  await request.post("/__mock/broadcast", { data: { t: "call.phase", callId, phase: "speaking" } });
  await expect(dialog.locator(".call-phase-label")).toHaveText("speaking");
  await request.post("/__mock/clear-frames");
  await request.post("/__mock/offline", { data: { on: true } });
  await expect(dialog.locator(".call-phase-label")).toHaveText("offline");
  await expect(dialog.locator(".call-offline")).toContainText("Connection lost");
  await shot(page, "desktop-light-call-offline");
  await request.post("/__mock/offline", { data: { on: false } });
  await goOnline(page);
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening", { timeout: 15_000 });
  await expect(dialog.locator(".call-offline")).toHaveCount(0);
  await expectFrame(request, { t: "call.accept", callId: callId as string });
  await dialog.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId: callId as string });
});

test("agent texts spoken in a call stay out of the chat list", async ({ page, request }) => {
  await open(page, "#/recapp");
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "agent", kind: "text", body: { text: "Сказано в звонке", via: "call" } } });
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "agent", kind: "text", body: { text: "Обычное сообщение", via: "text" } } });
  await expect(page.locator(".bubble-agent")).toHaveCount(1);
  await expect(page.locator(".bubble-agent")).toContainText("Обычное сообщение");
  await expect(page.getByText("Сказано в звонке")).toHaveCount(0);
});

test("a call dropped by a server restart closes with «The call dropped»", async ({ page, request }) => {
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  await request.post("/__mock/restart");
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(page.locator(".toast")).toHaveText("The call dropped");
  await expect(page.locator(`[data-call="${callId}"] .callrow-status`)).toHaveText(/^\d+:\d\d$/);
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "voice.message" || f.t === "call.end")).toHaveLength(0);
});

test("voice problems show inside the call, an unheard greeting is marked, and call banners go when the call ends", async ({ page, request }) => {
  await request.post("/__mock/config", { data: { ttsDown: true } });
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.locator(".call-voice")).toHaveText("The agent’s voice is unavailable right now.");
  const line = dialog.locator(".tline-agent").first();
  await expect(line).toContainText("Да, слушаю.");
  await expect(line).toContainText("(not heard)");
  await expect(page.locator(".banner")).toHaveCount(0);
  await request.post("/__mock/broadcast", { data: { t: "banner", level: "error", text: "T3 isn’t answering · Speech isn’t being recognized in this call." } });
  await expect(dialog.locator(".call-voice")).toHaveText("Speech isn’t being recognized in this call.");
  await expect(page.locator(".banner-text")).toHaveText("T3 isn’t answering");
  await shot(page, "desktop-light-call-voice-down");
  await dialog.getByRole("button", { name: "End call" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".banner-text")).toHaveText("T3 isn’t answering");
  await expect(page.getByText("Speech isn’t being recognized")).toHaveCount(0);
  await request.post("/__mock/broadcast", { data: { t: "banner", level: "error", text: "The agent’s voice is unavailable right now." } });
  await page.waitForTimeout(300);
  await expect(page.locator(".banner")).toHaveCount(0);
});

test("a greeting whose audio arrived is not marked as unheard", async ({ page, request }) => {
  await request.post("/__mock/config", { data: { greetingMs: 1500 } });
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  const line = dialog.locator(".tline-agent").first();
  await expect(line).toContainText("Да, слушаю.");
  await page.waitForTimeout(300);
  await expect(line).not.toContainText("not heard");
  await expect(dialog.locator(".call-voice")).toHaveCount(0);
  await dialog.getByRole("button", { name: "End call" }).click();
});

test("during a call the client retries the connection at least every 3 s", async ({ page, request }) => {
  test.setTimeout(60_000);
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  await request.post("/__mock/offline", { data: { on: true } });
  await expect(dialog.locator(".call-phase-label")).toHaveText("offline");
  await page.waitForTimeout(9_000);
  await request.post("/__mock/offline", { data: { on: false } });
  const t0 = Date.now();
  await expect(page.locator(".sidebar .conn")).toHaveAttribute("data-conn", "open", { timeout: 6_000 });
  expect(Date.now() - t0).toBeLessThan(4_000);
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  await dialog.getByRole("button", { name: "End call" }).click();
});

test("a microphone that does not open at once is explained on the call screen and hanging up cancels it", async ({ page, request }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => new Promise<MediaStream>(() => {});
  });
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Call RVN" }).click();
  const call = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(call.locator(".call-note")).toHaveText("The microphone is taking longer than usual…", { timeout: 10_000 });
  const stall = await expectFrame(request, { t: "call.diag", event: "stall" });
  expect(String(stall.detail)).toMatch(/^opening permission=granted/);
  await call.getByRole("button", { name: "End call" }).click();
  await expect(call).toBeHidden();
});

test("a microphone that gives no audio with no other capture path to try says so and fails after about 8 s", async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    delete (window as unknown as { AudioWorkletNode?: unknown }).AudioWorkletNode;
    AudioContext.prototype.createScriptProcessor = function (this: AudioContext) {
      return this.createGain() as unknown as ScriptProcessorNode;
    };
  });
  await open(page, "#/rvn");
  const clicked = Date.now();
  await page.getByRole("button", { name: "Call RVN" }).click();
  const call = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(call.locator(".call-note")).toHaveText(/^No sound from the microphone\. Check it isn’t muted in the system\. Waiting [56] s more\.$/, { timeout: 6000 });
  expect(Date.now() - clicked).toBeGreaterThan(2000);
  await expect(call.locator(".call-warn")).toContainText("The microphone gives no sound", { timeout: 9000 });
  const failedAfter = Date.now() - clicked;
  expect(failedAfter).toBeGreaterThan(7000);
  expect(failedAfter).toBeLessThan(12_000);
  await expect(call.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(call.locator(".call-note")).toHaveCount(0);
  await call.getByRole("button", { name: "End call" }).click();
  await expect(call).toBeHidden();
});

test("the screen is kept on while a call is open and may sleep again after it", async ({ page, request }) => {
  await page.addInitScript(() => {
    const log: string[] = [];
    (window as unknown as { wakeLog: string[] }).wakeLog = log;
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: {
        request: async (type: string) => {
          log.push(`request ${type}`);
          const lock = new EventTarget() as EventTarget & { released: boolean; type: string; release(): Promise<void> };
          lock.released = false;
          lock.type = type;
          lock.release = async () => {
            if (lock.released) return;
            lock.released = true;
            log.push("release");
            lock.dispatchEvent(new Event("release"));
          };
          return lock;
        },
      },
    });
  });
  const wakeLog = () => page.evaluate(() => (window as unknown as { wakeLog: string[] }).wakeLog.slice());
  await open(page, "#/heartbit");
  expect(await wakeLog()).toEqual([]);
  await page.getByRole("button", { name: "Call HeartBit" }).click();
  await expect.poll(wakeLog).toEqual(["request screen"]);
  const started = await expectFrame(request, { t: "call.start", agentId: "heartbit" });
  expect(started).toBeTruthy();
  await page.getByRole("dialog", { name: "Call with HeartBit" }).getByRole("button", { name: "End call" }).click();
  await expect.poll(wakeLog).toEqual(["request screen", "release"]);
});

test("text typed on the call screen goes to the agent as call words, shows in the transcript and is answered aloud; a paste with no field focused lands there", async ({ page, request, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "#/heartbit");
  await page.getByRole("button", { name: "Call HeartBit" }).click();
  const dialog = page.getByRole("dialog", { name: "Call with HeartBit" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  const field = dialog.getByRole("textbox", { name: "Type a message to HeartBit in the call" });
  await expect(field).toBeEnabled();
  await field.fill("Скинь ссылку на сборку");
  await field.press("Enter");
  const sent = await expectFrame(request, { t: "call.text", agentId: "heartbit", callId, text: "Скинь ссылку на сборку" });
  expect(typeof sent.clientId).toBe("string");
  await expect(field).toHaveValue("");
  await expect(dialog.locator(".tline-andrei").last()).toContainText("Скинь ссылку на сборку");
  await expect(dialog.locator(".tline-agent").last()).toContainText("Понял: Скинь ссылку на сборку");
  await shot(page, "call-typed-text");

  await field.evaluate((el: HTMLInputElement) => el.blur());
  await expect(field).not.toBeFocused();
  await page.evaluate(() => navigator.clipboard.writeText("и ещё одна вещь"));
  await page.keyboard.press("ControlOrMeta+V");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("и ещё одна вещь");
  await expect(page.getByRole("textbox", { name: "Message HeartBit" })).toHaveValue("");

  await request.post("/__mock/end-call", { data: { callId } });
  await expect(dialog).toBeHidden();
});

test("while the agent thinks in a call the phase pill and the call bar say what it is doing", async ({ page, request }) => {
  test.setTimeout(60_000);
  await open(page, "#/heartbit");
  await page.getByRole("button", { name: "Call HeartBit" }).click();
  const call = page.getByRole("dialog", { name: "Call with HeartBit" });
  await expect(call.locator(".call-phase-label")).toHaveText("listening");
  await expectFrame(request, { t: "call.start", agentId: "heartbit" });
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  const set = (kind: string | null) => request.post("/__mock/agent", { data: { id: "heartbit", status: "working", activity: kind ? { kind, at: new Date().toISOString() } : null } });
  await set("web");
  await expect(call.locator(".call-phase-label")).toHaveText("listening");
  await request.post("/__mock/broadcast", { data: { t: "call.phase", callId, phase: "thinking" } });
  await expect(call.locator(".call-phase-label")).toHaveText("searching the web");
  await expect(call.locator('.call-phase.is-in[data-activity="web"] svg')).toHaveCount(1);
  await expect(call.locator(".rings")).toHaveClass(/ph-thinking/);
  await shot(page, "desktop-light-call-web");
  for (const [kind, label] of [["agents", "messaging sub-agents"], ["memory", "checking notes"], ["tools", "running a command"]] as const) {
    await set(kind);
    await expect(call.locator(".call-phase-label")).toHaveText(label);
    await expect(call.locator(`.call-phase.is-in[data-activity="${kind}"]`)).toHaveCount(1);
  }
  await set("thinking");
  await expect(call.locator(".call-phase-label")).toHaveText("thinking");
  await expect(call.locator(".call-phase.is-in .glyph-dots")).toHaveCount(1);
  await set(null);
  await expect(call.locator(".call-phase-label")).toHaveText("thinking");
  await set("agents");
  await expect(call.locator(".call-phase-label")).toHaveText("messaging sub-agents");
  await expect(page.locator(".chat-head .act-tag")).toHaveCount(0);

  await call.getByRole("button", { name: "Minimize call" }).click();
  const bar = page.getByRole("region", { name: "Call with HeartBit" });
  await expect(bar.locator('.bar-phase[data-activity="agents"]')).toHaveText("messaging sub-agents");
  await shot(page, "desktop-light-callbar-agents");
  await request.post("/__mock/broadcast", { data: { t: "call.phase", callId, phase: "speaking" } });
  await expect(bar.locator(".bar-phase")).toHaveText("speaking");
  await expect(bar.locator(".bar-phase")).not.toHaveAttribute("data-activity");
  await bar.getByRole("button", { name: "Open call screen" }).click();
  await expect(call.locator(".call-phase-label")).toHaveText("speaking");
  await call.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId: callId as string });
});
