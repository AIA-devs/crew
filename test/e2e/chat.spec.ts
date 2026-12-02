import { expect, test, type Page } from "@playwright/test";
import { expectFrame, frames, open, shot, stubNotifications, trackPage } from "./helpers.ts";

trackPage(test);

test.use({ viewport: { width: 1280, height: 820 } });

async function atBottom(page: Page): Promise<boolean> {
  return page.locator(".messages").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 4);
}

async function offsetInView(page: Page, id: number): Promise<number> {
  return page.evaluate((mid) => {
    const box = document.querySelector(".messages") as HTMLElement;
    const node = box.querySelector(`[data-message="${mid}"]`) as HTMLElement;
    return node.getBoundingClientRect().top - box.getBoundingClientRect().top;
  }, id);
}

async function scrollTop(page: Page): Promise<void> {
  await page.locator(".messages").evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect.poll(() => page.locator(".messages").evaluate((el) => el.scrollTop)).toBe(0);
}

async function fill(request: import("@playwright/test").APIRequestContext, agentId: string, n: number): Promise<void> {
  for (let i = 1; i <= n; i++) {
    await request.post("/__mock/message", { data: { agentId, role: "agent", kind: "text", body: { text: `Отчёт ${i}\n\nПодробности по пункту ${i}.`, via: "text" } } });
  }
}

test("sending a text, a voice message or a card answer scrolls the chat to the bottom", async ({ page, request }) => {
  await fill(request, "heartbit", 25);
  await open(page, "#/heartbit");
  await expect.poll(() => atBottom(page)).toBe(true);
  await scrollTop(page);
  const input = page.getByRole("textbox", { name: "Message HeartBit" });
  await input.fill("Вниз, пожалуйста");
  await input.press("Enter");
  await expect.poll(() => atBottom(page)).toBe(true);
  await expect(page.locator(".bubble-agent").last()).toContainText("Принял");
  await expect.poll(() => atBottom(page)).toBe(true);
  await scrollTop(page);
  await page.getByRole("button", { name: "Record a voice message" }).click();
  await expect(page.locator(".composer .recording")).toBeVisible();
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Send voice message" }).click();
  await expectFrame(request, { t: "voice.message", agentId: "heartbit" });
  await expect.poll(() => atBottom(page)).toBe(true);

  await fill(request, "rvn", 25);
  await page.locator('[data-agent="rvn"]').click();
  const card = page.locator('[data-question="q2"]');
  await card.scrollIntoViewIfNeeded();
  expect(await atBottom(page)).toBe(false);
  await card.getByRole("button", { name: /^Yes — / }).click();
  await expectFrame(request, { t: "answer", questionId: "q2", value: "yes" });
  await expect.poll(() => atBottom(page)).toBe(true);
});

test("a long new message opens at its start; when scrolled up a jump button leads to it", async ({ page, request }) => {
  await open(page, "#/heartbit");
  await expect.poll(() => atBottom(page)).toBe(true);
  const lines = Array.from({ length: 70 }, (_, i) => `Строка ${i + 1} длинного отчёта`).join("\n\n");
  const long = await (await request.post("/__mock/message", { data: { agentId: "heartbit", role: "agent", kind: "text", body: { text: `Начало отчёта\n\n${lines}`, via: "text" } } })).json();
  await expect(page.locator(`[data-message="${long.id}"]`)).toBeVisible();
  await expect.poll(() => offsetInView(page, long.id)).toBeLessThan(40);
  expect(await offsetInView(page, long.id)).toBeGreaterThanOrEqual(0);
  expect(await atBottom(page)).toBe(false);
  await expect(page.locator(".jump-new")).toBeHidden();

  await scrollTop(page);
  const next = await (await request.post("/__mock/message", { data: { agentId: "heartbit", role: "agent", kind: "text", body: { text: "Ещё одно сообщение", via: "text" } } })).json();
  const jump = page.getByRole("button", { name: "New messages" });
  await expect(jump).toBeVisible();
  await shot(page, "desktop-light-jump-new");
  await page.waitForTimeout(300);
  expect(await page.locator(".messages").evaluate((el) => el.scrollTop)).toBe(0);
  await jump.click();
  await expect(jump).toBeHidden();
  await expect(page.locator(`[data-message="${next.id}"]`)).toBeInViewport({ ratio: 1 });
});

test("an option that repeats «Да», Yes or the recommendation is not a separate button", async ({ page, request }) => {
  await open(page, "#/recapp");
  const base = { task: "Эпизод", context: "Готов черновик.", question: "Публикуем?", ifNoAnswer: "Подожду", urgent: false, status: "open" };
  await request.post("/__mock/message", {
    data: { agentId: "recapp", role: "agent", kind: "question", body: { ...base, questionId: "q21", options: ["Да", "YES!", "Публиковать сегодня", "Отложить"], recommendation: "Публиковать сегодня." } }
  });
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "agent", kind: "question", body: { ...base, questionId: "q22", options: ["Да", "Нет"], recommendation: "" } } });
  const first = page.locator('[data-question="q21"]');
  await expect(first.locator(".btn-option:not(.chip)")).toHaveText(["Отложить"]);
  await expect(first.getByRole("button", { name: /^Yes — / })).toBeVisible();
  const second = page.locator('[data-question="q22"]');
  await expect(second.locator(".btn-option:not(.chip)")).toHaveText(["Да", "Нет"]);
});

test("a T3 request notice links out, counts in the title and notifies", async ({ page, request }) => {
  await stubNotifications(page);
  await open(page, "#/rvn");
  await expect(page).toHaveTitle("(2) Crew");
  await request.post("/__mock/message", { data: { agentId: "rvn", role: "system", kind: "notice", body: { text: "Отчёт лежит на https://example.com/report, проверь." } } });
  const plain = page.locator(".notice").last();
  await expect(plain.locator('a[href="https://example.com/report"]')).toHaveText("https://example.com/report");
  await request.post("/__mock/t3", { data: { agentId: "heartbit", link: "https://app.t3.codes/threads/env-mock/t-hb-2" } });
  await expect(page).toHaveTitle("(3) Crew");
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as { __notes: { title: string }[] }).__notes.map((n) => n.title)))).toContain("HeartBit · needs T3");
  await expect(page.locator('[data-agent="heartbit"] .badge')).toHaveText("1");
  await expect(page.locator('[data-agent="heartbit"] .badge')).toHaveClass(/badge-wait/);
  await expect(page.locator('[data-agent="heartbit"]')).toHaveAttribute("data-dot", "wait");
  await page.locator('[data-agent="heartbit"]').click();
  const notice = page.locator(".notice-t3").last();
  await expect(notice).toContainText("HeartBit is waiting in T3");
  const button = notice.getByRole("link", { name: "Open in T3" });
  await expect(button).toHaveAttribute("href", "https://app.t3.codes/threads/env-mock/t-hb-2");
  await expect(button).toHaveAttribute("target", "_blank");
  await shot(page, "desktop-light-t3-notice");
});

test("a queued sub-agent shows «queued» without a link in the sub-agents panel and becomes a link when it starts", async ({ page, request }) => {
  await open(page, "#/rvn");
  const panel = page.getByRole("complementary", { name: "Sub-agents panel" });
  const queued = panel.locator('[data-sub="pending-7f3a"]');
  await expect(queued.locator(".sub-title")).toHaveText("Сверка выгрузки с бухгалтерией");
  await expect(queued.locator(".sub-meta")).toHaveText("queued");
  await expect(queued).toHaveClass(/sub-queued/);
  await expect(queued.getByRole("img", { name: "queued" })).toBeVisible();
  expect(await queued.evaluate((el) => el.tagName)).toBe("DIV");
  await expect(panel.getByRole("link", { name: /Сверка выгрузки/ })).toHaveCount(0);
  await expect(panel.locator(".subs").first().locator(".sub").last()).toHaveAttribute("data-sub", "pending-7f3a");
  await expect(page.locator(".chat-sub")).toContainText("2 questions · 3 sub-agents");
  await shot(page, "desktop-light-queued-sub");

  const subs = [
    { id: "t-rvn-1", title: "Миграция отчётов на новый API", state: "active", runStatus: "running", activity: "Прогоняю тесты", activityAt: new Date().toISOString(), link: "https://app.t3.codes/threads/env-mock/t-rvn-1", branch: null, task: "reports-api" },
    { id: "t-rvn-2", title: "Письмо клиенту по счёту", state: "active", runStatus: "completed", activity: "Черновик готов", activityAt: new Date().toISOString(), link: "https://app.t3.codes/threads/env-mock/t-rvn-2", branch: null, task: "invoice-mail" },
    { id: "t-rvn-4", title: "Сверка выгрузки с бухгалтерией", state: "active", runStatus: "running", activity: "Сравниваю выгрузки за ноябрь", activityAt: new Date().toISOString(), link: "https://app.t3.codes/threads/env-mock/t-rvn-4", branch: null, task: "reports-reconcile" }
  ];
  await request.post("/__mock/agent", { data: { id: "rvn", subagents: subs } });
  const started = panel.locator('[data-sub="t-rvn-4"]');
  await expect(started).toHaveAttribute("href", "https://app.t3.codes/threads/env-mock/t-rvn-4");
  await expect(started.locator(".sub-activity")).toHaveText("Сравниваю выгрузки за ноябрь");
  await expect(started).toHaveClass(/sub-run/);
  await expect(started.locator(".sub-meta")).toHaveText("working · now");
  await expect(panel.locator('[data-sub="pending-7f3a"]')).toHaveCount(0);
});

test("the typing indicator shows after his message even when a notice follows it", async ({ page, request }) => {
  await open(page, "#/recapp");
  await request.post("/__mock/agent", { data: { id: "recapp", status: "working" } });
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "andrei", kind: "text", body: { text: "Как дела с демо?", via: "text" } } });
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "system", kind: "notice", body: { text: "Context refreshed from memory" } } });
  await expect(page.locator(".notice").last()).toContainText("Context refreshed from memory");
  await expect(page.locator(".typing-row")).toBeVisible();
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "agent", kind: "text", body: { text: "Демо почти готово.", via: "text" } } });
  await expect(page.locator(".bubble-agent").last()).toContainText("Демо почти готово.");
  await expect(page.locator(".typing-row")).toHaveCount(0);
});

const KINDS = [
  ["thinking", "Thinking"],
  ["agents", "Messaging sub-agents"],
  ["web", "Searching the web"],
  ["memory", "Checking notes"],
  ["tools", "Running a command"]
] as const;

test("the typing row and the header say what the agent is doing, with a tag of its own for each kind", async ({ page, request }) => {
  test.setTimeout(60_000);
  await open(page, "#/recapp");
  await request.post("/__mock/agent", { data: { id: "recapp", status: "working" } });
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "andrei", kind: "text", body: { text: "Как дела с демо?", via: "text" } } });
  const typing = page.locator(".typing-row");
  const header = page.locator(".chat-head .chat-sub");
  await expect(typing).toBeVisible();
  await expect(typing.locator(".act-tag")).toHaveCount(0);
  await expect(header).toContainText("working");
  const tints = new Set<string>();
  for (const [kind, label] of KINDS) {
    await request.post("/__mock/agent", { data: { id: "recapp", activity: { kind, at: new Date().toISOString() } } });
    const tag = typing.locator(`.act-tag[data-activity="${kind}"]`);
    await expect(tag).toHaveText(label);
    await expect(tag.locator("svg")).toHaveCount(1);
    await expect(header.locator(`.act-tag[data-activity="${kind}"]`)).toHaveText(label);
    await expect(header).not.toContainText("working");
    await expect(typing.locator(".act-tag")).toHaveCount(1);
    tints.add(await tag.evaluate((el) => getComputedStyle(el).backgroundColor));
    if (kind === "web") await shot(page, "desktop-light-typing-web");
  }
  expect(tints.size).toBe(KINDS.length);
  await request.post("/__mock/agent", { data: { id: "recapp", activity: null } });
  await expect(typing.locator(".act-tag")).toHaveCount(0);
  await expect(header.locator(".act-tag")).toHaveCount(0);
  await expect(header).toContainText("working");
  await expect(typing).toBeVisible();

  await request.post("/__mock/agent", { data: { id: "recapp", activity: { kind: "web", at: new Date().toISOString() } } });
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "agent", kind: "text", body: { text: "Демо почти готово.", via: "text" } } });
  await expect(typing).toHaveCount(0);
  await expect(header.locator('.act-tag[data-activity="web"]')).toHaveText("Searching the web");
  await request.post("/__mock/agent", { data: { id: "recapp", status: "idle", activity: null } });
  await expect(header.locator(".act-tag")).toHaveCount(0);
  await expect(header).toContainText("idle");
});

async function droppedPaste(page: Page, text: string, at: "focus" | "body"): Promise<void> {
  await page.evaluate(
    ({ text, at }) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      const target = at === "body" ? document.body : (document.activeElement ?? document.body);
      target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    },
    { text, at }
  );
}

test("a dictation app's paste lands in the field with the focus even when the browser drops its own insertion, and in the message box when no field has the focus", async ({ page, context, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "#/heartbit");
  const input = page.getByRole("textbox", { name: "Message HeartBit" });
  await input.fill("Начало. ");
  await page.locator('[data-agent="heartbit"]').click();
  await expect(input).not.toBeFocused();
  await page.evaluate(() => navigator.clipboard.writeText("Продиктованный текст"));
  await page.keyboard.press("ControlOrMeta+V");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Начало. Продиктованный текст");

  await page.evaluate(() => navigator.clipboard.writeText(" раз"));
  await page.keyboard.press("ControlOrMeta+V");
  await expect(input).toHaveValue("Начало. Продиктованный текст раз");

  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length - 3, el.value.length));
  await droppedPaste(page, "два\r\nстроки", "focus");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Начало. Продиктованный текст два\nстроки");

  await page.locator(".messages").click({ position: { x: 40, y: 5 } });
  await expect(input).not.toBeFocused();
  await droppedPaste(page, " и ещё", "body");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Начало. Продиктованный текст два\nстроки и ещё");
  await input.press("Enter");
  await expectFrame(request, { t: "send", text: "Начало. Продиктованный текст два\nстроки и ещё" });

  await page.locator('[data-agent="rvn"]').click();
  const card = page.locator('[data-question="q3"]');
  const field = card.getByRole("textbox", { name: "Reply in your own words" });
  await field.click();
  await droppedPaste(page, "Отзови, но предупреди его", "focus");
  await expect(field).toHaveValue("Отзови, но предупреди его");
  await card.getByRole("button", { name: "Send reply" }).click();
  await expectFrame(request, { t: "answer", agentId: "rvn", questionId: "q3", value: "Отзови, но предупреди его" });
  expect((await frames(request)).filter((f) => f.t === "diag")).toEqual([]);
});

test("after a long paste the message box scrolls to the caret at the end of the text", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "#/heartbit");
  const input = page.getByRole("textbox", { name: "Message HeartBit" });
  const caretInView = () =>
    input.evaluate((el: HTMLTextAreaElement) => el.selectionEnd === el.value.length && el.scrollHeight > el.clientHeight && el.scrollTop + el.clientHeight >= el.scrollHeight - 2);
  const long = Array.from({ length: 30 }, (_, i) => `Строка ${i + 1} продиктованного текста`).join("\n");
  await input.click();
  await page.evaluate((text) => navigator.clipboard.writeText(text), long);
  await page.keyboard.press("ControlOrMeta+V");
  await expect(input).toHaveValue(long);
  await expect.poll(caretInView).toBe(true);

  await input.fill("");
  await input.focus();
  await droppedPaste(page, long, "focus");
  await expect(input).toHaveValue(long);
  await expect.poll(caretInView).toBe(true);
});

test("a double click on a message makes it the reply target; the sent message quotes it and the quote leads back to it", async ({ page, request }) => {
  await fill(request, "heartbit", 25);
  await open(page, "#/heartbit");
  const original = page.locator(".row-agent", { hasText: "Отчёт 3" }).first();
  const originalId = Number(await original.getAttribute("data-message"));
  await original.locator(".bubble").dblclick();
  const bar = page.locator(".composer .reply-bar");
  await expect(bar).toContainText("Reply to HeartBit");
  await expect(bar).toContainText("Отчёт 3 Подробности по пункту 3.");
  const input = page.getByRole("textbox", { name: "Message HeartBit" });
  await expect(input).toBeFocused();
  expect(await page.evaluate(() => getSelection()?.toString() ?? "")).toBe("");
  await input.press("Escape");
  await expect(bar).toHaveCount(0);

  const row = await original.boundingBox();
  const bubble = await original.locator(".bubble").boundingBox();
  expect(row && bubble && row.x + row.width - (bubble.x + bubble.width) > 40).toBe(true);
  await original.dblclick({ position: { x: row!.width - 12, y: row!.height / 2 } });
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("Отчёт 3 Подробности по пункту 3.");
  await shot(page, "reply-composer");
  await input.fill("Почему третий?");
  await input.press("Enter");
  await expectFrame(request, { t: "send", text: "Почему третий?", replyTo: originalId });
  await expect(bar).toHaveCount(0);
  const sent = page.locator(".row-me", { hasText: "Почему третий?" });
  await expect(sent.locator(".quote")).toContainText("HeartBit");
  await expect(sent.locator(".quote")).toContainText("Отчёт 3 Подробности по пункту 3.");
  await expect(sent).toHaveAttribute("data-message", /\d+/);
  await shot(page, "reply-sent");
  await expect.poll(() => offsetInView(page, originalId).then((y) => y < 0)).toBe(true);
  await sent.locator(".quote").click();
  await expect(original).toHaveClass(/is-flash/);
  await expect.poll(async () => {
    const y = await offsetInView(page, originalId);
    const h = await page.locator(".messages").evaluate((el) => el.clientHeight);
    return y > 0 && y < h;
  }).toBe(true);

  const sentId = Number(await sent.getAttribute("data-message"));
  await sent.locator(".plain").dblclick();
  await expect(bar).toContainText("Reply to yourself");
  await expect(bar).toContainText("Почему третий?");
  await page.getByRole("button", { name: "Record a voice message" }).click();
  await expect(page.locator(".composer .recording")).toBeVisible();
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Send voice message" }).click();
  await expectFrame(request, { t: "voice.message", agentId: "heartbit", replyTo: sentId });
  await expect(bar).toHaveCount(0);
  await expect(page.locator(".row-me .bubble-voice .quote").last()).toContainText("Почему третий?");

  await page.getByRole("textbox", { name: "Message HeartBit" }).fill("черновик");
  await original.locator(".bubble").dblclick();
  await page.locator('[data-agent="rvn"]').click();
  const rvnInput = page.getByRole("textbox", { name: "Message RVN" });
  await expect(bar).toHaveCount(0);
  const rvnOriginal = page.locator(".row-agent", { has: page.locator(".bubble-agent") }).last();
  const rvnId = Number(await rvnOriginal.getAttribute("data-message"));
  await rvnOriginal.locator(".bubble").dblclick({ position: { x: 8, y: 8 } });
  await expect(bar).toContainText("Reply to RVN");
  await rvnInput.fill("Это про RVN");
  await rvnInput.press("Enter");
  await expectFrame(request, { t: "send", agentId: "rvn", text: "Это про RVN", replyTo: rvnId });
  await expect(page.locator(".row-me", { hasText: "Это про RVN" }).locator(".quote")).toContainText("RVN");
  await page.locator('[data-agent="heartbit"]').click();
  await expect(bar).toContainText("Reply to HeartBit");
  await expect(page.getByRole("textbox", { name: "Message HeartBit" })).toHaveValue("черновик");
});

test.describe("on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("swiping a message to the left makes it the reply target; a short or vertical swipe does not", async ({ page, request }) => {
    await open(page);
    await page.locator('[data-agent="heartbit"]').click();
    await page.getByRole("textbox", { name: "Message" }).fill("Тест");
    await page.getByRole("textbox", { name: "Message" }).press("Enter");
    const bubble = page.locator(".row-agent .bubble", { hasText: "Принял" }).last();
    await expect(bubble).toBeVisible();
    const swipe = (dx: number, dy: number) =>
      bubble.evaluate(
        (el, [dx, dy]) => {
          const r = el.getBoundingClientRect();
          const x = r.left + r.width / 2;
          const y = r.top + r.height / 2;
          const fire = (type: string, px: number, py: number) => el.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: "touch", isPrimary: true, clientX: px, clientY: py, bubbles: true }));
          fire("pointerdown", x, y);
          for (let i = 1; i <= 6; i++) fire("pointermove", x + (dx * i) / 6, y + (dy * i) / 6);
          fire("pointerup", x + dx, y + dy);
        },
        [dx, dy]
      );
    const bar = page.locator(".composer .reply-bar");
    await swipe(-30, 0);
    await expect(bar).toHaveCount(0);
    await swipe(-10, 60);
    await expect(bar).toHaveCount(0);
    await swipe(-90, 4);
    await expect(bar).toContainText("Reply to HeartBit");
    await expect(bar).toContainText("Принял: «Тест»");
    await shot(page, "reply-phone");
  });
});
