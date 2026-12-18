import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectFrame, frames, goOnline, ignoredFrames, open, shot, trackPage } from "./helpers.ts";

trackPage(test);

function inboxRow(page: Page) {
  return page.locator(".inbox-row");
}

function inbox(page: Page) {
  return page.getByRole("region", { name: "Tasks" });
}

function todos(page: Page) {
  return inbox(page).getByRole("region", { name: "To-do" });
}

function todoTitles(page: Page) {
  return todos(page).locator(".todo-item:not(.is-leaving) .todo-title");
}

async function todo(request: APIRequestContext, title: string, done = false): Promise<{ id: string }> {
  return (await request.post("/__mock/todo", { data: { title, done } })).json();
}

async function agenda(request: APIRequestContext, agentId: string, text: string): Promise<{ id: string }> {
  return (await request.post("/__mock/agenda", { data: { agentId, text } })).json();
}

async function seedPrs(request: APIRequestContext, data: Record<string, unknown> = { seed: true }): Promise<void> {
  await request.post("/__mock/prs", { data });
}

function prItem(page: Page, id: string) {
  return inbox(page).locator(`[data-inbox="${id}"]`);
}

async function ids(page: Page, section: string): Promise<string[]> {
  return inbox(page)
    .locator(`[data-section="${section}"] .inbox-item:not(.is-leaving)`)
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.inbox ?? ""));
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the Tasks row sits above the agents with a summary and a counter in its tone, and opens the list in the chat column", async ({ page, request }) => {
    await open(page, "#/rvn");
    const row = inboxRow(page);
    await expect(row.locator(".contact-name")).toHaveText("Tasks");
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
    await expect(inbox(page).getByRole("heading", { level: 1 })).toHaveText("Tasks");
    await expect(inbox(page).locator(".chat-sub")).toHaveText("2 questions · 1 to discuss");
    await expect(page.getByRole("complementary", { name: "Sub-agents panel" })).toHaveCount(0);
    await expect(inbox(page).locator(".inbox-section-head")).toHaveText(["To-do", "Needs an answer2", "To discuss1"]);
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
    await expect(inboxRow(page)).toHaveAttribute("aria-label", "Tasks, 3 items wait for you");
    await expect(inboxRow(page)).toHaveAttribute("title", "Tasks");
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
    await expect(inbox(page).locator(".chat-sub")).toHaveText("Nothing waits for you");
    await expect(inbox(page).locator(".inbox-section-head")).toHaveText(["To-do"]);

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

  test("with only things to discuss the counter is quiet, and with nothing the list keeps only its To-do section with the add row", async ({ page, request }) => {
    await open(page, "#/inbox");
    await request.post("/__mock/inbox-clear");
    await expect(inbox(page).locator(".inbox-item")).toHaveCount(0);
    await expect(inbox(page).locator(".inbox-section-head")).toHaveText(["To-do"]);
    await expect(todos(page).getByRole("textbox", { name: "New task" })).toBeVisible();
    await expect(inbox(page).locator(".chat-intro")).toHaveCount(0);
    await expect(inbox(page).locator(".chat-sub")).toHaveText("Nothing waits for you");
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("Nothing waits for you");
    await expect(inboxRow(page).locator(".badge")).toHaveCount(0);
    await shot(page, "inbox-empty");

    await agenda(request, "heartbit", "Show the onboarding demo");
    await expect(inboxRow(page).locator(".badge")).toHaveText("1");
    await expect(inboxRow(page).locator(".badge")).toHaveClass(/badge-quiet/);
    await expect(inbox(page).locator(".inbox-section-head")).toHaveText(["To-do", "To discuss1"]);
    await expect(inbox(page).locator('[data-section="agenda"] .inbox-item')).toContainText("Show the onboarding demo");
  });
});

test.describe("to-do on the desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the To-do section comes first; Enter adds a task at the bottom of the open ones, clears the field and keeps focus", async ({ page, request }) => {
    await todo(request, "Renew the domain");
    await todo(request, "Send the November invoice", true);
    await open(page, "#/inbox");
    await expect(inbox(page).locator(".inbox-section").first()).toHaveAttribute("data-section", "todo");
    await expect(inbox(page).locator(".inbox-section-head")).toHaveText(["To-do1", "Needs an answer2"]);
    await expect(todoTitles(page)).toHaveText(["Renew the domain", "Send the November invoice"]);

    const field = todos(page).getByRole("textbox", { name: "New task" });
    await expect(field).toHaveAttribute("placeholder", "New task");
    await expect(field).toHaveAttribute("maxlength", "200");
    await field.click();
    await field.fill("  Call   the bank ");
    await field.press("Enter");
    await expectFrame(request, { t: "todo.add", title: "Call the bank" });
    await expect(field).toHaveValue("");
    await expect(field).toBeFocused();
    await expect(todoTitles(page)).toHaveText(["Renew the domain", "Call the bank", "Send the November invoice"]);

    await page.keyboard.type("Pay the rent");
    await page.keyboard.press("Enter");
    await expect(todoTitles(page)).toHaveText(["Renew the domain", "Call the bank", "Pay the rent", "Send the November invoice"]);
    await expect(field).toBeFocused();
    await expect(todos(page).locator(".inbox-section-head")).toHaveText("To-do3");
    await expect(inbox(page).locator(".chat-sub")).toHaveText("2 questions · 3 to do");

    await field.fill("   ");
    await field.press("Enter");
    await page.waitForTimeout(300);
    expect((await frames(request)).filter((f) => f.t === "todo.add")).toHaveLength(2);
  });

  test("the check marks a task done, struck through below the open ones, and a second click brings it back", async ({ page, request }) => {
    const first = await todo(request, "Renew the domain");
    await todo(request, "Call the bank");
    await todo(request, "Pay the rent");
    await open(page, "#/inbox");
    const item = todos(page).locator(`[data-todo="${first.id}"]`);
    await expect(item.locator(".todo-title")).toHaveCSS("text-decoration-line", "none");

    await todos(page).getByRole("button", { name: "Mark done: Renew the domain" }).click();
    await expectFrame(request, { t: "todo.set", id: first.id, done: true });
    await expect(item).toHaveClass(/is-done/);
    await expect(item.locator(".todo-title")).toHaveCSS("text-decoration-line", "line-through");
    await expect(todoTitles(page)).toHaveText(["Call the bank", "Pay the rent", "Renew the domain"]);
    await expect(todos(page).locator(".inbox-section-head")).toHaveText("To-do2");
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("2 questions · 2 to do");

    await todos(page).getByRole("button", { name: "Mark not done: Renew the domain" }).click();
    await expectFrame(request, { t: "todo.set", id: first.id, done: false });
    await expect(item).not.toHaveClass(/is-done/);
    await expect(item.locator(".todo-title")).toHaveCSS("text-decoration-line", "none");
    await expect(todoTitles(page)).toHaveText(["Renew the domain", "Call the bank", "Pay the rent"]);
    await expect(todos(page).locator(".inbox-section-head")).toHaveText("To-do3");
  });

  test("a click on the title edits it in place: Enter saves, Escape cancels, an empty title keeps the old one, leaving the field saves", async ({ page, request }) => {
    const item = await todo(request, "Renew the domain");
    await open(page, "#/inbox");
    const title = todos(page).locator(`[data-todo="${item.id}"] .todo-title`);
    const edit = todos(page).getByRole("textbox", { name: "Edit task" });

    await todos(page).getByRole("button", { name: "Edit task: Renew the domain" }).click();
    await expect(edit).toBeFocused();
    await expect(edit).toHaveValue("Renew the domain");
    await expect(edit).toHaveAttribute("maxlength", "200");
    await edit.fill("Renew the domain until Friday");
    await edit.press("Enter");
    await expectFrame(request, { t: "todo.set", id: item.id, title: "Renew the domain until Friday" });
    await expect(edit).toHaveCount(0);
    await expect(title).toHaveText("Renew the domain until Friday");
    await expect(todos(page).getByRole("button", { name: "Edit task: Renew the domain until Friday" })).toBeFocused();

    await title.click();
    await edit.fill("Something else");
    await edit.press("Escape");
    await expect(edit).toHaveCount(0);
    await expect(title).toHaveText("Renew the domain until Friday");

    await title.click();
    await edit.fill("   ");
    await edit.press("Enter");
    await expect(edit).toHaveCount(0);
    await expect(title).toHaveText("Renew the domain until Friday");

    await title.click();
    await edit.fill("Renew it today");
    await inbox(page).getByRole("heading", { level: 1 }).click();
    await expectFrame(request, { t: "todo.set", id: item.id, title: "Renew it today" });
    await expect(title).toHaveText("Renew it today");
    expect((await frames(request)).filter((f) => f.t === "todo.set")).toHaveLength(2);
  });

  test("the delete button shows on hover or focus and removes the task", async ({ page, request }) => {
    const first = await todo(request, "Renew the domain");
    await todo(request, "Call the bank");
    await open(page, "#/inbox");
    const row = todos(page).locator(`[data-todo="${first.id}"]`);
    const remove = row.getByRole("button", { name: "Delete task: Renew the domain" });
    await expect(remove).toHaveCSS("opacity", "0");
    await row.hover();
    await expect(remove).toHaveCSS("opacity", "1");
    await page.mouse.move(0, 0);
    await expect(remove).toHaveCSS("opacity", "0");
    await remove.focus();
    await expect(remove).toHaveCSS("opacity", "1");

    await remove.click();
    await expectFrame(request, { t: "todo.remove", id: first.id });
    await expect(row).toHaveCount(0);
    await expect(todoTitles(page)).toHaveText(["Call the bank"]);
    await expect(todos(page).locator(".inbox-section-head")).toHaveText("To-do1");
  });

  test("the Tasks row counts open to-dos and ends its summary with N to do; to-dos alone keep the counter quiet", async ({ page, request }) => {
    await open(page, "#/rvn");
    const row = inboxRow(page);
    await todo(request, "Renew the domain");
    await todo(request, "Call the bank");
    await todo(request, "Send the November invoice", true);
    await expect(row.locator(".contact-preview")).toHaveText("2 questions · 2 to do");
    await expect(row.locator(".badge")).toHaveText("4");
    await expect(row.locator(".badge")).toHaveClass(/badge-wait/);

    await request.post("/__mock/inbox-clear");
    await expect(row.locator(".contact-preview")).toHaveText("2 to do");
    await expect(row.locator(".badge")).toHaveText("2");
    await expect(row.locator(".badge")).toHaveClass(/badge-quiet/);
    await expect(row).toHaveAttribute("data-tone", "quiet");

    await agenda(request, "heartbit", "Show the onboarding demo");
    await expect(row.locator(".contact-preview")).toHaveText("1 to discuss · 2 to do");
    await expect(row.locator(".badge")).toHaveText("3");
    await expect(row.locator(".badge")).toHaveClass(/badge-quiet/);

    await row.click();
    await expect(inbox(page).locator(".chat-sub")).toHaveText("1 to discuss · 2 to do");
    await expect(inbox(page).locator(".inbox-section-head")).toHaveText(["To-do2", "To discuss1"]);
  });

  test("a toggle, an edit or a delete the server does not confirm comes back after 6 s with a toast", async ({ page, request }) => {
    await page.clock.install();
    const item = await todo(request, "Renew the domain");
    await todo(request, "Call the bank");
    await open(page, "#/inbox");
    const row = todos(page).locator(`[data-todo="${item.id}"]`);

    await request.post("/__mock/config", { data: { dropNext: 1 } });
    await row.getByRole("button", { name: "Mark done: Renew the domain" }).click();
    await expect(row).toHaveClass(/is-done/);
    await page.waitForTimeout(300);
    expect((await ignoredFrames(request)).some((f) => f.t === "todo.set" && f.id === item.id && f.done === true)).toBe(true);
    await expect(row).toHaveClass(/is-done/);
    await page.clock.fastForward(6500);
    await expect(page.locator(".toast")).toHaveText("Couldn’t update the task", { timeout: 10_000 });
    await expect(row).not.toHaveClass(/is-done/);
    await page.clock.fastForward(5000);
    await expect(page.locator(".toast")).toHaveCount(0);

    await request.post("/__mock/config", { data: { dropNext: 1 } });
    await row.locator(".todo-title").click();
    const edit = todos(page).getByRole("textbox", { name: "Edit task" });
    await edit.fill("Renew it today");
    await edit.press("Enter");
    await expect(row.locator(".todo-title")).toHaveText("Renew it today");
    await page.waitForTimeout(300);
    await page.clock.fastForward(6500);
    await expect(page.locator(".toast")).toHaveText("Couldn’t update the task", { timeout: 10_000 });
    await expect(row.locator(".todo-title")).toHaveText("Renew the domain");
    await page.clock.fastForward(5000);

    await request.post("/__mock/config", { data: { dropNext: 1 } });
    await row.hover();
    await row.getByRole("button", { name: "Delete task: Renew the domain" }).click();
    await expect(row).toHaveCount(0);
    await page.waitForTimeout(300);
    await page.clock.fastForward(6500);
    await expect(page.locator(".toast")).toHaveText("Couldn’t update the task", { timeout: 10_000 });
    await expect(todoTitles(page)).toHaveText(["Renew the domain", "Call the bank"]);
    expect((await frames(request)).filter((f) => f.t.startsWith("todo."))).toHaveLength(0);
  });

  test("the add field is disabled while offline, keeps the typed text, and adds it once connected again", async ({ page, request }) => {
    await open(page, "#/inbox");
    const field = todos(page).getByRole("textbox", { name: "New task" });
    await field.fill("Renew the domain");
    await request.post("/__mock/offline", { data: { on: true } });
    await expect(field).toBeDisabled();
    await expect(field).toHaveValue("Renew the domain");
    await request.post("/__mock/offline", { data: { on: false } });
    await goOnline(page);
    await expect(field).toBeEnabled({ timeout: 15_000 });
    await field.press("Enter");
    await expectFrame(request, { t: "todo.add", title: "Renew the domain" });
    await expect(todoTitles(page)).toHaveText(["Renew the domain"]);
  });
});

test.describe("pull requests on the desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("open pull requests get their own section with chips, a GitHub link in a new tab, and Open chat only when an agent has the repository", async ({ page, request }) => {
    await open(page, "#/inbox");
    await seedPrs(request);
    await expect(inbox(page).locator(".inbox-section-head")).toHaveText(["To-do", "Needs an answer2", "Pull requests3"]);
    expect(await ids(page, "prs")).toEqual(["pr:acme/reports-api#42", "pr:acme/infra#7", "pr:acme/heartbit-ios#118"]);
    await expect(inbox(page).locator(".chat-sub")).toHaveText("2 questions · 3 pull requests");
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("2 questions · 3 pull requests");
    await expect(inboxRow(page).locator(".badge")).toHaveText("5");
    await expect(inboxRow(page).locator(".badge")).toHaveClass(/badge-wait/);

    const rvn = prItem(page, "pr:acme/reports-api#42");
    await expect(rvn.locator(".inbox-agent")).toHaveText("RVN");
    await expect(rvn.locator(".inbox-age")).toHaveText(/^since [A-Z][a-z]{2} \d+$/);
    const title = rvn.getByRole("link", { name: "Move the November export to the new reports API" });
    await expect(title).toHaveAttribute("href", "https://github.com/acme/reports-api/pull/42");
    await expect(title).toHaveAttribute("target", "_blank");
    await expect(title).toHaveAttribute("rel", /noopener/);
    await expect(rvn.locator(".inbox-pr-ref")).toHaveText("acme/reports-api #42");
    await expect(rvn.locator(".inbox-chip")).toHaveText(["Approved", "Checks passing"]);
    await expect(rvn.locator(".inbox-chip").first()).toHaveClass(/tone-green/);
    const github = rvn.getByRole("link", { name: "Open acme/reports-api #42 on GitHub" });
    await expect(github).toHaveText("Open on GitHub");
    await expect(github).toHaveAttribute("href", "https://github.com/acme/reports-api/pull/42");
    await expect(github).toHaveAttribute("target", "_blank");
    await expect(github).toHaveAttribute("rel", /noopener/);
    await expect(rvn.getByRole("button", { name: "Open the chat with RVN" })).toBeVisible();

    const hb = prItem(page, "pr:acme/heartbit-ios#118");
    await expect(hb.locator(".inbox-agent")).toHaveText("HeartBit");
    await expect(hb.locator(".inbox-chip")).toHaveText(["Changes requested", "Checks failing", "Conflicts"]);
    await expect(hb.locator(".inbox-chip.tone-red")).toHaveCount(3);

    const orphan = prItem(page, "pr:acme/infra#7");
    await expect(orphan.locator(".inbox-repo")).toHaveText("acme/infra");
    await expect(orphan.locator(".inbox-repo-icon")).toBeVisible();
    await expect(orphan.locator(".avatar")).toHaveCount(0);
    await expect(orphan.locator(".inbox-chip")).toHaveText(["Review required", "Checks running"]);
    await expect(orphan.locator(".inbox-chip.tone-grey")).toHaveText("Review required");
    await expect(orphan.locator(".inbox-chip.tone-amber")).toHaveText("Checks running");
    await expect(orphan.getByRole("link", { name: "Open acme/infra #7 on GitHub" })).toBeVisible();
    await expect(orphan.getByRole("button", { name: /^Open the chat/ })).toHaveCount(0);
    await shot(page, "inbox-prs");

    await rvn.getByRole("button", { name: "Open the chat with RVN" }).click();
    await expect(page).toHaveURL(/#\/rvn$/);
    await expect(page.locator(".chat-name")).toHaveText("RVN");
  });

  test("with only pull requests and things to discuss left the counter is quiet; a new pull request comes in with the next frame", async ({ page, request }) => {
    await open(page, "#/inbox");
    await request.post("/__mock/inbox-clear");
    await expect(inbox(page).locator(".inbox-item")).toHaveCount(0);
    await seedPrs(request, { add: { repo: "acme/infra", number: 9, title: "Pin the Playwright version", review: null, checks: null } });
    const pr = prItem(page, "pr:acme/infra#9");
    await expect(pr).toBeVisible();
    await expect(pr.locator(".inbox-chips")).toHaveCount(0);
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("1 pull request");
    await agenda(request, "heartbit", "Show the onboarding demo");
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("1 pull request · 1 to discuss");
    await expect(inbox(page).locator(".inbox-section-head")).toHaveText(["To-do", "Pull requests1", "To discuss1"]);
    await expect(inboxRow(page).locator(".badge")).toHaveText("2");
    await expect(inboxRow(page).locator(".badge")).toHaveClass(/badge-quiet/);
    await seedPrs(request, { clear: true });
    await expect(pr).toHaveCount(0);
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("1 to discuss");
  });

  test("opening the list asks for a fresh pull request check with inbox.refresh, and shows what it finds", async ({ page, request }) => {
    await open(page, "#/rvn");
    await seedPrs(request, { seed: true, onRefresh: true });
    await page.waitForTimeout(300);
    expect((await frames(request)).some((f) => f.t === "inbox.refresh")).toBe(false);
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("2 questions");
    await inboxRow(page).click();
    await expectFrame(request, { t: "inbox.refresh" });
    await expect(inbox(page).locator('[data-section="prs"] .inbox-item')).toHaveCount(3);
    await expect(inboxRow(page).locator(".contact-preview")).toHaveText("2 questions · 3 pull requests");
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

  test("the Tasks row opens the list instead of a chat, and stays at the top of the list when nothing waits", async ({ page, request }) => {
    await open(page);
    const waiting = page.locator(".waiting-row");
    await expect(waiting).toHaveText("Tasks · 2 open questions");
    await waiting.tap();
    await expect(page).toHaveURL(/#\/inbox$/);
    await expect(inbox(page).getByRole("heading", { level: 1 })).toHaveText("Tasks");
    await expect(inbox(page).locator(".inbox-item")).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(page, "inbox-phone");
    await inbox(page).getByRole("button", { name: "Back to agents" }).tap();
    await expect(page.locator(".contact").first()).toBeVisible();
    await expect(inbox(page)).toHaveCount(0);

    await request.post("/__mock/inbox-clear");
    await expect(waiting).toHaveText("Tasks · Nothing waits for you");
    await expect(waiting).toHaveClass(/is-quiet/);
    await agenda(request, "rvn", "Who reconciles the export");
    await expect(waiting).toHaveText("Tasks · 1 to discuss");
    await expect(waiting).toHaveClass(/is-quiet/);
    await waiting.tap();
    await expect(inbox(page).locator('[data-section="agenda"] .inbox-item')).toContainText("Who reconciles the export");
  });

  test("at phone width the To-do section comes first with its add row, and every task shows its delete button", async ({ page, request }) => {
    const first = await todo(request, "Renew the domain");
    await todo(request, "Send the November invoice", true);
    await open(page);
    const waiting = page.locator(".waiting-row");
    await expect(waiting).toHaveText("Tasks · 3 waiting for you");
    await expect(waiting).not.toHaveClass(/is-quiet/);
    await waiting.tap();
    await expect(inbox(page).locator(".inbox-section").first()).toHaveAttribute("data-section", "todo");
    await expect(inbox(page).locator(".inbox-section-head")).toHaveText(["To-do1", "Needs an answer2"]);
    await expect(inbox(page).locator(".chat-sub")).toHaveText("2 questions · 1 to do");
    await expect(todos(page).getByRole("button", { name: "Delete task: Renew the domain" })).toHaveCSS("opacity", "1");
    await expect(todos(page).getByRole("button", { name: "Delete task: Send the November invoice" })).toHaveCSS("opacity", "1");
    const field = todos(page).getByRole("textbox", { name: "New task" });
    await expect(field).toBeVisible();
    expect(await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(page, "inbox-phone-todo");

    await field.tap();
    await field.fill("Call the bank");
    await field.press("Enter");
    await expectFrame(request, { t: "todo.add", title: "Call the bank" });
    await expect(todoTitles(page)).toHaveText(["Renew the domain", "Call the bank", "Send the November invoice"]);
    await todos(page).getByRole("button", { name: "Mark done: Renew the domain" }).tap();
    await expectFrame(request, { t: "todo.set", id: first.id, done: true });
    await todos(page).getByRole("button", { name: "Delete task: Renew the domain" }).tap();
    await expectFrame(request, { t: "todo.remove", id: first.id });
    await expect(todoTitles(page)).toHaveText(["Call the bank", "Send the November invoice"]);

    await inbox(page).getByRole("button", { name: "Back to agents" }).tap();
    await request.post("/__mock/inbox-clear");
    await expect(waiting).toHaveText("Tasks · 1 to do");
    await expect(waiting).toHaveClass(/is-quiet/);
  });
});
