import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { sheetPolicy } from "../../server/sheet/runtime.ts";
import type { RoomSeat } from "../../web/src/types.ts";
import { expectFrame, frames, liveTracks, open, shot, trackMedia, trackPage } from "./helpers.ts";

trackPage(test);
test.setTimeout(60_000);

const host: RoomSeat = { agentId: "rvn", name: "RVN", look: "round-indigo-gear", environment: null, task: null, state: "here", leftAt: null };
const local: RoomSeat = { ...host, agentId: "heartbit", name: "HeartBit", look: "round-pink-heart" };
const remote: RoomSeat = { ...host, agentId: "heartbit", name: "Atlas", look: "tri-teal-antenna", environment: { name: "Lab", url: "https://lab.invalid" } };
const birds = [host, local, remote];

async function broadcast(request: APIRequestContext, data: object) {
  expect((await request.post("/__mock/broadcast", { data })).ok()).toBe(true);
}

async function start(page: Page, request: APIRequestContext, baseURL: string) {
  await request.post("/__mock/config", { data: { switchSilent: true, environments: [
    { name: "Studio", url: baseURL }, { ...remote.environment, front: { agentId: remote.agentId, name: remote.name } }
  ] } });
  await page.route("**/sheet.html", (route) => route.fulfill({
    contentType: "text/html",
    headers: { "content-security-policy": sheetPolicy("meetingfixture") },
    body: readFileSync(new URL("../../server/sheet/runtime.html", import.meta.url), "utf8").replaceAll("__CREW_NONCE__", "meetingfixture")
  }));
  await trackMedia(page);
  await open(page);
  await page.locator('[data-agent="rvn"]').click();
  await page.getByRole("button", { name: "Call RVN" }).click();
  await expect.poll(() => liveTracks(page), { timeout: 45_000 }).toBeGreaterThan(0);
  const id = (await page.locator(".callrow").last().getAttribute("data-call"))!;
  const startedAt = new Date(Date.now() - 69_000).toISOString();
  let revision = 0;
  const update = (activeSpeaker: RoomSeat, floorVersion: number, participants = birds, pendingSpeaker: RoomSeat | null = null) =>
    broadcast(request, { t: "call", call: {
      id, agentId: host.agentId, startedAt, firstAt: startedAt, direction: "in", status: "active", reason: null, endedAt: null,
      floor: { roomId: id, floorVersion, revision: ++revision, activeSpeaker, pendingSpeaker, participants, scopes: [
        { kind: "server", name: "Lab", environment: "Lab", agentId: remote.agentId, agentName: remote.name, local: false },
        { kind: "server", name: "West", environment: "West", agentId: null, agentName: null, error: "No orchestrator configured" },
        { kind: "project", name: "Test", environment: "Studio", agentId: null, agentName: null, error: "Several possible orchestrators", local: true }
      ] },
      room: participants, transcript: [
        { who: "agent", speaker: host, text: "The build is ready.", at: startedAt },
        { who: "agent", speaker: activeSpeaker, text: "Here’s how the request reaches the worker.", at: startedAt }
      ]
    } });
  await update(host, 1);
  await expect(page.locator(".meet-bird.is-active")).toContainText(host.name);
  return { id, update };
}

async function fits(control: Locator) {
  await expect(control).toBeVisible();
  expect(await control.evaluate((el) => {
    const b = el.getBoundingClientRect();
    const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return b.width >= 44 && b.height >= 44 && b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight && !!hit && el.contains(hit);
  })).toBe(true);
}

async function allControls(page: Page) {
  for (const button of await page.locator(".meet-controls button").all()) await fits(button);
  await expect(page.locator(".meet-clock")).toHaveCount(1);
  await expect(page.locator(".meet-clock")).toHaveText(/^1:/);
}

test("one microphone, FIFO across servers, private drafts and repeated named switches in a single call", async ({ page, request, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { id, update } = await start(page, request, baseURL!);
  const original = page.url();
  const active = page.locator(".meet-bird.is-active");
  const ready = [host, { ...local, handRaised: true, handOrder: 18 }, { ...remote, handRaised: true, handOrder: 11 }];
  await update(host, 1, ready);
  await expect(page.locator(".meet-rail .meet-name")).toHaveText(["Atlas", "HeartBit"]);
  await expect(page.locator(".meet-rail .meet-hand")).toHaveText(["1", "2"]);
  await expect(active).toContainText("RVN");
  await shot(page, "meeting-room");
  await allControls(page);
  await page.getByRole("button", { name: /People, / }).click();
  await expect(page.getByRole("button", { name: "Server Lab, Atlas" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Server West, No orchestrator configured" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Project Test · Studio, Several possible orchestrators" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Invite Lab" })).toHaveCount(0);
  await shot(page, "meeting-people");
  await page.keyboard.press("Escape");
  const draft = page.locator(".meet-editor input");
  const compose = page.getByRole("button", { name: "Message in call" });
  await compose.click();
  await draft.fill("private draft for host");
  await update(remote, 2, [host, ready[1], remote]);
  await expect(active).toContainText("Atlas");
  await expect(draft).toHaveCount(0);
  await expect(page.locator(".meet-rail .meet-hand")).toHaveText("1");
  await expect(page.locator(".meet-captions strong")).toHaveText(["RVN", "Atlas · Lab"]);
  await compose.click();
  await expect(draft).toHaveValue("");
  await draft.fill("private draft for Lab");
  await update(host, 3, [host, ready[1], remote]);
  await expect(draft).toHaveCount(0);
  await compose.click();
  await draft.fill("private draft for Studio");
  await update(local, 4);
  await expect(draft).toHaveCount(0);
  await expect(page.locator(".meet-rail .meet-hand")).toHaveCount(0);
  expect((await frames(request)).filter((f) => f.t === "call.switch" || f.t === "call.text")).toEqual([]);
  await page.getByRole("button", { name: /Switch to Atlas/ }).click();
  await expectFrame(request, { t: "call.switch", callId: id });
  await update(local, 4, birds, remote);
  await expect(page.locator(".meet-status")).toContainText("Connecting to Atlas");
  await expect(page.getByRole("button", { name: /Switch to RVN/ })).toHaveAttribute("aria-disabled", "true");
  await update(remote, 5);
  await page.getByRole("button", { name: /Switch to HeartBit/ }).click();
  await update(local, 6);
  await expect(active).toContainText("HeartBit");
  const moves = (await frames(request)).filter((f) => f.t === "call.switch");
  expect(moves.map((f) => f.to)).toEqual([{ agentId: remote.agentId, environment: "Lab" }, { agentId: local.agentId }]);
  expect(JSON.stringify(moves)).not.toMatch(/draft|build|worker|transcript|presentation|summary/);
  expect(page.url()).toBe(original);
  expect(await liveTracks(page)).toBe(1);
  await page.getByRole("button", { name: "Minimize call" }).click();
  await expect(page.locator(".callbar .bar-title")).toHaveText("Call with HeartBit");
  await update(remote, 7);
  await expect(page.locator(".callbar .bar-title")).toHaveText("Call with Atlas · Lab");
  await page.getByRole("button", { name: "Open call screen" }).click();
  await page.getByRole("button", { name: "End call" }).click();
  await expectFrame(request, { t: "call.end", callId: id });
  await expect.poll(() => liveTracks(page)).toBe(0);
});

test("phone and landscape controls stay reachable while drawing, switching, expanding and reopening a share", async ({ page, request, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { id, update } = await start(page, request, baseURL!);
  await update(local, 2);
  await shot(page, "meeting-phone");
  const drawing = {
    t: "call.presentation", callId: id, agentId: local.agentId, floorVersion: 2, id: "drawing-1", rev: 1, kind: "drawing", title: "Request flow", event: "start",
    sheet: { kind: "drawing", title: "Request flow", layers: [{ id: "one", svg: '<rect x="110" y="280" width="360" height="160" class="box c1"/><text x="290" y="375" class="t">API</text><line x1="470" y1="360" x2="720" y2="360" class="arrow"/><rect x="730" y="280" width="360" height="160" class="box c2"/><text x="910" y="375" class="t">Worker</text>', at: 1 }], focus: null }
  };
  await broadcast(request, drawing);
  const pane = page.locator(".meet-share");
  const diagram = pane.frameLocator("iframe[title='Request flow']").locator("svg text").last();
  await expect(diagram).toHaveText("Worker");
  await update(remote, 3);
  await expect(page.locator(".meet-bird.is-active")).toContainText("Atlas");
  await expect(page.locator(".meet-bird.was-presenting")).toContainText("HeartBit");
  await expect(page.locator(".meet-bird.was-presenting")).toBeInViewport({ ratio: 0.99 });
  await expect(pane).toHaveAccessibleName("Presentation by HeartBit · Studio");
  await expect(diagram).toBeVisible();
  await shot(page, "meeting-presentation");
  await allControls(page);
  await page.getByRole("button", { name: "Hide presentation" }).click();
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 600;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 960, 600);
    ctx.fillStyle = "#121414";
    ctx.font = "40px sans-serif";
    ctx.fillText("Build passed", 350, 300);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  });
  await broadcast(request, { t: "call.presentation", callId: id, agentId: remote.agentId, floorVersion: 3, id: "demo-1", rev: 1,
    kind: "demo", title: "Build", event: "start", demo: { jpeg, action: "Run tests", paused: true, cursor: { x: 550, y: 310, click: 1 } } });
  await expect(pane).toHaveAccessibleName("Presentation by Atlas · Lab");
  await expect(pane.getByRole("img", { name: "Run tests" })).toBeVisible();
  await broadcast(request, { ...drawing, id: "stale", title: "Stale" });
  await expect(page.locator(".meet-share-title")).toHaveText("Build");
  const thumbnail = pane.locator(".presentation-thumbnail iframe");
  await expect(thumbnail).toBeVisible();
  expect((await thumbnail.boundingBox())!.width).toBeLessThan(80);
  await page.getByRole("button", { name: "Full screen" }).click();
  await expect(page.locator(".meet-rail")).toBeHidden();
  await allControls(page);
  await pane.getByRole("button", { name: /View HeartBit/ }).click();
  await expect(pane).toHaveAccessibleName("Presentation by HeartBit · Studio");
  await expect(diagram).toBeVisible();
  await pane.getByRole("button", { name: /View Atlas/ }).click();
  await page.getByRole("button", { name: "Return to room" }).click();
  for (const [width, height] of [[320, 568], [667, 375], [844, 390], [1280, 800], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await allControls(page);
    await fits(page.getByRole("button", { name: "Full screen" }));
    await expect(pane.getByRole("img", { name: "Build", exact: true })).toBeInViewport();
    await expect(page.locator(".meet-captions p:last-child")).toBeInViewport();
    await shot(page, "meeting-demo-" + width);
    if (height < 400) {
      const picture = pane.getByRole("img", { name: "Build", exact: true });
      const before = (await picture.boundingBox())!.height;
      await page.getByRole("button", { name: "Full screen" }).click();
      await allControls(page);
      await fits(page.getByRole("button", { name: "Return to room" }));
      expect((await picture.boundingBox())!.height).toBeGreaterThan(before);
      await shot(page, "meeting-expanded-" + width);
      await page.getByRole("button", { name: "Return to room" }).click();
    }
  }
  await page.getByRole("button", { name: "Hide presentation" }).click();
  await expect(pane).toBeHidden();
  await page.getByRole("button", { name: "Show presentation" }).click();
  await expect(pane).toBeVisible();
  await page.getByRole("button", { name: "Captions" }).click();
  await expect(page.locator(".meet-captions")).toHaveCount(0);
  await page.getByRole("button", { name: "Mute microphone" }).click();
  await expect(page.getByRole("button", { name: "Unmute microphone" })).toBeVisible();
  await page.getByRole("button", { name: /People, / }).click();
  await expect(page.getByRole("button", { name: "Invite RECAPP" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("complementary", { name: "People" })).toHaveCount(0);
  expect((await frames(request)).filter((f) => f.t === "call.start")).toHaveLength(1);
  expect(await liveTracks(page)).toBe(1);
});
