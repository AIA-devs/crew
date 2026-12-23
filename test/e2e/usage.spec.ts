import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { expectFrame, open, shot, trackPage } from "./helpers.ts";

trackPage(test);

const NOW = "2026-12-02T15:00:00+01:00";

type Severity = "normal" | "warning" | "critical";
type Limit = { label: string; usedPercent: number; resetsAt: string | null; severity: Severity };
type Meter = {
  id: "claude" | "elevenlabs";
  name: string;
  leftPercent: number;
  severity: Severity;
  resetsAt: string | null;
  spent24h: number | null;
  spentSince: string | null;
  pace: boolean;
  limits: Limit[];
  detail: string | null;
  checkedAt: string;
  error: string | null;
};

function claude(over: Partial<Meter> = {}): Meter {
  return {
    id: "claude",
    name: "Claude",
    leftPercent: 81,
    severity: "normal",
    resetsAt: "2026-12-03T11:00:00+01:00",
    spent24h: 19.2,
    spentSince: null,
    pace: false,
    limits: [
      { label: "Session (5 h)", usedPercent: 12.5, resetsAt: "2026-12-02T18:00:00+01:00", severity: "normal" },
      { label: "Week, all models", usedPercent: 19, resetsAt: "2026-12-03T11:00:00+01:00", severity: "normal" },
      { label: "Week, Fable only", usedPercent: 6.4, resetsAt: "2026-12-05T11:00:00+01:00", severity: "normal" }
    ],
    detail: null,
    checkedAt: "2026-12-02T14:58:00+01:00",
    error: null,
    ...over
  };
}

function eleven(over: Partial<Meter> = {}): Meter {
  return {
    id: "elevenlabs",
    name: "ElevenLabs",
    leftPercent: 52.9,
    severity: "normal",
    resetsAt: "2027-01-02T00:00:00+01:00",
    spent24h: 6.3,
    spentSince: null,
    pace: false,
    limits: [{ label: "Month", usedPercent: 47.1, resetsAt: "2027-01-02T00:00:00+01:00", severity: "normal" }],
    detail: "62,061 of 131,840 credits used",
    checkedAt: "2026-12-02T14:56:00+01:00",
    error: null,
    ...over
  };
}

async function setUsage(request: APIRequestContext, data: Record<string, unknown>): Promise<{ refreshes: number }> {
  return (await request.post("/__mock/usage", { data })).json();
}

async function refreshes(request: APIRequestContext): Promise<number> {
  return (await setUsage(request, {})).refreshes;
}

async function cssColor(page: Page, value: string): Promise<string> {
  return page.evaluate((v) => {
    const probe = document.createElement("span");
    probe.style.color = v;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, value);
}

function usage(page: Page): Locator {
  return page.locator("button.usage");
}

function meter(page: Page, id: string): Locator {
  return usage(page).locator(`.usage-meter[data-meter="${id}"]`);
}

function details(page: Page): Locator {
  return page.getByRole("dialog", { name: "Usage" });
}

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await locator.boundingBox();
  if (!b) throw new Error("not on screen");
  return b;
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 }, timezoneId: "Europe/Berlin" });

  test("the indicators sit first in the left panel footer with the percent left and the 24 h delta; severity, pace and errors change their look; a usage frame updates them and no meters show nothing", async ({ page, request }) => {
    await open(page, "#/rvn");
    const foot = page.locator(".sidebar-foot");
    await expect(foot.locator("> *").first()).toHaveClass(/\busage\b/);
    await expect(meter(page, "claude")).toHaveText("81%−19");
    await expect(meter(page, "claude").locator(".usage-left")).toHaveText("81%");
    await expect(meter(page, "claude").locator(".usage-delta")).toHaveText("−19");
    await expect(meter(page, "elevenlabs")).toHaveText("53%−6");
    await expect(meter(page, "claude").locator("svg")).toHaveCount(1);
    await expect(meter(page, "elevenlabs").locator("svg")).toHaveCount(1);
    const order = await usage(page).locator(".usage-meter").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.meter));
    expect(order).toEqual(["claude", "elevenlabs"]);
    await expect(page.getByRole("img", { name: "Claude: 81% left, 19% used in the last 24 hours" })).toBeVisible();
    await expect(page.getByRole("img", { name: "ElevenLabs: 53% left, 6% used in the last 24 hours" })).toBeVisible();
    await expect(meter(page, "claude")).toHaveAttribute("title", "Claude: 81% left, 19% used in the last 24 hours");
    await expect(usage(page)).toHaveAttribute("aria-haspopup", "dialog");
    await expect(usage(page)).toHaveAttribute("aria-expanded", "false");
    await expect(usage(page)).toHaveCSS("font-size", "12px");
    const text2 = await cssColor(page, "var(--text2)");
    const text3 = await cssColor(page, "var(--text3)");
    const amber = await cssColor(page, "var(--wait-text)");
    const red = await cssColor(page, "var(--urgent-text)");
    await expect(meter(page, "claude").locator(".usage-left")).toHaveCSS("color", text2);
    await expect(meter(page, "claude").locator(".usage-delta")).toHaveCSS("color", text3);
    await expect(meter(page, "claude")).toHaveCSS("opacity", "1");
    await shot(page, "usage-desktop-light");

    await setUsage(request, { meters: [claude({ leftPercent: 18.6, severity: "warning", pace: true, spent24h: 31.4 }), eleven({ leftPercent: 4.2, severity: "critical", error: "ElevenLabs did not answer." })] });
    await expect(meter(page, "claude")).toHaveText("19%−31");
    await expect(meter(page, "claude")).toHaveAttribute("data-severity", "warning");
    await expect(meter(page, "claude").locator(".usage-left")).toHaveCSS("color", amber);
    await expect(meter(page, "claude").locator("svg")).toHaveCSS("color", amber);
    await expect(meter(page, "claude")).toHaveClass(/is-pace/);
    await expect(meter(page, "claude").locator(".usage-delta")).toHaveCSS("color", amber);
    await expect(meter(page, "elevenlabs")).toHaveText("4%−6");
    await expect(meter(page, "elevenlabs")).toHaveAttribute("data-severity", "critical");
    await expect(meter(page, "elevenlabs").locator(".usage-left")).toHaveCSS("color", red);
    await expect(meter(page, "elevenlabs").locator(".usage-delta")).toHaveCSS("color", text3);
    await expect(meter(page, "elevenlabs")).toHaveClass(/is-stale/);
    await expect(meter(page, "elevenlabs")).toHaveCSS("opacity", "0.5");
    await expect(meter(page, "claude")).toHaveCSS("opacity", "1");
    await shot(page, "usage-desktop-light-warning");

    await setUsage(request, { meters: [claude({ spent24h: 0.4 }), eleven({ spent24h: null })] });
    await expect(meter(page, "claude")).toHaveText("81%");
    await expect(meter(page, "claude").locator(".usage-delta")).toHaveCount(0);
    await expect(meter(page, "elevenlabs")).toHaveText("53%");
    await expect(page.getByRole("img", { name: "ElevenLabs: 53% left", exact: true })).toBeVisible();
    await setUsage(request, { meters: [claude({ spentSince: "2026-12-02T11:00:00+01:00" })] });
    await expect(meter(page, "elevenlabs")).toHaveCount(0);
    await expect(page.getByRole("img", { name: "Claude: 81% left, 19% used since 11:00", exact: true })).toBeVisible();

    await setUsage(request, { clear: true });
    await expect(usage(page)).toHaveCount(0);
    await expect(page.locator(".usage-meter")).toHaveCount(0);
    await expect(foot.locator("> *").first()).not.toHaveClass(/\busage\b/);
    await setUsage(request, { seed: true });
    await expect(meter(page, "claude")).toHaveText("81%−19");
  });

  test("a click opens the details: every limit with its use and reset, the last 24 hours, pace, detail and when it was checked; it asks for a fresh check and closes on Esc", async ({ page, request }) => {
    await page.clock.setFixedTime(new Date(NOW));
    await setUsage(request, { meters: [claude({ pace: true }), eleven({ severity: "warning", spentSince: "2026-12-02T11:00:00+01:00", error: "ElevenLabs did not answer.", checkedAt: "2026-12-02T14:20:00+01:00" })] });
    await open(page, "#/rvn");
    await expect(details(page)).toHaveCount(0);
    expect(await refreshes(request)).toBe(0);
    await usage(page).click();
    const pop = details(page);
    await expect(pop).toBeVisible();
    await expect(usage(page)).toHaveAttribute("aria-expanded", "true");
    await expectFrame(request, { t: "usage.refresh" });
    expect(await refreshes(request)).toBe(1);
    await expect(pop).toBeFocused();

    const c = pop.locator('.usage-card[data-meter="claude"]');
    await expect(c.locator(".usage-name")).toHaveText("Claude");
    await expect(c.locator(".usage-left-line")).toHaveText("81% left");
    await expect(c.locator(".usage-limit-label")).toHaveText(["Session (5 h)", "Week, all models", "Week, Fable only"]);
    await expect(c.locator(".usage-limit-used")).toHaveText(["13% used", "19% used", "6% used"]);
    await expect(c.locator(".usage-limit-reset")).toHaveText(["resets 18:00", "resets tomorrow 11:00", "resets Sat 11:00"]);
    await expect(c.locator(".usage-line")).toHaveText(["Last 24 h: 19% used", "At this pace it runs out before the reset", "Checked 2 min ago"]);
    await expect(c.locator(".usage-line.is-pace")).toHaveCSS("color", await cssColor(page, "var(--wait-text)"));

    const e = pop.locator('.usage-card[data-meter="elevenlabs"]');
    await expect(e.locator(".usage-name")).toHaveText("ElevenLabs");
    await expect(e.locator(".usage-left-line")).toHaveText("53% left");
    await expect(e.locator(".usage-left-line")).toHaveCSS("color", await cssColor(page, "var(--wait-text)"));
    await expect(e.locator(".usage-limit-label")).toHaveText(["Month"]);
    await expect(e.locator(".usage-limit-used")).toHaveText(["47% used"]);
    await expect(e.locator(".usage-limit-reset")).toHaveText(["resets 2 Jan"]);
    await expect(e.locator(".usage-line")).toHaveText(["Since 11:00: 6% used", "62,061 of 131,840 credits used", "ElevenLabs did not answer.", "Last checked 40 min ago"]);
    await expect(e.locator(".usage-line.is-error")).toHaveCSS("color", await cssColor(page, "var(--urgent-text)"));
    const popBox = await box(pop);
    const footBox = await box(page.locator(".sidebar-foot"));
    expect(popBox.y + popBox.height).toBeLessThanOrEqual(footBox.y + 20);
    expect(popBox.y).toBeGreaterThanOrEqual(0);
    await shot(page, "usage-desktop-light-details");

    await setUsage(request, { meters: [claude({ spent24h: null, checkedAt: NOW }), eleven()] });
    await expect(c.locator(".usage-line")).toHaveText(["Last 24 h: not known yet", "Checked just now"]);
    await expect(e.locator(".usage-line.is-error")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    await expect(usage(page)).toBeFocused();
    await expect(usage(page)).toHaveAttribute("aria-expanded", "false");

    await page.keyboard.press("Enter");
    await expect(pop).toBeVisible();
    await expect.poll(() => refreshes(request)).toBe(2);
    await page.locator(".sidebar-head .brand").click();
    await expect(pop).toHaveCount(0);

    await setUsage(request, { onRefresh: true, meters: [claude({ leftPercent: 74, checkedAt: NOW }), eleven()] });
    await expect(meter(page, "claude").locator(".usage-left")).toHaveText("81%");
    await usage(page).click();
    await expect(c.locator(".usage-left-line")).toHaveText("74% left");
    await expect(meter(page, "claude").locator(".usage-left")).toHaveText("74%");
    await usage(page).click();
    await expect(pop).toHaveCount(0);
  });

  test("the footer keeps the indicators, the sleep pill, the connection state and the settings in one row from the default panel down to the narrowest one", async ({ page, request }) => {
    test.setTimeout(90_000);
    const foot = page.locator(".sidebar-foot");
    const pill = foot.locator(".sleep-pill");
    const conn = foot.locator(".conn");
    const fits = async () => {
      const footBox = await box(foot);
      let right = footBox.x;
      for (const item of [usage(page), pill, foot.locator(".conn:not(.conn-open)"), foot.getByRole("button", { name: "Settings" })]) {
        if ((await item.count()) === 0) continue;
        const b = await box(item);
        expect(b.x).toBeGreaterThanOrEqual(right);
        expect(b.y).toBeGreaterThanOrEqual(footBox.y);
        expect(b.y + b.height).toBeLessThanOrEqual(footBox.y + footBox.height);
        right = b.x + b.width;
      }
      expect(right).toBeLessThanOrEqual(footBox.x + footBox.width);
      expect(await foot.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(usage(page).locator(".usage-meter")).toHaveText(["81%\u221219", "53%\u22126"]);
    };
    const stacked = async () => {
      const first = await box(meter(page, "claude"));
      const second = await box(meter(page, "elevenlabs"));
      return second.y >= first.y + first.height;
    };
    const panel = async (leftWidth: number) => {
      await page.evaluate((w) => localStorage.setItem("crew.ui", JSON.stringify({ left: "open", right: "open", theme: "light", leftWidth: w })), leftWidth);
      await page.reload();
      await expect(conn).toHaveAttribute("data-conn", "open");
      expect((await box(page.locator(".left"))).width).toBe(leftWidth);
    };
    const offline = async (on: boolean) => {
      await request.post("/__mock/offline", { data: { on } });
      await expect(conn).toHaveAttribute("data-conn", on ? "closed" : "open", { timeout: 20_000 });
    };

    await open(page, "#/rvn");
    for (const leftWidth of [320, 280, 240]) {
      await panel(leftWidth);
      await fits();
      expect(await stacked()).toBe(false);
      await offline(true);
      await fits();
      await expect(conn).toHaveText("Offline");
      expect(await conn.locator(".conn-label").evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientWidth > 0)).toBe(true);
      expect(await stacked()).toBe(leftWidth < 300);
      await offline(false);
      await request.post("/__mock/sleep", { data: { on: true } });
      await expect(pill).toBeVisible();
      await fits();
      expect(await stacked()).toBe(true);
      if (leftWidth >= 300) await expect(pill.locator(".sleep-pill-label")).toBeVisible();
      else await expect(pill.locator(".sleep-pill-label")).toBeHidden();
      await shot(page, `usage-desktop-light-${leftWidth}-sleep`);
      await offline(true);
      await fits();
      await shot(page, `usage-desktop-light-${leftWidth}-sleep-offline`);
      await offline(false);
      await request.post("/__mock/sleep", { data: { on: false } });
      await expect(pill).toHaveCount(0);
    }
  });
});

test.describe("desktop dark", () => {
  test.use({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", timezoneId: "Europe/Berlin" });

  test("the indicators and the details in dark", async ({ page, request }) => {
    await page.clock.setFixedTime(new Date(NOW));
    await setUsage(request, { meters: [claude({ severity: "warning", leftPercent: 18.6, pace: true, spent24h: 31.4 }), eleven()] });
    await open(page, "#/rvn");
    await expect(meter(page, "claude")).toHaveText("19%−31");
    await shot(page, "usage-desktop-dark");
    await usage(page).click();
    await expect(details(page)).toBeVisible();
    await shot(page, "usage-desktop-dark-details");
  });

  test("in the rail the indicators stack with the glyph and percent only, and the details open beside the rail", async ({ page, request }) => {
    await page.clock.setFixedTime(new Date(NOW));
    await setUsage(request, { meters: [claude(), eleven()] });
    await page.addInitScript(() => localStorage.setItem("crew.ui", JSON.stringify({ left: "rail", right: "open", theme: "system" })));
    await open(page, "#/rvn");
    await expect(page.locator(".app")).toHaveAttribute("data-left", "rail");
    await expect(page.locator(".sidebar-foot > *").first()).toHaveClass(/\busage\b/);
    await expect(meter(page, "claude")).toHaveText("81%");
    await expect(meter(page, "elevenlabs")).toHaveText("53%");
    await expect(usage(page).locator(".usage-delta")).toHaveCount(0);
    await expect(page.getByRole("img", { name: "Claude: 81% left, 19% used in the last 24 hours" })).toBeVisible();
    const top = await box(meter(page, "claude"));
    const bottom = await box(meter(page, "elevenlabs"));
    expect(bottom.y).toBeGreaterThanOrEqual(top.y + top.height);
    const rail = await box(page.locator(".left"));
    const u = await box(usage(page));
    expect(u.x).toBeGreaterThanOrEqual(rail.x);
    expect(u.x + u.width).toBeLessThanOrEqual(rail.x + rail.width);
    await request.post("/__mock/sleep", { data: { on: true } });
    await expect(page.getByRole("button", { name: "Sleep mode is on. Turn it off" })).toBeVisible();
    await shot(page, "usage-desktop-dark-rail");
    await usage(page).click();
    const pop = details(page);
    await expect(pop).toBeVisible();
    const popBox = await box(pop);
    expect(popBox.x).toBeGreaterThanOrEqual(rail.x + rail.width);
    await expect(pop).toBeInViewport({ ratio: 1 });
    await shot(page, "usage-desktop-dark-rail-details");
  });
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`phone ${scheme}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: scheme, isMobile: true, hasTouch: true, deviceScaleFactor: 2, timezoneId: "Europe/Berlin" });

    test("the indicators sit on the left of the top bar before the sleep pill, fit the width and open the details below", async ({ page, request }) => {
      await page.clock.setFixedTime(new Date(NOW));
      await setUsage(request, { meters: [claude(), eleven()] });
      await open(page);
      const bar = page.locator(".phone-top");
      await expect(bar.locator("> *").first()).toHaveClass(/\busage\b/);
      await expect(meter(page, "claude")).toHaveText("81%−19");
      await expect(meter(page, "claude")).not.toHaveAttribute("title");
      await request.post("/__mock/sleep", { data: { on: true } });
      const pill = bar.getByRole("button", { name: "Sleep mode is on. Turn it off" });
      await expect(pill).toHaveText("Sleep mode");
      const u = await box(usage(page));
      const p = await box(pill);
      const settings = await box(bar.getByRole("button", { name: "Settings" }));
      expect(u.x).toBeGreaterThanOrEqual(0);
      expect(u.x + u.width).toBeLessThanOrEqual(p.x);
      expect(p.x + p.width).toBeLessThanOrEqual(settings.x);
      expect(settings.x + settings.width).toBeLessThanOrEqual(390);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await shot(page, `usage-phone-${scheme}`);
      await usage(page).tap();
      const pop = details(page);
      await expect(pop).toBeVisible();
      await expectFrame(request, { t: "usage.refresh" });
      const popBox = await box(pop);
      expect(popBox.y).toBeGreaterThanOrEqual(u.y + u.height);
      await expect(pop).toBeInViewport({ ratio: 1 });
      await shot(page, `usage-phone-${scheme}-details`);
      await page.touchscreen.tap(300, 700);
      await expect(pop).toHaveCount(0);
    });
  });
}
