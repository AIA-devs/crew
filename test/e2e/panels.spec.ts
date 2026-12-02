import { expect, test, type Page } from "@playwright/test";
import { chirps, expectFrame, notes, open, shot, stubNotifications, trackPage, trackSounds } from "./helpers.ts";

trackPage(test);
test.describe.configure({ timeout: 90_000 });

const LEFT = "Resize agents panel";
const RIGHT = "Resize sub-agents panel";

async function width(page: Page, selector: string): Promise<number> {
  return page.locator(selector).evaluate((el) => Math.round(el.getBoundingClientRect().width));
}

async function stored(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("crew.ui") ?? "{}"));
}

async function drag(page: Page, name: string, dx: number, during?: () => Promise<void>): Promise<void> {
  const box = await page.getByRole("separator", { name }).boundingBox();
  if (!box) throw new Error(`no separator ${name}`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 12 });
  if (during) await during();
  await page.mouse.up();
}

async function order(page: Page): Promise<string[]> {
  return page.locator(".contact").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.agent ?? ""));
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("dragging the left edge changes the width without transitions, survives a reload, and a double click restores it", async ({ page }) => {
    await open(page, "#/rvn");
    const sep = page.getByRole("separator", { name: LEFT });
    await expect(sep).toHaveAttribute("aria-valuenow", "320");
    await expect(sep).toHaveAttribute("aria-orientation", "vertical");
    await expect.poll(() => width(page, ".left")).toBe(320);
    await drag(page, LEFT, 80, async () => {
      await expect(page.locator("html")).toHaveClass(/is-resizing/);
      expect(await page.evaluate(() => getComputedStyle(document.body).cursor)).toBe("col-resize");
      expect(await page.evaluate(() => getComputedStyle(document.body).userSelect)).toBe("none");
      expect(await page.locator(".left").evaluate((el) => getComputedStyle(el).transitionDuration)).toBe("0s");
      await expect.poll(() => width(page, ".left")).toBe(400);
    });
    await expect(page.locator("html")).not.toHaveClass(/is-resizing/);
    await expect.poll(() => width(page, ".left")).toBe(400);
    await expect(sep).toHaveAttribute("aria-valuenow", "400");
    expect(await stored(page)).toMatchObject({ left: "open", leftWidth: 400 });
    const chat = await page.locator(".chat").boundingBox();
    expect(Math.round(chat?.x ?? 0)).toBe(400);
    await shot(page, "desktop-light-left-wide");

    await page.reload();
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
    await expect.poll(() => width(page, ".left")).toBe(400);

    await drag(page, LEFT, 300);
    await expect.poll(() => width(page, ".left")).toBe(480);

    await page.getByRole("separator", { name: LEFT }).dblclick();
    await expect.poll(() => width(page, ".left")).toBe(320);
    expect(await stored(page)).toMatchObject({ left: "open", leftWidth: 320 });
  });

  test("dragged below the threshold the left panel becomes the avatar rail, and dragged out of the rail it opens again", async ({ page }) => {
    await open(page, "#/rvn");
    const app = page.locator(".app");
    await drag(page, LEFT, -100);
    await expect(app).toHaveAttribute("data-left", "open");
    await expect.poll(() => width(page, ".left")).toBe(240);

    await drag(page, LEFT, -100);
    await expect(app).toHaveAttribute("data-left", "rail");
    await expect.poll(() => width(page, ".left")).toBe(76);
    expect(await stored(page)).toMatchObject({ left: "rail", leftWidth: 240 });
    await expect(page.getByRole("separator", { name: LEFT })).toHaveAttribute("aria-valuenow", "76");
    await expect(page.locator('.contact[data-agent="rvn"]')).toHaveAttribute("aria-label", "RVN, waiting for you, 2 need you");
    await expect(page.locator('.contact[data-agent="rvn"] .badge')).toBeVisible();
    await shot(page, "desktop-light-rail");

    await page.reload();
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
    await expect(app).toHaveAttribute("data-left", "rail");
    await expect.poll(() => width(page, ".left")).toBe(76);
    await page.locator('.contact[data-agent="heartbit"]').click();
    await expect(page.locator(".chat-name")).toHaveText("HeartBit");

    await drag(page, LEFT, 60);
    await expect(app).toHaveAttribute("data-left", "rail");
    await drag(page, LEFT, 220);
    await expect(app).toHaveAttribute("data-left", "open");
    await expect.poll(() => width(page, ".left")).toBe(296);
    expect(await stored(page)).toMatchObject({ left: "open", leftWidth: 296 });

    await drag(page, LEFT, -400);
    await expect(app).toHaveAttribute("data-left", "rail");
    await page.getByRole("separator", { name: LEFT }).dblclick();
    await expect(app).toHaveAttribute("data-left", "open");
    await expect.poll(() => width(page, ".left")).toBe(320);
  });

  test("the arrow keys move both separators", async ({ page }) => {
    await open(page, "#/rvn");
    const left = page.getByRole("separator", { name: LEFT });
    await left.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => width(page, ".left")).toBe(336);
    await expect(left).toHaveAttribute("aria-valuenow", "336");
    await page.keyboard.press("Shift+ArrowLeft");
    await expect.poll(() => width(page, ".left")).toBe(272);
    await page.keyboard.press("End");
    await expect.poll(() => width(page, ".left")).toBe(480);
    await page.keyboard.press("Home");
    await expect(page.locator(".app")).toHaveAttribute("data-left", "rail");
    await expect.poll(() => width(page, ".left")).toBe(76);
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".app")).toHaveAttribute("data-left", "open");
    await expect.poll(() => width(page, ".left")).toBe(240);
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator(".app")).toHaveAttribute("data-left", "rail");
    await page.keyboard.press("Enter");
    await expect.poll(() => width(page, ".left")).toBe(240);

    const right = page.getByRole("separator", { name: RIGHT });
    await right.focus();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => width(page, ".right")).toBe(336);
    await expect(right).toHaveAttribute("aria-valuenow", "336");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => width(page, ".right")).toBe(304);
    await page.keyboard.press("Home");
    await expect.poll(() => width(page, ".right")).toBe(280);
    await page.keyboard.press("End");
    await expect.poll(() => width(page, ".right")).toBe(560);
    expect(await stored(page)).toMatchObject({ left: "open", leftWidth: 240, rightWidth: 560 });
  });

  test("dragging the right edge resizes the sub-agents panel; its content, the incoming call card and the call screen follow", async ({ page, request }) => {
    await open(page, "#/rvn");
    await drag(page, RIGHT, -120);
    await expect.poll(() => width(page, ".right")).toBe(440);
    await expect.poll(() => width(page, ".right-inner")).toBe(440);
    expect(await stored(page)).toMatchObject({ right: "open", rightWidth: 440 });
    await shot(page, "desktop-light-right-wide");

    await page.reload();
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
    await expect.poll(() => width(page, ".right")).toBe(440);
    await drag(page, RIGHT, 400);
    await expect.poll(() => width(page, ".right")).toBe(280);
    await drag(page, RIGHT, -600);
    await expect.poll(() => width(page, ".right")).toBe(560);

    await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Покажу экран" } });
    const card = page.getByRole("alertdialog");
    await expect(card).toBeVisible();
    await expect.poll(async () => Math.round(((await card.boundingBox())?.x ?? 0) + ((await card.boundingBox())?.width ?? 0))).toBe(1440 - 560 - 24);
    await card.getByRole("button", { name: "Decline" }).click();
    await expect(card).toBeHidden();

    await page.getByRole("separator", { name: RIGHT }).dblclick();
    await expect.poll(() => width(page, ".right")).toBe(320);
    await page.getByRole("button", { name: "Call RVN" }).click();
    const stage = page.getByRole("dialog", { name: "Call with RVN" });
    await expect(stage).toBeVisible();
    await expect.poll(async () => Math.round((await stage.boundingBox())?.width ?? 0)).toBe(1440 - 320 - 320);
    await stage.getByRole("button", { name: "End call" }).click();
    await expectFrame(request, { t: "call.end" });
  });

  test("the chat keeps at least 400 px when both panels are wide", async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await open(page, "#/rvn");
    await drag(page, RIGHT, -400);
    await drag(page, LEFT, 400);
    const chat = await width(page, ".chat");
    expect(chat).toBeGreaterThanOrEqual(400);
    expect((await width(page, ".left")) + (await width(page, ".right")) + chat).toBe(1180);
    await page.setViewportSize({ width: 1100, height: 820 });
    await expect.poll(() => width(page, ".chat")).toBeGreaterThanOrEqual(400);
  });

  test("below 1100 px the right panel overlays the chat at its own width and can be dragged", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await open(page, "#/rvn");
    await expect(page.locator(".app")).toHaveAttribute("data-docked", "0");
    await expect(page.locator(".app")).toHaveAttribute("data-right", "open");
    await expect.poll(() => width(page, ".right")).toBe(320);
    await drag(page, RIGHT, -80);
    await expect.poll(() => width(page, ".right")).toBe(400);
    await expect.poll(() => width(page, ".right-inner")).toBe(399);
    const sep = await page.getByRole("separator", { name: RIGHT }).boundingBox();
    expect(Math.round((sep?.x ?? 0) + 3)).toBe(1000 - 400);
  });

  test("a right click on an agent pins it to the top and unpins it", async ({ page, request }) => {
    await open(page, "#/rvn");
    const before = await order(page);
    expect(before.length).toBe(4);
    const [first, target, third, fourth] = before;
    const row = page.locator(`.contact[data-agent="${target}"]`);
    await row.click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Pin to top" })).toBeFocused();
    await expect(row).toHaveClass(/is-menu/);
    await shot(page, "desktop-light-pin-menu");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(row).toBeFocused();

    await row.click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Pin to top" }).click();
    await expectFrame(request, { t: "agent.pin", agentId: target, pinned: true });
    await expect(row).not.toBeFocused();
    await expect.poll(() => order(page)).toEqual([target, first, third, fourth]);
    await expect(row.getByRole("img", { name: "Pinned" })).toBeVisible();
    await expect(page.getByRole("img", { name: "Pinned" })).toHaveCount(1);
    await expect(menu).toBeHidden();
    await shot(page, "desktop-light-pinned");

    await request.post("/__mock/message", { data: { agentId: third, role: "agent", kind: "text", body: { text: "Готово", via: "text" } } });
    await expect.poll(() => order(page)).toEqual([target, third, first, fourth]);

    await row.focus();
    await page.keyboard.press("Shift+F10");
    await expect(menu.getByRole("menuitem", { name: "Unpin" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expectFrame(request, { t: "agent.pin", agentId: target, pinned: false });
    await expect(page.getByRole("img", { name: "Pinned" })).toHaveCount(0);
    await expect.poll(() => order(page)).toEqual([third, first, target, fourth]);
    await expect(row).toBeFocused();
  });

  test("a new message moves an agent up the list", async ({ page, request }) => {
    await open(page, "#/rvn");
    const before = await order(page);
    const last = before[before.length - 1];
    await request.post("/__mock/message", { data: { agentId: last, role: "agent", kind: "text", body: { text: "Новости", via: "text" } } });
    await expect.poll(() => order(page)).toEqual([last, ...before.slice(0, -1)]);
    await request.post("/__mock/message", { data: { agentId: before[0], role: "system", kind: "notice", body: { text: "Refreshing memory" } } });
    await page.waitForTimeout(300);
    expect(await order(page)).toEqual([last, ...before.slice(0, -1)]);
  });

  test("the sleep switch in the settings sends the frame, and the moon pill in the footer turns sleep mode off", async ({ page, request }) => {
    await open(page, "#/rvn");
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    const sw = settings.getByRole("switch", { name: "Sleep mode" });
    await expect(sw).toHaveAttribute("aria-checked", "false");
    await expect(sw).toContainText("Only calls ring");
    await sw.click();
    await expectFrame(request, { t: "sleep.set", on: true });
    await expect(sw).toHaveAttribute("aria-checked", "true");
    await expect(sw).toContainText(/Only calls ring · since \d\d:\d\d/);
    await shot(page, "desktop-light-sleep-settings");
    await page.keyboard.press("Escape");
    const pill = page.locator(".sidebar-foot").getByRole("button", { name: "Sleep mode is on. Turn it off" });
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText("Sleep mode");
    await shot(page, "desktop-light-sleep-pill");
    await request.post("/__mock/clear-frames");
    await pill.click();
    await expectFrame(request, { t: "sleep.set", on: false });
    await expect(pill).toBeHidden();
  });

  test("the pill appears on a sleep frame (a moon in the rail), messages notify silently while it is on, and calls are unchanged; awake, a message chirps and its notification stays silent", async ({ page, request }) => {
    await stubNotifications(page);
    await trackSounds(page);
    await page.addInitScript(() => localStorage.setItem("crew.ui", JSON.stringify({ left: "rail", right: "open", theme: "dark" })));
    await open(page, "#/rvn");
    const pill = page.getByRole("button", { name: "Sleep mode is on. Turn it off" });
    await expect(pill).toHaveCount(0);
    await request.post("/__mock/sleep", { data: { on: true } });
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText("");
    await shot(page, "desktop-dark-rail-sleep");

    await request.post("/__mock/message", { data: { agentId: "heartbit", role: "agent", kind: "text", body: { text: "Ночной отчёт готов", via: "text" } } });
    await expect.poll(async () => (await notes(page)).filter((n) => n.title === "HeartBit").length).toBe(1);
    expect((await notes(page)).find((n) => n.title === "HeartBit")?.silent).toBe(true);
    expect(await chirps(page)).toBe(0);
    await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Срочно" } });
    await expect.poll(async () => (await notes(page)).filter((n) => n.title === "HeartBit is calling").length).toBe(1);
    expect((await notes(page)).find((n) => n.title === "HeartBit is calling")?.silent).toBe(false);
    await page.getByRole("alertdialog").getByRole("button", { name: "Decline" }).click();

    await pill.click();
    await expectFrame(request, { t: "sleep.set", on: false });
    await expect(pill).toHaveCount(0);
    await request.post("/__mock/message", { data: { agentId: "recapp", role: "agent", kind: "text", body: { text: "Доброе утро", via: "text" } } });
    await expect.poll(async () => (await notes(page)).filter((n) => n.title === "RECAPP").length).toBe(1);
    await expect.poll(() => chirps(page)).toBe(1);
    expect((await notes(page)).find((n) => n.title === "RECAPP")?.silent).toBe(true);
  });
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`phone ${scheme}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: scheme, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    test("no resize handles; a long press on a row pins it without opening the chat; the sleep pill sits at the top of the list", async ({ page, request }) => {
      await open(page);
      await expect(page.getByRole("separator")).toHaveCount(0);
      const before = await order(page);
      const last = before[before.length - 1];
      const row = page.locator(`.contact[data-agent="${last}"]`);
      const box = await row.boundingBox();
      if (!box) throw new Error("no row");
      const cdp = await page.context().newCDPSession(page);
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      const menu = page.getByRole("menu");
      await expect(menu.getByRole("menuitem", { name: "Pin to top" })).toBeVisible();
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(300);
      await expect(page.locator(".chat")).toHaveCount(0);
      await expect(menu).toBeVisible();
      await shot(page, `phone-${scheme}-pin-menu`);
      await menu.getByRole("menuitem", { name: "Pin to top" }).tap();
      await expectFrame(request, { t: "agent.pin", agentId: last, pinned: true });
      await expect.poll(() => order(page)).toEqual([last, ...before.slice(0, -1)]);
      await expect(row.getByRole("img", { name: "Pinned" })).toBeVisible();
      await expect(page.locator(".chat")).toHaveCount(0);

      await row.tap();
      await expect(page.locator(".chat-name")).toBeVisible();
      await page.getByRole("button", { name: "Back to agents" }).tap();
      await expect(page.locator(".chat")).toHaveCount(0);

      await request.post("/__mock/sleep", { data: { on: true } });
      const pill = page.locator(".phone-top").getByRole("button", { name: "Sleep mode is on. Turn it off" });
      await expect(pill).toBeVisible();
      await expect(pill).toHaveText("Sleep mode");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await shot(page, `phone-${scheme}-sleep-pinned`);
      await pill.tap();
      await expectFrame(request, { t: "sleep.set", on: false });
      await expect(pill).toHaveCount(0);
    });
  });
}
