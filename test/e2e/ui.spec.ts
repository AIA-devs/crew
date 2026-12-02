import { expect, test, type Page } from "@playwright/test";
import { expectFrame, frames, ignoredFrames, open, previews, shot, trackPage } from "./helpers.ts";

trackPage(test);

async function width(page: Page, selector: string): Promise<number> {
  return page.locator(selector).evaluate((el) => Math.round(el.getBoundingClientRect().width));
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("agent list shows only a status dot and a counter; sub-agents live in the right panel", async ({ page }) => {
    await open(page, "#/rvn");
    await expect(page.locator(".contact")).toHaveCount(4);
    const rvn = page.locator('.contact[data-agent="rvn"]');
    await expect(rvn.locator(".contact-name")).toHaveText("RVN");
    await expect(rvn).toHaveAttribute("data-dot", "wait");
    await expect(rvn.getByRole("img", { name: "waiting for you", exact: true })).toBeVisible();
    await expect(rvn.locator(".badge")).toHaveText("2");
    await expect(rvn.locator(".badge")).toHaveClass(/badge-wait/);
    await expect(rvn.locator(".contact-preview")).toContainText("Отозвать доступ прямо сейчас?");
    await expect(page.locator('.contact[data-agent="heartbit"]')).toHaveAttribute("data-dot", "work");
    await expect(page.locator('.contact[data-agent="heartbit"] .badge')).toHaveText("1");
    await expect(page.locator('.contact[data-agent="heartbit"] .badge')).toHaveClass(/badge-quiet/);
    await expect(page.locator('.contact[data-agent="life"]')).toHaveAttribute("data-dot", "refresh");
    await expect(page.locator('.contact[data-agent="recapp"]')).toHaveAttribute("data-dot", "quiet");
    await expect(page.locator('.contact[data-agent="recapp"] .badge')).toHaveCount(0);
    await expect(page.locator(".contacts")).not.toContainText(/waiting for you|working|refreshing|\bidle\b/);
    await expect(page.locator(".contact .sub")).toHaveCount(0);

    const panel = page.getByRole("complementary", { name: "Sub-agents panel" });
    await expect(panel.locator(".pill")).toHaveText("3 active");
    const migration = panel.locator('[data-sub="t-rvn-1"]');
    await expect(migration.locator(".sub-title")).toHaveText("Миграция отчётов на новый API");
    await expect(migration.locator(".sub-activity")).toContainText("Прогоняю тесты");
    await expect(migration.locator(".sub-meta")).toHaveText("needs you · 3 min");
    await expect(migration).toHaveAttribute("href", "https://app.t3.codes/threads/env-mock/t-rvn-1");
    await expect(migration).toHaveAttribute("target", "_blank");
    await expect(migration).toHaveClass(/sub-wait/);
    await panel.getByRole("button", { name: "Completed · 1" }).click();
    await expect(panel.locator('[data-sub="t-rvn-3"] .sub-title')).toHaveText("Аудит прав доступа");
    await expect(panel.locator(".model-card")).toContainText("Opus 5.5");
    await expect(panel.locator(".model-card")).toContainText("84k tokens in context");
    await page.locator('[data-agent="heartbit"]').click();
    await expect(panel.locator('[data-sub="t-hb-2"]')).toHaveClass(/sub-fail/);
    await expect(panel.locator('[data-sub="t-hb-2"] .sub-meta')).toContainText("failed");
    await expect(panel.locator('[data-sub="t-hb-2"] .sub-meta')).not.toContainText("linked");
    await expect(panel.locator('[data-sub="mcp:launch:hb-12"] .sub-meta')).toHaveText("idle · 12 min · linked");
    await expect(panel.locator('[data-sub="mcp:launch:hb-12"]')).toHaveAttribute("title", /linked: started outside Crew/);
    await expect(page).toHaveTitle("(2) Crew");
  });

  test("the agent list counter appears, pops on change and goes away", async ({ page, request }) => {
    await open(page, "#/heartbit");
    const recapp = page.locator('.contact[data-agent="recapp"]');
    await expect(recapp.locator(".badge")).toHaveCount(0);
    await request.post("/__mock/agent", { data: { id: "recapp", status: "waiting-for-you", attention: 1, openQuestions: 1 } });
    await expect(recapp.locator(".badge")).toHaveText("1");
    await expect(recapp.locator(".badge")).toHaveClass(/badge-wait/);
    await expect(recapp).toHaveAttribute("data-dot", "wait");
    await request.post("/__mock/agent", { data: { id: "recapp", attention: 3, openQuestions: 3 } });
    await expect(recapp.locator(".badge")).toHaveText("3");
    await expect(page).toHaveTitle("(5) Crew");
    await request.post("/__mock/agent", { data: { id: "recapp", status: "idle", attention: 0, openQuestions: 0, unread: 4 } });
    await expect(recapp.locator(".badge")).toHaveText("4");
    await expect(recapp.locator(".badge")).toHaveClass(/badge-quiet/);
    await expect(recapp).toHaveAttribute("data-dot", "quiet");
    await request.post("/__mock/agent", { data: { id: "recapp", unread: 0 } });
    await expect(recapp.locator(".badge")).toHaveCount(0);
    await expect(page).toHaveTitle("(2) Crew");
  });

  test("the panels are driven by their own buttons, a saved hidden left panel comes back from the chat header, and the choice survives a reload", async ({ page }) => {
    test.setTimeout(90_000);
    await open(page, "#/rvn");
    const app = page.locator(".app");
    await expect(app).toHaveAttribute("data-left", "open");
    await expect(app).toHaveAttribute("data-right", "open");
    await expect.poll(() => width(page, ".left")).toBe(320);
    await expect.poll(() => width(page, ".right")).toBe(320);

    await page.getByRole("button", { name: "Collapse to avatars" }).click();
    await expect(app).toHaveAttribute("data-left", "rail");
    await expect.poll(() => width(page, ".left")).toBe(76);
    await expect(page.locator('.contact[data-agent="rvn"]')).toHaveAttribute("aria-label", "RVN, waiting for you, 2 need you");
    await expect(page.locator('.contact[data-agent="rvn"] .badge')).toBeVisible();
    await shot(page, "desktop-light-rail");
    await page.reload();
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
    await expect(app).toHaveAttribute("data-left", "rail");
    await expect.poll(() => width(page, ".left")).toBe(76);
    await page.locator('.contact[data-agent="heartbit"]').click();
    await expect(page.locator(".chat-name")).toHaveText("HeartBit");
    await page.getByRole("button", { name: "Expand agents panel" }).click();
    await expect(app).toHaveAttribute("data-left", "open");
    await expect.poll(() => width(page, ".left")).toBe(320);

    await page.evaluate(() => localStorage.setItem("crew.ui", JSON.stringify({ left: "hidden", right: "open", theme: "system" })));
    await page.reload();
    await expect(app).toHaveAttribute("data-left", "hidden");
    await expect.poll(() => width(page, ".left")).toBe(0);
    const show = page.getByRole("button", { name: "Show agents panel" });
    await expect(show).toBeVisible();
    await show.click();
    await expect(app).toHaveAttribute("data-left", "open");
    await expect.poll(() => width(page, ".left")).toBe(320);

    const toggle = page.getByRole("button", { name: "Sub-agents panel" });
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await toggle.click();
    await expect(app).toHaveAttribute("data-right", "hidden");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => width(page, ".right")).toBe(0);
    await page.reload();
    await expect(app).toHaveAttribute("data-right", "hidden");
    await expect.poll(() => width(page, ".right")).toBe(0);
    await page.getByRole("button", { name: "Sub-agents panel" }).click();
    await expect(app).toHaveAttribute("data-right", "open");
    await expect.poll(() => width(page, ".right")).toBe(320);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("crew.ui") ?? "{}"))).toEqual({ left: "open", right: "open", theme: "system" });
  });

  test("from the rail the settings menu opens fully beside the rail and can be used", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("crew.ui", JSON.stringify({ left: "rail", right: "open", theme: "system" })));
    await open(page, "#/rvn");
    await expect.poll(() => width(page, ".left")).toBe(76);
    await page.getByRole("button", { name: "Settings" }).click();
    const menu = page.getByRole("dialog", { name: "Settings" });
    await expect(menu).toBeVisible();
    const box = await menu.boundingBox();
    expect(box?.x ?? 0).toBeGreaterThanOrEqual(76);
    const dark = menu.getByRole("radio", { name: "Dark" });
    await expect(dark).toBeInViewport({ ratio: 1 });
    const reachable = await dark.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!hit && el.contains(hit);
    });
    expect(reachable).toBe(true);
    await shot(page, "desktop-light-rail-settings");
    await dark.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(page.getByRole("button", { name: "Settings" })).toBeFocused();
  });

  test("the settings hold the theme and no panel switches; the theme can be forced and stays after a reload", async ({ page }) => {
    await open(page, "#/rvn");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings.getByRole("radiogroup")).toHaveCount(1);
    await expect(settings.getByRole("radiogroup", { name: "Theme" })).toBeVisible();
    await expect(settings).not.toContainText(/Agents panel|Sub-agents panel|Rail|Hidden|Shown/);
    await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const bg = await page.locator(".chat").evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).toBe("rgb(14, 14, 16)");
  });

  test("the speech speed is set in the settings with the keyboard, reaches every open page and plays a sample of the selected agent at that speed", async ({ page, request, context }) => {
    await open(page, "#/heartbit");
    const other = await context.newPage();
    await open(other, "#/rvn");
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    const speed = settings.getByRole("slider", { name: "Speech speed" });
    await expect(speed).toHaveValue("1.5");
    await expect(speed).toHaveAttribute("aria-valuetext", "1.5×");
    await expect(settings.locator(".settings-value")).toHaveText("1.5×");
    await expect(settings.getByRole("radiogroup", { name: "Theme" })).toBeVisible();
    await speed.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(settings.locator(".settings-value")).toHaveText("1.7×");
    await expect(speed).toHaveAttribute("aria-valuetext", "1.7×");
    await shot(page, "desktop-light-settings-speed");
    await expectFrame(request, { t: "settings.speechRate", rate: 1.7 });
    expect((await frames(request)).filter((f) => f.t === "settings.speechRate")).toHaveLength(1);
    await other.getByRole("button", { name: "Settings" }).click();
    await expect(other.getByRole("dialog", { name: "Settings" }).getByRole("slider", { name: "Speech speed" })).toHaveValue("1.7");
    await other.close();

    expect(await previews(request)).toEqual([]);
    await settings.getByRole("button", { name: "Play a sample at 1.7×" }).click();
    await expect.poll(() => previews(request)).toEqual(["v-artem:ru"]);
    await speed.focus();
    await page.keyboard.press("Home");
    await expect(settings.locator(".settings-value")).toHaveText("1.0×");
    await expectFrame(request, { t: "settings.speechRate", rate: 1 });
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    await page.reload();
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.getByRole("dialog", { name: "Settings" }).getByRole("slider", { name: "Speech speed" })).toHaveValue("1");
  });

  test("the agent's voice is previewed on demand and changed from the panel", async ({ page, request }) => {
    await open(page, "#/rvn");
    const panel = page.getByRole("complementary", { name: "Sub-agents panel" });
    const card = panel.locator(".voice-card");
    await expect(card.locator(".voice-name")).toContainText("River");
    await expect(card).toContainText("Neutral");
    await expect(card).toContainText("Relaxed, calm and neutral");
    await card.getByRole("button", { name: "Change" }).click();
    const sheet = page.getByRole("dialog", { name: "Voice for RVN" });
    await expect(sheet).toBeVisible();
    const list = sheet.getByRole("radiogroup", { name: "Voices" });
    await expect(list.getByRole("radio")).toHaveCount(4);
    await expect(list.getByRole("radio", { name: /River/ })).toHaveAttribute("aria-checked", "true");
    await expect(list.getByRole("radio", { name: /River/ })).toBeFocused();
    const kari = list.getByRole("radio", { name: /Kari/ });
    await expect(kari).toContainText("Female");
    await expect(kari).toContainText("Young, warm and thoughtful");
    await expect(kari).toHaveAttribute("aria-checked", "false");
    expect(await previews(request)).toEqual([]);
    await shot(page, "desktop-light-voices");

    await sheet.getByRole("button", { name: "Play the Kari sample", exact: true }).click();
    await expect.poll(() => previews(request)).toEqual(["v-kari:ru"]);
    await sheet.getByRole("radiogroup", { name: "Sample language" }).getByRole("radio", { name: "English" }).click();
    await sheet.getByRole("button", { name: "Play the Kari sample in English" }).click();
    await expect.poll(() => previews(request)).toEqual(["v-kari:ru", "v-kari:en"]);

    await kari.click();
    await expectFrame(request, { t: "agent.voice", agentId: "rvn", voiceId: "v-kari" });
    await expect(kari).toHaveAttribute("aria-checked", "true");
    await expect(list.getByRole("radio", { name: /River/ })).toHaveAttribute("aria-checked", "false");
    await expect(sheet.locator(".voice-row.is-pending")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(card.getByRole("button", { name: "Change" })).toBeFocused();
    await expect(card.locator(".voice-name")).toContainText("Kari");
    await page.locator('[data-agent="heartbit"]').click();
    await expect(card.locator(".voice-name")).toContainText("Artem Lebedev");
    expect((await frames(request)).filter((f) => f.t === "agent.voice")).toHaveLength(1);
    expect(await previews(request)).toEqual(["v-kari:ru", "v-kari:en"]);
  });

  test("the list to discuss sits at the top of the panel with each item's age; the remove button sends agenda.done and the item goes when the agent frame drops it", async ({ page, request }) => {
    test.setTimeout(60_000);
    const ago = (m: number) => new Date(Date.now() - m * 60000).toISOString();
    await request.post("/__mock/agenda", { data: { agentId: "rvn", text: "Миграция отчётов готова: обсудить, когда выкатывать", task: "reports-api", createdAt: ago(42) } });
    await request.post("/__mock/agenda", { data: { agentId: "rvn", text: "Письмо клиенту по счёту: проверь тон", createdAt: ago(185) } });
    await open(page, "#/rvn");
    const panel = page.getByRole("complementary", { name: "Sub-agents panel" });
    const agenda = panel.getByRole("region", { name: "To discuss" });
    await expect(agenda.locator(".agenda-head")).toHaveText("To discuss · 2");
    const first = agenda.locator('[data-item="a1"]');
    await expect(first.locator(".agenda-text")).toHaveText("Миграция отчётов готова: обсудить, когда выкатывать");
    await expect(first.locator(".agenda-age")).toHaveText("42 min ago");
    await expect(agenda.locator('[data-item="a2"] .agenda-age')).toHaveText("3 h ago");
    await expect(agenda).not.toContainText("reports-api");
    const top = await panel.locator(".panel-scroll > *").first().getAttribute("class");
    expect(top).toContain("agenda");
    const link = page.locator(".chat-head").getByRole("button", { name: "2 to discuss" });
    await expect(link).toBeVisible();
    await shot(page, "desktop-light-agenda");

    await page.getByRole("button", { name: "Sub-agents panel" }).click();
    await expect(page.locator(".app")).toHaveAttribute("data-right", "hidden");
    await link.click();
    await expect(page.locator(".app")).toHaveAttribute("data-right", "open");
    await expect(agenda).toHaveClass(/is-flash/);

    await first.getByRole("button", { name: /^Discussed, remove: Миграция/ }).click();
    await expectFrame(request, { t: "agenda.done", agentId: "rvn", itemId: "a1" });
    await expect(first).toHaveCount(0);
    await expect(agenda.locator(".agenda-head")).toHaveText("To discuss · 1");
    await expect(page.locator(".chat-head").getByRole("button", { name: "1 to discuss" })).toBeVisible();

    await request.post("/__mock/agenda", { data: { agentId: "rvn", text: "Доступы подрядчика: решить до пятницы" } });
    await expect(agenda.locator('[data-item="a3"] .agenda-age')).toHaveText("just now");
    await expect(agenda.locator(".agenda-head")).toHaveText("To discuss · 2");

    await page.locator('[data-agent="heartbit"]').click();
    await expect(panel.getByRole("region", { name: "To discuss" })).toHaveCount(0);
    await expect(page.locator(".chat-head .chat-sub-agenda")).toHaveCount(0);
    await page.locator('[data-agent="rvn"]').click();

    await request.post("/__mock/deaf");
    const second = agenda.locator('[data-item="a2"]');
    await second.getByRole("button", { name: /^Discussed, remove:/ }).click();
    await expect.poll(async () => (await ignoredFrames(request)).filter((f) => f.t === "agenda.done" && f.itemId === "a2").length).toBe(1);
    await expect(second).toHaveClass(/is-pending/);
    await expect(second.getByRole("button", { name: /^Discussed, remove:/ })).toBeDisabled();
    await expect(page.locator(".toast")).toHaveText("Couldn’t remove it from the list. Try again.", { timeout: 9_000 });
    await expect(second).not.toHaveClass(/is-pending/);
    await expect(second.getByRole("button", { name: /^Discussed, remove:/ })).toBeEnabled();
    expect((await frames(request)).filter((f) => f.t === "agenda.done")).toHaveLength(1);
  });

  test("the name and character are edited in the panel: Save sends agent.profile and the new name shows in the list, the header and the composer; Cancel and Esc change nothing", async ({ page, request }) => {
    test.setTimeout(60_000);
    await open(page, "#/rvn");
    const panel = page.getByRole("complementary", { name: "Sub-agents panel" });
    const card = panel.locator(".profile-card");
    const foot = panel.locator(".panel-foot > *");
    await expect(foot.first()).toHaveClass(/profile-card/);
    await expect(foot.nth(1)).toHaveClass(/voice-card/);
    await expect(card.locator(".profile-name")).toHaveText("RVN");
    await expect(card.locator(".profile-project")).toHaveCount(0);
    await expect(card.locator(".profile-persona")).toHaveText("No character set");

    const edit = card.getByRole("button", { name: "Edit the name and character of RVN" });
    await edit.click();
    const form = panel.getByRole("form", { name: /^Name and character of / });
    const name = form.getByRole("textbox", { name: "Name" });
    const persona = form.getByRole("textbox", { name: "Character" });
    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute("placeholder", "RVN");
    await expect(name).toHaveAttribute("maxlength", "32");
    await expect(persona).toHaveAttribute("maxlength", "1500");
    await name.fill("Кеша");
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    await expect(edit).toBeFocused();
    await expect(card.locator(".profile-name")).toHaveText("RVN");

    await edit.click();
    await expect(name).toHaveValue("");
    await name.fill("Кеша");
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(form).toHaveCount(0);
    expect((await frames(request)).filter((f) => f.t === "agent.profile")).toHaveLength(0);

    await edit.click();
    await persona.fill("x".repeat(1250));
    await expect(form.locator(".pf-field-count")).toHaveText("1250 / 1500");
    await name.fill("  Кеша ");
    await persona.fill("Говорит коротко, любит точные цифры\nи шутит про бухгалтерию.");
    await expect(form.locator(".pf-field-count")).toHaveCount(0);
    await shot(page, "desktop-light-profile-edit");
    await form.getByRole("button", { name: "Save" }).click();
    await expectFrame(request, { t: "agent.profile", agentId: "rvn", alias: "Кеша", persona: "Говорит коротко, любит точные цифры\nи шутит про бухгалтерию." });
    await expect(form).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Edit the name and character of Кеша" })).toBeFocused();
    await expect(card.locator(".profile-name")).toHaveText("Кеша");
    await expect(card.locator(".profile-project")).toHaveText("RVN");
    await expect(card.locator(".profile-persona")).toContainText("Говорит коротко, любит точные цифры");
    await expect(page.locator('.contact[data-agent="rvn"] .contact-name')).toHaveText("Кеша");
    await expect(page.locator(".chat-name")).toHaveText("Кеша");
    await expect(page.locator("textarea.composer-input")).toHaveAttribute("placeholder", "Message Кеша");
    await shot(page, "desktop-light-profile");

    await card.getByRole("button", { name: "Edit the name and character of Кеша" }).click();
    await expect(name).toHaveValue("Кеша");
    await name.fill("");
    await form.getByRole("button", { name: "Save" }).click();
    await expectFrame(request, { t: "agent.profile", agentId: "rvn", alias: null });
    await expect(card.locator(".profile-name")).toHaveText("RVN");
    await expect(card.locator(".profile-project")).toHaveCount(0);
    await expect(page.locator(".chat-name")).toHaveText("RVN");
    expect((await frames(request)).filter((f) => f.t === "agent.profile")).toHaveLength(2);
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
    const input = page.getByRole("textbox", { name: "Message HeartBit" });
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
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeHidden();
    await input.fill("кнопкой");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expectFrame(request, { t: "send", agentId: "heartbit", text: "кнопкой" });
  });

  test("the Yes button answers with the recommendation and the card collapses to its answer", async ({ page, request }) => {
    await open(page, "#/rvn");
    const card = page.locator('[data-question="q2"]');
    await expect(card.locator(".qcard-task")).toHaveText("Миграция отчётов на новый API");
    await expect(card.locator(".qcard-kind")).toHaveText("Question");
    await expect(card.locator(".qcard-rec")).toContainText("Recommended");
    await expect(card.locator(".qcard-rec")).toContainText("Выкатить сегодня в 19:00");
    await expect(card.locator(".qcard-ifno")).toContainText("If no answer: Подожду до завтра 10:00");
    await expect(card.getByRole("button", { name: "Подождать сверки с бухгалтерией" })).toBeVisible();
    await expect(page.locator('[data-question="q3"]')).toHaveClass(/is-urgent/);
    await expect(page.locator('[data-question="q3"] .qcard-kind')).toHaveText("Urgent");
    await shot(page, "desktop-light-chat");
    const yes = card.getByRole("button", { name: "Yes — Выкатывать новую выгрузку сегодня вечером?" });
    await expect(yes).toBeVisible();
    await yes.click();
    await expect(card.locator(".btn-yes")).toHaveClass(/is-done/);
    await expect(card.locator(".qcard-sending")).toHaveCount(0);
    await expectFrame(request, { t: "answer", agentId: "rvn", questionId: "q2", value: "yes" });
    await expect(card).toHaveAttribute("data-status", "answered");
    await expect(card.locator(".btn-yes")).toHaveClass(/is-done/);
    await expect(card.locator(".qcard-answer")).toContainText("You answered Yes");
    await expect(card.locator(".qans-note")).toContainText("Выкатить сегодня в 19:00");
    await expect(card.getByRole("button", { name: /^Yes — / })).toHaveCount(0);
    await expect(card.locator(".qfull")).toHaveCount(0);
    await expect(page).toHaveTitle("(1) Crew");
    await expect(page.locator('.right [data-sub="t-rvn-1"]')).toHaveClass(/sub-run/);

    const urgent = page.locator('[data-question="q3"]');
    await urgent.getByRole("textbox", { name: "Reply in your own words" }).fill("Отзови, но предупреди его");
    await urgent.getByRole("button", { name: "Send reply" }).click();
    await expectFrame(request, { t: "answer", agentId: "rvn", questionId: "q3", value: "Отзови, но предупреди его" });
    await expect(urgent).toHaveAttribute("data-status", "answered");
    await expect(urgent.locator(".qcard-answer")).toContainText("Отзови, но предупреди его");
    await expect(urgent).not.toHaveClass(/is-urgent/);
    await expect(page).toHaveTitle("Crew");
    await shot(page, "desktop-light-answered");
  });

  test("an option button sends the option text", async ({ page, request }) => {
    await open(page, "#/rvn");
    const card = page.locator('[data-question="q3"]');
    await card.getByRole("button", { name: "Отозвать завтра утром" }).click();
    await expectFrame(request, { t: "answer", agentId: "rvn", questionId: "q3", value: "Отозвать завтра утром" });
    await expect(card.locator(".qcard-answer")).toContainText("You answered Отозвать завтра утром");
  });

  test("call rows expand to the transcript", async ({ page }) => {
    await open(page, "#/rvn");
    const row = page.locator(".callrow-ended").first();
    await expect(row.locator(".callrow-label")).toHaveText("Outgoing call");
    await expect(row.locator(".callrow-status")).toHaveText("3:12");
    await expect(row.locator(".callrow-meta")).toHaveText("3:12 · transcript");
    await row.locator(".callrow-head").click();
    await expect(row.locator(".tline")).toHaveCount(4);
    await expect(row.locator(".tline").first()).toContainText("You");
    await expect(row.locator(".tline").first()).toContainText("Что там с миграцией?");
    const missed = page.locator(".callrow-missed");
    await expect(missed.locator(".callrow-label")).toHaveText("Missed call");
    await expect(missed.locator(".callrow-meta")).toContainText("Нужно решение по доступу подрядчика к базе");
    await page.locator('[data-agent="heartbit"]').click();
    await expect(page.locator(".callrow-declined .callrow-label")).toHaveText("Declined call");
  });

  test("an incoming ringing call shows a card with accept and decline", async ({ page, request }) => {
    await open(page, "#/rvn");
    await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Нужен профиль подписи для iOS" } });
    const dialog = page.getByRole("alertdialog", { name: "HeartBit is calling" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Нужен профиль подписи для iOS");
    await expect(dialog.getByRole("button", { name: "Accept call" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Decline call" })).toBeVisible();
    await expect(page.locator('.contact[data-agent="heartbit"]')).toHaveClass(/is-ringing/);
    await expect(page).toHaveTitle("(3) Crew");
    await shot(page, "desktop-light-incoming");
    await dialog.getByRole("button", { name: "Decline call" }).click();
    const declined = await expectFrame(request, { t: "call.decline" });
    await expect(dialog).toBeHidden();
    await page.locator('[data-agent="heartbit"]').click();
    await expect(page.locator(`[data-call="${declined.callId}"] .callrow-label`)).toHaveText("Declined call");
    await page.locator('[data-agent="rvn"]').click();

    const ring = await (await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Второй раз: нужен профиль" } })).json();
    const again = page.getByRole("alertdialog", { name: "HeartBit is calling" });
    await again.getByRole("button", { name: "Accept call" }).click();
    await expectFrame(request, { t: "call.accept", callId: ring.id });
    const call = page.getByRole("dialog", { name: "Call with HeartBit" });
    await expect(call).toBeVisible();
    await expect(call.locator(".call-transcript")).toContainText("Второй раз: нужен профиль");
    await expect(call.locator(".call-phase-label")).toHaveText("listening");
    await call.getByRole("button", { name: "End call" }).click();
    await expectFrame(request, { t: "call.end", callId: ring.id });
    await expect(call).toBeHidden();
  });

  test("accepting a call while another agent's chat is open switches the chat and the panel to the caller", async ({ page, request }) => {
    await open(page, "#/heartbit");
    await expect(page.locator(".chat-name")).toHaveText("HeartBit");
    await expect(page.locator(".right .voice-card .voice-name")).toContainText("Artem Lebedev");
    const ring = await (await request.post("/__mock/ring", { data: { agentId: "rvn", reason: "Нужно решение по доступу" } })).json();
    await page.getByRole("alertdialog", { name: "RVN is calling" }).getByRole("button", { name: "Accept call" }).click();
    await expectFrame(request, { t: "call.accept", callId: ring.id });
    const call = page.getByRole("dialog", { name: "Call with RVN" });
    await expect(call).toBeVisible();
    await expect(page.locator('.contact[data-agent="rvn"]')).toHaveAttribute("aria-current", "page");
    await expect(page.locator('.contact[data-agent="heartbit"]')).not.toHaveAttribute("aria-current", "page");
    await expect(page).toHaveURL(/#\/rvn$/);
    await expect(page.locator(".chat-name")).toHaveText("RVN");
    await expect(page.locator(".right .voice-card .voice-name")).toContainText("River");
    await expect(page.locator(".right .model-card")).toContainText("84k tokens in context");
    await call.getByRole("button", { name: "Minimize call" }).click();
    await expect(call).toBeHidden();
    await expect(page.locator(`[data-call="${ring.id}"]`)).toBeInViewport();
    await page.getByRole("region", { name: "Call with RVN" }).getByRole("button", { name: "End call" }).click();
    await expectFrame(request, { t: "call.end", callId: ring.id });
  });

  test("reply with a message declines the call and focuses the composer of that agent", async ({ page, request }) => {
    await open(page, "#/rvn");
    await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Есть минутка?" } });
    const dialog = page.getByRole("alertdialog", { name: "HeartBit is calling" });
    await dialog.getByRole("button", { name: "Reply with a message" }).click();
    await expectFrame(request, { t: "call.decline" });
    await expect(dialog).toBeHidden();
    await expect(page.locator(".chat-name")).toHaveText("HeartBit");
    await expect(page.getByRole("textbox", { name: "Message HeartBit" })).toBeFocused();
  });

  test("a call can be started, minimized to the call bar, opened again and ended", async ({ page, request }) => {
    await open(page, "#/rvn");
    await page.getByRole("button", { name: "Call RVN" }).click();
    await expectFrame(request, { t: "call.start", agentId: "rvn" });
    const call = page.getByRole("dialog", { name: "Call with RVN" });
    await expect(call).toBeVisible();
    await expect(call.locator(".call-phase-label")).toHaveText("listening");
    await expect(call.locator(".call-timer")).toBeVisible();
    await expect(page.locator('.contact[data-agent="rvn"]')).toHaveAttribute("data-dot", "call");
    await expect(page.locator('.contact[data-agent="rvn"] .contact-preview.is-call')).toHaveText(/^\d+:\d\d$/);
    await shot(page, "desktop-light-call");
    await call.getByRole("button", { name: "Mute microphone" }).click();
    await expect(call.getByRole("button", { name: "Unmute microphone" })).toHaveAttribute("aria-pressed", "true");
    await expect(call.locator(".call-phase-label")).toHaveText("muted");
    await call.getByRole("button", { name: "Unmute microphone" }).click();
    await expect(call.locator(".call-phase-label")).toHaveText("listening");

    await call.getByRole("button", { name: "Minimize call" }).click();
    await expect(call).toBeHidden();
    const bar = page.getByRole("region", { name: "Call with RVN" });
    await expect(bar).toBeVisible();
    await expect(bar).toContainText("listening");
    await expect(page.locator(".layout")).not.toHaveAttribute("inert", "");
    await page.locator('[data-agent="heartbit"]').click();
    await expect(page.locator(".chat-name")).toHaveText("HeartBit");
    await expect(bar).toBeVisible();
    await shot(page, "desktop-light-call-bar");
    await bar.getByRole("button", { name: "Open call screen" }).click();
    await expect(call).toBeVisible();
    await call.getByRole("button", { name: "End call" }).click();
    await expectFrame(request, { t: "call.end" });
    await expect(call).toBeHidden();
    await page.locator('[data-agent="rvn"]').click();
    const row = page.locator(".callrow").last();
    await expect(row.locator(".callrow-label")).toHaveText("Outgoing call");
    await expect(row.locator(".callrow-status")).toHaveText(/^\d+:\d\d$/);
  });

  test("call phases show on the call screen", async ({ page, request }) => {
    await open(page, "#/heartbit");
    await page.getByRole("button", { name: "Call HeartBit" }).click();
    const call = page.getByRole("dialog", { name: "Call with HeartBit" });
    await expect(call.locator(".call-phase-label")).toHaveText("listening");
    const started = await expectFrame(request, { t: "call.start", agentId: "heartbit" });
    expect(started).toBeTruthy();
    const callId = await page.locator(".callrow").last().getAttribute("data-call");
    await request.post("/__mock/broadcast", { data: { t: "call.phase", callId, phase: "thinking" } });
    await expect(call.locator(".call-phase-label")).toHaveText("thinking");
    await expect(call.locator(".rings")).toHaveClass(/ph-thinking/);
    await expect(call.locator(".call-avatar")).toHaveAttribute("data-state", "thinking");
    await shot(page, "desktop-light-call-thinking");
    await request.post("/__mock/broadcast", { data: { t: "call.phase", callId, phase: "speaking" } });
    await expect(call.locator(".call-phase-label")).toHaveText("speaking");
    await expect(call.locator(".call-avatar")).toHaveAttribute("data-state", "speaking");
    await call.getByRole("button", { name: "End call" }).click();
    await expectFrame(request, { t: "call.end", callId: callId as string });
  });

  test("a voice message is recorded and sent as a binary frame", async ({ page, request }) => {
    await open(page, "#/heartbit");
    await page.getByRole("button", { name: "Record a voice message" }).click();
    const rec = page.locator(".composer .recording");
    await expect(rec).toBeVisible();
    await expect(rec.locator(".rec-time")).toHaveText(/^0:0\d$/);
    await expect(page.getByRole("button", { name: "Call HeartBit" })).toBeDisabled();
    await page.waitForTimeout(1300);
    await shot(page, "desktop-light-recording");
    await page.getByRole("button", { name: "Send voice message" }).click();
    const f = await expectFrame(request, { t: "voice.message", agentId: "heartbit" });
    expect(typeof f.mime).toBe("string");
    expect(f.binarySize).toBeGreaterThan(0);
    await expect(page.locator(".bubble-me").last()).toContainText("тестовая фраза");
    await expect(page.locator(".bubble-me").last().locator(".via")).toHaveText("Voice");

    await page.getByRole("button", { name: "Record a voice message" }).click();
    await expect(rec).toBeVisible();
    await page.getByRole("button", { name: "Cancel recording" }).click();
    await expect(rec).toBeHidden();
    await page.waitForTimeout(400);
    expect((await frames(request)).filter((x) => x.t === "voice.message")).toHaveLength(1);
  });

  test("banner, unread and reconnect", async ({ page, request }) => {
    await open(page, "#/rvn");
    await expectFrame(request, { t: "read", agentId: "rvn" });
    await request.post("/__mock/broadcast", { data: { t: "banner", level: "error", text: "T3 isn’t answering, messages are queued" } });
    await expect(page.locator(".banner-error")).toContainText("T3 isn’t answering");
    await shot(page, "desktop-light-banner");
    await request.post("/__mock/broadcast", { data: { t: "banner", level: "error", text: "" } });
    await expect(page.locator(".banner")).toHaveCount(0);
    await request.post("/__mock/message", { data: { agentId: "heartbit", role: "agent", kind: "text", body: { text: "Новое от HeartBit", via: "text" } } });
    await request.post("/__mock/agent", { data: { id: "heartbit", unread: 3 } });
    await expect(page.locator('[data-agent="heartbit"] .badge')).toHaveText("3");
    await expect(page.locator('[data-agent="heartbit"] .contact-preview')).toContainText("Новое от HeartBit");
    await request.post("/__mock/drop");
    await expect(page.locator(".conn")).not.toHaveAttribute("data-conn", "open");
    await expect(page.locator(".conn")).toBeVisible();
    await request.post("/__mock/message", { data: { agentId: "rvn", role: "agent", kind: "text", body: { text: "Пока тебя не было", via: "text" } } });
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 10_000 });
    await expect(page.locator(".bubble-agent").last()).toContainText("Пока тебя не было");
  });
});

test.describe("desktop dark", () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });

  test("main states in dark", async ({ page, request }) => {
    await open(page, "#/rvn");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator('[data-question="q2"]')).toBeVisible();
    await shot(page, "desktop-dark-chat");
    await page.locator('[data-agent="heartbit"]').click();
    await expect(page.locator(".chat-name")).toHaveText("HeartBit");
    await shot(page, "desktop-dark-heartbit");
    await request.post("/__mock/ring", { data: { agentId: "rvn", reason: "Срочно нужно решение по доступу" } });
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await shot(page, "desktop-dark-incoming");
    await page.getByRole("button", { name: "Accept call" }).click();
    await expect(page.getByRole("dialog", { name: "Call with RVN" })).toBeVisible();
    await expect(page.locator(".call-transcript .tline")).toHaveCount(1);
    await shot(page, "desktop-dark-call");
    await page.getByRole("button", { name: "End call" }).click();
  });

  test("the list to discuss, the name and character and the activity tag in dark, docked and over the chat", async ({ page, request }) => {
    test.setTimeout(60_000);
    const ago = (m: number) => new Date(Date.now() - m * 60000).toISOString();
    await request.post("/__mock/agenda", { data: { agentId: "heartbit", text: "Экран онбординга готов, посмотри на телефоне", createdAt: ago(20) } });
    await request.post("/__mock/agenda", { data: { agentId: "heartbit", text: "Нужен профиль подписи для пушей", createdAt: ago(190) } });
    await request.post("/__mock/agent", { data: { id: "heartbit", alias: "Сердечко", name: "Сердечко", persona: "Бодрая, торопится показать экраны, любит эмодзи сердечек." } });
    await request.post("/__mock/message", { data: { agentId: "heartbit", role: "andrei", kind: "text", body: { text: "Как там пуши?", via: "text" } } });
    await request.post("/__mock/agent", { data: { id: "heartbit", status: "working", activity: { kind: "memory", at: ago(0) } } });
    await open(page, "#/heartbit");
    const panel = page.getByRole("complementary", { name: "Sub-agents panel" });
    await expect(panel.getByRole("region", { name: "To discuss" }).locator(".agenda-item")).toHaveCount(2);
    await expect(page.locator('.typing-row .act-tag[data-activity="memory"]')).toHaveText("Checking notes");
    await expect(page.locator('.chat-head .act-tag[data-activity="memory"]')).toHaveText("Checking notes");
    await expect(panel.locator(".profile-name")).toHaveText("Сердечко");
    await shot(page, "desktop-dark-agenda-activity");
    await panel.locator(".panel-scroll").evaluate((el) => (el.scrollTop = el.scrollHeight));
    await shot(page, "desktop-dark-profile");
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(page.locator(".app")).toHaveAttribute("data-docked", "0");
    await page.locator(".chat-head").getByRole("button", { name: "2 to discuss" }).click();
    await expect(page.locator(".app")).toHaveAttribute("data-right", "open");
    await expect(panel.getByRole("region", { name: "To discuss" })).toBeInViewport();
    await shot(page, "desktop-dark-overlay-agenda");
  });

  test("rail and hidden sub-agents panel in dark", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("crew.ui", JSON.stringify({ left: "rail", right: "hidden", theme: "system" })));
    await open(page, "#/rvn");
    await expect(page.locator(".app")).toHaveAttribute("data-left", "rail");
    await expect(page.locator(".app")).toHaveAttribute("data-right", "hidden");
    await shot(page, "desktop-dark-rail-no-panel");
  });
});

test.describe("reduced motion", () => {
  test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });

  test("with reduced motion the call screen and the panels still work", async ({ page, request }) => {
    await open(page, "#/rvn");
    await page.getByRole("button", { name: "Collapse to avatars" }).click();
    await expect.poll(() => width(page, ".left")).toBe(76);
    await page.getByRole("button", { name: "Call RVN" }).click();
    const call = page.getByRole("dialog", { name: "Call with RVN" });
    await expect(call.locator(".call-phase-label")).toHaveText("listening");
    const loops = await call.locator(".call-phase.is-in .glyph i").first().evaluate((el) => getComputedStyle(el).animationIterationCount);
    expect(loops).toBe("1");
    await call.getByRole("button", { name: "End call" }).click();
    await expectFrame(request, { t: "call.end" });
    await expect(call).toBeHidden();
  });
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`phone ${scheme}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: scheme, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    test("the settings with the speech speed fit the phone screen; the sample uses the first agent's voice", async ({ page, request }) => {
      await open(page);
      await page.getByRole("button", { name: "Settings" }).click();
      const settings = page.getByRole("dialog", { name: "Settings" });
      const speed = settings.getByRole("slider", { name: "Speech speed" });
      await expect(speed).toBeInViewport({ ratio: 1 });
      const sample = settings.getByRole("button", { name: "Play a sample at 1.5×" });
      await expect(sample).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await shot(page, `phone-${scheme}-settings`);
      await sample.tap();
      await expect.poll(() => previews(request)).toEqual(["v-river:ru"]);
    });

    test("the agent page lists what to discuss first, edits the name and character and pins the chat", async ({ page, request }) => {
      test.setTimeout(60_000);
      await request.post("/__mock/agenda", { data: { agentId: "rvn", text: "Миграция отчётов готова: обсудить, когда выкатывать", task: "reports-api", createdAt: new Date(Date.now() - 42 * 60000).toISOString() } });
      await request.post("/__mock/agenda", { data: { agentId: "rvn", text: "Письмо клиенту по счёту: проверь тон" } });
      await open(page);
      await page.locator('[data-agent="rvn"]').click();
      await expect(page.locator(".phone-head .avatar-agenda")).toHaveText("2");
      await expect(page.locator(".phone-head .chat-sub-agenda")).toHaveCount(0);
      await page.getByRole("button", { name: "About RVN, 2 to discuss" }).click();
      const info = page.locator(".info");
      const sections = info.locator(".info-section");
      await expect(sections.nth(0)).toHaveText("To discuss · 2");
      await expect(sections.nth(1)).toHaveText(/^Sub-agents/);
      await expect(sections.nth(2)).toHaveText("Name and character");
      await expect(sections.nth(3)).toHaveText("Voice");
      await expect(info.locator('[data-item="a1"] .agenda-age')).toHaveText("42 min ago");
      await expect(info.getByRole("region", { name: "To discuss" })).not.toContainText("reports-api");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await shot(page, `phone-${scheme}-agent-agenda`);
      await info.locator('[data-item="a1"]').getByRole("button", { name: /^Discussed, remove:/ }).tap();
      await expectFrame(request, { t: "agenda.done", agentId: "rvn", itemId: "a1" });
      await expect(info.locator('[data-item="a1"]')).toHaveCount(0);
      await expect(sections.nth(0)).toHaveText("To discuss · 1");

      const pin = info.locator(".info-actions .pin-tile");
      await expect(pin).toHaveText("Pin");
      await expect(pin).toHaveAttribute("data-pinned", "0");
      await pin.tap();
      await expectFrame(request, { t: "agent.pin", agentId: "rvn", pinned: true });
      await expect(pin).toHaveAttribute("data-pinned", "1");
      await expect(pin).toHaveText("Unpin");
      await pin.tap();
      await expectFrame(request, { t: "agent.pin", agentId: "rvn", pinned: false });
      await expect(pin).toHaveAttribute("data-pinned", "0");
      await expect(pin).toHaveText("Pin");

      const card = info.locator(".profile-card");
      await expect(card.locator(".profile-persona")).toHaveText("No character set");
      await card.getByRole("button", { name: "Edit the name and character of RVN" }).tap();
      const form = info.getByRole("form", { name: /^Name and character of / });
      await form.getByRole("textbox", { name: "Name" }).fill("Кеша");
      await form.getByRole("textbox", { name: "Character" }).fill("Ворчит на медленные тесты, но всегда доводит до конца.");
      await form.scrollIntoViewIfNeeded();
      await shot(page, `phone-${scheme}-agent-profile-edit`);
      await form.getByRole("button", { name: "Save" }).tap();
      await expectFrame(request, { t: "agent.profile", agentId: "rvn", alias: "Кеша", persona: "Ворчит на медленные тесты, но всегда доводит до конца." });
      await expect(info.locator(".info-name")).toHaveText("Кеша");
      await expect(card.locator(".profile-name")).toHaveText("Кеша");
      await expect(card.locator(".profile-project")).toHaveText("RVN");
      await shot(page, `phone-${scheme}-agent-profile`);
      await card.getByRole("button", { name: "Edit the name and character of Кеша" }).tap();
      await form.getByRole("textbox", { name: "Name" }).fill("Другое");
      await form.getByRole("button", { name: "Cancel" }).tap();
      await expect(card.locator(".profile-name")).toHaveText("Кеша");
      await page.getByRole("button", { name: "Back to the chat" }).click();
      await expect(page.locator(".chat-name")).toHaveText("Кеша");
      expect((await frames(request)).filter((f) => f.t === "agent.profile")).toHaveLength(1);
    });

    test("single column: list, chat, agent details, call", async ({ page, request }) => {
      await open(page);
      await expect(page.locator(".sidebar")).toBeVisible();
      await expect(page.locator(".chat")).toHaveCount(0);
      const box = await page.locator(".sidebar").boundingBox();
      expect(Math.round(box?.width ?? 0)).toBe(390);
      await expect(page.getByRole("button", { name: "2 open questions" })).toBeVisible();
      await shot(page, `phone-${scheme}-list`);
      await page.locator('[data-agent="rvn"]').click();
      await expect(page.locator(".chat-name")).toHaveText("RVN");
      await expect(page.locator(".sidebar")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Call RVN" })).toBeInViewport();
      const yes = page.locator('[data-question="q3"]').getByRole("button", { name: /^Yes — / });
      await yes.scrollIntoViewIfNeeded();
      const yesBox = await yes.boundingBox();
      expect(yesBox && yesBox.width).toBeGreaterThan(250);
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth).toBeLessThanOrEqual(390);
      await shot(page, `phone-${scheme}-chat`);
      await page.getByRole("button", { name: "About RVN" }).click();
      await expect(page.locator(".info-name")).toHaveText("RVN");
      await expect(page.locator('.info [data-sub="t-rvn-1"] .sub-title')).toHaveText("Миграция отчётов на новый API");
      await shot(page, `phone-${scheme}-agent`);
      await page.getByRole("button", { name: "Voice: River. Change voice" }).click();
      const sheet = page.getByRole("dialog", { name: "Voice for RVN" });
      await expect(sheet).toBeVisible();
      await sheet.getByRole("radio", { name: /Marina/ }).click();
      await expectFrame(request, { t: "agent.voice", agentId: "rvn", voiceId: "v-marina" });
      await expect(sheet.getByRole("radio", { name: /Marina/ })).toHaveAttribute("aria-checked", "true");
      await shot(page, `phone-${scheme}-voices`);
      await sheet.getByRole("button", { name: "Close voices" }).click();
      await expect(sheet).toBeHidden();
      await expect(page.locator(".info .voice-card .voice-name")).toContainText("Marina");
      await page.getByRole("button", { name: "Back to the chat" }).click();
      await expect(page.locator(".chat-name")).toHaveText("RVN");
      await page.getByRole("button", { name: "Back to agents" }).click();
      await expect(page.locator(".sidebar")).toBeVisible();
      await expect(page.locator(".chat")).toHaveCount(0);
      await page.locator('[data-agent="heartbit"]').click();
      await expect(page.locator(".chat-name")).toHaveText("HeartBit");
      await page.goBack();
      await expect(page.locator(".sidebar")).toBeVisible();
      await page.locator('[data-agent="rvn"]').click();
      await page.getByRole("button", { name: "Call RVN" }).click();
      const call = page.getByRole("dialog", { name: "Call with RVN" });
      await expect(call).toBeVisible();
      await expect(page.locator(".call-phase-label")).toHaveText("listening");
      const callBox = await call.boundingBox();
      expect(callBox?.width).toBe(390);
      expect(callBox?.height).toBe(844);
      await shot(page, `phone-${scheme}-call`);
      await call.getByRole("button", { name: "Back to the chat" }).click();
      await expect(call).toBeHidden();
      await expect(page.getByRole("region", { name: "Call with RVN" })).toBeVisible();
      await page.getByRole("button", { name: "Open call screen" }).click();
      await expect(call).toBeVisible();
      await call.getByRole("button", { name: "End call" }).click();
      await expectFrame(request, { t: "call.end" });
      await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Нужен профиль подписи для iOS" } });
      await expect(page.getByRole("alertdialog", { name: "HeartBit is calling" })).toBeVisible();
      await shot(page, `phone-${scheme}-incoming`);
    });
  });
}
