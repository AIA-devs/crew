import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { chromiumArgs, expectFrame, expectJoined, frames, liveTracks, open, shot, speechWav, trackMedia, trackPage, type Frame } from "./helpers.ts";

trackPage(test);

test.use({ viewport: { width: 1280, height: 860 } });

type Played = { d: number; at: number; now: number };

const TICKET = /^[A-Za-z0-9_-]{22}$/;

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

async function trackSaid(page: Page): Promise<string[]> {
  const said: string[] = [];
  await page.exposeBinding("__said", (_source, text: string) => {
    said.push(text);
  });
  await page.addInitScript(() => {
    const last = new WeakMap<Element, string>();
    const report = (window as unknown as { __said: (text: string) => Promise<void> }).__said;
    new MutationObserver(() => {
      for (const el of document.querySelectorAll(".room-say .sr-only[aria-live]")) {
        const text = el.textContent ?? "";
        if (text && last.get(el) !== text) void report(text);
        last.set(el, text);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  return said;
}

function cut(line: Locator): Promise<string[]> {
  return line.evaluate((root) => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    for (const el of [root, ...root.querySelectorAll("*")]) {
      if (getComputedStyle(el).display === "inline") continue;
      const r = el.getBoundingClientRect();
      if (el.scrollWidth > el.clientWidth || r.left < 0 || r.right > width) out.push(`${el.className}: «${el.textContent}» ${el.scrollWidth}/${el.clientWidth}`);
    }
    return out;
  });
}

async function holdSound(page: Page): Promise<void> {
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
}

async function slowHealth(page: Page, there: string, ms: number): Promise<void> {
  await page.route(`${there}/healthz`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.continue().catch(() => {});
  });
}

test("a call transferred to another agent continues on the same screen: notices first, old speech plays out, then the new agent", async ({ page, request }) => {
  test.setTimeout(90_000);
  await trackMedia(page);
  await trackPlayback(page);
  const said = await trackSaid(page);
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
  const joined = dialog.locator(".room-joined");
  const speech = dialog.locator(".room-say .sr-only[aria-live]");
  await expectJoined(joined, "RVN left · HeartBit joined");
  await expect(speech).toHaveText("HeartBit joined, RVN left");
  await expect(speech).not.toHaveAttribute("aria-hidden", /.*/);
  await expect(dialog.locator(".room-left").getByRole("button", { name: "Bring RVN in" })).toBeVisible();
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

  await expect(joined).not.toHaveClass(/is-on/, { timeout: 8_000 });
  await expect(speech).toHaveText("");
  expect(said).toEqual(["HeartBit joined, RVN left"]);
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
  await expectJoined(dialog.locator(".room-joined"), "RVN left · RECAPP joined");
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

test("a call link opened directly shows «Tap to continue the call» naming the server, sends nothing until tapped, then starts; an unknown ticket is a plain call that says the transfer took too long", async ({ page, request, baseURL }) => {
  await twoServers(request, baseURL);
  await open(page, "#/rvn/call/t-unknown");
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  const tap = dialog.getByRole("button", { name: "Tap to continue the call" });
  await expect(tap).toBeFocused();
  await expect(dialog.locator(".st-tap-note")).toHaveText("RVN on Studio is on the line. Your browser plays sound only after a tap.");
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
  await expect(page.locator(".toast")).toHaveText("The transfer took too long: this is a new call with RVN.");
  await expect(dialog.locator(".room-joined")).toHaveText("");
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
  await holdSound(page);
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
  const said = await trackSaid(page);
  await open(page, "#/rvn");
  const oldId = await callWithRvn(page);
  await expect(page.locator(".call-stage .st-agent")).toHaveText("Studio");
  await request.post("/__mock/transfer-away", { data: { callId: oldId, agentId: "heartbit", environment: { name: "Mac", url: there } } });
  await page.waitForURL((url) => url.origin === there && url.hash === "#/heartbit", { timeout: 15_000 });
  const start = await expectFrame(request, { t: "call.start", agentId: "heartbit" });
  expect(String(start.ticket)).toMatch(TICKET);
  const dialog = page.getByRole("dialog", { name: "Call with HeartBit" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Tap to continue the call" })).toHaveCount(0);
  await expectJoined(dialog.locator(".room-joined"), "RVN · Studio left · HeartBit · Mac joined");
  await expect(dialog.locator(".room-say .sr-only[aria-live]")).toHaveText("HeartBit on Mac joined, RVN on Studio left");
  await expect(dialog.locator(".room-left").getByRole("button", { name: "Bring RVN in" })).toBeVisible();
  await expect(dialog.locator(".tline-agent").last()).toContainText("Я на связи, продолжаем.");
  const legId = (await page.locator(".callrow").last().getAttribute("data-call")) as string;
  expect(legId).not.toBe(start.ticket);
  await expect.poll(() => liveTracks(page), { timeout: 45_000 }).toBeGreaterThan(0);
  await expect(dialog.locator(".st-agent")).toHaveText("Mac");
  expect(said).toEqual(["HeartBit on Mac joined, RVN on Studio left"]);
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

test("a known server that does not answer keeps the page with «The call did not reach …», and the transfer notice says so too", async ({ page, request, baseURL }) => {
  const dead = "http://localhost:9";
  const { here } = await twoServers(request, baseURL, dead);
  await request.post("/__mock/inbox-clear");
  await trackMedia(page);
  await open(page, "#/rvn");
  const oldId = await callWithRvn(page);
  await request.post("/__mock/transfer-away", { data: { callId: oldId, agentId: "heartbit", environment: { name: "Mac", url: dead } } });
  await expect(page.locator(".toast")).toHaveText("The call did not reach Mac");
  await expect(page.getByRole("dialog", { name: "Call with RVN" })).toBeHidden();
  await expect.poll(() => liveTracks(page)).toBe(0);
  const notice = page.locator(".notice", { hasText: "HeartBit on Mac" });
  await expect(notice).toHaveText("The call did not reach HeartBit on Mac.");
  await expect(page.locator('[data-agent="rvn"] .contact-preview-text')).toHaveText("The call did not reach HeartBit on Mac.");
  await page.waitForTimeout(500);
  expect(new URL(page.url()).origin).toBe(here.origin);
  expect(await ends(request)).toHaveLength(0);
  await page.reload();
  await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
  await expect(page.locator(".notice", { hasText: "HeartBit on Mac" })).toHaveText("The call did not reach HeartBit on Mac.");
});

test("End pressed while the call is moving to another server ends it there and then, with no «did not reach»", async ({ page, request, baseURL }) => {
  const { here, there } = await twoServers(request, baseURL);
  await trackMedia(page);
  await slowHealth(page, there, 2000);
  await open(page, "#/rvn");
  const oldId = await callWithRvn(page);
  await request.post("/__mock/transfer-away", { data: { callId: oldId, agentId: "heartbit", environment: { name: "Mac", url: there } } });
  const dialog = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(dialog.locator(".call-name")).toHaveText("HeartBit");
  await expect(dialog.locator(".call-phase-label")).toHaveText("joining…");
  await expect(dialog.locator(".room-under")).toHaveText("Mac");
  await dialog.getByRole("button", { name: "End call" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => liveTracks(page)).toBe(0);
  await page.waitForTimeout(2500);
  expect(await page.locator(".toast").allTextContents()).toEqual([]);
  expect(new URL(page.url()).origin).toBe(here.origin);
  expect((await frames(request)).filter((f) => f.t === "call.start")).toHaveLength(1);
});

test("a call link opened in another tab does not end the call in this one until it is tapped", async ({ page, context, request }) => {
  test.setTimeout(90_000);
  await trackMedia(page);
  await open(page, "#/rvn");
  const callId = await callWithRvn(page);
  const call = page.getByRole("dialog", { name: "Call with RVN" });
  const other = await context.newPage();
  await other.goto("/#/heartbit/call/t-elsewhere");
  const held = other.getByRole("dialog", { name: "Call with HeartBit" });
  await expect(held.getByRole("button", { name: "Tap to continue the call" })).toBeFocused();
  await other.waitForTimeout(800);
  await expect(call).toBeVisible();
  expect(await page.locator(".toast").allTextContents()).toEqual([]);
  expect(await ends(request)).toHaveLength(0);
  expect(await liveTracks(page)).toBeGreaterThan(0);
  await held.getByRole("button", { name: "Not now" }).click();
  await expect(held).toBeHidden();
  await other.waitForTimeout(300);
  await expect(call).toBeVisible();
  expect(await ends(request)).toHaveLength(0);
  await other.close();
  await call.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId });
});

test("a tap that comes after the ticket ran out starts a new call and says the transfer took too long", async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);
  const { there } = await twoServers(request, baseURL);
  await holdSound(page);
  await trackMedia(page);
  await open(page, "#/rvn");
  const oldId = await callWithRvn(page);
  await request.post("/__mock/config", { data: { claimMs: 200 } });
  await request.post("/__mock/transfer-away", { data: { callId: oldId, agentId: "heartbit", environment: { name: "Mac", url: there } } });
  await page.waitForURL((url) => url.origin === there && url.hash === "#/heartbit", { timeout: 15_000 });
  const dialog = page.getByRole("dialog", { name: "Call with HeartBit" });
  const tap = dialog.getByRole("button", { name: "Tap to continue the call" });
  await expect(tap).toBeFocused();
  await expect(dialog.locator(".st-tap-note")).toHaveText("HeartBit on Mac is on the line. Your browser plays sound only after a tap.");
  await page.waitForTimeout(400);
  await tap.click();
  const start = await expectFrame(request, { t: "call.start", agentId: "heartbit" });
  expect(String(start.ticket)).toMatch(TICKET);
  await expect(page.locator(".toast")).toHaveText("The transfer took too long: this is a new call with HeartBit.");
  await expect(dialog.locator(".tline-agent").first()).toContainText("Да, слушаю.");
  await expect(dialog.locator(".room-joined")).toHaveText("");
  await dialog.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end" });
});

test("a server list that did not load is fetched again when the call moves to another server", async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);
  const { there } = await twoServers(request, baseURL);
  let asked = 0;
  await page.route("**/api/environments", async (route) => {
    asked++;
    if (asked === 1) await route.fulfill({ status: 503, body: "" });
    else await route.continue();
  });
  await trackMedia(page);
  await open(page, "#/rvn");
  const oldId = await callWithRvn(page);
  await request.post("/__mock/transfer-away", { data: { callId: oldId, agentId: "heartbit", environment: { name: "Mac", url: there } } });
  await page.waitForURL((url) => url.origin === there && url.hash === "#/heartbit", { timeout: 15_000 });
  await expectJoined(page.getByRole("dialog", { name: "Call with HeartBit" }).locator(".room-joined"), "RVN · Studio left · HeartBit · Mac joined");
  expect(asked).toBeGreaterThanOrEqual(2);
  expect(await page.locator(".toast").allTextContents()).toEqual([]);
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
  expect(String(start.ticket)).toMatch(TICKET);
  const dialog = page.getByRole("dialog", { name: "Call with HeartBit" });
  await expectJoined(dialog.locator(".room-joined"), "RVN left · HeartBit joined");
  await expect(page).toHaveURL(/#\/heartbit$/);
  expect(await page.evaluate(() => (window as unknown as { __stay?: boolean }).__stay)).toBe(true);
  await expect(dialog.locator(".tline-agent").last()).toContainText("Я на связи, продолжаем.");
  await dialog.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end" });
});

for (const width of [390, 760]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 844 } });

    test(`the joined line and the server name are shown in full at ${width} px`, async ({ page, request, baseURL }) => {
      test.setTimeout(90_000);
      const { there } = await twoServers(request, baseURL);
      await trackMedia(page);
      await open(page);
      await page.locator('[data-agent="rvn"]').click();
      const oldId = await callWithRvn(page);

      await request.post("/__mock/transfer", { data: { callId: oldId, agentId: "heartbit" } });
      const dialog = page.getByRole("dialog", { name: "Call with HeartBit" });
      const here = dialog.locator(".room-joined");
      await expectJoined(here, "RVN left · HeartBit joined");
      expect(await cut(here)).toEqual([]);
      await expect(here).not.toHaveClass(/is-on/, { timeout: 8_000 });
      await expect(dialog.locator(".st-agent")).toHaveText("Studio");
      expect(await cut(dialog.locator(".st-agent"))).toEqual([]);

      await request.post("/__mock/transfer-away", { data: { callId: oldId, agentId: "recapp", environment: { name: "Mac", url: there } } });
      await page.waitForURL((url) => url.origin === there && url.hash === "#/recapp", { timeout: 15_000 });
      const arrived = page.getByRole("dialog", { name: "Call with RECAPP" });
      const away = arrived.locator(".room-joined");
      await expectJoined(away, "HeartBit · Studio left · RECAPP · Mac joined");
      expect(await cut(away)).toEqual([]);
      await expect(away).not.toHaveClass(/is-on/, { timeout: 8_000 });
      await expect(arrived.locator(".st-agent")).toHaveText("Mac");
      expect(await cut(arrived.locator(".st-agent"))).toEqual([]);
      await arrived.getByRole("button", { name: "End call" }).click();
      await expectFrame(request, { t: "call.end" });
    });
  });
}

test.describe("long names at 390 px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("across servers the agent names take the ellipsis and each «· <Server>» is shown in full", async ({ page, request, baseURL }) => {
    test.setTimeout(90_000);
    const here = new URL(baseURL as string);
    const there = `http://localhost:${here.port}`;
    await request.post("/__mock/config", { data: { environments: [{ name: "Studio-Linux-Workstation", url: here.origin }, { name: "MacBook-Pro-Office", url: there }] } });
    await request.post("/__mock/agent", { data: { id: "rvn", name: "Fix the flaky login test on CI" } });
    await request.post("/__mock/agent", { data: { id: "heartbit", name: "Design Review Partner" } });
    await trackMedia(page);
    await open(page);
    await page.locator('[data-agent="rvn"]').click();
    await page.getByRole("button", { name: "Call Fix the flaky login test on CI" }).click();
    await expect(page.getByRole("dialog", { name: "Call with Fix the flaky login test on CI" }).locator(".call-phase-label")).toHaveText("listening");
    await expect.poll(() => liveTracks(page), { timeout: 45_000 }).toBeGreaterThan(0);
    const oldId = (await page.locator(".callrow").last().getAttribute("data-call")) as string;
    await request.post("/__mock/transfer-away", { data: { callId: oldId, agentId: "heartbit", environment: { name: "MacBook-Pro-Office", url: there } } });
    await page.waitForURL((url) => url.origin === there && url.hash === "#/heartbit", { timeout: 15_000 });
    const handoff = page.getByRole("dialog", { name: "Call with Design Review Partner" }).locator(".room-joined");
    await expectJoined(handoff, "Fix the flaky login test on CI · Studio-Linux-Workstation left · Design Review Partner · MacBook-Pro-Office joined");
    const words = handoff.locator(".room-joined-word");
    expect(await words.allTextContents()).toEqual([" · Studio-Linux-Workstation left · ", " · MacBook-Pro-Office joined"]);
    const line = (await handoff.boundingBox())!;
    for (const server of await words.all()) {
      expect(await cut(server)).toEqual([]);
      const at = (await server.boundingBox())!;
      expect(at.x).toBeGreaterThanOrEqual(line.x - 0.5);
      expect(at.x + at.width).toBeLessThanOrEqual(line.x + line.width + 0.5);
    }
    expect(await handoff.locator(".room-joined-name").evaluateAll((els) => els.some((el) => el.scrollWidth > el.clientWidth))).toBe(true);
  });
});

test("words he says while the page leaves for another server reach the agent he left as a voice message before the page goes", async ({ playwright, request, baseURL }) => {
  test.setTimeout(120_000);
  const { there } = await twoServers(request, baseURL);
  await request.post("/__mock/config", { data: { callReplies: false, handoverHold: true } });
  const browser = await playwright.chromium.launch({ args: [...chromiumArgs, `--use-file-for-fake-audio-capture=${speechWav}`] });
  try {
    const context = await browser.newContext({ baseURL, permissions: ["microphone"], viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await slowHealth(page, there, 2600);
    await open(page, "#/rvn");
    await page.getByRole("button", { name: "Call RVN" }).click();
    let first: Frame | undefined;
    await expect
      .poll(
        async () => {
          first = (await frames(request)).find((f) => f.t === "call.utterance");
          return !!first;
        },
        { timeout: 45_000, intervals: [100] }
      )
      .toBe(true);
    const heard = Date.now();
    await request.post("/__mock/transfer-away", { data: { callId: String(first!.callId), agentId: "heartbit", environment: { name: "Mac", url: there } } });
    await page.waitForTimeout(Math.max(0, heard + 5_900 - Date.now()));
    await request.post("/__mock/release-transfer");
    await page.waitForURL((url) => url.origin === there, { timeout: 20_000 });
    await expectFrame(request, { t: "call.start", agentId: "heartbit" }, 15_000);
    const all = await frames(request);
    const voice = all.findIndex((f) => f.t === "voice.message" && f.agentId === "rvn");
    const start = all.findIndex((f) => f.t === "call.start" && f.agentId === "heartbit");
    expect(voice).toBeGreaterThanOrEqual(0);
    expect(all[voice].binarySize).toBeGreaterThan(1000);
    expect(start).toBeGreaterThan(voice);
  } finally {
    await browser.close();
  }
});
