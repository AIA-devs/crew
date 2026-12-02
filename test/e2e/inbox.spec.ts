import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectFrame, open, shot, trackPage } from "./helpers.ts";

trackPage(test);

function inboxRow(page: Page) {
  return page.locator(".inbox-row");
}

function inbox(page: Page) {
  return page.getByRole("region", { name: "Waiting for you" });
}

async function agenda(request: APIRequestContext, agentId: string, text: string): Promise<{ id: string }> {
  return (await request.post("/__mock/agenda", { data: { agentId, text } })).json();
}

async function ids(page: Page, section: string): Promise<string[]> {
  return inbox(page)
    .locator(`[data-section="${section}"] .inbox-item:not(.is-leaving)`)
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.inbox ?? ""));
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the Waiting for you row sits above the agents with a summary and a counter in its tone, and opens the list in the chat column", async ({ page, request }) => {
    await open(page, "#/rvn");
    const row = inboxRow(page);
    await expect(row.locator(".contact-name")).toHaveText("Waiting for you");
    await expect(row.locator(".contact-preview")).toHaveText("2 questions");
    await expect(row.locator(".badge")).toHaveText("2");
    await expect(row.locator(".badge")).toHaveClass(/badge-wait/);
    const rowBox = await row.boundingBox();
    const firstAgent = await page.locator(".contact").first().boundingBox();
    expect(rowBox && firstAgent && rowBox.y + rowBox.height <= firstAgent.y).toBe(true);

    await agenda(request, "heartbit", "Show the onboarding demo");
    await expect(row.locator(".contact-preview")).toHaveText("2 questions · 1 to discuss");
    await expect(row.locator(".badge")).toHaveText("3");
    await expect(row.locator(".badge")).toHaveClass(/badge-wait/);

    await row.click();
    await expect(page).toHaveURL(/#\/inbox$/);
    await expect(row).toHaveAttribute("aria-current", "page");
    await expect(page.locator('.contact[aria-current="page"]')).toHaveCount(0);
    await expect(inbox(page).getByRole("heading", { level: 1 })).toHaveText("Waiting for you");
    await expect(inbox(page).locator(".chat-sub")).toHaveText("2 questions · 1 to discuss");
    await expect(page.getByRole("complementary", { name: "Sub-agents panel" })).toHaveCount(0);
    await expect(inbox(page).locator(".inbox-section-head")).toHaveText(["Needs an answer2", "To discuss1"]);
    const questions = await ids(page, "answer");
    expect(questions).toHaveLength(2);
    await expect(inbox(page).locator(`[data-inbox="${questions[0]}"] .qcard`)).toHaveClass(/is-urgent/);
    await expect(inbox(page).locator(`[data-inbox="${questions[0]}"]`)).toContainText("Отозвать доступ прямо сейчас?");
    await expect(inbox(page).locator(`[data-inbox="${questions[1]}"]`)).toContainText("Выкатывать новую выгрузку сегодня вечером?");
    const item = inbox(page).locator(`[data-inbox="${questions[0]}"]`);
    await expect(item.locator(".inbox-agent")).toHaveText("RVN");
    await expect(item.locator(".inbox-age")).toHaveText(/^(\d+ min ago|just now)$/);
    await shot(page, "inbox-desktop");

    await page.evaluate(() => localStorage.setItem("crew.ui", JSON.stringify({ left: "rail" })));
    await page.reload();
    await expect(page.locator(".app")).toHaveAttribute("data-left", "rail");
    await expect(inboxRow(page)).toHaveAttribute("aria-label", "Waiting for you, 3 items wait for you");
    await expect(inboxRow(page).locator(".badge")).toHaveText("3");
    await expect(inbox(page)).toBeVisible();
  });

  test("a question card is answered in place and leaves the list; the agent line opens that chat", async ({ page, request }) => {
    await open(page, "#/inbox");
    const [urgent, second] = await ids(page, "answer");
    const card = inbox(page).locator(`[data-inbox="${urgent}"]`);
    await card.getByRole("button", { name: /^Yes — / }).click();
    await expectFrame(request, { t: "answer", agentId: "rvn", questionId: "q3", value: "yes" });
    await expect(inbox(page).locator(`[data-inbox="${urgent}"]`)).toHaveCount(0);
    await expect(inboxRow(page).locator(".badge")).toHaveText("1");
    await expect(inbox(page).locator(".chat-sub")).toHaveText("1 question");

    const other = inbox(page).locator(`[data-inbox="${second}"]`);
    await other.getByRole("textbox", { name: "Reply in your own words" }).fill("Давай завтра утром");
    await other.getByRole("textbox", { name: "Reply in your own words" }).press("Enter");
    await expectFrame(request, { t: "answer", agentId: "rvn", questionId: "q2", value: "Давай завтра утром" });
    await expect(inbox(page).locator(".inbox-item")).toHaveCount(0);
    await expect(inbox(page).locator(".inbox-empty")).toContainText("Nothing waits for you");

    await agenda(request, "rvn", "Who reconciles the export");
    await inbox(page).locator(".inbox-agent").first().click();
    await expect(page).toHaveURL(/#\/rvn$/);
    await expect(page.locator(".chat-name")).toHaveText("RVN");
  });

  test("Done on a list item sends agenda.done, keeps it faded until the frames drop it, and comes back with a toast when they do not", async ({ page, request }) => {
    await page.clock.install();
    await open(page, "#/inbox");
    const item = await agenda(request, "rvn", "Decide who reconciles the November export");
    const entry = inbox(page).locator(`[data-inbox="${item.id}"]`);
    await expect(entry).toContainText("Decide who reconciles the November export");
    await expect(entry.locator(".inbox-agent")).toHaveText("RVN");
    await expect(entry.getByRole("button", { name: "Call RVN" })).toBeVisible();
    await expect(entry.getByRole("button", { name: "Open the chat with RVN" })).toBeVisible();

    await request.post("/__mock/config", { data: { dropNext: 1 } });
    const done = entry.getByRole("button", { name: "Done: Decide who reconciles the November export" });
    await done.click();
    await expect(entry.locator(".inbox-agenda")).toHaveClass(/is-pending/);
    await expect(done).toBeDisabled();
    await page.waitForTimeout(300);
    await page.clock.fastForward(6500);
    await expect(page.locator(".toast")).toHaveText("Couldn’t remove it from the list. Try again.", { timeout: 10_000 });
    await expect(entry.locator(".inbox-agenda")).not.toHaveClass(/is-pending/);

    await done.click();
    await expectFrame(request, { t: "agenda.done", agentId: "rvn", itemId: item.id });
    await expect(entry).toHaveCount(0);
    await expect(inbox(page).locator('[data-section="agenda"]')).toHaveCount(0);
  });

  test("a missed call shows Call back and Open chat; Call back starts the call and the missed call leaves the list", async ({ page, request }) => {
    await open(page, "#/inbox");
    await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Хотел показать экран онбординга", missAfterMs: 400 } });
    const missed = inbox(page).locator('.inbox-item[data-kind="missed-call"]');
    await expect(missed).toHaveCount(1);
    await expect(missed).toContainText("Missed call");
    await expect(missed).toContainText("Хотел показать экран онбординга");
    await expect(missed.locator(".inbox-agent")).toHaveText("HeartBit");
    await expect(inbox(page).locator('[data-section="calls"] .inbox-section-head')).toHaveText("Missed calls1");
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("2 questions · 1 missed call");
    await expect(page.getByRole("alertdialog", { name: "HeartBit is calling" })).toHaveCount(0);

    await missed.getByRole("button", { name: "Call HeartBit back" }).click();
    await expectFrame(request, { t: "call.start", agentId: "heartbit" });
    await expectFrame(request, { t: "read", agentId: "heartbit" });
    await expect(page.getByRole("dialog", { name: "Call with HeartBit" })).toBeVisible();
    await expect(page).toHaveURL(/#\/heartbit$/);
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("2 questions");
    await page.getByRole("button", { name: "End call" }).first().click();
    await expectFrame(request, { t: "call.end" });
  });

  test("Open chat on a missed call opens that chat and marks it read", async ({ page, request }) => {
    await open(page, "#/inbox");
    await request.post("/__mock/ring", { data: { agentId: "heartbit", reason: "Нужен профиль подписи", missAfterMs: 300 } });
    const missed = inbox(page).locator('.inbox-item[data-kind="missed-call"]');
    await expect(missed).toHaveCount(1);
    await missed.getByRole("button", { name: "Open the chat with HeartBit" }).click();
    await expectFrame(request, { t: "read", agentId: "heartbit" });
    await expect(page.locator(".chat-name")).toHaveText("HeartBit");
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("2 questions");
  });

  test("a T3 prompt shows as the amber notice with Open in T3, ranked with the things that block work", async ({ page, request }) => {
    await open(page, "#/inbox");
    const link = "https://app.t3.codes/threads/env-mock/recapp-demo";
    const prompt = await (
      await request.post("/__mock/t3", { data: { agentId: "recapp", text: "Sub-agent “Demo video” is waiting in T3: a command to approve: ffmpeg -i demo.mov demo.mp4", kind: "command", link } })
    ).json();
    const entry = inbox(page).locator(`[data-inbox="${prompt.promptId}"]`);
    await expect(entry.locator(".notice-t3")).toContainText("Sub-agent “Demo video” is waiting in T3: a command to approve");
    await expect(entry.locator(".inbox-agent")).toHaveText("RECAPP");
    const open3 = entry.getByRole("link", { name: "Open in T3" });
    await expect(open3).toHaveAttribute("href", link);
    await expect(open3).toHaveAttribute("target", "_blank");
    const order = await ids(page, "answer");
    expect(order).toHaveLength(3);
    expect(order[1]).toBe(prompt.promptId);
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("2 questions · 1 prompt in T3");

    await request.post("/__mock/end-prompt", { data: { id: prompt.promptId } });
    await expect(entry).toHaveCount(0);
  });

  test("with only things to discuss the counter is quiet, and with nothing the list shows its empty state", async ({ page, request }) => {
    await open(page, "#/inbox");
    await request.post("/__mock/inbox-clear");
    await expect(inbox(page).locator(".inbox-empty")).toContainText("Nothing waits for you");
    await expect(inbox(page).locator(".inbox-empty-check")).toBeVisible();
    await expect(inbox(page).locator(".chat-sub")).toHaveText("Nothing waits for you");
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("Nothing waits for you");
    await expect(inboxRow(page).locator(".badge")).toHaveCount(0);
    await shot(page, "inbox-empty");

    await agenda(request, "heartbit", "Show the onboarding demo");
    await expect(inboxRow(page).locator(".badge")).toHaveText("1");
    await expect(inboxRow(page).locator(".badge")).toHaveClass(/badge-quiet/);
    await expect(inbox(page).locator(".inbox-empty")).toHaveCount(0);
    await expect(inbox(page).locator('[data-section="agenda"] .inbox-item')).toContainText("Show the onboarding demo");
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

  test("the waiting row opens the list instead of a chat, and shows whenever the list is not empty", async ({ page, request }) => {
    await open(page);
    const waiting = page.locator(".waiting-row");
    await expect(waiting).toHaveText("2 open questions");
    await waiting.tap();
    await expect(page).toHaveURL(/#\/inbox$/);
    await expect(inbox(page).getByRole("heading", { level: 1 })).toHaveText("Waiting for you");
    await expect(inbox(page).locator(".inbox-item")).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(page, "inbox-phone");
    await inbox(page).getByRole("button", { name: "Back to agents" }).tap();
    await expect(page.locator(".contact").first()).toBeVisible();
    await expect(inbox(page)).toHaveCount(0);

    await request.post("/__mock/inbox-clear");
    await expect(waiting).toHaveCount(0);
    await agenda(request, "rvn", "Who reconciles the export");
    await expect(waiting).toHaveText("1 to discuss");
    await expect(waiting).toHaveClass(/is-quiet/);
    await waiting.tap();
    await expect(inbox(page).locator('[data-section="agenda"] .inbox-item')).toContainText("Who reconciles the export");
  });
});
