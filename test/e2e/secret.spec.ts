import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { expectFrame, frames, goOnline, notes, open, shot, stubNotifications, trackPage } from "./helpers.ts";

trackPage(test);

const SECRET = "test-secret-123";

type Ask = { label?: string; reason?: string; url?: string; placeholder?: string; delivery?: "file" | "ref"; from?: { kind: string; title?: string }; status?: string };

async function ask(request: APIRequestContext, agentId: string, data: Ask = {}): Promise<number> {
  const res = await request.post("/__mock/secret", { data: { agentId, ...data } });
  return ((await res.json()) as { id: number }).id;
}

function cardOf(page: Page, id: number): Locator {
  return page.locator(`[data-secret="${id}"]`);
}

async function stored(page: Page, value: string): Promise<string[]> {
  return page.evaluate((v) => {
    const hits: string[] = [];
    for (const [name, store] of [
      ["local", localStorage],
      ["session", sessionStorage]
    ] as const) {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i) ?? "";
        if (key.includes(v) || (store.getItem(key) ?? "").includes(v)) hits.push(`${name}:${key}`);
      }
    }
    if (document.documentElement.outerHTML.includes(v)) hits.push("dom");
    return hits;
  }, value);
}

async function droppedPaste(page: Page, text: string): Promise<void> {
  await page.evaluate((value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 820 } });

  test("a pending secret card shows who asks, the label, the reason, the link and a masked field", async ({ page, request }) => {
    await open(page, "#/recapp");
    const id = await ask(request, "recapp", { url: "https://platform.openai.com/api-keys", from: { kind: "sub-agent", title: "Reports migration" } });
    const card = cardOf(page, id);
    await expect(card).toBeVisible();
    await expect(card.locator(".qcard-kind")).toHaveText("Secret");
    await expect(card.locator(".qcard-task")).toHaveText("Sub-agent · Reports migration");
    await expect(card.locator(".scard-label")).toHaveText("OpenAI API key");
    await expect(card.locator(".qcard-context")).toHaveText("The reports sub-agent needs it to call the OpenAI API for the November summary.");
    await expect(card.locator(".qcard-context strong")).toHaveText("OpenAI API");
    const link = card.getByRole("link", { name: "Open platform.openai.com" });
    await expect(link).toHaveAttribute("href", "https://platform.openai.com/api-keys");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(card).toContainText("Kept out of chat, in a private file this agent’s commands can read for 24 hours");
    await expect(card).not.toContainText("Enter it on Crew’s web page");
    const field = card.getByLabel("OpenAI API key", { exact: true });
    await expect(field).toHaveAttribute("type", "text");
    expect(await field.evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-text-security"))).toBe("disc");
    await expect(card.locator("form, input[type=password]")).toHaveCount(0);
    await expect(field).toHaveAttribute("autocomplete", "off");
    await expect(field).toHaveAttribute("spellcheck", "false");
    await expect(field).toHaveAttribute("placeholder", "Paste the secret");
    expect(await field.getAttribute("name")).not.toMatch(/password/i);
    const save = card.getByRole("button", { name: "Save securely" });
    await expect(save).toBeDisabled();
    await expect(card.getByRole("button", { name: "Decline" })).toBeEnabled();
    await expect(page.locator('[data-agent="recapp"] .contact-preview-text')).toHaveText("Needs a secret: OpenAI API key");
    await expect(page.locator('[data-agent="recapp"] .badge')).toHaveText("1");
    await shot(page, "secret-pending-light");
    await field.fill("   ");
    await expect(save).toBeDisabled();
  });

  test("Save securely sends the value once over the socket, clears the field and collapses the card to “Saved securely”", async ({ page, request }) => {
    await open(page, "#/recapp");
    await request.post("/__mock/config", { data: { secretSettleMs: 1200 } });
    const id = await ask(request, "recapp");
    const card = cardOf(page, id);
    const field = card.getByLabel("OpenAI API key", { exact: true });
    const save = card.getByRole("button", { name: "Save securely" });
    await expect(save).toBeDisabled();
    await field.fill("   ");
    await expect(save).toBeDisabled();
    await field.fill(SECRET);
    await expect(save).toBeEnabled();
    await save.click();
    await expect(card.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await expect(field).toHaveValue("");
    const frame = await expectFrame(request, { t: "secret.answer", messageId: id });
    expect(frame).toMatchObject({ agentId: "recapp", answer: "save", secretLength: SECRET.length });
    expect(typeof frame.nonce).toBe("string");
    expect(frame).not.toHaveProperty("secret");

    await expect(card).toHaveAttribute("data-status", "saved");
    await expect(card.locator(".scard-done .qans-text")).toHaveText("OpenAI API key · Saved securely and kept private");
    await expect(card.locator("input")).toHaveCount(0);
    await expect(card.locator(".qfull")).toHaveCount(0);
    await expect(page.locator('[data-agent="recapp"] .contact-preview-text')).toHaveText("OpenAI API key · Saved securely and kept private");
    const all = await frames(request);
    expect(all.filter((f) => f.t === "secret.answer")).toHaveLength(1);
    expect(JSON.stringify(all)).not.toContain(SECRET);
    expect(await stored(page, SECRET)).toEqual([]);
    await shot(page, "secret-saved-light");
  });

  test("Decline answers without a value; a request T3 ended collapses to “Request ended”", async ({ page, request }) => {
    await open(page, "#/recapp");
    const id = await ask(request, "recapp", { label: "App Store Connect key", delivery: "ref", from: { kind: "linked", title: "hb-12 · Pricing screen" } });
    const card = cardOf(page, id);
    await expect(card.locator(".qcard-task")).toHaveText("Linked thread · hb-12 · Pricing screen");
    await expect(card).toContainText("Stored securely, never shown to the agent");
    await expect(card.getByRole("link")).toHaveCount(0);
    await card.getByRole("button", { name: "Decline" }).click();
    const frame = await expectFrame(request, { t: "secret.answer", messageId: id });
    expect(frame).toMatchObject({ agentId: "recapp", answer: "decline" });
    expect(frame).not.toHaveProperty("secretLength");
    await expect(card).toHaveAttribute("data-status", "declined");
    await expect(card.locator(".scard-done .qans-text")).toHaveText("App Store Connect key · Declined");
    await expect(card.locator(".scard-done .qans-time")).toHaveText(/^\d\d:\d\d$/);

    const other = await ask(request, "recapp", { label: "Signing key (.p8)" });
    await expect(cardOf(page, other).getByLabel("Signing key (.p8)", { exact: true })).toBeVisible();
    await request.post("/__mock/secret-status", { data: { messageId: other, status: "cancelled" } });
    await expect(cardOf(page, other).locator(".scard-done .qans-text")).toHaveText("Signing key (.p8) · Request ended");
    expect((await frames(request)).filter((f) => f.t === "secret.answer")).toHaveLength(1);
  });

  test("a refusal shows its reason and keeps the card open", async ({ page, request }) => {
    await open(page, "#/recapp");
    await request.post("/__mock/config", { data: { secretError: "This secret request was already answered." } });
    const id = await ask(request, "recapp");
    const card = cardOf(page, id);
    const field = card.getByLabel("OpenAI API key", { exact: true });
    await field.fill(SECRET);
    await field.press("Enter");
    await expect(card.getByRole("alert")).toHaveText("This secret request was already answered.");
    await expect(card).toHaveAttribute("data-status", "pending");
    await expect(field).toBeEnabled();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(SECRET);
    await expect(card.getByRole("button", { name: "Save securely" })).toBeEnabled();
    await shot(page, "secret-error-light");

    await request.post("/__mock/config", { data: { secretError: "" } });
    await card.getByRole("button", { name: "Save securely" }).click();
    await expect(card).toHaveAttribute("data-status", "saved");
    expect((await frames(request)).filter((f) => f.t === "secret.answer")).toHaveLength(2);
    expect(await stored(page, SECRET)).toEqual([]);
  });

  test("offline the card says it can be saved when the connection is back and sends nothing", async ({ page, request }) => {
    await open(page, "#/recapp");
    const id = await ask(request, "recapp");
    const card = cardOf(page, id);
    const field = card.getByLabel("OpenAI API key", { exact: true });
    await field.fill(SECRET);
    await request.post("/__mock/offline", { data: { on: true } });
    await expect(page.locator(".conn")).not.toHaveAttribute("data-conn", "open");
    await expect(card).toContainText("You can save it when the connection is back.");
    await expect(card.getByRole("button", { name: "Save securely" })).toBeDisabled();
    await field.press("Enter");
    await request.post("/__mock/offline", { data: { on: false } });
    await goOnline(page);
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 15_000 });
    await expect(card.getByRole("button", { name: "Save securely" })).toBeEnabled();
    await page.waitForTimeout(400);
    expect((await frames(request)).filter((f) => f.t === "secret.answer")).toHaveLength(0);
    expect(await stored(page, SECRET)).toEqual([]);
  });

  test("a paste into the secret field lands there, not in the message box", async ({ page, context, request }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page, "#/recapp");
    const id = await ask(request, "recapp");
    const card = cardOf(page, id);
    const field = card.getByLabel("OpenAI API key", { exact: true });
    const composer = page.getByRole("textbox", { name: "Message RECAPP" });
    await field.click();
    await droppedPaste(page, SECRET);
    await expect(field).toHaveValue(SECRET);
    await expect(field).toBeFocused();
    await expect(composer).toHaveValue("");
    await field.fill("");
    await page.evaluate((v) => navigator.clipboard.writeText(v), SECRET);
    await page.keyboard.press("ControlOrMeta+V");
    await expect(field).toHaveValue(SECRET);
    await expect(composer).toHaveValue("");
    await card.getByRole("button", { name: "Save securely" }).click();
    const frame = await expectFrame(request, { t: "secret.answer", messageId: id });
    expect(frame.secretLength).toBe(SECRET.length);
    await expect(card).toHaveAttribute("data-status", "saved");
    const all = await frames(request);
    expect(all.filter((f) => f.t === "diag")).toEqual([]);
    expect(JSON.stringify(all)).not.toContain(SECRET);
  });

  test("a paste made outside any field while a secret card waits goes into the secret field, never into the message box", async ({ page, context, request }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page, "#/recapp");
    const id = await ask(request, "recapp", { url: "https://platform.openai.com/api-keys" });
    const card = cardOf(page, id);
    const field = card.getByLabel("OpenAI API key", { exact: true });
    const composer = page.getByRole("textbox", { name: "Message RECAPP" });
    await card.getByRole("link", { name: "Open platform.openai.com" }).focus();
    await droppedPaste(page, SECRET);
    await expect(field).toHaveValue(SECRET);
    await expect(field).toBeFocused();
    await expect(composer).toHaveValue("");
    await field.fill("");
    await page.locator(".chat-name").click();
    await page.evaluate((v) => navigator.clipboard.writeText(v), SECRET);
    await page.keyboard.press("ControlOrMeta+V");
    await expect(field).toHaveValue(SECRET);
    await expect(composer).toHaveValue("");
    const second = await ask(request, "recapp", { label: "Second key" });
    await expect(cardOf(page, second)).toBeVisible();
    await field.fill("");
    await page.locator(".chat-name").click();
    await droppedPaste(page, SECRET);
    await expect(field).toHaveValue("");
    await expect(cardOf(page, second).getByLabel("Second key", { exact: true })).toHaveValue("");
    await expect(composer).toHaveValue("");
  });

  test("no typing indicator while a secret card waits, even when the agent reports working", async ({ page, request }) => {
    await open(page, "#/recapp");
    await request.post("/__mock/agent", { data: { id: "recapp", status: "working", activity: { kind: "thinking", at: new Date().toISOString() } } });
    await request.post("/__mock/message", { data: { agentId: "recapp", role: "andrei", kind: "text", body: { text: "Подключи OpenAI к отчётам", via: "text" } } });
    await expect(page.locator(".typing-row")).toBeVisible();
    const id = await ask(request, "recapp");
    await expect(cardOf(page, id)).toBeVisible();
    await expect(page.locator(".typing-row")).toHaveCount(0);
    await request.post("/__mock/agent", { data: { id: "recapp", status: "working" } });
    await page.waitForTimeout(400);
    await expect(page.locator(".typing-row")).toHaveCount(0);
    await cardOf(page, id).getByLabel("OpenAI API key", { exact: true }).fill(SECRET);
    await cardOf(page, id).getByRole("button", { name: "Save securely" }).click();
    await expect(cardOf(page, id)).toHaveAttribute("data-status", "saved");
    await expect(page.locator(".typing-row")).toBeVisible();
  });

  test("a sub-agent waiting in T3 shows “needs you”; a new secret card notifies with its label", async ({ page, request }) => {
    await stubNotifications(page);
    await open(page, "#/heartbit");
    const subs = [
      { id: "t-hb-1", title: "Экран онбординга", state: "active", runStatus: "running", activity: "Жду ключ в T3", activityAt: new Date().toISOString(), link: "https://app.t3.codes/threads/env-mock/t-hb-1", branch: null, waiting: "secret" },
      { id: "t-hb-2", title: "Пуш-уведомления iOS", state: "active", runStatus: "running", activity: "Собираю", activityAt: new Date().toISOString(), link: "https://app.t3.codes/threads/env-mock/t-hb-2", branch: null }
    ];
    await request.post("/__mock/agent", { data: { id: "heartbit", subagents: subs } });
    const row = page.locator('.right [data-sub="t-hb-1"]');
    await expect(row).toHaveClass(/sub-wait/);
    await expect(row.locator(".sub-meta")).toContainText("needs you");
    await expect(page.locator('.right [data-sub="t-hb-2"]')).toHaveClass(/sub-run/);
    await expect(page.locator(".right .subs li").first()).toContainText("Экран онбординга");

    await ask(request, "rvn", { label: "Stripe restricted key" });
    await expect.poll(async () => (await notes(page)).filter((n) => n.title === "RVN").length).toBe(1);
    const note = (await notes(page)).find((n) => n.title === "RVN");
    expect(note?.body).toBe("Needs a secret: Stripe restricted key");
    expect(note?.tag).toBe("crew-rvn");
    await expect(page.locator('[data-agent="rvn"] .contact-preview-text')).toHaveText("Needs a secret: Stripe restricted key");
  });
});

test.describe("desktop dark", () => {
  test.use({ viewport: { width: 1280, height: 820 }, colorScheme: "dark" });

  test("the pending and saved card in dark", async ({ page, request }) => {
    await open(page, "#/recapp");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const id = await ask(request, "recapp", { url: "https://appstoreconnect.apple.com/access/integrations/api", label: "App Store Connect API key (.p8)", from: { kind: "sub-agent", title: "TestFlight release" } });
    const card = cardOf(page, id);
    await card.getByLabel("App Store Connect API key (.p8)", { exact: true }).fill(SECRET);
    await shot(page, "secret-pending-dark");
    await card.getByRole("button", { name: "Save securely" }).click();
    await expect(card).toHaveAttribute("data-status", "saved");
    await expect(card.locator(".qfull")).toHaveCount(0);
    await shot(page, "secret-saved-dark");
  });
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`phone ${scheme}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: scheme, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    test("the secret card fits the phone screen", async ({ page, request }) => {
      await open(page);
      await expect(page.getByRole("button", { name: "2 open questions" })).toBeVisible();
      const waiting = await ask(request, "life", { label: "Bank token" });
      await expect(page.getByRole("button", { name: "3 waiting for you" })).toBeVisible();
      expect(waiting).toBeGreaterThan(0);
      await page.locator('[data-agent="recapp"]').click();
      await expect(page.locator(".chat-name")).toHaveText("RECAPP");
      const id = await ask(request, "recapp", { url: "https://platform.openai.com/api-keys", from: { kind: "sub-agent", title: "Reports migration" } });
      const card = cardOf(page, id);
      await expect(card).toBeVisible();
      const save = card.getByRole("button", { name: "Save securely" });
      await save.scrollIntoViewIfNeeded();
      const box = await save.boundingBox();
      expect(box && box.width).toBeGreaterThan(180);
      const cardBox = await card.boundingBox();
      expect(cardBox && cardBox.x + cardBox.width).toBeLessThanOrEqual(390);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await shot(page, `secret-phone-${scheme}`);
      await card.getByLabel("OpenAI API key", { exact: true }).fill(SECRET);
      await save.tap();
      await expect(card).toHaveAttribute("data-status", "saved");
      await expect(card.locator(".qfull")).toHaveCount(0);
      await shot(page, `secret-phone-${scheme}-saved`);
    });
  });
}
