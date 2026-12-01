import { expect, test } from "@playwright/test";
import { expectFrame, frames, open, shot, trackPage } from "./helpers.ts";

trackPage(test);

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("contacts and nested sub-agents render", async ({ page }) => {
    await open(page, "#/heartbit");
    await expect(page.locator(".contact")).toHaveCount(4);
    const rvn = page.locator(".contact-group", { has: page.locator('[data-agent="rvn"]') });
    await expect(rvn.locator(".contact-name")).toHaveText("RVN");
    await expect(rvn.locator(".status")).toHaveText("ждёт тебя");
    await expect(rvn.locator(".q-pill")).toHaveText("2 вопроса");
    await expect(rvn.locator(".badge")).toHaveText("2");
    await expect(rvn.locator(".sub")).toHaveCount(3);
    const migration = rvn.locator('[data-sub="t-rvn-1"]');
    await expect(migration.locator(".sub-title")).toHaveText("Миграция отчётов на новый API");
    await expect(migration.locator(".sub-activity")).toContainText("Прогоняю тесты");
    await expect(migration.locator(".sub-time")).toHaveText("3 мин");
    await expect(migration).toHaveAttribute("href", "https://app.t3.codes/threads/env-mock/t-rvn-1");
    await expect(migration).toHaveAttribute("target", "_blank");
    await expect(migration.locator(".dot")).toHaveClass(/dot-run/);
    await rvn.getByRole("button", { name: "Завершённые · 1" }).click();
    await expect(rvn.locator('[data-sub="t-rvn-3"] .sub-title')).toHaveText("Аудит прав доступа");
    const hb = page.locator(".contact-group", { has: page.locator('[data-agent="heartbit"]') });
    await expect(hb.locator(".status")).toHaveText("работает");
    await expect(hb.locator('[data-sub="t-hb-2"] .dot')).toHaveClass(/dot-fail/);
    await expect(page.locator('[data-agent="life"] .status')).toHaveText("обновляет память");
    await expect(page.locator('[data-agent="recapp"] .status')).toHaveText("тихо");
    await expect(page).toHaveTitle("(2) Crew");
  });

  test("agent markdown renders safely", async ({ page, request }) => {
    await open(page, "#/recapp");
    await expect(page.locator(".chat-intro")).toBeVisible();
    await request.post("/__mock/message", {
      data: {
        agentId: "recapp",
        role: "agent",
        kind: "text",
        body: {
          text: "**Жирный** и *курсив*, `код` и [ссылка](https://example.com) и [плохая](javascript:alert(1)).\n\n<img src=x onerror=\"window.__xss=1\">\n\n- раз\n- два\n  - вложенный\n\n```\nconst a = 1;\n```",
          via: "text"
        }
      }
    });
    const bubble = page.locator(".bubble-agent").last();
    await expect(bubble.locator("strong")).toHaveText("Жирный");
    await expect(bubble.locator("em")).toHaveText("курсив");
    await expect(bubble.locator("p code")).toHaveText("код");
    await expect(bubble.locator('a[href="https://example.com"]')).toHaveText("ссылка");
    await expect(bubble.locator("a", { hasText: "плохая" })).toHaveCount(0);
    await expect(bubble).toContainText("плохая");
    await expect(bubble.locator("img")).toHaveCount(0);
    await expect(bubble).toContainText('<img src=x onerror="window.__xss=1">');
    await expect(bubble.locator(".md > ul > li")).toHaveCount(2);
    await expect(bubble.locator("ul ul > li")).toHaveText("вложенный");
    await expect(bubble.locator("pre code")).toHaveText("const a = 1;");
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  });

  test("sending a text produces a send frame", async ({ page, request }) => {
    await open(page, "#/heartbit");
    const input = page.getByRole("textbox", { name: "Сообщение для HeartBit" });
    await input.click();
    await input.pressSequentially("первая строка");
    await input.press("Shift+Enter");
    await input.pressSequentially("вторая");
    await expect(input).toHaveValue("первая строка\nвторая");
    expect((await frames(request)).filter((f) => f.t === "send")).toHaveLength(0);
    await input.press("Enter");
    await expectFrame(request, { t: "send", agentId: "heartbit", text: "первая строка\nвторая" });
    await expect(input).toHaveValue("");
    await expect(page.locator(".bubble-me").last()).toContainText("первая строка");
    await expect(page.locator(".is-pending")).toHaveCount(0);
    await expect(page.locator(".bubble-agent").last()).toContainText("Принял");
    await page.getByRole("button", { name: "Отправить", exact: true }).waitFor({ state: "detached" });
    await input.fill("кнопкой");
    await page.getByRole("button", { name: "Отправить", exact: true }).click();
    await expectFrame(request, { t: "send", agentId: "heartbit", text: "кнопкой" });
  });

  test("the Да button answers with the recommendation and the card turns answered", async ({ page, request }) => {
    await open(page, "#/rvn");
    const card = page.locator('[data-question="q2"]');
    await expect(card.locator(".qcard-task")).toHaveText("Миграция отчётов на новый API");
    await expect(card.locator(".qcard-rec")).toContainText("Выкатить сегодня в 19:00");
    await expect(card.locator(".qcard-ifno")).toContainText("Подожду до завтра 10:00");
    await expect(card.getByRole("button", { name: "Подождать сверки с бухгалтерией" })).toBeVisible();
    await expect(page.locator('[data-question="q3"]')).toHaveClass(/is-urgent/);
    await shot(page, "desktop-light-chat");
    await expect(card.getByRole("button", { name: "Да — Выкатывать новую выгрузку сегодня вечером?" })).toBeVisible();
    await card.getByRole("button", { name: /^Да — / }).click();
    await expectFrame(request, { t: "answer", agentId: "rvn", questionId: "q2", value: "yes" });
    await expect(card).toHaveAttribute("data-status", "answered");
    await expect(card.locator(".qcard-answer")).toContainText("Да, как рекомендовано");
    await expect(card.getByRole("button", { name: /^Да — / })).toHaveCount(0);
    await expect(page).toHaveTitle("(1) Crew");

    const urgent = page.locator('[data-question="q3"]');
    await urgent.getByRole("textbox", { name: "Ответ своими словами" }).fill("Отзови, но предупреди его");
    await urgent.getByRole("button", { name: "Ответить", exact: true }).click();
    await expectFrame(request, { t: "answer", agentId: "rvn", questionId: "q3", value: "Отзови, но предупреди его" });
    await expect(urgent).toHaveAttribute("data-status", "answered");
    await expect(urgent.locator(".qcard-answer")).toContainText("Отзови, но предупреди его");
    await expect(page).toHaveTitle("Crew");
    await shot(page, "desktop-light-answered");
  });

  test("an option button sends the option text", async ({ page, request }) => {
    await open(page, "#/rvn");
    const card = page.locator('[data-question="q3"]');
    await card.getByRole("button", { name: "Отозвать завтра утром" }).click();
    await expectFrame(request, { t: "answer", agentId: "rvn", questionId: "q3", value: "Отозвать завтра утром" });
    await expect(card.locator(".qcard-answer")).toContainText("Отозвать завтра утром");
  });

  test("call rows expand to the transcript", async ({ page }) => {
    await open(page, "#/rvn");
    const row = page.locator(".callrow-ended").first();
    await expect(row).toContainText("Исходящий звонок");
    await expect(row.locator(".callrow-status")).toHaveText("3:12");
    await row.locator(".callrow-head").click();
    await expect(row.locator(".tline")).toHaveCount(4);
    await expect(row.locator(".tline").first()).toContainText("Что там с миграцией?");
    const missed = page.locator(".callrow-missed");
    await expect(missed).toContainText("Входящий звонок");
    await expect(missed.locator(".callrow-status")).toHaveText("пропущен");
    await page.locator('[data-agent="heartbit"]').click();
    await expect(page.locator(".callrow-declined .callrow-status")).toHaveText("отклонён");
  });

  test("an incoming ringing call shows accept and decline", async ({ page, request }) => {
    await open(page, "#/rvn");
    await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Нужен профиль подписи для iOS" } });
    const dialog = page.getByRole("alertdialog", { name: "HeartBit звонит" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Нужен профиль подписи для iOS");
    await expect(dialog.getByRole("button", { name: "Принять звонок" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Отклонить звонок" })).toBeVisible();
    await expect(page).toHaveTitle("(3) Crew");
    await shot(page, "desktop-light-incoming");
    await dialog.getByRole("button", { name: "Отклонить звонок" }).click();
    const declined = await expectFrame(request, { t: "call.decline" });
    await expect(dialog).toBeHidden();
    await page.locator('[data-agent="heartbit"]').click();
    await expect(page.locator(`[data-call="${declined.callId}"] .callrow-status`)).toHaveText("отклонён");
    await page.locator('[data-agent="rvn"]').click();

    const ring = await (await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Второй раз: нужен профиль" } })).json();
    const again = page.getByRole("alertdialog", { name: "HeartBit звонит" });
    await again.getByRole("button", { name: "Принять звонок" }).click();
    await expectFrame(request, { t: "call.accept", callId: ring.id });
    const call = page.getByRole("dialog", { name: "Звонок: HeartBit" });
    await expect(call).toBeVisible();
    await expect(call.locator(".call-transcript")).toContainText("Второй раз: нужен профиль");
    await expect(call.locator(".call-phase-label")).toHaveText("слушаю");
    await call.getByRole("button", { name: "Завершить звонок" }).click();
    await expectFrame(request, { t: "call.end", callId: ring.id });
    await expect(call).toBeHidden();
  });

  test("a call can be started and ended", async ({ page, request }) => {
    await open(page, "#/rvn");
    await page.getByRole("button", { name: "Позвонить RVN" }).click();
    await expectFrame(request, { t: "call.start", agentId: "rvn" });
    const call = page.getByRole("dialog", { name: "Звонок: RVN" });
    await expect(call).toBeVisible();
    await expect(call.locator(".call-phase-label")).toHaveText("слушаю");
    await expect(call.locator(".call-timer")).toBeVisible();
    await expect(page.locator(".contact-group", { has: page.locator('[data-agent="rvn"]') }).locator(".status-call")).toBeVisible();
    await shot(page, "desktop-light-call");
    await call.getByRole("button", { name: "Выключить микрофон" }).click();
    await expect(call.getByRole("button", { name: "Включить микрофон" })).toHaveAttribute("aria-pressed", "true");
    await call.getByRole("button", { name: "Включить микрофон" }).click();
    await call.getByRole("button", { name: "Завершить звонок" }).click();
    await expectFrame(request, { t: "call.end" });
    await expect(call).toBeHidden();
    const row = page.locator(".callrow").last();
    await expect(row).toContainText("Исходящий звонок");
    await expect(row.locator(".callrow-status")).toHaveText(/^\d+:\d\d$/);
  });

  test("call phases show on the call screen", async ({ page, request }) => {
    await open(page, "#/heartbit");
    await page.getByRole("button", { name: "Позвонить HeartBit" }).click();
    const call = page.getByRole("dialog", { name: "Звонок: HeartBit" });
    await expect(call.locator(".call-phase-label")).toHaveText("слушаю");
    const started = await expectFrame(request, { t: "call.start", agentId: "heartbit" });
    expect(started).toBeTruthy();
    const callId = await page.locator(".callrow").last().getAttribute("data-call");
    await request.post("/__mock/broadcast", { data: { t: "call.phase", callId, phase: "thinking" } });
    await expect(call.locator(".call-phase-label")).toHaveText("думаю");
    await shot(page, "desktop-light-call-thinking");
    await request.post("/__mock/broadcast", { data: { t: "call.phase", callId, phase: "speaking" } });
    await expect(call.locator(".call-phase-label")).toHaveText("говорю");
    await call.getByRole("button", { name: "Завершить звонок" }).click();
    await expectFrame(request, { t: "call.end", callId: callId as string });
  });

  test("a voice message is recorded and sent as a binary frame", async ({ page, request }) => {
    await open(page, "#/heartbit");
    await page.getByRole("button", { name: "Записать голосовое" }).click();
    const rec = page.locator(".recording");
    await expect(rec).toBeVisible();
    await expect(rec.locator(".rec-time")).toHaveText(/^0:0\d$/);
    await page.waitForTimeout(1300);
    await shot(page, "desktop-light-recording");
    await page.getByRole("button", { name: "Отправить голосовое" }).click();
    const f = await expectFrame(request, { t: "voice.message", agentId: "heartbit" });
    expect(typeof f.mime).toBe("string");
    expect(f.binarySize).toBeGreaterThan(0);
    await expect(page.locator(".bubble-me").last()).toContainText("тестовая фраза");
    await expect(page.locator(".bubble-me").last().locator(".via")).toHaveText("голосовое");

    await page.getByRole("button", { name: "Записать голосовое" }).click();
    await expect(rec).toBeVisible();
    await page.getByRole("button", { name: "Отменить запись" }).click();
    await expect(rec).toBeHidden();
    await page.waitForTimeout(400);
    expect((await frames(request)).filter((x) => x.t === "voice.message")).toHaveLength(1);
  });

  test("banner, unread and reconnect", async ({ page, request }) => {
    await open(page, "#/rvn");
    await expectFrame(request, { t: "read", agentId: "rvn" });
    await request.post("/__mock/broadcast", { data: { t: "banner", level: "error", text: "T3 не отвечает — сообщения ждут в очереди" } });
    await expect(page.locator(".banner-error")).toContainText("T3 не отвечает");
    await shot(page, "desktop-light-banner");
    await request.post("/__mock/broadcast", { data: { t: "banner", level: "error", text: "" } });
    await expect(page.locator(".banner")).toHaveCount(0);
    await request.post("/__mock/message", { data: { agentId: "heartbit", role: "agent", kind: "text", body: { text: "Новое от HeartBit", via: "text" } } });
    await request.post("/__mock/agent", { data: { id: "heartbit", unread: 3 } });
    await expect(page.locator('[data-agent="heartbit"] .badge')).toHaveText("3");
    await request.post("/__mock/drop");
    await expect(page.locator(".conn")).not.toHaveAttribute("data-conn", "open");
    await request.post("/__mock/message", { data: { agentId: "rvn", role: "agent", kind: "text", body: { text: "Пока тебя не было", via: "text" } } });
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 10_000 });
    await expect(page.locator(".bubble-agent").last()).toContainText("Пока тебя не было");
  });
});

test.describe("desktop dark", () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });

  test("main states in dark", async ({ page, request }) => {
    await open(page, "#/rvn");
    await expect(page.locator('[data-question="q2"]')).toBeVisible();
    await shot(page, "desktop-dark-chat");
    await page.locator('[data-agent="heartbit"]').click();
    await expect(page.locator(".chat-name")).toHaveText("HeartBit");
    await shot(page, "desktop-dark-heartbit");
    await request.post("/__mock/ring", { data: { agentId: "rvn", reason: "Срочно нужно решение по доступу" } });
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await shot(page, "desktop-dark-incoming");
    await page.getByRole("button", { name: "Принять звонок" }).click();
    await expect(page.getByRole("dialog", { name: "Звонок: RVN" })).toBeVisible();
    await expect(page.locator(".call-transcript .tline")).toHaveCount(1);
    await shot(page, "desktop-dark-call");
    await page.getByRole("button", { name: "Завершить звонок" }).click();
  });
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`phone ${scheme}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: scheme, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    test("single column: list, chat with back button", async ({ page, request }) => {
      await open(page);
      await expect(page.locator(".sidebar")).toBeVisible();
      await expect(page.locator(".chat")).toHaveCount(0);
      const box = await page.locator(".sidebar").boundingBox();
      expect(box?.width).toBe(390);
      await shot(page, `phone-${scheme}-list`);
      await page.locator('[data-agent="rvn"]').click();
      await expect(page.locator(".chat-name")).toHaveText("RVN");
      await expect(page.locator(".sidebar")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Позвонить RVN" })).toBeInViewport();
      const yes = page.locator('[data-question="q3"]').getByRole("button", { name: /^Да — / });
      await yes.scrollIntoViewIfNeeded();
      const yesBox = await yes.boundingBox();
      expect(yesBox && yesBox.width).toBeGreaterThan(250);
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth).toBeLessThanOrEqual(390);
      await shot(page, `phone-${scheme}-chat`);
      await page.getByRole("button", { name: "К списку агентов" }).click();
      await expect(page.locator(".sidebar")).toBeVisible();
      await expect(page.locator(".chat")).toHaveCount(0);
      await page.locator('[data-agent="heartbit"]').click();
      await expect(page.locator(".chat-name")).toHaveText("HeartBit");
      await page.goBack();
      await expect(page.locator(".sidebar")).toBeVisible();
      await page.locator('[data-agent="rvn"]').click();
      await page.getByRole("button", { name: "Позвонить RVN" }).click();
      await expect(page.getByRole("dialog", { name: "Звонок: RVN" })).toBeVisible();
      await expect(page.locator(".call-phase-label")).toHaveText("слушаю");
      await shot(page, `phone-${scheme}-call`);
      await page.getByRole("button", { name: "Завершить звонок" }).click();
      await expectFrame(request, { t: "call.end" });
      await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Нужен профиль подписи для iOS" } });
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await shot(page, `phone-${scheme}-incoming`);
    });
  });
}
