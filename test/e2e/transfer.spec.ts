import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectFrame, frames, liveTracks, open, shot, trackMedia, trackPage } from "./helpers.ts";

trackPage(test);

test.use({ viewport: { width: 1280, height: 860 } });

type Played = { d: number; at: number; now: number };

async function trackPlayback(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const played: { d: number; at: number; now: number }[] = [];
    (window as unknown as { __played: typeof played }).__played = played;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, ...args: Parameters<AudioBufferSourceNode["start"]>) {
      const now = this.context.currentTime;
      if (this.buffer) played.push({ d: this.buffer.duration, at: Math.max(args[0] ?? 0, now), now });
      return start.apply(this, args);
    };
  });
}

function played(page: Page, min: number, max: number): Promise<Played[]> {
  return page.evaluate(([lo, hi]) => (window as unknown as { __played: Played[] }).__played.filter((p) => p.d > lo && p.d < hi), [min, max] as const);
}

function micOpens(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __streams: MediaStream[] }).__streams.length);
}

function seconds(text: string | null): number {
  const [m, s] = String(text).split(":").map(Number);
  return m * 60 + s;
}

async function callWithRvn(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Call RVN" }).click();
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  await expect.poll(() => liveTracks(page), { timeout: 45_000 }).toBeGreaterThan(0);
  return (await page.locator(".callrow").last().getAttribute("data-call")) as string;
}

async function twoServers(request: APIRequestContext, baseURL: string | undefined, mac?: string): Promise<{ here: URL; there: string }> {
  const here = new URL(baseURL as string);
  const there = mac ?? `http://localhost:${here.port}`;
  await request.post("/__mock/config", { data: { environments: [{ name: "Studio", url: here.origin }, { name: "Mac", url: there }] } });
  return { here, there };
}

function ends(request: APIRequestContext): Promise<unknown[]> {
  return frames(request).then((all) => all.filter((f) => f.t === "call.end"));
}

test("a call transferred to another agent continues on the same screen: notices first, old speech plays out, then the new agent", async ({ page, request }) => {
  test.setTimeout(90_000);
  await trackMedia(page);
  await trackPlayback(page);
  await open(page, "#/rvn");
  const oldId = await callWithRvn(page);
  const timer = page.locator(".call-stage .call-timer");
  await expect(timer).toHaveText(/^0:0[2-9]$/);
  const before = seconds(await timer.textContent());
  const opens = await micOpens(page);
  await request.post("/__mock/config", { data: { handoverHold: true, handoverSpeechMs: 6000 } });

  const res = await request.post("/__mock/transfer", { data: { callId: oldId, agentId: "heartbit", note: "Про сборку" } });
  expect(res.ok()).toBe(true);
  const next = (await res.json()) as { id: string };
  const rvn = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(page.locator(".notice", { hasText: "Call transferred to HeartBit." })).toBeAttached();
  await expect(rvn.locator(".tline-agent").last()).toContainText("Переключаю на HeartBit.");
  await expect.poll(async () => (await played(page, 3.5, 4.5)).length).toBe(1);
  await expect(rvn).toBeVisible();
  expect((await frames(request)).filter((f) => f.t === "call.accept")).toHaveLength(0);

  await request.post("/__mock/release-transfer");
  const dialog = page.getByRole("dialog", { name: "Call with HeartBit" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".call-name")).toHaveText("HeartBit");
  const where = dialog.locator(".call-where");
  await expect(where).toHaveClass(/is-moved/);
  await expect(where.locator(".call-handoff")).toHaveText("RVN → HeartBit");
  await expect(where.locator("[aria-live]")).toHaveText("RVN → HeartBit");
  await expect(where.locator("[aria-live]")).not.toHaveAttribute("aria-hidden", /.*/);
  await expectFrame(request, { t: "call.accept", callId: next.id });
  await expect(page).toHaveURL(/#\/heartbit$/);
  expect(seconds(await timer.textContent())).toBeGreaterThanOrEqual(before);
  await shot(page, "desktop-light-call-transfer");

  const line = dialog.locator(".tline-agent").last();
  await expect(line).toContainText("Я на связи, продолжаем.");
  await expect(line).not.toContainText("not heard");
  await expect.poll(async () => (await played(page, 0.8, 1.2)).length).toBe(1);
  const [old] = await played(page, 3.5, 4.5);
  const [fresh] = await played(page, 0.8, 1.2);
  expect(await played(page, 3.5, 4.5)).toHaveLength(1);
  expect(fresh.now).toBeLessThan(old.at + old.d);
  expect(fresh.at).toBeGreaterThanOrEqual(old.at + old.d - 0.05);

  const field = dialog.getByRole("textbox", { name: "Type a message to HeartBit in the call" });
  await field.fill("Скинь ссылку на сборку");
  await field.press("Enter");
  await expectFrame(request, { t: "call.text", agentId: "heartbit", callId: next.id, text: "Скинь ссылку на сборку" });
  await expect(dialog.locator(".tline-agent").last()).toContainText("Понял: Скинь ссылку на сборку");

  await expect(where).not.toHaveClass(/is-moved/, { timeout: 6_000 });
  await expect(where.locator("[aria-live]")).toHaveText("");
  expect(await micOpens(page)).toBe(opens);
  expect(await liveTracks(page)).toBeGreaterThan(0);
  await expect(page.locator(".toast")).toHaveCount(0);
  await expect(page.locator(".call-strip")).toHaveCount(0);

  await dialog.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId: next.id });
  await expect(dialog).toBeHidden();
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "call.end" && f.callId === oldId)).toHaveLength(0);
});

test("an old leg that ends before the new leg arrives still moves the call, and a call.moved naming the old leg releases it", async ({ page, request }) => {
  test.setTimeout(90_000);
  await trackMedia(page);
  await open(page, "#/rvn");
  const oldId = await callWithRvn(page);
  const opens = await micOpens(page);
  const res = await request.post("/__mock/transfer", { data: { callId: oldId, agentId: "recapp", endFirst: true } });
  const next = (await res.json()) as { id: string };
  const dialog = page.getByRole("dialog", { name: "Call with RECAPP" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".call-handoff")).toHaveText("RVN → RECAPP");
  await expectFrame(request, { t: "call.accept", callId: next.id });
  await page.waitForTimeout(500);
  await expect(page.locator(".toast")).toHaveCount(0);
  expect(await micOpens(page)).toBe(opens);
  expect(await liveTracks(page)).toBeGreaterThan(0);

  await request.post("/__mock/move", { data: { callId: oldId } });
  await expect(dialog).toBeHidden();
  await expect(page.locator(".toast")).toContainText("The call continues on another device");
  await expect.poll(() => liveTracks(page)).toBe(0);
  expect(await ends(request)).toHaveLength(0);
});

test("a call link opened directly shows «Tap to continue the call», sends nothing until tapped, then starts; an unknown ticket is a plain call", async ({ page, request }) => {
  await open(page, "#/rvn/call/t-unknown");
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  const tap = dialog.getByRole("button", { name: "Tap to continue the call" });
  await expect(tap).toBeFocused();
  await expect(page).toHaveURL(/\/#\/rvn$/);
  await expect(dialog.locator(".st-ctl")).toHaveAttribute("inert", "");
  await shot(page, "desktop-light-call-tap");
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "call.start")).toHaveLength(0);
  await tap.click();
  await expectFrame(request, { t: "call.start", agentId: "rvn", ticket: "t-unknown" });
  await expect(tap).toBeHidden();
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  await expect(dialog.locator(".tline-agent").first()).toContainText("Да, слушаю.");
  await expect(dialog.locator(".call-handoff")).toHaveText("");
  const callId = await page.locator(".callrow").last().getAttribute("data-call");
  await dialog.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId: callId as string });
});

test("the tap screen gives up after 30 s with «The call did not reach …»", async ({ page, request, baseURL }) => {
  await page.clock.install();
  await open(page, "#/rvn/call/t-wait");
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.getByRole("button", { name: "Tap to continue the call" })).toBeVisible();
  await page.clock.fastForward("00:29");
  await expect(dialog).toBeVisible();
  await page.clock.fastForward("00:02");
  await expect(page.locator(".toast")).toHaveText(`The call did not reach ${new URL(baseURL as string).host}`);
  await expect(dialog).toBeHidden();
  expect((await frames(request)).filter((f) => f.t === "call.start")).toHaveLength(0);
});

test("a held call link can be left without starting the call", async ({ page, request }) => {
  await open(page, "#/rvn/call/t-held");
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.getByRole("button", { name: "Tap to continue the call" })).toBeFocused();
  await dialog.getByRole("button", { name: "Not now" }).click();
  await expect(dialog).toBeHidden();
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "call.start" || f.t === "call.end")).toHaveLength(0);
});

test("a call link for an agent this server does not know says the call did not reach it", async ({ page, request, baseURL }) => {
  await open(page, "#/nobody/call/t-lost");
  await expect(page.locator(".toast")).toHaveText(`The call did not reach ${new URL(baseURL as string).host}`);
  await expect(page.getByRole("dialog", { name: /^Call with/ })).toBeHidden();
  expect((await frames(request)).filter((f) => f.t === "call.start")).toHaveLength(0);
});

test("a call link opened from another known server starts the call by itself", async ({ page, request, baseURL }) => {
  const { here, there } = await twoServers(request, baseURL);
  await page.goto(`${there}/`);
  await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
  await page.evaluate((url) => window.location.assign(url), `${here.origin}/#/rvn/call/t-from-mac`);
  await page.waitForURL((url) => url.origin === here.origin && url.hash === "#/rvn");
  expect(await page.evaluate(() => document.referrer)).toBe(`${there}/`);
  await expectFrame(request, { t: "call.start", agentId: "rvn", ticket: "t-from-mac" });
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  await expect(dialog.getByRole("button", { name: "Tap to continue the call" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end" });
});

test("a call link from another known server still waits for a tap when the browser holds sound back", async ({ page, request, baseURL }) => {
  const { here, there } = await twoServers(request, baseURL);
  await page.addInitScript(() => {
    let tapped = false;
    window.addEventListener("pointerdown", () => {
      tapped = true;
    }, true);
    const state = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, "state") as PropertyDescriptor;
    Object.defineProperty(BaseAudioContext.prototype, "state", {
      configurable: true,
      get(this: BaseAudioContext) {
        return tapped ? state.get?.call(this) : "suspended";
      },
    });
    const resume = AudioContext.prototype.resume;
    AudioContext.prototype.resume = function (this: AudioContext) {
      return tapped ? resume.call(this) : new Promise<void>(() => {});
    };
  });
  await page.goto(`${there}/`);
  await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
  await page.evaluate((url) => window.location.assign(url), `${here.origin}/#/rvn/call/t-held`);
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  const tap = dialog.getByRole("button", { name: "Tap to continue the call" });
  await expect(tap).toBeFocused();
  await page.waitForTimeout(500);
  expect((await frames(request)).filter((f) => f.t === "call.start")).toHaveLength(0);
  await tap.click();
  await expectFrame(request, { t: "call.start", agentId: "rvn", ticket: "t-held" });
  await expect(dialog.locator(".call-phase-label")).toHaveText("listening");
  await dialog.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end" });
});

test("a call transferred to another server opens there: the leg is announced before the ack, has its own id, and continues", async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);
  const { there } = await twoServers(request, baseURL);
  await trackMedia(page);
  await open(page, "#/rvn");
  const oldId = await callWithRvn(page);
  await expect(page.locator(".call-stage .call-server")).toHaveText("Studio");
  await request.post("/__mock/transfer-away", { data: { callId: oldId, agentId: "heartbit", environment: { name: "Mac", url: there } } });
  await page.waitForURL((url) => url.origin === there && url.hash === "#/heartbit", { timeout: 15_000 });
  const start = await expectFrame(request, { t: "call.start", agentId: "heartbit" });
  expect(String(start.ticket)).toMatch(/^[0-9a-f]{32}$/);
  const dialog = page.getByRole("dialog", { name: "Call with HeartBit" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Tap to continue the call" })).toHaveCount(0);
  await expect(dialog.locator(".call-handoff")).toHaveText("RVN → HeartBit · Mac");
  await expect(dialog.locator(".tline-agent").last()).toContainText("Я на связи, продолжаем.");
  const legId = (await page.locator(".callrow").last().getAttribute("data-call")) as string;
  expect(legId).not.toBe(start.ticket);
  await expect.poll(() => liveTracks(page), { timeout: 45_000 }).toBeGreaterThan(0);
  await expect(dialog.locator(".call-server")).toHaveText("Mac");
  await expect(page.locator(".toast")).toHaveCount(0);
  expect(await ends(request)).toHaveLength(0);
  await dialog.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId: legId });
});

test("a move to a server this page does not know is a plain end and does not navigate", async ({ page, request, baseURL }) => {
  const { here } = await twoServers(request, baseURL);
  await trackMedia(page);
  await open(page, "#/rvn");
  const oldId = await callWithRvn(page);
  await request.post("/__mock/transfer-away", { data: { callId: oldId, agentId: "heartbit", environment: { name: "Mac", url: "http://evil.localhost:4999" } } });
  await expect(page.locator(".toast")).toHaveText("Call ended");
  await expect(page.getByRole("dialog", { name: "Call with RVN" })).toBeHidden();
  await page.waitForTimeout(500);
  expect(new URL(page.url()).origin).toBe(here.origin);
});

test("a known server that does not answer keeps the page with «The call did not reach …»", async ({ page, request, baseURL }) => {
  const dead = "http://localhost:9";
  const { here } = await twoServers(request, baseURL, dead);
  await trackMedia(page);
  await open(page, "#/rvn");
  const oldId = await callWithRvn(page);
  await request.post("/__mock/transfer-away", { data: { callId: oldId, agentId: "heartbit", environment: { name: "Mac", url: dead } } });
  await expect(page.locator(".toast")).toHaveText("The call did not reach Mac");
  await expect(page.getByRole("dialog", { name: "Call with RVN" })).toBeHidden();
  await expect.poll(() => liveTracks(page)).toBe(0);
  await page.waitForTimeout(500);
  expect(new URL(page.url()).origin).toBe(here.origin);
  expect(await ends(request)).toHaveLength(0);
});

test("a move whose address differs from this page only by its hash continues in the same page", async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);
  const { here } = await twoServers(request, baseURL);
  await trackMedia(page);
  await open(page, "#/rvn");
  const oldId = await callWithRvn(page);
  await page.evaluate(() => {
    (window as unknown as { __stay: boolean }).__stay = true;
  });
  await request.post("/__mock/transfer-away", { data: { callId: oldId, agentId: "heartbit", environment: { name: "Studio", url: here.origin } } });
  const start = await expectFrame(request, { t: "call.start", agentId: "heartbit" }, 15_000);
  expect(String(start.ticket)).toMatch(/^[0-9a-f]{32}$/);
  const dialog = page.getByRole("dialog", { name: "Call with HeartBit" });
  await expect(dialog.locator(".call-handoff")).toHaveText("RVN → HeartBit · Studio");
  await expect(page).toHaveURL(/#\/heartbit$/);
  expect(await page.evaluate(() => (window as unknown as { __stay?: boolean }).__stay)).toBe(true);
  await expect(dialog.locator(".tline-agent").last()).toContainText("Я на связи, продолжаем.");
  await dialog.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end" });
});
