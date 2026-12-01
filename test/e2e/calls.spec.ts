import { expect, test } from "@playwright/test";
import { expectFrame, frames, goOnline, liveTracks, notes, open, shot, stubNotifications, trackMedia, trackPage } from "./helpers.ts";

trackPage(test);

test.use({ viewport: { width: 1280, height: 860 } });

test("recording a voice message disables the call button and an accepted call cancels the recording", async ({ page, request }) => {
  await open(page, "#/heartbit");
  const callButton = page.getByRole("button", { name: "Позвонить HeartBit" });
  await expect(callButton).toBeEnabled();
  await page.getByRole("button", { name: "Записать голосовое" }).click();
  const rec = page.locator(".composer .recording");
  await expect(rec).toBeVisible();
  await expect(callButton).toBeDisabled();
  const ring = await (await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Срочно" } })).json();
  await page.getByRole("alertdialog", { name: "HeartBit звонит" }).getByRole("button", { name: "Принять звонок" }).click();
  await expectFrame(request, { t: "call.accept", callId: ring.id });
  await expect(page.getByRole("dialog", { name: "Звонок: HeartBit" })).toBeVisible();
  await expect(rec).toBeHidden();
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "voice.message")).toHaveLength(0);
  await page.getByRole("button", { name: "Завершить звонок" }).click();
  await expectFrame(request, { t: "call.end", callId: ring.id });
});

test("a call ended by the server closes the overlay and releases the microphone", async ({ page, request }) => {
  test.setTimeout(90_000);
  await trackMedia(page);
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const start = await expectFrame(request, { t: "call.start", agentId: "rvn" });
  expect(typeof start.clientId).toBe("string");
  const dialog = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("слушаю");
  await expect.poll(() => liveTracks(page), { timeout: 45_000 }).toBeGreaterThan(0);
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  await request.post("/__mock/end-call", { data: { callId } });
  await expect(dialog).toBeHidden();
  await expect(page.locator(".toast")).toHaveText("Звонок завершён");
  await expect.poll(() => liveTracks(page)).toBe(0);
  await expect(page.locator(`[data-call="${callId}"] .callrow-status`)).toHaveText(/^\d+:\d\d$/);
});

test("a ring that becomes missed closes the overlay and its notification", async ({ page, request }) => {
  await stubNotifications(page);
  await open(page, "#/rvn");
  const ring = await (await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Нужен профиль подписи", missAfterMs: 1500 } })).json();
  const dialog = page.getByRole("alertdialog", { name: "HeartBit звонит" });
  await expect(dialog).toBeVisible();
  await expect.poll(async () => (await notes(page)).filter((n) => n.title === "HeartBit звонит").length).toBe(1);
  expect((await notes(page)).find((n) => n.title === "HeartBit звонит")?.closed).toBe(false);
  await expect(dialog).toBeHidden({ timeout: 5_000 });
  await expect.poll(async () => (await notes(page)).find((n) => n.title === "HeartBit звонит")?.closed).toBe(true);
  await page.locator('[data-agent="heartbit"]').click();
  await expect(page.locator(`[data-call="${ring.id}"] .callrow-status`)).toHaveText("пропущен");
  await expect(page.locator(".bubble-agent").last()).toContainText("Не дозвонился: Нужен профиль подписи");
});

test("call overlays take focus, make the page inert and give focus back", async ({ page, request }) => {
  await open(page, "#/rvn");
  const input = page.getByRole("textbox", { name: "Сообщение для RVN" });
  await input.click();
  await expect(input).toBeFocused();
  await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Вопрос" } });
  const incoming = page.getByRole("alertdialog", { name: "HeartBit звонит" });
  await expect(incoming.getByRole("button", { name: "Принять звонок" })).toBeFocused();
  await expect(page.locator(".layout")).toHaveAttribute("inert", "");
  await incoming.getByRole("button", { name: "Отклонить звонок" }).click();
  await expect(incoming).toBeHidden();
  await expect(page.locator(".layout")).not.toHaveAttribute("inert", "");
  await expect(input).toBeFocused();
  const callButton = page.getByRole("button", { name: "Позвонить RVN" });
  await callButton.click();
  const dialog = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(dialog.getByRole("button", { name: "Завершить звонок" })).toBeFocused();
  await expect(page.locator(".layout")).toHaveAttribute("inert", "");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expectFrame(request, { t: "call.end" });
  await expect(callButton).toBeFocused();
});

test("another agent ringing during a call shows a line to hang up and answer", async ({ page, request }) => {
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const first = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(first.locator(".call-phase-label")).toHaveText("слушаю");
  const rvnCall = await page.locator(".callrow").last().getAttribute("data-call");
  const ring = await (await request.post("/__mock/ring", { data: { agentId: "recapp", reason: "Готов эпизод" } })).json();
  const line = first.locator(".call-other");
  await expect(line).toContainText("RECAPP звонит");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await shot(page, "desktop-light-call-other-ring");
  await line.getByRole("button", { name: "Завершить и ответить" }).click();
  await expectFrame(request, { t: "call.end", callId: rvnCall as string });
  await expectFrame(request, { t: "call.accept", callId: ring.id });
  const second = page.getByRole("dialog", { name: "Звонок: RECAPP" });
  await expect(second).toBeVisible();
  await expect(second.locator(".call-transcript")).toContainText("Готов эпизод");
  await second.getByRole("button", { name: "Завершить звонок" }).click();
  await expectFrame(request, { t: "call.end", callId: ring.id });
});

test("starting a call in a second tab ends the call in the first tab", async ({ page, request }) => {
  await open(page, "#/rvn");
  const other = await page.context().newPage();
  await open(other, "#/heartbit");
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const first = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(first.locator(".call-phase-label")).toHaveText("слушаю");
  const rvnCall = await page.locator(".callrow").last().getAttribute("data-call");
  await other.getByRole("button", { name: "Позвонить HeartBit" }).click();
  await expect(other.getByRole("dialog", { name: "Звонок: HeartBit" })).toBeVisible();
  await expect(first).toBeHidden();
  await expectFrame(request, { t: "call.end", callId: rvnCall as string });
  await other.getByRole("button", { name: "Завершить звонок" }).click();
  await expect.poll(async () => (await frames(request)).filter((f) => f.t === "call.end").length).toBe(2);
  await other.close();
});

test("a call that joins the agent's own ring is linked by the ack's callId and outlives the connect timeout", async ({ page, request }) => {
  await page.clock.install();
  await open(page, "#/rvn");
  await request.post("/__mock/config", { data: { raceRing: true } });
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const start = await expectFrame(request, { t: "call.start", agentId: "rvn" });
  expect(typeof start.clientId).toBe("string");
  const dialog = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("слушаю");
  await expect(dialog.locator(".call-timer")).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  const row = page.locator(".callrow").last();
  await expect(row).toContainText("Входящий звонок");
  const callId = await row.getAttribute("data-call");
  await page.clock.fastForward("00:20");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".call-phase-label")).toHaveText("слушаю");
  expect((await frames(request)).filter((f) => f.t === "call.end")).toHaveLength(0);
  await dialog.getByRole("button", { name: "Завершить звонок" }).click();
  await expectFrame(request, { t: "call.end", callId: callId as string });
});

test("call.moved releases the microphone without ending the call", async ({ page, request }) => {
  test.setTimeout(90_000);
  await trackMedia(page);
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("слушаю");
  await expect.poll(() => liveTracks(page), { timeout: 45_000 }).toBeGreaterThan(0);
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  await request.post("/__mock/move", { data: { callId } });
  await expect(dialog).toBeHidden();
  await expect.poll(() => liveTracks(page)).toBe(0);
  await expect(page.locator(".toast")).toContainText("Звонок продолжен на другом устройстве");
  await expect(page.locator(".call-strip")).toContainText("Идёт звонок");
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "call.end")).toHaveLength(0);
});

test("joining the same call from a second tab releases the first tab without ending the call", async ({ page, request }) => {
  await request.post("/__mock/config", { data: { noMoved: true } });
  await open(page, "#/rvn");
  const other = await page.context().newPage();
  await open(other, "#/rvn");
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const first = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(first.locator(".call-phase-label")).toHaveText("слушаю");
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  const strip = other.locator(".call-strip");
  await expect(strip).toContainText("Идёт звонок");
  await strip.getByRole("button", { name: "Подключиться" }).click();
  await expect(other.getByRole("dialog", { name: "Звонок: RVN" })).toBeVisible();
  await expect(first).toBeHidden();
  await expect(page.locator(".toast")).toContainText("Звонок продолжен в соседней вкладке");
  await expectFrame(request, { t: "call.accept", callId: callId as string });
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "call.end")).toHaveLength(0);
  await other.getByRole("button", { name: "Завершить звонок" }).click();
  await expectFrame(request, { t: "call.end", callId: callId as string });
  await other.close();
});

test("the call screen shows «нет связи» while offline and resets the phase after reconnecting", async ({ page, request }) => {
  await open(page, "#/heartbit");
  await page.getByRole("button", { name: "Позвонить HeartBit" }).click();
  const dialog = page.getByRole("dialog", { name: "Звонок: HeartBit" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("слушаю");
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  await request.post("/__mock/broadcast", { data: { t: "call.phase", callId, phase: "speaking" } });
  await expect(dialog.locator(".call-phase-label")).toHaveText("говорю");
  await request.post("/__mock/clear-frames");
  await request.post("/__mock/offline", { data: { on: true } });
  await expect(dialog.locator(".call-phase-label")).toHaveText("нет связи");
  await expect(dialog.locator(".call-offline")).toContainText("Связь пропала");
  await shot(page, "desktop-light-call-offline");
  await request.post("/__mock/offline", { data: { on: false } });
  await goOnline(page);
  await expect(dialog.locator(".call-phase-label")).toHaveText("слушаю", { timeout: 15_000 });
  await expect(dialog.locator(".call-offline")).toHaveCount(0);
  await expectFrame(request, { t: "call.accept", callId: callId as string });
  await dialog.getByRole("button", { name: "Завершить звонок" }).click();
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

test("a call dropped by a server restart closes with «Звонок оборвался»", async ({ page, request }) => {
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("слушаю");
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  await request.post("/__mock/restart");
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(page.locator(".toast")).toHaveText("Звонок оборвался");
  await expect(page.locator(`[data-call="${callId}"] .callrow-status`)).toHaveText(/^\d+:\d\d$/);
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "voice.message" || f.t === "call.end")).toHaveLength(0);
});

test("voice problems show inside the call, an unheard greeting is marked, and call banners go when the call ends", async ({ page, request }) => {
  await request.post("/__mock/config", { data: { ttsDown: true } });
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(dialog.locator(".call-voice")).toHaveText("Голос агента сейчас недоступен.");
  const line = dialog.locator(".tline-agent").first();
  await expect(line).toContainText("Да, слушаю.");
  await expect(line).toContainText("(не прозвучало)");
  await expect(page.locator(".banner")).toHaveCount(0);
  await request.post("/__mock/broadcast", { data: { t: "banner", level: "error", text: "T3 не отвечает · Не получается распознать речь в звонке." } });
  await expect(dialog.locator(".call-voice")).toHaveText("Не получается распознать речь в звонке.");
  await expect(page.locator(".banner-text")).toHaveText("T3 не отвечает");
  await shot(page, "desktop-light-call-voice-down");
  await dialog.getByRole("button", { name: "Завершить звонок" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".banner-text")).toHaveText("T3 не отвечает");
  await expect(page.getByText("Не получается распознать речь")).toHaveCount(0);
  await request.post("/__mock/broadcast", { data: { t: "banner", level: "error", text: "Голос агента сейчас недоступен." } });
  await page.waitForTimeout(300);
  await expect(page.locator(".banner")).toHaveCount(0);
});

test("a greeting whose audio arrived is not marked as unheard", async ({ page, request }) => {
  await request.post("/__mock/config", { data: { greetingMs: 1500 } });
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Звонок: RVN" });
  const line = dialog.locator(".tline-agent").first();
  await expect(line).toContainText("Да, слушаю.");
  await page.waitForTimeout(300);
  await expect(line).not.toContainText("не прозвучало");
  await expect(dialog.locator(".call-voice")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Завершить звонок" }).click();
});

test("during a call the client retries the connection at least every 3 s", async ({ page, request }) => {
  test.setTimeout(60_000);
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("слушаю");
  await request.post("/__mock/offline", { data: { on: true } });
  await expect(dialog.locator(".call-phase-label")).toHaveText("нет связи");
  await page.waitForTimeout(9_000);
  await request.post("/__mock/offline", { data: { on: false } });
  const t0 = Date.now();
  await expect(page.locator(".sidebar .conn")).toHaveAttribute("data-conn", "open", { timeout: 6_000 });
  expect(Date.now() - t0).toBeLessThan(4_000);
  await expect(dialog.locator(".call-phase-label")).toHaveText("слушаю");
  await dialog.getByRole("button", { name: "Завершить звонок" }).click();
});

test("a microphone that does not open at once is explained on the call screen and hanging up cancels it", async ({ page, request }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => new Promise<MediaStream>(() => {});
  });
  await open(page, "#/rvn");
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const call = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(call.locator(".call-note")).toHaveText("Микрофон включается дольше обычного…", { timeout: 10_000 });
  const stall = await expectFrame(request, { t: "call.diag", event: "stall" });
  expect(String(stall.detail)).toMatch(/^opening permission=granted/);
  await call.getByRole("button", { name: "Завершить звонок" }).click();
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
  await page.getByRole("button", { name: "Позвонить RVN" }).click();
  const call = page.getByRole("dialog", { name: "Звонок: RVN" });
  await expect(call.locator(".call-note")).toHaveText(/^Микрофон не даёт звук — проверь, не выключен ли он в системе\. Жду ещё [56] с\.$/, { timeout: 6000 });
  expect(Date.now() - clicked).toBeGreaterThan(2000);
  await expect(call.locator(".call-warn")).toContainText("Микрофон не передаёт звук.", { timeout: 9000 });
  const failedAfter = Date.now() - clicked;
  expect(failedAfter).toBeGreaterThan(7000);
  expect(failedAfter).toBeLessThan(12_000);
  await expect(call.getByRole("button", { name: "Ещё раз" })).toBeVisible();
  await expect(call.locator(".call-note")).toHaveCount(0);
  await call.getByRole("button", { name: "Завершить звонок" }).click();
  await expect(call).toBeHidden();
});
