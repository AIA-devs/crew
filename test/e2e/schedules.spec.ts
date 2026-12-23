import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { expectFrame, frames, ignoredFrames, open, shot, trackPage } from "./helpers.ts";

trackPage(test);

const NOW = "2026-12-02T15:00:00+01:00";
const CHECK = "gh pr checks 412 --repo AIA-devs/crew --required";

async function seed(request: APIRequestContext, agentId = "rvn"): Promise<void> {
  await request.post("/__mock/schedule", { data: { agentId, kind: "reminder", text: "Проверить, что ночной деплой отчётов прошёл", task: "reports-deploy", nextAt: "2026-12-02T18:30:00+01:00" } });
  await request.post("/__mock/schedule", { data: { agentId, kind: "reminder", text: "Созвон с бухгалтерией: напомнить Андрею про сверку", nextAt: "2026-12-03T10:00:00+01:00" } });
  await request.post("/__mock/schedule", { data: { agentId, kind: "reminder", text: "Недельный отчёт по доступам", nextAt: "2026-12-07T10:00:00+01:00", repeat: "every Mon 10:00" } });
  await request.post("/__mock/schedule", { data: { agentId, kind: "reminder", text: "Продлить сертификат на staging", nextAt: "2026-12-14T10:00:00+01:00" } });
  await request.post("/__mock/schedule", { data: { agentId, kind: "watch", text: "Ждём зелёный CI на PR 412, потом мержу", task: "pr-412", every: 300_000, until: "2026-12-05T14:40:00+01:00", check: CHECK } });
  await request.post("/__mock/schedule", { data: { agentId, kind: "watch", text: "Выгрузка от бухгалтерии появится в папке", every: 7_200_000, check: "test -f ~/inbox/export.csv", failing: true } });
}

async function warnColor(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--wait-text)";
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
}

async function childClasses(list: Locator): Promise<string[]> {
  return list.evaluateAll((els) => els.map((el) => el.className));
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "Europe/Berlin" });

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date(NOW));
  });

  test("reminders and watchers sit after the list to discuss with an icon, the text and when; the check shows on hover only and the task never", async ({ page, request }) => {
    await request.post("/__mock/agenda", { data: { agentId: "rvn", text: "Миграция отчётов готова: обсудить, когда выкатывать" } });
    await seed(request);
    await open(page, "#/rvn");
    const panel = page.getByRole("complementary", { name: "Sub-agents panel" });
    const section = panel.getByRole("region", { name: "Reminders" });
    await expect(section.locator(".sched-head")).toHaveText("Reminders · 6");
    const order = await childClasses(panel.locator(".panel-scroll > *"));
    expect(order[0]).toContain("agenda");
    expect(order[1]).toContain("schedules");
    expect(order[2]).toContain("subs");

    const rows = section.locator(".sched-item");
    await expect(rows).toHaveCount(6);
    expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute("data-item")))).toEqual(["r1", "r2", "r3", "r4", "w1", "w2"]);

    const today = section.locator('[data-item="r1"]');
    await expect(today).toHaveAttribute("data-kind", "once");
    await expect(today.getByRole("img", { name: "Reminder", exact: true })).toBeVisible();
    await expect(today.locator(".sched-text")).toHaveText("Проверить, что ночной деплой отчётов прошёл");
    await expect(today.locator(".sched-meta")).toHaveText("Today 18:30");
    await expect(today).not.toHaveAttribute("title");
    await expect(section.locator('[data-item="r2"] .sched-meta')).toHaveText("Tomorrow 10:00");
    const weekly = section.locator('[data-item="r3"]');
    await expect(weekly).toHaveAttribute("data-kind", "repeat");
    await expect(weekly.getByRole("img", { name: "Repeating reminder" })).toBeVisible();
    await expect(weekly.locator(".sched-meta")).toHaveText("Mon 10:00 · every Mon 10:00");
    await expect(section.locator('[data-item="r4"] .sched-meta')).toHaveText("Dec 14, 10:00");

    const ci = section.locator('[data-item="w1"]');
    await expect(ci).toHaveAttribute("data-kind", "watch");
    await expect(ci.getByRole("img", { name: "Watcher" })).toBeVisible();
    await expect(ci.locator(".sched-text")).toHaveText("Ждём зелёный CI на PR 412, потом мержу");
    await expect(ci.locator(".sched-meta")).toHaveText("Watching · every 5 min · until Sat 14:40");
    await expect(ci).toHaveAttribute("title", `Check: ${CHECK}`);
    await expect(ci.locator(".sched-fail")).toHaveCount(0);

    const failing = section.locator('[data-item="w2"]');
    await expect(failing).toHaveClass(/is-failing/);
    await expect(failing.locator(".sched-meta")).toHaveText("Watching · every 2 h · check failing");
    await expect(failing.locator(".sched-fail")).toHaveText("check failing");
    await expect(failing.locator(".sched-fail")).toHaveCSS("color", await warnColor(page));
    await expect(failing).toHaveAttribute("title", "Check: test -f ~/inbox/export.csv");

    await expect(section).not.toContainText("gh pr checks");
    await expect(section).not.toContainText("test -f");
    await expect(section).not.toContainText("reports-deploy");
    await expect(section).not.toContainText("pr-412");

    await ci.hover();
    await shot(page, "desktop-light-schedules");

    await page.locator('[data-agent="heartbit"]').click();
    await expect(panel.getByRole("region", { name: "Reminders" })).toHaveCount(0);
    await request.post("/__mock/schedule", { data: { agentId: "heartbit", kind: "reminder", text: "Спросить про профиль подписи", nextAt: "2026-12-03T09:00:00+01:00" } });
    await expect(panel.getByRole("region", { name: "Reminders" }).locator(".sched-head")).toHaveText("Reminders · 1");
    const order2 = await childClasses(panel.locator(".panel-scroll > *"));
    expect(order2[0]).toContain("schedules");
    expect(order2[1]).toContain("subs");
  });

  test("the remove button sends schedule.cancel and the row goes when the agent frame drops it; without a confirmation it comes back with a toast", async ({ page, request }) => {
    test.setTimeout(60_000);
    await seed(request);
    await open(page, "#/rvn");
    const panel = page.getByRole("complementary", { name: "Sub-agents panel" });
    const section = panel.getByRole("region", { name: "Reminders" });
    const head = section.locator(".sched-head");
    await expect(head).toHaveText("Reminders · 6");

    const weekly = section.locator('[data-item="r3"]');
    await expect(weekly.getByRole("button", { name: "Remove: Недельный отчёт по доступам" })).toHaveAttribute("title", "Cancel the reminder");
    await weekly.getByRole("button", { name: /^Remove:/ }).click();
    await expectFrame(request, { t: "schedule.cancel", agentId: "rvn", itemId: "r3" });
    await expect(weekly).toHaveCount(0);
    await expect(head).toHaveText("Reminders · 5");

    const ci = section.locator('[data-item="w1"]');
    await expect(ci.getByRole("button", { name: /^Remove:/ })).toHaveAttribute("title", "Stop watching");
    await ci.getByRole("button", { name: /^Remove:/ }).click();
    await expectFrame(request, { t: "schedule.cancel", agentId: "rvn", itemId: "w1" });
    await expect(ci).toHaveCount(0);
    await expect(head).toHaveText("Reminders · 4");

    await request.post("/__mock/deaf");
    const today = section.locator('[data-item="r1"]');
    await today.getByRole("button", { name: /^Remove:/ }).click();
    await expect.poll(async () => (await ignoredFrames(request)).filter((f) => f.t === "schedule.cancel" && f.itemId === "r1").length).toBe(1);
    await expect(today).toHaveClass(/is-pending/);
    await expect(today.getByRole("button", { name: /^Remove:/ })).toBeDisabled();
    await expect(today.locator(".sched-main")).toHaveCSS("opacity", "0.5");
    await shot(page, "desktop-light-schedules-pending");
    await expect(page.locator(".toast")).toHaveText("Couldn’t remove it. Try again.", { timeout: 9_000 });
    await expect(today).not.toHaveClass(/is-pending/);
    await expect(today.getByRole("button", { name: /^Remove:/ })).toBeEnabled();
    await expect(head).toHaveText("Reminders · 4");
    expect((await frames(request)).filter((f) => f.t === "schedule.cancel").map((f) => f.itemId)).toEqual(["r3", "w1"]);
  });
});

test.describe("desktop dark", () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", timezoneId: "Europe/Berlin" });

  test("reminders and watchers in dark, docked and over the chat", async ({ page, request }) => {
    await page.clock.setFixedTime(new Date(NOW));
    await request.post("/__mock/agenda", { data: { agentId: "heartbit", text: "Экран онбординга готов, посмотри на телефоне" } });
    await seed(request, "heartbit");
    await open(page, "#/heartbit");
    const panel = page.getByRole("complementary", { name: "Sub-agents panel" });
    const section = panel.getByRole("region", { name: "Reminders" });
    await expect(section.locator(".sched-item")).toHaveCount(6);
    await expect(section.locator('[data-item="w2"] .sched-fail')).toHaveCSS("color", await warnColor(page));
    await shot(page, "desktop-dark-schedules");
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(page.locator(".app")).toHaveAttribute("data-docked", "0");
    await page.locator(".chat-head").getByRole("button", { name: "1 to discuss" }).click();
    await expect(page.locator(".app")).toHaveAttribute("data-right", "open");
    await expect(section).toBeInViewport();
    await shot(page, "desktop-dark-overlay-schedules");
  });
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`phone ${scheme}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: scheme, isMobile: true, hasTouch: true, deviceScaleFactor: 2, timezoneId: "Europe/Berlin" });

    test("the agent page shows reminders after the list to discuss and removes one", async ({ page, request }) => {
      await page.clock.setFixedTime(new Date(NOW));
      await request.post("/__mock/agenda", { data: { agentId: "rvn", text: "Миграция отчётов готова: обсудить, когда выкатывать" } });
      await seed(request);
      await open(page);
      await page.locator('[data-agent="rvn"]').click();
      await page.getByRole("button", { name: "About RVN, 1 to discuss" }).click();
      const info = page.locator(".info");
      const sections = info.locator(".info-section");
      await expect(sections.nth(0)).toHaveText("To discuss · 1");
      await expect(sections.nth(1)).toHaveText("Reminders · 6");
      await expect(sections.nth(2)).toHaveText(/^Sub-agents/);
      const section = info.getByRole("region", { name: "Reminders" });
      await expect(section.locator('[data-item="r1"] .sched-meta')).toHaveText("Today 18:30");
      await expect(section.locator('[data-item="r3"] .sched-meta')).toHaveText("Mon 10:00 · every Mon 10:00");
      await expect(section.locator('[data-item="w1"] .sched-meta')).toHaveText("Watching · every 5 min · until Sat 14:40");
      await expect(section.locator('[data-item="w2"] .sched-meta')).toHaveText("Watching · every 2 h · check failing");
      await expect(section).not.toContainText("gh pr checks");
      await expect(section).not.toContainText("reports-deploy");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await shot(page, `phone-${scheme}-agent-schedules`);
      await section.locator('[data-item="w2"]').scrollIntoViewIfNeeded();
      await shot(page, `phone-${scheme}-agent-schedules-watchers`);

      await section.locator('[data-item="r2"]').getByRole("button", { name: /^Remove:/ }).tap();
      await expectFrame(request, { t: "schedule.cancel", agentId: "rvn", itemId: "r2" });
      await expect(section.locator('[data-item="r2"]')).toHaveCount(0);
      await expect(sections.nth(1)).toHaveText("Reminders · 5");
    });
  });
}
