import { expect, test, type Page } from "@playwright/test";
import { expectFrame, frames, goOnline, ignoredFrames, notes, open, shot, stubNotifications, trackPage } from "./helpers.ts";

trackPage(test);

test.use({ viewport: { width: 1280, height: 860 } });

async function say(page: Page, agentName: string, text: string): Promise<void> {
  const input = page.getByRole("textbox", { name: `Message ${agentName}` });
  await input.fill(text);
  await input.press("Enter");
}

test("a message sent over a dead socket stays visible and is re-sent and acked after the silence timeout", async ({ page, request }) => {
  await page.clock.install();
  await open(page, "#/heartbit");
  await request.post("/__mock/deaf");
  await say(page, "HeartBit", "Проверка мёртвого сокета");
  const bubble = page.locator("[data-pending]");
  await expect(bubble).toContainText("Проверка мёртвого сокета");
  await expect(bubble).toHaveAttribute("data-state", "sending");
  await expect(bubble.locator(".tick")).toHaveAttribute("data-tick", "pending");
  await expect.poll(async () => (await ignoredFrames(request)).filter((f) => f.t === "send").length).toBe(1);
  const lost = (await ignoredFrames(request)).find((f) => f.t === "send");
  expect(typeof lost?.clientId).toBe("string");
  await page.clock.fastForward("01:01");
  const resent = await expectFrame(request, { t: "send", clientId: lost?.clientId as string }, 15_000);
  expect(resent.text).toBe("Проверка мёртвого сокета");
  await expect(page.locator("[data-pending]")).toHaveCount(0);
  await expect(page.locator(".bubble-me").last()).toContainText("Проверка мёртвого сокета");
  expect((await frames(request)).filter((f) => f.clientId === lost?.clientId)).toHaveLength(1);
  expect((await frames(request)).some((f) => f.t === "send" && f.clientId !== lost?.clientId)).toBe(false);
});

test("without an ack for 45 s the bubble keeps the text with «not delivered · Retry», and Retry delivers it", async ({ page, request }) => {
  await page.clock.install();
  await open(page, "#/heartbit");
  await request.post("/__mock/config", { data: { dropNext: 1 } });
  await say(page, "HeartBit", "Потерянное сообщение");
  await expect.poll(async () => (await ignoredFrames(request)).filter((f) => f.t === "send").length).toBe(1);
  const bubble = page.locator("[data-pending]");
  await expect(bubble).toHaveAttribute("data-state", "sending");
  await page.clock.fastForward("00:46");
  await expect(bubble).toHaveAttribute("data-state", "failed");
  await expect(bubble).toContainText("Потерянное сообщение");
  await expect(bubble).toContainText("not delivered");
  await expect(bubble.locator(".tick")).toHaveCount(0);
  await shot(page, "desktop-light-failed");
  await bubble.getByRole("button", { name: "Retry" }).click();
  const lost = (await ignoredFrames(request)).find((f) => f.t === "send");
  await expectFrame(request, { t: "send", clientId: lost?.clientId as string });
  await expect(page.locator("[data-pending]")).toHaveCount(0);
  await expect(page.locator(".bubble-me").last()).toContainText("Потерянное сообщение");
});

test("an ack with an error marks the message undelivered and Retry re-sends it under a new clientId", async ({ page, request }) => {
  await open(page, "#/heartbit");
  await request.post("/__mock/config", { data: { rejectNext: "агент перезапускается" } });
  await say(page, "HeartBit", "Отклонённое сообщение");
  const bubble = page.locator("[data-pending]");
  await expect(bubble).toHaveAttribute("data-state", "failed");
  await expect(bubble).toContainText("not delivered: агент перезапускается");
  const first = await expectFrame(request, { t: "send", text: "Отклонённое сообщение" });
  await bubble.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator("[data-pending]")).toHaveCount(0);
  await expect(page.locator(".bubble-me").last()).toContainText("Отклонённое сообщение");
  const sends = (await frames(request)).filter((f) => f.t === "send");
  expect(sends).toHaveLength(2);
  expect(sends[1].clientId).not.toBe(first.clientId);
});

test("a message typed offline survives a reload and is delivered once when the connection returns", async ({ page, request }) => {
  await open(page, "#/heartbit");
  await request.post("/__mock/offline", { data: { on: true } });
  await expect(page.locator(".conn")).not.toHaveAttribute("data-conn", "open");
  await say(page, "HeartBit", "Написал без связи");
  await expect(page.locator("[data-pending]")).toContainText("waiting for connection");
  await expect(page.locator("[data-pending] .tick")).toHaveAttribute("data-tick", "pending");
  await page.reload();
  await expect(page.locator(".chat-placeholder")).toContainText("Connecting");
  const kept = await page.evaluate(() =>
    Object.keys(localStorage)
      .filter((k) => k.startsWith("crew.outbox."))
      .map((k) => localStorage.getItem(k) ?? "")
  );
  expect(kept).toHaveLength(1);
  expect(kept[0]).toContain("Написал без связи");
  await request.post("/__mock/offline", { data: { on: false } });
  await goOnline(page);
  await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 15_000 });
  await expect(page.locator("[data-pending]")).toHaveCount(0);
  await expect(page.locator(".bubble-me").last()).toContainText("Написал без связи");
  expect((await frames(request)).filter((f) => f.t === "send")).toHaveLength(1);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("crew.outbox.")).length)).toBe(0);
  await page.reload();
  await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "send")).toHaveLength(1);
});

test("an answer given offline keeps the card busy and is sent exactly once", async ({ page, request }) => {
  await open(page, "#/rvn");
  await request.post("/__mock/offline", { data: { on: true } });
  await expect(page.locator(".conn")).not.toHaveAttribute("data-conn", "open");
  const card = page.locator('[data-question="q2"]');
  await card.getByRole("button", { name: /^Yes — / }).click();
  await expect(card).toHaveClass(/is-busy/);
  await expect(card.locator(".qcard-sending")).toContainText("Answer “Yes” will be sent when the connection is back");
  await expect(card.getByRole("button", { name: /^Yes — / })).toBeDisabled();
  await page.waitForTimeout(1500);
  await expect(card).toHaveClass(/is-busy/);
  await request.post("/__mock/offline", { data: { on: false } });
  await goOnline(page);
  await expect(card).toHaveAttribute("data-status", "answered", { timeout: 15_000 });
  await request.post("/__mock/drop");
  await expect(page.locator(".conn")).not.toHaveAttribute("data-conn", "open");
  await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 15_000 });
  await page.waitForTimeout(800);
  const answers = (await frames(request)).filter((f) => f.t === "answer" && f.questionId === "q2");
  expect(answers).toHaveLength(1);
  expect(answers[0].value).toBe("yes");
  expect(typeof answers[0].clientId).toBe("string");
});

test("a card can be answered by voice with questionId", async ({ page, request }) => {
  await open(page, "#/rvn");
  const card = page.locator('[data-question="q2"]');
  await card.getByRole("button", { name: "Answer by voice" }).click();
  await expect(card.locator(".qcard-recording")).toBeVisible();
  await expect(card.getByRole("button", { name: /^Yes — / })).toBeDisabled();
  await page.waitForTimeout(1200);
  await shot(page, "desktop-light-voice-answer");
  await card.getByRole("button", { name: "Send voice answer" }).click();
  const f = await expectFrame(request, { t: "voice.message", agentId: "rvn", questionId: "q2" });
  expect(typeof f.clientId).toBe("string");
  expect(f.binarySize).toBeGreaterThan(0);
  await expect(card).toHaveAttribute("data-status", "answered");
  await expect(card.locator(".qcard-answer")).toContainText("тестовая фраза");
  await expect(page.locator("[data-pending]")).toHaveCount(0);
});

test("a failed transcription notice clears the pending voice bubble", async ({ page, request }) => {
  await request.post("/__mock/config", { data: { voiceFail: true } });
  await open(page, "#/heartbit");
  await page.getByRole("button", { name: "Record a voice message" }).click();
  await expect(page.locator(".composer .recording")).toBeVisible();
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Send voice message" }).click();
  const f = await expectFrame(request, { t: "voice.message", agentId: "heartbit" });
  await expect(page.locator(".notice").last()).toContainText("Couldn’t recognize the voice message");
  await expect(page.locator("[data-pending]")).toHaveCount(0);
  expect(typeof f.clientId).toBe("string");
});

test("after a reconnect, one notification covers the questions that arrived while offline", async ({ page, request }) => {
  await stubNotifications(page);
  await open(page, "#/heartbit");
  await request.post("/__mock/offline", { data: { on: true } });
  await expect(page.locator(".conn")).not.toHaveAttribute("data-conn", "open");
  const question = (questionId: string, task: string) => ({
    questionId,
    task,
    context: "Пока тебя не было.",
    question: "Делаем?",
    options: [],
    recommendation: "Делаем",
    ifNoAnswer: "Подожду",
    urgent: false,
    status: "open"
  });
  await request.post("/__mock/message", { data: { agentId: "rvn", role: "agent", kind: "question", body: question("q9", "Новая выгрузка") } });
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "agent", kind: "question", body: question("q10", "Новый эпизод") } });
  await request.post("/__mock/offline", { data: { on: false } });
  await goOnline(page);
  await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 15_000 });
  await expect.poll(async () => (await notes(page)).filter((n) => n.tag === "crew-missed").length).toBe(1);
  const missed = (await notes(page)).find((n) => n.tag === "crew-missed");
  expect(missed?.title).toBe("New questions: 2");
  expect(missed?.body).toContain("Новая выгрузка");
  expect(missed?.body).toContain("Новый эпизод");
  await request.post("/__mock/message", { data: { agentId: "rvn", role: "agent", kind: "text", body: { text: "Первое", via: "text" } } });
  await request.post("/__mock/message", { data: { agentId: "rvn", role: "agent", kind: "text", body: { text: "Второе", via: "text" } } });
  await expect.poll(async () => (await notes(page)).filter((n) => n.title === "RVN").length).toBe(2);
  expect(new Set((await notes(page)).filter((n) => n.title === "RVN").map((n) => n.tag))).toEqual(new Set(["crew-rvn"]));
});

test("the page reports its presence on connect, when the selected agent changes and when it is hidden; losing focus alone keeps it looking", async ({ page, request }) => {
  await open(page, "#/heartbit");
  const presence = async () => (await frames(request)).filter((f) => f.t === "presence");
  await expect.poll(async () => (await presence()).some((f) => f.agentId === "heartbit" && f.visible === true)).toBe(true);
  await page.locator('.contact[data-agent="rvn"]').click();
  await expect.poll(async () => (await presence()).at(-1)).toEqual({ t: "presence", visible: true, agentId: "rvn" });
  const focused = (await presence()).length;
  await page.evaluate(() => {
    Object.defineProperty(document, "hasFocus", { value: () => false, configurable: true });
    window.dispatchEvent(new Event("blur"));
  });
  await page.waitForTimeout(400);
  expect(await presence()).toHaveLength(focused);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(async () => (await presence()).at(-1)).toEqual({ t: "presence", visible: false, agentId: "rvn", why: "hidden" });
  await request.post("/__mock/drop");
  await expect.poll(async () => (await frames(request)).filter((f) => f.t === "presence" && f.why === "hidden").length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(async () => (await presence()).at(-1)).toEqual({ t: "presence", visible: true, agentId: "rvn" });
});

test("the page reports itself not visible after 10 min without interaction and visible again on the next one, one frame per change", async ({ page, request }) => {
  await page.clock.install();
  await open(page, "#/heartbit");
  const presence = async () => (await frames(request)).filter((f) => f.t === "presence");
  const visible = { t: "presence", visible: true, agentId: "heartbit" };
  const idle = { t: "presence", visible: false, agentId: "heartbit", why: "idle" };
  await expect.poll(async () => (await presence()).at(-1)).toEqual(visible);
  const before = (await presence()).length;
  await page.mouse.move(400, 300);
  await page.mouse.move(420, 340);
  await page.keyboard.press("Shift");
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(400);
  expect(await presence()).toHaveLength(before);
  await page.clock.fastForward("06:00");
  await page.mouse.move(500, 380);
  await page.clock.fastForward("06:00");
  await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 15_000 });
  await page.waitForTimeout(400);
  expect((await presence()).filter((f) => f.visible === false)).toHaveLength(0);
  expect((await presence()).at(-1)).toEqual(visible);
  await page.clock.fastForward("10:01");
  await expect.poll(async () => (await presence()).at(-1), { timeout: 15_000 }).toEqual(idle);
  await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 15_000 });
  await page.waitForTimeout(400);
  await expect.poll(async () => (await presence()).at(-1)).toEqual(idle);
  const asleep = (await presence()).length;
  await page.mouse.move(300, 200);
  await expect.poll(async () => (await presence()).at(-1)).toEqual(visible);
  await page.mouse.move(320, 260);
  await page.keyboard.press("Shift");
  await page.waitForTimeout(400);
  expect(await presence()).toHaveLength(asleep + 1);
});
