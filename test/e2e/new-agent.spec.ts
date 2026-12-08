import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectFrame, frames, open, shot, trackPage } from "./helpers.ts";

trackPage(test);
test.describe.configure({ timeout: 60_000 });

type LookFrame = { shape: string; color: string; crest: string };

const keyOf = (look: LookFrame) => `${look.shape}-${look.color}-${look.crest}`;

function dialogOf(page: Page): Locator {
  return page.getByRole("dialog", { name: "New agent" });
}

async function animationOf(fig: Locator): Promise<string> {
  return fig.evaluate((el) => getComputedStyle(el).animationName);
}

async function fill(dialog: Locator, name: string, area: string): Promise<void> {
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "What it does" }).fill(area);
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("voice chat creation accepts a T3 Code link and fills in a discussion role", async ({ page, request }) => {
    await open(page, "#/rvn");
    await page.locator(".sidebar-head").getByRole("button", { name: "New agent" }).click();
    const dialog = dialogOf(page);
    await dialog.getByRole("checkbox", { name: "Voice chat" }).check();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Project discussion");
    const threadUrl = "https://app.t3.codes/threads/env-mock/example";
    await dialog.getByRole("textbox", { name: /T3 Code thread link/ }).fill(threadUrl);
    await dialog.getByRole("button", { name: "Create" }).click();
    const sent = await expectFrame(request, { t: "agent.create", name: "Project discussion", threadUrl });
    expect(sent.area).toContain("voice calls");
    await expect(page).toHaveURL(/#\/project-discussion$/);
  });

  test("the header + opens New agent: Create stays disabled until the name and what it does are filled, the folder line follows the name, an error keeps everything typed, and success opens the new chat with the generated bird", async ({ page, request }) => {
    await open(page, "#/rvn");
    const plus = page.locator(".sidebar-head").getByRole("button", { name: "New agent" });
    await plus.click();
    const dialog = dialogOf(page);
    await expect(dialog).toBeVisible();
    const name = dialog.getByRole("textbox", { name: "Name" });
    const area = dialog.getByRole("textbox", { name: "What it does" });
    const persona = dialog.getByRole("textbox", { name: /^Character/ });
    const create = dialog.getByRole("button", { name: "Create" });
    const folder = dialog.locator(".na-folder");
    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute("placeholder", "Marketing");
    await expect(folder).toHaveText("Folder: ~/projects/marketing");
    await expect(create).toBeDisabled();

    const bird = dialog.locator(".look-stage .avatar");
    await expect(bird).toHaveAttribute("data-art", /^look-(round|tri)-[a-z]+-[a-z]+-full$/);
    await expect.poll(() => animationOf(bird.locator("svg .fig"))).toBe("mx-breathe");
    await expect(dialog.locator(".look-crest .avatar")).toHaveCount(8);

    await name.fill("!!!");
    await expect(folder).toHaveText("The name needs a letter or a digit.");
    await area.fill("Launch posts and numbers");
    await expect(create).toBeDisabled();
    await name.fill("Мой Помощник");
    await expect(folder).toHaveText("Folder: ~/projects/moy-pomoshchnik");
    await expect(create).toBeEnabled();
    await area.fill("   ");
    await expect(create).toBeDisabled();

    await fill(dialog, "Marketing", "Our launch: the landing page, the posts, the numbers after.");
    await persona.fill("Short and cheerful");
    await expect(folder).toHaveText("Folder: ~/projects/marketing");
    await dialog.getByRole("radio", { name: "Triangle" }).click();
    await dialog.getByRole("radio", { name: "Orange" }).click();
    await dialog.getByRole("radio", { name: "Fan" }).click();
    await expect(bird).toHaveAttribute("data-art", "look-tri-orange-fan-full");
    await expect(dialog.getByRole("radio", { name: "Fan" })).toHaveAttribute("aria-checked", "true");
    await expect(dialog.locator(".look-crest .avatar").first()).toHaveAttribute("data-art", "look-tri-orange-heart-avatar");

    await request.post("/__mock/config", { data: { createError: "T3 did not add the project: t3 is not running." } });
    await create.click();
    await expect(dialog.getByRole("alert")).toHaveText("T3 did not add the project: t3 is not running.");
    await expect(name).toHaveValue("Marketing");
    await expect(area).toHaveValue("Our launch: the landing page, the posts, the numbers after.");
    await expect(persona).toHaveValue("Short and cheerful");
    await expect(bird).toHaveAttribute("data-art", "look-tri-orange-fan-full");
    await expect(create).toBeEnabled();
    await shot(page, "new-agent-error");

    await request.post("/__mock/config", { data: { createMs: 1200 } });
    await create.click();
    await expect(dialog.getByRole("button", { name: "Creating…" })).toBeDisabled();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    const sent = (await frames(request)).filter((f) => f.t === "agent.create");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ name: "Marketing", look: { shape: "tri", color: "orange", crest: "fan" }, area: "Our launch: the landing page, the posts, the numbers after.", persona: "Short and cheerful" });
    expect(typeof sent[1].nonce).toBe("string");

    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/#\/marketing$/);
    await expect(page.locator(".chat-name")).toHaveText("Marketing");
    await expect(page.getByRole("textbox", { name: "Message Marketing" })).toBeFocused();
    const row = page.locator('.contact[data-agent="marketing"]');
    await expect(row.locator(".avatar")).toHaveAttribute("data-art", "look-tri-orange-fan-avatar");
    await expect.poll(() => animationOf(row.locator(".avatar svg .fig"))).toBe("none");
    await expect(page.locator(".chat-head .avatar").first()).toHaveAttribute("data-art", "look-tri-orange-fan-avatar");
    await expect(page.locator(".chat").getByText(/^Hi, I’m Marketing\./)).toBeVisible();
    await shot(page, "new-agent-created");
  });

  test("the dialog is operated by keyboard: Shuffle and arrow keys change the look, Tab reaches the fields below the fold and wraps inside the dialog, Esc closes it and returns the focus", async ({ page }) => {
    await open(page, "#/rvn");
    const plus = page.locator(".sidebar-head").getByRole("button", { name: "New agent" });
    await plus.click();
    const dialog = dialogOf(page);
    const bird = dialog.locator(".look-stage .avatar");
    const scroller = dialog.locator(".na-scroll");
    await expect(dialog).toHaveAttribute("data-below", "");
    await expect(dialog).not.toHaveAttribute("data-above", "");
    await expect.poll(() => dialog.locator(".na-foot").evaluate((el) => getComputedStyle(el, "::before").opacity)).toBe("1");

    const first = await bird.getAttribute("data-art");
    await dialog.getByRole("button", { name: "Shuffle: a random look" }).click();
    await expect(bird).not.toHaveAttribute("data-art", first ?? "");

    const colours = dialog.getByRole("radiogroup", { name: "Colour" });
    const checked = colours.getByRole("radio", { checked: true });
    await checked.focus();
    const before = await checked.getAttribute("data-look");
    await page.keyboard.press("ArrowRight");
    const after = await colours.getByRole("radio", { checked: true }).getAttribute("data-look");
    expect(after).not.toBe(before);
    await expect(colours.getByRole("radio", { checked: true })).toBeFocused();
    await expect(bird).toHaveAttribute("data-art", new RegExp(`-${after}-[a-z]+-full$`));
    const crests = dialog.getByRole("radiogroup", { name: "Crest" });
    await crests.getByRole("radio", { checked: true }).focus();
    await page.keyboard.press("End");
    await expect(crests.getByRole("radio", { name: "Tuft" })).toBeFocused();
    await expect(crests.getByRole("radio", { name: "Tuft" })).toHaveAttribute("aria-checked", "true");

    await fill(dialog, "Marketing", "Posts");
    await dialog.getByRole("textbox", { name: "Name" }).focus();
    const persona = dialog.getByRole("textbox", { name: /^Character/ });
    for (let i = 0; i < 8 && !(await persona.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(persona).toBeFocused();
    await expect(persona).toBeInViewport({ ratio: 1 });
    await expect(dialog).toHaveAttribute("data-above", "");
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Create" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.getByRole("button", { name: "Create" })).toBeFocused();

    await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(dialog).not.toHaveAttribute("data-below", "");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(plus).toBeFocused();
    expect(await page.locator(".layout").evaluate((el) => (el as HTMLElement).inert)).toBe(false);
  });

  test("the rail has a + after the last avatar that opens the dialog", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("crew.ui", JSON.stringify({ left: "rail" })));
    await open(page, "#/rvn");
    await expect(page.locator(".sidebar-head").getByRole("button", { name: "New agent" })).toHaveCount(0);
    const plus = page.locator(".contacts").getByRole("button", { name: "New agent" });
    const last = page.locator(".contacts .contact").last();
    const plusBox = await plus.boundingBox();
    const lastBox = await last.boundingBox();
    expect(plusBox && lastBox && plusBox.y >= lastBox.y + lastBox.height - 1).toBe(true);
    await plus.click();
    await expect(dialogOf(page)).toBeVisible();
    expect(await page.locator(".layout").evaluate((el) => (el as HTMLElement).inert)).toBe(true);
  });

  test("the Look card changes an agent's look: Save sends agent.look and every avatar and the call figure show the generated bird; Cancel changes nothing; a refusal is a toast", async ({ page, request }) => {
    await open(page, "#/rvn");
    const panel = page.getByRole("complementary", { name: "Sub-agents panel" });
    const card = panel.locator(".look-card");
    await expect(card.locator(".look-card-main")).toHaveText("Original art");
    await expect(card.locator(".avatar")).toHaveAttribute("data-art", "rvn-avatar");

    await card.getByRole("button", { name: "Change the look of RVN" }).click();
    const form = panel.getByRole("form", { name: "Look of RVN" });
    await form.getByRole("radio", { name: "Round" }).click();
    await form.getByRole("button", { name: "Cancel" }).click();
    await expect(form).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Change the look of RVN" })).toBeFocused();
    expect((await frames(request)).filter((f) => f.t === "agent.look")).toHaveLength(0);

    await card.getByRole("button", { name: "Change the look of RVN" }).click();
    await form.getByRole("radio", { name: "Round" }).click();
    await form.getByRole("radio", { name: "Pink" }).click();
    await form.getByRole("radio", { name: "Pixel heart" }).click();
    await expect(form.locator(".look-stage .avatar")).toHaveAttribute("data-art", "look-round-pink-heart-full");
    await request.post("/__mock/config", { data: { lookError: "Pick a look." } });
    await form.getByRole("button", { name: "Save" }).click();
    await expect(page.locator(".toast")).toHaveText("Pick a look.");
    await expect(form.getByRole("button", { name: "Save" })).toBeEnabled();
    await shot(page, "new-agent-look-form");
    await form.getByRole("button", { name: "Save" }).click();
    const frame = await expectFrame(request, { t: "agent.look", agentId: "rvn" });
    expect(frame.look).toEqual({ shape: "round", color: "pink", crest: "heart" });
    await expect(form).toHaveCount(0);
    await expect(card.locator(".look-card-main")).toHaveText("Round · Pink · Pixel heart");
    await expect(page.locator('.contact[data-agent="rvn"] .avatar')).toHaveAttribute("data-art", "look-round-pink-heart-avatar");
    await expect(page.locator(".chat-head .avatar").first()).toHaveAttribute("data-art", "look-round-pink-heart-avatar");
    await expect(card.locator(".avatar")).toHaveAttribute("data-art", "look-round-pink-heart-avatar");

    await card.getByRole("button", { name: "Change the look of RVN" }).click();
    await expect(form.getByRole("radio", { name: "Pink" })).toHaveAttribute("aria-checked", "true");
    await form.getByRole("button", { name: "Cancel" }).click();

    await page.getByRole("button", { name: "Call RVN" }).click();
    const stage = page.getByRole("dialog", { name: "Call with RVN" });
    const figure = stage.locator(".call-avatar");
    await expect(figure).toHaveAttribute("data-art", "look-round-pink-heart-full");
    await expect(figure.locator("svg")).toHaveAttribute("data-crest", "heart");
    await expect(figure.locator("svg")).toHaveAttribute("data-state", /^(idle|listening|thinking|speaking)$/);
    await expect.poll(() => animationOf(figure.locator("svg .crest"))).toBe("mx-beat");
    await page.getByRole("button", { name: "End call" }).first().click();
    await expect(stage).toHaveCount(0);
  });

  test("Archive agent asks first; Cancel keeps it, Archive removes it and its chat; a refusal is a toast; New agent → Archived restores it with its chat, also on a page that connected while it was archived", async ({ page, request, browser }) => {
    await open(page, "#/rvn");
    const panel = page.getByRole("complementary", { name: "Sub-agents panel" });
    const archive = panel.getByRole("button", { name: "Archive agent" });
    await expect(panel.locator(".panel-foot > *").last()).toHaveClass(/archive-agent/);

    await archive.click();
    const confirm = page.getByRole("alertdialog", { name: "Archive RVN?" });
    await expect(confirm).toBeVisible();
    await expect(confirm.locator(".confirm-text")).toHaveText("Its chat, memory, project folder and T3 project stay. You can bring it back from New agent → Archived.");
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(archive).toBeFocused();
    expect((await frames(request)).filter((f) => f.t === "agent.archive")).toHaveLength(0);

    await request.post("/__mock/config", { data: { archiveError: "End the call with RVN first." } });
    await archive.click();
    await confirm.getByRole("button", { name: "Archive" }).click();
    await expect(page.locator(".toast")).toHaveText("End the call with RVN first.");
    await expect(confirm).toHaveCount(0);
    await expect(page.locator('.contact[data-agent="rvn"]')).toBeVisible();

    await archive.click();
    await expect(confirm).toBeVisible();
    await shot(page, "new-agent-archive-confirm");
    await confirm.getByRole("button", { name: "Archive" }).click();
    await expectFrame(request, { t: "agent.archive", agentId: "rvn" });
    await expect(confirm).toHaveCount(0);
    await expect(page.locator('.contact[data-agent="rvn"]')).toHaveCount(0);
    await expect(page).not.toHaveURL(/#\/rvn/);
    await expect(page.locator(".chat-name")).not.toHaveText("RVN");

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const other = await context.newPage();
    try {
      await open(other, "#/heartbit");
      await expect(other.locator('.contact[data-agent="rvn"]')).toHaveCount(0);

      await page.locator(".sidebar-head").getByRole("button", { name: "New agent" }).click();
      const dialog = dialogOf(page);
      const archived = dialog.getByRole("region", { name: "Archived" });
      const row = archived.locator('[data-archived="rvn"]');
      await expect(row.locator(".na-archived-name")).toHaveText("RVN");
      await expect(row.locator(".na-archived-when")).toHaveText("archived today");
      await expect(row.locator(".avatar")).toHaveAttribute("data-art", "rvn-avatar");
      await shot(page, "new-agent-archived");
      await row.getByRole("button", { name: "Restore RVN" }).click();
      await expectFrame(request, { t: "agent.restore", agentId: "rvn" });
      await expect(page.locator(".toast", { hasText: "RVN is back in the list." })).toBeVisible();
      await expect(archived).toHaveCount(0);
      await expect(page.locator('.contact[data-agent="rvn"]')).toBeVisible();

      await expect(other.locator('.contact[data-agent="rvn"]')).toBeVisible();
      await other.locator('.contact[data-agent="rvn"]').click();
      await expect(other.locator(".chat").getByText("Черновик письма лежит в почте, отправку оставил тебе.")).toBeVisible();
      await expect(other.locator(".conn")).toHaveAttribute("data-conn", "open");
    } finally {
      await context.close();
    }
  });
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`phone ${scheme}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: scheme, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    test("the + at the top of the list opens New agent full screen; Create opens the new chat; its agent page has the Look card and Archive agent, which returns to the list", async ({ page, request }) => {
      await open(page);
      await page.locator(".phone-top").getByRole("button", { name: "New agent" }).tap();
      const dialog = dialogOf(page);
      await expect(dialog).toBeVisible();
      const box = await dialog.boundingBox();
      expect(Math.round(box?.width ?? 0)).toBe(390);
      expect(Math.round(box?.height ?? 0)).toBe(844);
      await expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
      await fill(dialog, "Marketing", "Launch posts");
      await dialog.getByRole("radio", { name: "Round" }).tap();
      await dialog.getByRole("radio", { name: "Violet" }).tap();
      await dialog.getByRole("radio", { name: "Gear" }).tap();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await shot(page, `phone-${scheme}-new-agent`);
      await dialog.getByRole("button", { name: "Create" }).tap();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(".chat-name")).toHaveText("Marketing");
      await expect(page.locator(".chat-head .avatar").first()).toHaveAttribute("data-art", "look-round-violet-gear-avatar");

      await page.getByRole("button", { name: /^About Marketing/ }).tap();
      const info = page.getByRole("region", { name: "Marketing: details" });
      await expect(info.locator(".look-card .look-card-main")).toHaveText("Round · Violet · Gear");
      await info.getByRole("button", { name: "Change the look of Marketing" }).tap();
      const form = info.getByRole("form", { name: "Look of Marketing" });
      await form.getByRole("radio", { name: "Teal" }).tap();
      const formBox = await form.boundingBox();
      const crestsBox = await form.getByRole("radiogroup", { name: "Crest" }).boundingBox();
      expect((crestsBox?.width ?? 0) / (formBox?.width ?? 1)).toBeGreaterThan(0.85);
      await form.getByRole("button", { name: "Save" }).tap();
      await expectFrame(request, { t: "agent.look", agentId: "marketing" });
      await expect(info.locator(".look-card .look-card-main")).toHaveText("Round · Teal · Gear");

      const archive = info.getByRole("button", { name: "Archive agent" });
      await archive.scrollIntoViewIfNeeded();
      await shot(page, `phone-${scheme}-agent-page`);
      await archive.tap();
      await page.getByRole("alertdialog", { name: "Archive Marketing?" }).getByRole("button", { name: "Archive" }).tap();
      await expectFrame(request, { t: "agent.archive", agentId: "marketing" });
      await expect(page.locator(".info")).toHaveCount(0);
      await expect(page.locator(".chat")).toHaveCount(0);
      await expect(page.locator('.contact[data-agent="marketing"]')).toHaveCount(0);
      await expect(page).not.toHaveURL(/marketing/);
    });
  });
}
