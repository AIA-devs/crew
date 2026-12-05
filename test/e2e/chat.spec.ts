import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { deflateSync } from "node:zlib";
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

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function pngBytes(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([91, 91, 214 - Math.round((x / width) * 120)], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

async function uploads(request: APIRequestContext): Promise<{ agentId: string; name: string; mime: string; size: number }[]> {
  return (await (await request.get("/__mock/uploads")).json()) as { agentId: string; name: string; mime: string; size: number }[];
}

async function pick(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles(files);
}

type PhotoTile = { left: number; right: number; width: number; height: number; fit: string; position: string; imgWidth: number; imgHeight: number };
type PhotoLayout = { bubble: number; inner: number; innerLeft: number; innerRight: number; tiles: PhotoTile[] };

async function photoLayout(bubble: Locator): Promise<PhotoLayout> {
  await expect.poll(() => bubble.evaluate((el) => (el.closest(".row") as HTMLElement).getAnimations({ subtree: true }).length)).toBe(0);
  return bubble.evaluate((el) => {
    const s = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    const innerLeft = box.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft);
    const innerRight = box.right - parseFloat(s.borderRightWidth) - parseFloat(s.paddingRight);
    const tiles = [...el.querySelectorAll(".att-img")].map((tile) => {
      const r = tile.getBoundingClientRect();
      const img = tile.querySelector("img") as HTMLImageElement;
      const ir = img.getBoundingClientRect();
      const is = getComputedStyle(img);
      return { left: r.left, right: r.right, width: r.width, height: r.height, fit: is.objectFit, position: is.objectPosition, imgWidth: ir.width, imgHeight: ir.height };
    });
    return { bubble: box.width, inner: innerRight - innerLeft, innerLeft, innerRight, tiles };
  });
}

function expectCropped(tile: PhotoTile): void {
  expect(tile.fit).toBe("cover");
  expect(tile.position).toBe("50% 50%");
  expect(tile.imgWidth).toBeCloseTo(tile.width, 0);
  expect(tile.imgHeight).toBeCloseTo(tile.height, 0);
}

async function sendPictures(page: Page, request: APIRequestContext, pictures: { name: string; width: number; height: number }[], caption: string): Promise<Locator> {
  await request.post("/__mock/clear-frames");
  await pick(
    page,
    pictures.map((p) => ({ name: p.name, mimeType: "image/png", buffer: pngBytes(p.width, p.height) }))
  );
  await expect(page.locator('.att-draft[data-draft="ready"]')).toHaveCount(pictures.length);
  const input = page.getByRole("textbox", { name: "Message HeartBit" });
  await input.fill(caption);
  await input.press("Enter");
  await expectFrame(request, { t: "send", agentId: "heartbit", text: caption });
  const bubble = page.locator(".row-me[data-message]").last().locator(".bubble");
  await expect(bubble.locator(".att-img")).toHaveCount(pictures.length);
  if (caption) await expect(bubble.locator(".plain")).toHaveText(caption);
  else await expect(bubble.locator(".plain")).toHaveCount(0);
  for (const img of await bubble.locator(".att-img img").all()) await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  return bubble;
}

async function readAll(request: APIRequestContext, agentId: string): Promise<void> {
  await request.post("/__mock/unread", { data: { agentId, count: 0 } });
}

test("sending a text, a voice message (Enter while recording sends it) or a card answer scrolls the chat to the bottom", async ({ page, request }) => {
  await fill(request, "heartbit", 25);
  await readAll(request, "heartbit");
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
  await expect(page.getByRole("button", { name: "Send voice message" })).toBeEnabled();
  await page.waitForTimeout(800);
  await page.keyboard.press("Enter");
  await expectFrame(request, { t: "voice.message", agentId: "heartbit" });
  await expect(page.locator(".composer .recording")).toBeHidden();
  await expect.poll(() => atBottom(page)).toBe(true);

  await fill(request, "rvn", 25);
  await readAll(request, "rvn");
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
  await request.post("/__mock/agent", { data: { id: "recapp", status: "working", activity: { kind: "thinking", at: new Date().toISOString() } } });
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "andrei", kind: "text", body: { text: "Как дела с демо?", via: "text" } } });
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "system", kind: "notice", body: { text: "Context refreshed from memory" } } });
  await expect(page.locator(".notice").last()).toContainText("Context refreshed from memory");
  await expect(page.locator(".typing-row")).toBeVisible();
  await request.post("/__mock/message", { data: { agentId: "recapp", role: "agent", kind: "text", body: { text: "Демо почти готово.", via: "text" } } });
  await expect(page.locator(".bubble-agent").last()).toContainText("Демо почти готово.");
  await expect(page.locator(".typing-row")).toHaveCount(0);
});

test("after his answer to a card the typing indicator lasts while the agent's own turn runs, not while only its sub-agents work", async ({ page, request }) => {
  await open(page, "#/recapp");
  const answeredAt = new Date().toISOString();
  await request.post("/__mock/message", {
    data: { agentId: "recapp", role: "agent", kind: "question", body: { questionId: "q-own", task: "Виджет", context: "", question: "Включаем?", options: ["Да", "Нет"], recommendation: "Да", ifNoAnswer: "", status: "answered", answer: "Да", answeredAt, closedBy: "card" } }
  });
  await request.post("/__mock/agent", { data: { id: "recapp", status: "working", activity: { kind: "thinking", at: answeredAt } } });
  const typing = page.locator(".typing-row");
  await expect(typing).toBeVisible();
  await request.post("/__mock/agent", { data: { id: "recapp", status: "working", activity: null } });
  await expect(typing).toHaveCount(0);
  await expect(page.locator(".chat-head .chat-sub")).toContainText("working");
  await page.waitForTimeout(400);
  await expect(typing).toHaveCount(0);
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
  await expect(header).toContainText("working");
  await expect(typing).toHaveCount(0);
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
  await expect(typing).toHaveCount(0);
  await expect(header.locator(".act-tag")).toHaveCount(0);
  await expect(header).toContainText("working");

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

test("a chat with unread messages opens at an «Unread messages» line before the first of them; it stays while the chat is open and is gone after leaving it", async ({ page, request }) => {
  await open(page, "#/recapp");
  await fill(request, "heartbit", 14);
  await request.post("/__mock/unread", { data: { agentId: "heartbit", count: 14 } });
  await page.locator('[data-agent="heartbit"]').click();
  const line = page.locator("[data-unread-divider]");
  await expect(line).toHaveText("Unread messages");
  await expect(page.locator("[data-unread-divider] + .row")).toContainText("Отчёт 1");
  const lineTop = () => line.evaluate((el) => el.getBoundingClientRect().top - (el.closest(".messages") as HTMLElement).getBoundingClientRect().top);
  await expect.poll(lineTop).toBeLessThan(24);
  expect(await lineTop()).toBeGreaterThanOrEqual(0);
  expect(await atBottom(page)).toBe(false);
  await expectFrame(request, { t: "read", agentId: "heartbit" });
  await shot(page, "desktop-light-unread-divider");
  const more = await (await request.post("/__mock/message", { data: { agentId: "heartbit", role: "agent", kind: "text", body: { text: "Ещё новость", via: "text" } } })).json();
  await expect(page.locator(`[data-message="${more.id}"]`)).toBeAttached();
  await expect(line).toHaveCount(1);
  await expect(page.locator("[data-unread-divider] + .row")).toContainText("Отчёт 1");

  await page.locator('[data-agent="recapp"]').click();
  await page.locator('[data-agent="heartbit"]').click();
  await expect(page.locator(`[data-message="${more.id}"]`)).toBeVisible();
  await expect(line).toHaveCount(0);
  await expect.poll(() => atBottom(page)).toBe(true);
});

test("files attach with the paperclip, upload at once as tiles and go with the message; pictures are shrunk to 2000 px and fill the bubble's width, which their caption sets from a 300 px floor up to the bubble's max, cropped when tall and in a two-column grid when several; other files as a row; the picture opens full screen", async ({ page, request }) => {
  test.setTimeout(90_000);
  await open(page, "#/heartbit");
  await pick(page, [
    { name: "screen.png", mimeType: "image/png", buffer: pngBytes(3000, 1500) },
    { name: "build.log", mimeType: "text/plain", buffer: Buffer.from("error: boom\n") }
  ]);
  const tiles = page.locator(".attach-strip [role=listitem]");
  await expect(tiles).toHaveCount(2);
  await expect(page.locator('.att-draft[data-draft="ready"]')).toHaveCount(2);
  const sent = (await uploads(request)).sort((a, b) => a.name.localeCompare(b.name));
  expect(sent.map(({ agentId, name, mime }) => [agentId, name, mime])).toEqual([
    ["heartbit", "build.log", "text/plain"],
    ["heartbit", "screen.png", "image/png"]
  ]);
  await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
  await shot(page, "desktop-light-attachments-composer");
  const input = page.getByRole("textbox", { name: "Message HeartBit" });
  await input.fill("Вот что падает");
  await input.press("Enter");
  const frame = await expectFrame(request, { t: "send", agentId: "heartbit", text: "Вот что падает" });
  expect((frame.attachments as string[]).length).toBe(2);
  await expect(tiles).toHaveCount(0);
  const bubble = page.locator(".row-me .bubble").last();
  await expect(bubble.locator(".plain")).toHaveText("Вот что падает");
  const image = bubble.locator(".att-img");
  await expect.poll(() => image.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(2000);
  expect(await image.evaluate((el) => getComputedStyle(el).aspectRatio)).toBe("2000 / 1000");
  const first = await photoLayout(bubble);
  expect(first.bubble).toBeCloseTo(300, 0);
  expect(first.tiles[0].left).toBeCloseTo(first.innerLeft, 0);
  expect(first.tiles[0].width).toBeCloseTo(first.inner, 0);
  expect(first.tiles[0].height).toBeCloseTo(first.inner / 2, 0);
  await expect(bubble.locator(".att-file")).toContainText("build.log");
  await expect(bubble.locator(".att-file")).toHaveAttribute("href", /^\/files\/f[0-9a-f]{20}$/);
  await expect(page.locator(".bubble-agent").last()).toContainText("Принял");
  await expect.poll(() => atBottom(page)).toBe(true);
  await expect(page.locator(".jump-new")).toBeHidden();
  await shot(page, "desktop-light-attachments-sent");
  await image.click();
  const viewer = page.getByRole("dialog", { name: "screen.png" });
  await expect(viewer).toBeVisible();
  await shot(page, "desktop-light-attachments-viewer");
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();

  await pick(page, [{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("заметки") }]);
  await expect(page.locator('.att-draft[data-draft="ready"]')).toHaveCount(1);
  await input.press("Enter");
  const bare = await expectFrame(request, { t: "send", agentId: "heartbit", text: "" });
  expect((bare.attachments as string[]).length).toBe(1);
  await expect(page.locator(".row-me .bubble").last().locator(".att-file")).toContainText("notes.txt");
  await expect(page.locator(".row-me .bubble").last().locator(".plain")).toHaveCount(0);
  await expect(page.locator(".bubble-agent").last()).toContainText("Вижу файл: notes.txt");
  await expect.poll(() => atBottom(page)).toBe(true);
  const fileBubble = page.locator(".row-me .bubble").last();
  const fileBox = (await fileBubble.boundingBox())!;
  await fileBubble.dblclick({ position: { x: fileBox.width / 2, y: 3 } });
  await expect(page.locator(".reply-bar .quote-text")).toHaveText("notes.txt");
  await input.press("Escape");
  await expect(page.locator(".reply-bar")).toHaveCount(0);

  const caption = "Вот весь экран онбординга: сверху шапка с прогрессом, ниже карточки целей, а внизу кнопка, которая уезжает под клавиатуру";
  const tall = { name: "tall.png", width: 390, height: 844 };
  const longBubble = await sendPictures(page, request, [tall], caption);
  const long = await photoLayout(longBubble);
  expect(long.bubble).toBeCloseTo(480, 0);
  expect(long.tiles[0].left).toBeCloseTo(long.innerLeft, 0);
  expect(long.tiles[0].width).toBeCloseTo(long.inner, 0);
  expect(long.tiles[0].height).toBeCloseTo(340, 0);
  expectCropped(long.tiles[0]);
  await longBubble.locator(".att-img").click();
  await expect(page.getByRole("dialog", { name: "tall.png" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "tall.png" })).toBeHidden();

  const word = await photoLayout(await sendPictures(page, request, [tall], "Шапка"));
  expect(word.bubble).toBeCloseTo(300, 0);
  expect(word.tiles[0].left).toBeCloseTo(word.innerLeft, 0);
  expect(word.tiles[0].width).toBeCloseTo(word.inner, 0);
  expect(word.tiles[0].height).toBeCloseTo(340, 0);
  expectCropped(word.tiles[0]);

  const onlyBubble = await sendPictures(page, request, [tall], "");
  const only = await photoLayout(onlyBubble);
  expect(only.bubble).toBeCloseTo(300, 0);
  expect(only.tiles[0].left).toBeCloseTo(only.innerLeft, 0);
  expect(only.tiles[0].width).toBeCloseTo(only.inner, 0);
  expect(only.tiles[0].height).toBeCloseTo(340, 0);
  expectCropped(only.tiles[0]);
  await expect(onlyBubble.locator(".tick.is-over")).toBeVisible();

  const grid = await photoLayout(await sendPictures(page, request, [tall, { name: "wide.png", width: 1600, height: 900 }], caption));
  expect(grid.bubble).toBeCloseTo(480, 0);
  expect(grid.tiles[0].left).toBeCloseTo(grid.innerLeft, 0);
  expect(grid.tiles[1].right).toBeCloseTo(grid.innerRight, 0);
  expect(grid.tiles[0].width).toBeCloseTo(grid.tiles[1].width, 0);
  expect(grid.tiles[0].width).toBeGreaterThan(grid.inner / 2 - 8);
  for (const tile of grid.tiles) {
    expect(tile.height).toBeCloseTo(170, 0);
    expectCropped(tile);
  }
  await shot(page, "desktop-light-attachments-photos");
});

test("a picture or a file copied in Finder pasted with Cmd+V, or a file dropped on the chat, attaches; text pastes stay text; a failed upload holds the message until retried; Enter during an upload sends when it is done; a voice message takes the attachments", async ({ page, context, request }) => {
  test.setTimeout(90_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "#/heartbit");
  const input = page.getByRole("textbox", { name: "Message HeartBit" });
  const tiles = page.locator(".attach-strip [role=listitem]");
  await input.click();
  await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
  }, pngBytes(40, 30).toString("base64"));
  await page.keyboard.press("ControlOrMeta+V");
  await expect(tiles).toHaveCount(1);
  await expect(input).toHaveValue("");
  await page.evaluate(() => navigator.clipboard.writeText("Продиктовал"));
  await page.keyboard.press("ControlOrMeta+V");
  await expect(input).toHaveValue("Продиктовал");
  await expect(tiles).toHaveCount(1);
  await input.evaluate((field) => {
    const data = new DataTransfer();
    data.items.add(new File(["PK"], "report.zip", { type: "application/zip" }));
    data.setData("text/plain", "report.zip");
    field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(tiles).toHaveCount(2);
  await expect(tiles.last()).toContainText("report.zip");
  await expect(input).toHaveValue("Продиктовал");

  await page.locator(".chat").evaluate((chat) => {
    const data = new DataTransfer();
    data.items.add(new File(["лог"], "drop.log", { type: "text/plain" }));
    chat.dispatchEvent(new DragEvent("dragenter", { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await expect(page.locator(".drop-zone")).toBeVisible();
  await page.locator(".chat").evaluate((chat) => {
    const data = new DataTransfer();
    data.items.add(new File(["лог"], "drop.log", { type: "text/plain" }));
    chat.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await expect(page.locator(".drop-zone")).toBeHidden();
  await expect(tiles).toHaveCount(3);
  await expect(page.locator('.att-draft[data-draft="ready"]')).toHaveCount(3);
  await input.press("Enter");
  const all = await expectFrame(request, { t: "send", agentId: "heartbit", text: "Продиктовал" });
  expect((all.attachments as string[]).length).toBe(3);
  expect((await frames(request)).filter((f) => f.t === "diag")).toEqual([]);

  await request.post("/__mock/config", { data: { uploadFail: 1 } });
  await pick(page, [{ name: "broken.log", mimeType: "text/plain", buffer: Buffer.from("x") }]);
  const failed = page.locator('.att-draft[data-draft="failed"]');
  await expect(failed).toBeVisible();
  await expect(failed).toContainText("Disk is full");
  await shot(page, "desktop-light-attachments-failed");
  await input.fill("С логом");
  await input.press("Enter");
  await expect(page.getByText("Some attachments didn’t upload. Retry or remove them.")).toBeVisible();
  await expect(input).toHaveValue("С логом");
  await page.getByRole("button", { name: "Retry broken.log" }).click();
  await expect(page.locator('.att-draft[data-draft="ready"]')).toHaveCount(1);
  await input.press("Enter");
  await expectFrame(request, { t: "send", agentId: "heartbit", text: "С логом" });

  await request.post("/__mock/config", { data: { uploadHold: true } });
  await pick(page, [{ name: "slow.log", mimeType: "text/plain", buffer: Buffer.from("slow") }]);
  await expect(page.locator('.att-draft[data-draft="uploading"]')).toHaveCount(1);
  await input.fill("Пока грузится");
  await input.press("Enter");
  await expect(page.locator(".send-btn.is-waiting")).toBeVisible();
  await page.waitForTimeout(300);
  expect((await frames(request)).some((f) => f.t === "send" && f.text === "Пока грузится")).toBe(false);
  await request.post("/__mock/release-uploads");
  const slow = await expectFrame(request, { t: "send", agentId: "heartbit", text: "Пока грузится" });
  expect((slow.attachments as string[]).length).toBe(1);
  await expect(input).toHaveValue("");

  await request.post("/__mock/config", { data: { uploadHold: true } });
  await pick(page, [{ name: "screen.png", mimeType: "image/png", buffer: pngBytes(64, 48) }]);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await shot(page, "desktop-light-attachments-mic-and-send");
  await page.getByRole("button", { name: "Record a voice message" }).click();
  await expect(page.locator(".composer .recording")).toBeVisible();
  await expect(tiles).toHaveCount(1);
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Send voice message" }).click();
  await expect(page.locator(".send-btn.is-waiting")).toBeVisible();
  await expect(page.getByRole("button", { name: "Record a voice message" })).toBeDisabled();
  await input.press("Enter");
  await request.post("/__mock/release-uploads");
  const voice = await expectFrame(request, { t: "voice.message", agentId: "heartbit" });
  expect((voice.attachments as string[]).length).toBe(1);
  expect((await frames(request)).filter((f) => f.t === "voice.message" || (f.t === "send" && f.text === "")).length).toBe(1);
  await expect(tiles).toHaveCount(0);
  await expect(page.locator(".row-me .bubble-voice").last().locator(".att-img")).toBeVisible();

  await request.post("/__mock/clear-frames");
  await request.post("/__mock/config", { data: { uploadHold: true } });
  await pick(page, [{ name: "later.log", mimeType: "text/plain", buffer: Buffer.from("later") }]);
  await page.getByRole("button", { name: "Record a voice message" }).click();
  await expect(page.locator(".composer .recording")).toBeVisible();
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Send voice message" }).click();
  await expect(page.locator(".send-btn.is-waiting")).toBeVisible();
  await page.locator('[data-agent="rvn"]').click();
  const left = await expectFrame(request, { t: "voice.message", agentId: "heartbit" });
  expect(left.attachments).toBeUndefined();
  await expect(page.getByText("The voice message went without the files still uploading")).toBeVisible();
  await request.post("/__mock/release-uploads");
  await page.locator('[data-agent="heartbit"]').click();
  await expect(page.locator('.att-draft[data-draft="ready"]')).toHaveCount(1);
});

test("his messages and answered cards carry ticks: ✓ once Crew has them, ✓✓ grey once in the agent's thread, ✓✓ accent once the agent started on them", async ({ page, request }) => {
  await open(page, "#/heartbit");
  const input = page.getByRole("textbox", { name: "Message HeartBit" });
  await input.fill("Покажи экраны онбординга");
  await input.press("Enter");
  const mine = page.locator(".row-me[data-message]").filter({ hasText: "Покажи экраны онбординга" });
  const older = page.locator(".row-me[data-message]").filter({ hasText: "Как дела с онбордингом?" });
  await expect(mine.locator(".tick")).toHaveAttribute("data-tick", "sent");
  await expect(older.locator(".tick")).toHaveAttribute("data-tick", "sent");
  await expect(page.locator(".row-agent .tick")).toHaveCount(0);
  expect(await mine.locator(".bubble").evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(45);
  const id = Number(await mine.getAttribute("data-message"));
  const olderId = Number(await older.getAttribute("data-message"));

  await request.post("/__mock/agent", { data: { id: "heartbit", deliveredUpTo: id } });
  await expect(mine.locator(".tick")).toHaveAttribute("data-tick", "delivered");
  await expect(older.locator(".tick")).toHaveAttribute("data-tick", "delivered");
  await request.post("/__mock/agent", { data: { id: "heartbit", readUpTo: olderId } });
  await expect(older.locator(".tick")).toHaveAttribute("data-tick", "read");
  await expect(mine.locator(".tick")).toHaveAttribute("data-tick", "delivered");
  await request.post("/__mock/agent", { data: { id: "heartbit", readUpTo: id } });
  await expect(mine.locator(".tick")).toHaveAttribute("data-tick", "read");
  await expect(mine.locator(".tick")).toHaveAccessibleName("Read");
  await shot(page, "desktop-light-ticks");

  await open(page, "#/rvn");
  const card = page.locator('[data-question="q2"]');
  await card.getByRole("button", { name: /^Yes — / }).click();
  await expect(card.locator(".qcard-answer")).toContainText("You answered Yes");
  await expect(card.locator(".qcard-answer .tick")).toHaveAttribute("data-tick", "sent");
  const cardId = Number(await page.locator(".row-card[data-message]").filter({ has: card }).getAttribute("data-message"));
  await request.post("/__mock/agent", { data: { id: "rvn", deliveredUpTo: cardId, readUpTo: cardId } });
  await expect(card.locator(".qcard-answer .tick")).toHaveAttribute("data-tick", "read");
  await request.post("/__mock/message", {
    data: { agentId: "rvn", kind: "question", body: { questionId: "q-chat", task: "Отчёты", context: "", question: "Закрыть задачу?", recommendation: "Да", ifNoAnswer: "", status: "answered", answer: "Закрыто в чате", answeredAt: new Date().toISOString(), closedBy: "chat" } }
  });
  await expect(page.locator('[data-question="q-chat"] .qcard-answer')).toBeVisible();
  await expect(page.locator('[data-question="q-chat"] .tick')).toHaveCount(0);
});

test("a recording over 25 MB attaches and goes with the message; its chip shows the length, «Transcribing…», then a link to the transcript, or why there is none", async ({ page, request }) => {
  test.setTimeout(90_000);
  await open(page, "#/heartbit");
  const memo = Buffer.alloc(26 * 1024 * 1024, 1);
  await pick(page, [{ name: "Новая запись 12.m4a", mimeType: "audio/x-m4a", buffer: memo }]);
  await expect(page.locator('.att-draft[data-draft="ready"]')).toHaveCount(1, { timeout: 30_000 });
  expect((await uploads(request)).map(({ name, mime, size }) => [name, mime, size])).toEqual([["Новая запись 12.m4a", "audio/x-m4a", memo.length]]);
  const input = page.getByRole("textbox", { name: "Message HeartBit" });
  await input.fill("Разбери запись");
  await input.press("Enter");
  const frame = await expectFrame(request, { t: "send", agentId: "heartbit", text: "Разбери запись" });
  expect((frame.attachments as string[]).length).toBe(1);
  const sentChip = page.locator(".row-me .bubble").last().locator(".att-audio");
  await expect(sentChip).toHaveAttribute("data-transcript", "pending");
  const chip = page.locator(`.att-audio[data-attachment="${await sentChip.getAttribute("data-attachment")}"]`);
  await expect(chip.locator(".att-file-size")).toHaveText("47 min · 26 MB");
  await expect(chip.locator(".att-transcript")).toHaveText("Transcribing…");
  await expect(chip.locator(".att-file-name")).toHaveAttribute("href", /^\/files\/f[0-9a-f]{20}$/);
  await shot(page, "desktop-light-recording-transcribing");
  await request.post("/__mock/transcript", { data: { agentId: "heartbit", state: "done", words: 8912, text: "# Transcript of Новая запись 12.m4a\n\n[00:00] Speaker 1: Привет, это планёрка.\n" } });
  const link = chip.locator(".att-transcript.is-done");
  await expect(link).toHaveText("Transcript · 8,912 words");
  const href = (await link.getAttribute("href"))!;
  expect(href).toMatch(/^\/files\/f[0-9a-f]{20}$/);
  expect(await (await request.get(href)).text()).toContain("[00:00] Speaker 1: Привет, это планёрка.");
  await expect(chip).toHaveAttribute("data-transcript", "done");
  await shot(page, "desktop-light-recording-transcript");

  await pick(page, [{ name: "broken.m4a", mimeType: "audio/mp4", buffer: Buffer.from("not audio") }]);
  await expect(page.locator('.att-draft[data-draft="ready"]')).toHaveCount(1);
  await input.press("Enter");
  await expectFrame(request, { t: "send", agentId: "heartbit", text: "" });
  await request.post("/__mock/transcript", { data: { agentId: "heartbit", state: "failed", error: "ElevenLabs refused the key, or its credits ran out." } });
  const failed = page.locator(".row-me .bubble").last().locator(".att-audio");
  await expect(failed).toHaveAttribute("data-transcript", "failed");
  await expect(failed.locator(".att-transcript")).toHaveText("ElevenLabs refused the key, or its credits ran out.");
  await expect(chip.locator(".att-transcript.is-done")).toBeVisible();
});

const LONG_VOICE = "Сделай так, чтобы везде транскрипт голосовых был дропдауном, то есть его можно было свернуть, и по умолчанию он свёрнут, потому что он очень много места в чате занимает";

async function postVoices(request: APIRequestContext, agentId: string): Promise<void> {
  for (const text of [LONG_VOICE, "Да, давай"]) {
    await request.post("/__mock/message", { data: { agentId, role: "andrei", kind: "text", body: { text, via: "voice" } } });
  }
}

async function lines(text: import("@playwright/test").Locator): Promise<number> {
  return text.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
}

test("a voice message shows one line of its transcript until opened with the chevron or a click on the line; a short one has nothing to open", async ({ page, request }) => {
  await postVoices(request, "recapp");
  await open(page, "#/recapp");
  const long = page.locator(".row-me", { hasText: "Сделай так" });
  const text = long.locator(".voice-text");
  await expect(text).toHaveText(`«${LONG_VOICE}»`);
  expect(await lines(text)).toBe(1);
  const show = long.getByRole("button", { name: "Show transcript" });
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await shot(page, "desktop-light-voice-collapsed");
  await show.click();
  const hide = long.getByRole("button", { name: "Hide transcript" });
  await expect(hide).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => lines(text)).toBeGreaterThan(1);
  await shot(page, "desktop-light-voice-open");
  await hide.click();
  await expect.poll(() => lines(text)).toBe(1);
  await text.click();
  await expect(hide).toBeVisible();
  await expect.poll(() => lines(text)).toBeGreaterThan(1);

  const short = page.locator(".row-me", { hasText: "Да, давай" });
  await expect(short.locator(".voice-text")).toHaveText("«Да, давай»");
  await expect(short.locator(".voice-chev")).toHaveCount(0);
  await short.locator(".voice-text").click();
  expect(await lines(short.locator(".voice-text"))).toBe(1);
  await expect(short.getByRole("button", { name: "Hide transcript" })).toHaveCount(0);
});

test.describe("on a touch phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("in the dark, a voice transcript is one line until tapped", async ({ page, request }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await postVoices(request, "recapp");
    await open(page);
    await page.locator('[data-agent="recapp"]').click();
    const long = page.locator(".row-me", { hasText: "Сделай так" });
    const text = long.locator(".voice-text");
    await expect(text).toBeVisible();
    expect(await lines(text)).toBe(1);
    await shot(page, "phone-dark-voice-collapsed");
    await text.tap();
    await expect(long.getByRole("button", { name: "Hide transcript" })).toBeVisible();
    await expect.poll(() => lines(text)).toBeGreaterThan(2);
    await shot(page, "phone-dark-voice-open");
  });

  test("in the dark, a recording shows its length and then its transcript link", async ({ page, request }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await open(page);
    await page.locator('[data-agent="heartbit"]').click();
    await pick(page, [{ name: "Планёрка в понедельник с командой.m4a", mimeType: "audio/x-m4a", buffer: Buffer.alloc(2048, 1) }]);
    await expect(page.locator('.att-draft[data-draft="ready"]')).toHaveCount(1);
    await page.getByRole("button", { name: "Send" }).click();
    await expectFrame(request, { t: "send", agentId: "heartbit", text: "" });
    const chip = page.locator(".row-me .bubble").last().locator(".att-audio");
    await expect(chip.locator(".att-transcript")).toHaveText("Transcribing…");
    await shot(page, "phone-dark-recording-transcribing");
    await request.post("/__mock/transcript", { data: { agentId: "heartbit", state: "done", words: 1204 } });
    await expect(chip.locator(".att-transcript")).toHaveText("Transcript · 1,204 words");
    const box = (await chip.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await shot(page, "phone-dark-recording-transcript");
  });

  test("in the dark, a chat opens at its unread line and a picture attaches and shows in the chat as wide as a bubble may be, up to the 300 px floor", async ({ page, request }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await fill(request, "heartbit", 16);
    await request.post("/__mock/unread", { data: { agentId: "heartbit", count: 16 } });
    await open(page);
    await page.locator('[data-agent="heartbit"]').click();
    const line = page.locator("[data-unread-divider]");
    await expect(line).toBeVisible();
    await expect.poll(() => line.evaluate((el) => el.getBoundingClientRect().top - (el.closest(".messages") as HTMLElement).getBoundingClientRect().top)).toBeLessThan(24);
    await shot(page, "phone-dark-unread-divider");
    await pick(page, [{ name: "photo.png", mimeType: "image/png", buffer: pngBytes(1200, 1600) }]);
    await expect(page.locator('.att-draft[data-draft="ready"]')).toHaveCount(1);
    await shot(page, "phone-dark-attachments-composer");
    await page.getByRole("button", { name: "Send" }).click();
    await expectFrame(request, { t: "send", agentId: "heartbit", text: "" });
    const image = page.locator(".row-me .bubble").last().locator(".att-img");
    await expect(image).toBeVisible();
    await expect.poll(() => image.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1200);
    await expect(page.locator(".row-me .bubble").last().locator(".tick.is-over")).toHaveAttribute("data-tick", "sent");
    const sent = page.locator(".row-me[data-message]").last();
    const row = await sent.evaluate((el) => el.getBoundingClientRect().width);
    const photo = await photoLayout(sent.locator(".bubble"));
    expect(photo.bubble).toBeCloseTo(Math.min(300, row * 0.8), 0);
    expect(photo.tiles[0].left).toBeCloseTo(photo.innerLeft, 0);
    expect(photo.tiles[0].width).toBeCloseTo(photo.inner, 0);
    expect(photo.tiles[0].height).toBeCloseTo(340, 0);
    expect(photo.innerRight).toBeLessThanOrEqual(390);
    await shot(page, "phone-dark-attachments-sent");
  });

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
