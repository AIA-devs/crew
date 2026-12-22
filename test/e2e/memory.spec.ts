import { expect, test, type Page } from "@playwright/test";
import { expectFrame, frames, goOnline, open, shot, trackPage } from "./helpers.ts";

trackPage(test);

function dialog(page: Page) {
  return page.getByRole("dialog", { name: "What I remember" });
}

async function openMemory(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).click();
  const menu = page.getByRole("dialog", { name: "Settings" });
  await expect(menu.locator(".settings-link").last()).toHaveText("Agent memory");
  await menu.getByRole("button", { name: "Agent memory" }).click();
  await expect(menu).toHaveCount(0);
  await expect(dialog(page)).toBeVisible();
}

function row(page: Page, section: string, text: string) {
  return dialog(page).locator(`[data-section="${section}"] .memory-row`, { hasText: text });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Agent memory in the settings menu opens What I remember on the open chat's agent; the agents switch, Esc closes", async ({ page, request }) => {
    await open(page, "#/heartbit");
    await openMemory(page);
    await expectFrame(request, { t: "memory.get", agentId: "heartbit" });
    await expect(dialog(page).getByRole("radio", { name: "HeartBit" })).toHaveAttribute("aria-checked", "true");
    await expect(dialog(page).getByRole("radio", { name: "HeartBit" })).toBeFocused();
    await expect(dialog(page).locator(".memory-section-head")).toHaveText(["Standing rules2", "Open tasks2", "Facts1", "Recent1", "Recently replaced2"]);
    const task = row(page, "tasks", "Goal picker onboarding screen");
    await expect(task.locator(".memory-task-title")).toHaveText("Goal picker onboarding screen");
    await expect(task.locator(".memory-task-title")).toHaveCSS("font-weight", "600");
    await expect(task.locator(".memory-task-state")).toHaveText("empty and network error states left");
    const decision = row(page, "decisions", "at most three goals");
    await expect(decision.locator(".memory-date")).toHaveText("2026-12-01");
    await expect(decision.locator(".memory-text")).toHaveText("2026-12-01Onboarding asks for at most three goals.");
    await expect(dialog(page).locator(".memory-foot")).toHaveText(/^Updated (today|yesterday) at \d\d:\d\d$/);
    const box = await dialog(page).boundingBox();
    expect(box && box.width).toBeLessThanOrEqual(640);

    await dialog(page).getByRole("radio", { name: "RVN" }).click();
    await expectFrame(request, { t: "memory.get", agentId: "rvn" });
    await expect(row(page, "rules", "Answer Andrei in Russian")).toBeVisible();
    await expect(dialog(page).locator('[data-section="other"] .memory-section-head')).toHaveText("Facts3");

    await dialog(page).getByRole("radio", { name: "Жизнь" }).click();
    await expectFrame(request, { t: "memory.get", agentId: "life" });
    await expect(dialog(page).locator(".memory-empty")).toHaveCount(4);
    await expect(dialog(page).locator(".memory-empty").first()).toHaveText("Nothing here");
    await expect(dialog(page).locator(".memory-foot")).toHaveText("No memory files yet");

    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expectFrame(request, { t: "memory.get", agentId: null });
    await expect(page.getByRole("button", { name: "Settings" })).toBeFocused();
  });

  test("Forget asks inline first; the line then shows as pending with no buttons until the agent takes it out", async ({ page, request }) => {
    await request.post("/__mock/config", { data: { memoryHold: true } });
    await open(page, "#/rvn");
    await openMemory(page);
    const line = row(page, "rules", "Never push to main");
    const itemId = await line.getAttribute("data-item");
    await line.hover();
    await line.getByRole("button", { name: "Forget" }).click();
    const confirm = line.getByRole("group", { name: "Forget this line?" });
    await expect(confirm).toContainText("Forget this line?");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    await line.getByRole("button", { name: "Forget" }).click();
    await page.keyboard.press("Escape");
    await expect(line.getByRole("group", { name: "Forget this line?" })).toHaveCount(0);
    await expect(dialog(page)).toBeVisible();
    expect((await frames(request)).some((f) => f.t === "memory.fix")).toBe(false);

    await line.getByRole("button", { name: "Forget" }).click();
    await line.getByRole("group", { name: "Forget this line?" }).getByRole("button", { name: "Forget" }).click();
    const fix = await expectFrame(request, { t: "memory.fix", agentId: "rvn", itemId: itemId as string, action: "forget" });
    expect(typeof fix.clientId).toBe("string");
    expect(fix.text).toBeUndefined();
    await expect(line).toHaveClass(/is-pending/);
    await expect(line.locator(".memory-pending")).toHaveText("Forgetting… · asked just now");
    await expect(line.getByRole("button")).toHaveCount(0);
    await expect(line.locator(".memory-line")).toHaveCSS("opacity", "0.45");
    await shot(page, "memory-forget-pending");

    await request.post("/__mock/memory-apply");
    await expect(line).toHaveCount(0);
    await expect(dialog(page).locator('[data-section="rules"] .memory-section-head')).toHaveText("Standing rules2");
  });

  test("Correct turns the line into a text field: Esc cancels, Enter saves, and the corrected line replaces the old one", async ({ page, request }) => {
    await request.post("/__mock/config", { data: { memoryHold: true } });
    await open(page, "#/rvn");
    await openMemory(page);
    const line = row(page, "tasks", "Reply to the client about invoice 214");
    const itemId = await line.getAttribute("data-item");
    const old = "invoice-214 · Reply to the client about invoice 214 · draft in the mailbox, sending is Andrei's";
    await line.hover();
    await line.getByRole("button", { name: "Correct" }).click();
    const field = line.getByRole("textbox", { name: "Corrected line" });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(old);
    await expect(line.getByRole("button", { name: "Save" })).toBeDisabled();
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(dialog(page)).toBeVisible();

    await line.getByRole("button", { name: "Correct" }).click();
    const fixed = "invoice-214 · Reply to the client about invoice 214 · sent on Dec 2, waiting for payment";
    await field.fill(fixed);
    await expect(line.getByRole("button", { name: "Save" })).toBeEnabled();
    await field.press("Enter");
    await expectFrame(request, { t: "memory.fix", agentId: "rvn", itemId: itemId as string, action: "correct", text: fixed });
    await expect(line.locator(".memory-pending")).toHaveText(`Correcting to «${fixed.slice(0, 79).trimEnd()}…» · asked just now`);
    await expect(line.locator(".memory-task-state")).toHaveText("draft in the mailbox, sending is Andrei's");

    await request.post("/__mock/memory-apply");
    const updated = row(page, "tasks", "Reply to the client about invoice 214");
    await expect(updated.locator(".memory-task-state")).toHaveText("sent on Dec 2, waiting for payment");
    await expect(updated).not.toHaveClass(/is-pending/);
    await expect(dialog(page).locator(`[data-item="${itemId}"]`)).toHaveCount(0);
  });

  test("a decision is corrected without its date, and the line goes when the agent applies the fix on its own", async ({ page, request }) => {
    await open(page, "#/rvn");
    await openMemory(page);
    const itemId = await row(page, "decisions", "Keep the old export for a week").getAttribute("data-item");
    const line = dialog(page).locator(`[data-item="${itemId}"]`);
    await line.hover();
    await line.getByRole("button", { name: "Correct" }).click();
    const field = line.getByRole("textbox", { name: "Corrected line" });
    await expect(field).toHaveValue("Keep the old export for a week as a fallback after the release.");
    await field.fill("Keep the old export for two weeks.");
    await line.getByRole("button", { name: "Save" }).click();
    await expectFrame(request, { t: "memory.fix", agentId: "rvn", action: "correct", text: "Keep the old export for two weeks." });
    const updated = row(page, "decisions", "Keep the old export for two weeks.");
    await expect(updated.locator(".memory-date")).toHaveText("2026-12-02 11:40");
    await expect(row(page, "decisions", "for a week")).toHaveCount(0);

    const old = row(page, "decisions", "Round VAT per line");
    await old.hover();
    await old.getByRole("button", { name: "Forget" }).click();
    await old.getByRole("group", { name: "Forget this line?" }).getByRole("button", { name: "Forget" }).click();
    await expect(old).toHaveCount(0);
  });

  test("a refused fix shows the server's error under the row and leaves the line as it was", async ({ page, request }) => {
    await open(page, "#/rvn");
    await openMemory(page);
    await request.post("/__mock/config", { data: { rejectNext: "This line has changed. Look again." } });
    const line = row(page, "other", "Accounting closes the month");
    await line.hover();
    await line.getByRole("button", { name: "Forget" }).click();
    await line.getByRole("group", { name: "Forget this line?" }).getByRole("button", { name: "Forget" }).click();
    await expectFrame(request, { t: "memory.fix", action: "forget" });
    await expect(line.getByRole("alert")).toHaveText("This line has changed. Look again.");
    await expect(line).not.toHaveClass(/is-pending/);
    await line.hover();
    await expect(line.getByRole("button", { name: "Correct" })).toBeVisible();
    await shot(page, "memory-error");
  });

  test("a fix made while Crew is unreachable waits in the outbox and goes out with the same clientId after the reconnect", async ({ page, request }) => {
    await request.post("/__mock/config", { data: { memoryHold: true } });
    await open(page, "#/rvn");
    await openMemory(page);
    await expect(row(page, "rules", "Accounting exports go out")).toBeVisible();
    await request.post("/__mock/offline", { data: { on: true } });
    await expect(page.locator(".conn")).not.toHaveAttribute("data-conn", "open");
    const line = row(page, "rules", "Accounting exports go out");
    await line.hover();
    await line.getByRole("button", { name: "Forget" }).click();
    await line.getByRole("group", { name: "Forget this line?" }).getByRole("button", { name: "Forget" }).click();
    await expect(line.locator(".memory-pending")).toHaveText("Forgetting… · waiting for connection…");
    await request.post("/__mock/offline", { data: { on: false } });
    await goOnline(page);
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 15_000 });
    const fix = await expectFrame(request, { t: "memory.fix", action: "forget" }, 15_000);
    await expect(line.locator(".memory-pending")).toHaveText("Forgetting… · asked just now");
    await expectFrame(request, { t: "memory.get", agentId: "rvn" });
    await request.post("/__mock/memory-apply");
    await expect(line).toHaveCount(0);
    expect((await frames(request)).filter((f) => f.t === "memory.fix" && f.clientId === fix.clientId)).toHaveLength(1);
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

  test("What I remember fills the screen and shows Correct and Forget without hover", async ({ page, request }) => {
    await open(page);
    await openMemory(page);
    await expectFrame(request, { t: "memory.get", agentId: "rvn" });
    const box = await dialog(page).boundingBox();
    expect(box && Math.round(box.width)).toBe(390);
    expect(box && Math.round(box.height)).toBe(844);
    const line = row(page, "rules", "Answer Andrei in Russian");
    await expect(line.getByRole("button", { name: "Forget" })).toHaveCSS("opacity", "1");
    await expect(line.locator(".memory-tools")).toHaveCSS("opacity", "1");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(page, "memory-phone");
    await dialog(page).getByRole("button", { name: "Close" }).tap();
    await expect(dialog(page)).toHaveCount(0);
  });
});
