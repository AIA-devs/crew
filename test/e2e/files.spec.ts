import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { open, shot, trackPage } from "./helpers.ts";

trackPage(test);

const REPORT = [
  "Done. The notes are in ~/notes.md and the build log is `~/log.txt:150`.",
  "",
  "Also attached: ~/pic.png, ~/clip.mp3 and ~/data.bin.",
  "",
  "I didn't touch ~/.env, and ~/missing.md is gone."
].join("\n");

async function postReport(request: APIRequestContext): Promise<number> {
  const res = await request.post("/__mock/message", { data: { agentId: "recapp", role: "agent", kind: "text", body: { text: REPORT, via: "text" } } });
  return ((await res.json()) as { id: number }).id;
}

async function report(page: Page, request: APIRequestContext, phone = false): Promise<Locator> {
  const id = await postReport(request);
  if (phone) {
    await open(page);
    await page.locator('.contact[data-agent="recapp"]').click();
  } else {
    await open(page, "#/recapp");
  }
  const bubble = page.locator(`[data-message="${id}"]`);
  await expect(bubble).toBeVisible();
  return bubble;
}

function link(bubble: Locator, text: string): Locator {
  return bubble.locator("a.file-link", { hasText: text });
}

async function lineOffset(page: Page): Promise<number> {
  return page.locator(".fv-line.is-target").evaluate((row) => {
    const box = row.closest(".fv-body") as HTMLElement;
    const r = row.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    return Math.abs(r.top + r.height / 2 - (b.top + b.height / 2));
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 820 } });

  test("messages without paths render as before", async ({ page }) => {
    await open(page, "#/rvn");
    const messages = page.locator(".messages");
    await expect(messages.locator(".bubble-agent").first()).toBeVisible();
    await expect(messages.locator(".file-link")).toHaveCount(0);
    await expect(messages.locator("code", { hasText: "reports/export.ts" })).toHaveCount(1);
    await expect(messages.locator("a code")).toHaveCount(0);
    await expect(messages.getByRole("link", { name: "в T3" })).toHaveAttribute("href", "https://app.t3.codes/threads/env-mock/t-rvn-1");
    await page.locator('.contact[data-agent="heartbit"]').click();
    await expect(page.locator(".messages .md-pre")).toContainText("error: No profiles for 'app.heartbit' were found");
    await expect(page.locator(".messages .file-link")).toHaveCount(0);
  });

  test("paths in an agent message are links to the raw file", async ({ page, request }) => {
    const bubble = await report(page, request);
    await expect(bubble.locator("a.file-link")).toHaveCount(7);
    await expect(link(bubble, "~/notes.md")).toHaveAttribute("href", "/api/fs/raw?path=~%2Fnotes.md");
    await expect(link(bubble, "~/notes.md")).toHaveAttribute("target", "_blank");
    await expect(bubble.locator("a.file-link.is-code code")).toHaveText("~/log.txt:150");
    await expect(bubble.locator("a.file-link.is-code")).toHaveAttribute("href", "/api/fs/raw?path=~%2Flog.txt");
    await expect(page.locator(".fv")).toHaveCount(0);
    await shot(page, "files-desktop-light-message");
  });

  test("a Markdown file opens formatted, follows its links with a way back, and closes with Esc or a click outside", async ({ page, request, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const bubble = await report(page, request);
    const notes = link(bubble, "~/notes.md");
    await notes.click();
    const viewer = page.locator(".fv");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator(".fv-name")).toHaveText("notes.md");
    await expect(viewer.locator(".fv-path")).toHaveText("~/notes.md");
    const doc = viewer.locator(".fv-md");
    await expect(doc.getByRole("heading", { level: 1, name: "Release notes" })).toBeVisible();
    await expect(doc.getByRole("heading", { level: 2, name: "What changed" })).toBeVisible();
    await expect(doc.locator("ul > li")).toHaveCount(3);
    await expect(doc.locator("table th")).toHaveText(["File", "Kind", "Size"]);
    await expect(doc.locator(".md-pre")).toContainText("tail -n 20 ~/log.txt");
    await expect(doc.locator(".md-pre .file-link")).toHaveCount(0);
    await expect(doc.locator("a.file-link", { hasText: "~/log.txt:150" })).toHaveAttribute("href", "/api/fs/raw?path=~%2Flog.txt");
    await expect(viewer.getByRole("link", { name: "Download" })).toHaveAttribute("href", "/api/fs/raw?path=~%2Fnotes.md&download=1");
    await expect(viewer.getByRole("button", { name: "Close" })).toBeFocused();
    await shot(page, "files-desktop-light-markdown");

    await viewer.getByRole("button", { name: "Copy path" }).click();
    await expect(page.locator(".toast", { hasText: "Path copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("~/notes.md");

    await expect(viewer.getByRole("button", { name: "Back" })).toHaveCount(0);
    await doc.getByRole("link", { name: "the other note" }).click();
    await expect(viewer.locator(".fv-name")).toHaveText("other.md");
    await expect(viewer.locator(".fv-md").getByRole("heading", { level: 1 })).toHaveText("The other note");
    await viewer.getByRole("button", { name: "Back" }).click();
    await expect(viewer.locator(".fv-name")).toHaveText("notes.md");
    await expect(viewer.locator(".fv-md").getByRole("heading", { level: 1 })).toHaveText("Release notes");
    await expect(viewer.getByRole("button", { name: "Back" })).toHaveCount(0);

    await viewer.locator(".fv-md").getByRole("link", { name: "the other note" }).click();
    await expect(viewer.locator(".fv-name")).toHaveText("other.md");
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(notes).toBeFocused();

    await notes.click();
    await expect(viewer.locator(".fv-name")).toHaveText("notes.md");
    await page.mouse.click(40, 400);
    await expect(viewer).toHaveCount(0);
  });

  test("a text file shows line numbers and a line link scrolls to that line and highlights it", async ({ page, request }) => {
    const bubble = await report(page, request);
    await bubble.locator("a.file-link.is-code").click();
    const viewer = page.locator(".fv");
    await expect(viewer.locator(".fv-name")).toHaveText("log.txt");
    await expect(viewer.locator(".fv-line")).toHaveCount(240);
    const target = viewer.locator(".fv-line.is-target");
    await expect(target).toHaveCount(1);
    await expect(target).toContainText("build step 150:");
    await expect(target).toBeInViewport();
    expect(await lineOffset(page)).toBeLessThan(30);
    await expect(viewer.locator(".fv-gutter")).toContainText("150");
    const wide = await viewer.locator(".fv-body").evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(wide).toBe(true);
    await shot(page, "files-desktop-light-text");
  });

  test("pictures, audio and other files; refusals show their reason", async ({ page, request }) => {
    const bubble = await report(page, request);
    const viewer = page.locator(".fv");

    await link(bubble, "~/pic.png").click();
    const img = viewer.locator("img.fv-img");
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute("src", /^\/api\/fs\/raw\?path=.*pic\.png$/);
    await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(96);
    await img.click();
    await expect(page.locator(".lightbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".lightbox")).toHaveCount(0);
    await expect(viewer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);

    await link(bubble, "~/clip.mp3").click();
    const audio = viewer.locator("audio.fv-audio");
    await expect(audio).toHaveAttribute("src", /^\/api\/fs\/raw\?path=.*clip\.mp3$/);
    await expect(audio).toHaveAttribute("controls", "");
    await expect(viewer.locator(".fv-card-title")).toHaveText("clip.mp3");
    await page.keyboard.press("Escape");

    await link(bubble, "~/data.bin").click();
    await expect(viewer.locator(".fv-card-title")).toHaveText("data.bin");
    await expect(viewer.locator(".fv-card")).toContainText("2 KB · application/octet-stream");
    await expect(viewer.locator("a.fv-download")).toHaveAttribute("href", /download=1$/);
    await page.keyboard.press("Escape");

    await link(bubble, "~/.env").click();
    await expect(viewer.getByRole("alert")).toContainText("Crew doesn’t open this file");
    await expect(viewer.locator(".fv-card-path")).toHaveText("~/.env");
    await expect(viewer.getByRole("link", { name: "Download" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await link(bubble, "~/missing.md").click();
    await expect(viewer.getByRole("alert")).toContainText("There is no such file on the server.");
    await expect(viewer.locator(".fv-card-path")).toHaveText("~/missing.md");
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
  });

  test("a modifier click opens the raw file in a new tab, and a path in a notice opens the viewer", async ({ page, request, context }) => {
    const bubble = await report(page, request);
    const [tab] = await Promise.all([context.waitForEvent("page"), link(bubble, "~/notes.md").click({ modifiers: ["ControlOrMeta"] })]);
    await tab.waitForLoadState();
    expect(tab.url()).toContain("/api/fs/raw?path=~%2Fnotes.md");
    await expect(tab.locator("body")).toContainText("# Release notes");
    await tab.close();
    await expect(page.locator(".fv")).toHaveCount(0);

    await request.post("/__mock/message", { data: { agentId: "recapp", role: "system", kind: "notice", body: { text: "Report saved to ~/other.md." } } });
    const notice = page.locator(".notice", { hasText: "Report saved to" });
    await expect(notice.locator("a.file-link")).toHaveText("~/other.md");
    await notice.locator("a.file-link").click();
    await expect(page.locator(".fv .fv-name")).toHaveText("other.md");
  });
});

test.describe("desktop dark", () => {
  test.use({ viewport: { width: 1280, height: 820 }, colorScheme: "dark" });

  test("the viewer in the dark theme", async ({ page, request }) => {
    const bubble = await report(page, request);
    await shot(page, "files-desktop-dark-message");
    await link(bubble, "~/notes.md").click();
    await expect(page.locator(".fv-md h1")).toBeVisible();
    await shot(page, "files-desktop-dark-markdown");
    await page.keyboard.press("Escape");
    await bubble.locator("a.file-link.is-code").click();
    await expect(page.locator(".fv-line.is-target")).toBeInViewport();
    await shot(page, "files-desktop-dark-text");
  });
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`phone ${scheme}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: scheme, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    test("the viewer covers the screen without sideways page scroll", async ({ page, request }) => {
      const bubble = await report(page, request, true);
      await link(bubble, "~/notes.md").tap();
      const panel = page.locator(".fv-panel");
      await expect(panel.locator(".fv-md h1")).toBeVisible();
      const box = await panel.boundingBox();
      expect(box?.x).toBe(0);
      expect(box?.width).toBe(390);
      await expect(panel.getByRole("button", { name: "Copy path" })).toBeInViewport({ ratio: 1 });
      await expect(panel.getByRole("link", { name: "Download" })).toBeInViewport({ ratio: 1 });
      await expect(panel.getByRole("button", { name: "Close" })).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await shot(page, `files-phone-${scheme}-markdown`);
      await panel.getByRole("button", { name: "Close" }).tap();
      await expect(panel).toHaveCount(0);

      await bubble.locator("a.file-link.is-code").tap();
      await expect(page.locator(".fv-line.is-target")).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await shot(page, `files-phone-${scheme}-text`);
    });
  });
}
