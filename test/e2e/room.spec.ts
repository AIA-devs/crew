import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { expectFrame, expectJoined, frames, goOnline, liveTracks, open, trackMedia, trackPage } from "./helpers.ts";

trackPage(test);

type Marks = { frame?: number; audio?: number; large?: number; left?: number; on?: number; off?: number; said: string[]; keys: string[] };
type Place = { name: string; url: string };
type Seat = { agentId: string; name: string; look: null; environment: Place | null; task: null; state: "here" | "left"; leftAt: number | null };
type Box = { top: number; bottom: number; left: number; right: number; head: number; tile: { top: number; bottom: number; left: number; right: number }; shown: { top: number; bottom: number } };

function seat(agentId: string, name: string, leftAgoMs: number | null = null, environment: Place | null = null): Seat {
  return { agentId, name, look: null, environment, task: null, state: leftAgoMs === null ? "here" : "left", leftAt: leftAgoMs === null ? null : Date.now() - leftAgoMs };
}

function groupBoxes(stage: Locator): Promise<Box[]> {
  return stage.locator(".room-group").evaluateAll((groups) =>
    groups.map((group) => {
      const box = group.getBoundingClientRect();
      const tile = (group.querySelector(".room-tile") as Element).getBoundingClientRect();
      const shown = (group.closest(".room-groups") as Element).getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, head: (group.querySelector(".room-h") as Element).getBoundingClientRect().bottom, tile: { top: tile.top, bottom: tile.bottom, left: tile.left, right: tile.right }, shown: { top: shown.top, bottom: shown.bottom } };
    })
  );
}

function shownCaption(tile: Locator): Promise<{ text: string; cut: boolean }> {
  return tile.locator(".room-cap").evaluate((cap) => {
    const shown = [...cap.children].filter((el) => getComputedStyle(el).display !== "none");
    return { text: shown.map((el) => el.textContent).join(""), cut: shown.some((el) => el.scrollWidth > el.clientWidth + 0.5) };
  });
}

async function twoServers(request: APIRequestContext, baseURL: string | undefined, extra: Place[] = []): Promise<{ there: string }> {
  const here = new URL(baseURL as string);
  const there = `http://localhost:${here.port}`;
  await request.post("/__mock/config", { data: { environments: [{ name: "Studio", url: here.origin }, { name: "Mac", url: there, front: { agentId: "front", name: "Front" } }, ...extra] } });
  return { there };
}

async function callRvn(page: Page): Promise<string> {
  await open(page);
  await page.locator('[data-agent="rvn"]').click();
  await page.getByRole("button", { name: "Call RVN" }).click();
  const stage = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(stage.locator(".call-phase-label")).toHaveText("listening");
  await expect.poll(() => liveTracks(page), { timeout: 45_000 }).toBeGreaterThan(0);
  return (await page.locator(".callrow").last().getAttribute("data-call")) as string;
}

async function watchRoom(page: Page, move: { agentId: string; name: string; from: string }): Promise<void> {
  await page.addInitScript((want) => {
    const marks: Marks = { said: [], keys: [] };
    Object.assign(window, { __room: marks });
    const message = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage") as PropertyDescriptor;
    Object.defineProperty(WebSocket.prototype, "onmessage", {
      configurable: true,
      get(this: WebSocket) {
        return message.get?.call(this);
      },
      set(this: WebSocket, fn: ((this: WebSocket, ev: MessageEvent) => unknown) | null) {
        const wrapped = fn
          ? function (this: WebSocket, ev: MessageEvent) {
              if (marks.frame !== undefined && marks.audio === undefined && typeof ev.data === "string" && ev.data.startsWith('{"t":"call.audio"')) marks.audio = performance.now();
              if (marks.frame === undefined && typeof ev.data === "string" && ev.data.startsWith('{"t":"call",')) {
                const frame = JSON.parse(ev.data) as { call?: { agentId?: string; status?: string } };
                if (frame.call?.agentId === want.agentId && frame.call.status === "active") marks.frame = performance.now();
              }
              return fn.call(this, ev);
            }
          : null;
        message.set?.call(this, wrapped);
      }
    });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) {
      if (this.closest(".call-stage")) for (const one of Array.isArray(keyframes) ? keyframes : keyframes ? [keyframes] : []) marks.keys.push(...Object.keys(one));
      return animate.call(this, keyframes, options);
    };
    let said = "";
    new MutationObserver(() => {
      const now = performance.now();
      const stage = document.querySelector(".call-stage");
      if (!stage) return;
      if (marks.large === undefined && stage.querySelector(".call-name")?.textContent === want.name) marks.large = now;
      if (marks.left === undefined && [...stage.querySelectorAll(".room-left .room-name")].some((el) => el.textContent === want.from)) marks.left = now;
      const on = !!stage.querySelector(".room-joined.is-on");
      if (on && marks.on === undefined) marks.on = now;
      if (!on && marks.on !== undefined && marks.off === undefined) marks.off = now;
      const speech = stage.querySelector(".room-say .sr-only[aria-live]")?.textContent ?? "";
      if (speech && speech !== said) marks.said.push(speech);
      said = speech;
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"] });
  }, move);
}

function roomMarks(page: Page): Promise<Marks> {
  return page.evaluate(() => (window as unknown as { __room: Marks }).__room);
}

async function settled(stage: Locator): Promise<void> {
  await stage.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => null))));
}

function fits(page: Page): Promise<{ large: boolean; tiles: number; line: boolean; end: boolean }> {
  return page.evaluate(() => {
    const inside = (el: Element | null | undefined): boolean => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
    };
    const lines = document.querySelectorAll(".call-stage .tline");
    return {
      large: inside(document.querySelector(".call-stage .rings")),
      tiles: [...document.querySelectorAll(".call-stage .room-tile")].filter(inside).length,
      line: inside(lines[lines.length - 1]),
      end: inside(document.querySelector(".call-stage .ctl-end"))
    };
  });
}

async function switches(request: APIRequestContext): Promise<Record<string, unknown>[]> {
  return (await frames(request)).filter((f) => f.t === "call.switch");
}

for (const width of [390, 1280]) {
  test.describe(`the room at ${width} px`, () => {
    test.use({ viewport: { width, height: width < 700 ? 844 : 800 } });

    test(`a plain call at ${width} px: the agent large with its server and model, this server's agents and tasks, the other server, all fitting the screen`, async ({ page, request, baseURL }) => {
      test.setTimeout(60_000);
      await twoServers(request, baseURL);
      await trackMedia(page);
      await callRvn(page);
      const stage = page.getByRole("dialog", { name: "Call with RVN" });
      await expect(stage.locator(".st-agent")).toHaveText("Studio");
      await expect(stage.locator(".room-count")).toHaveText("1 in the room");
      await expect(stage.locator(".call-name")).toHaveText("RVN");
      await expect(stage.locator(".room-under")).toHaveText("Studio · Opus 5.6");
      await expect(stage.locator(".room-h")).toHaveText(["On Studio", "Other servers"]);
      await expect(stage.locator(".room-left")).toHaveCount(0);
      const bench = stage.locator(".room-here").getByRole("button", { name: "Bring HeartBit in" });
      await expect(bench).toHaveClass(/is-agent/);
      await expect(stage.locator(".room-here").getByRole("button", { name: "Bring RECAPP in" }).locator(".room-cap")).toHaveText("idle");
      await expect(stage.locator(".room-here .room-tile.is-task").first()).toBeAttached();
      const server = stage.getByRole("button", { name: "Go to Mac" });
      await expect(server).toHaveClass(/is-server/);
      await expect(server.locator(".room-cap")).toHaveText("Front");
      const tasks = stage.locator(".room-here .room-tile.is-task");
      await expect(tasks.filter({ hasText: "Миграция отчётов на новый API" }).locator(".room-cap")).toHaveText("RVN · working");
      await expect(tasks.filter({ hasText: "Пуш-уведомления iOS" }).locator(".room-cap")).toHaveText("HeartBit · failed");
      await expect(tasks.filter({ hasText: "Сверка выгрузки с бухгалтерией" })).toHaveCount(0);
      await expect(stage.locator(".tline-agent").last()).toContainText("Да, слушаю.");
      await settled(stage);
      const fit = await fits(page);
      expect(fit).toMatchObject({ large: true, line: true, end: true });
      expect(fit.tiles).toBeGreaterThanOrEqual(3);
    });

    test(`a transfer started by the agent at ${width} px: before the next agent is heard the arriving agent is large and joining…, the one who left is in Were here, the ring follows the next voice, the line stays 6 s and is read out once`, async ({ page, request }) => {
      test.setTimeout(60_000);
      await watchRoom(page, { agentId: "heartbit", name: "HeartBit", from: "RVN" });
      await trackMedia(page);
      const callId = await callRvn(page);
      await request.post("/__mock/config", { data: { legSpeechMs: 2500 } });
      await request.post("/__mock/transfer", { data: { callId, agentId: "heartbit" } });

      const stage = page.getByRole("dialog", { name: "Call with HeartBit" });
      await expect(stage.locator(".call-name")).toHaveText("HeartBit");
      await expect(stage.locator(".rings")).toHaveClass(/ph-joining/);
      await expect(stage.locator(".call-phase-label")).toHaveText("joining…");
      const left = stage.locator(".room-left");
      await expect(left.getByRole("button", { name: "Bring RVN in" })).toHaveClass(/is-dim/);
      await expect(left.locator(".room-cap")).toHaveText(/^left 0:0\d ago$/);
      await expect(stage.locator(".room-count")).toHaveText("2 in the room");
      await expectJoined(stage.locator(".room-joined"), "RVN left · HeartBit joined");
      await expect(stage.locator(".room-joined")).toHaveClass(/is-on/);

      await expect(stage.locator(".tline-agent").last()).toContainText("Я на связи, продолжаем.", { timeout: 10_000 });
      const heard = await roomMarks(page);
      expect(heard.audio).toBeDefined();
      expect(heard.large!).toBeLessThan(heard.audio!);
      expect(heard.left!).toBeLessThan(heard.audio!);
      await expect(stage.locator(".rings")).not.toHaveClass(/ph-joining/);
      await expect(stage.locator(".call-phase-label")).not.toHaveText("joining…");

      await expect(stage.locator(".room-joined")).not.toHaveClass(/is-on/, { timeout: 9_000 });
      const done = await roomMarks(page);
      expect(done.off! - done.on!).toBeGreaterThan(5_500);
      expect(done.off! - done.on!).toBeLessThan(7_000);
      expect(done.said).toEqual(["HeartBit joined, RVN left"]);
      expect(done.keys).toContain("transform");
      expect(done.keys.filter((key) => key !== "transform" && key !== "opacity")).toEqual([]);
    });

    test(`a press on a seat in Were here at ${width} px brings that agent back to its old seat`, async ({ page, request }) => {
      test.setTimeout(60_000);
      await trackMedia(page);
      const callId = await callRvn(page);
      await request.post("/__mock/room", { data: { callId, room: [seat("rvn", "RVN"), seat("heartbit", "HeartBit", 40_000)] } });
      const stage = page.getByRole("dialog", { name: "Call with RVN" });
      const tile = stage.locator(".room-left").getByRole("button", { name: "Bring HeartBit in" });
      await expect(tile.locator(".room-cap")).toHaveText(/^left 0:4\d ago$/);
      await expect(stage.locator(".room-here").getByRole("button", { name: "Bring HeartBit in" })).toHaveCount(0);
      await tile.click();
      const sent = await expectFrame(request, { t: "call.switch", callId });
      expect(sent.to).toEqual({ agentId: "heartbit" });
      expect(String(sent.clientId)).not.toBe("");
      const next = page.getByRole("dialog", { name: "Call with HeartBit" });
      await expect(next.locator(".room-left .room-name")).toHaveText(["RVN"]);
      await expect(next.locator(".room-count")).toHaveText("2 in the room");
      await expect(next.locator(".tline-agent").last()).toContainText("Я на связи, продолжаем.", { timeout: 10_000 });
      await expect(page.locator(".toast")).toHaveCount(0);
    });

    test(`a press on an agent of this server at ${width} px moves the call to it`, async ({ page, request }) => {
      test.setTimeout(60_000);
      await trackMedia(page);
      const callId = await callRvn(page);
      await page.getByRole("dialog", { name: "Call with RVN" }).locator(".room-here").getByRole("button", { name: "Bring RECAPP in" }).click();
      const sent = await expectFrame(request, { t: "call.switch", callId });
      expect(sent.to).toEqual({ agentId: "recapp" });
      const next = page.getByRole("dialog", { name: "Call with RECAPP" });
      await expect(next.locator(".room-left .room-name")).toHaveText(["RVN"]);
      await expectJoined(next.locator(".room-joined"), "RVN left · RECAPP joined");
      await expect(next.locator(".room-here").getByRole("button", { name: "Bring RECAPP in" })).toHaveCount(0);
      await expect(next.locator(".tline-agent").last()).toContainText("Я на связи, продолжаем.", { timeout: 10_000 });
    });

    test(`a press on another server's tile at ${width} px opens the call there, already large and joining…, with the seats it brought`, async ({ page, request, baseURL }) => {
      test.setTimeout(60_000);
      const { there } = await twoServers(request, baseURL);
      await trackMedia(page);
      const callId = await callRvn(page);
      await request.post("/__mock/config", { data: { legSpeechMs: 60_000 } });
      await page.getByRole("dialog", { name: "Call with RVN" }).getByRole("button", { name: "Go to Mac" }).click();
      const sent = await expectFrame(request, { t: "call.switch", callId });
      expect(sent.to).toEqual({ environment: "Mac" });
      await page.waitForURL((url) => url.origin === there && url.hash === "#/rvn", { timeout: 15_000 });
      const stage = page.getByRole("dialog", { name: "Call with RVN" });
      await expect(stage.locator(".rings")).toHaveClass(/ph-joining/);
      await expect(stage.locator(".call-phase-label")).toHaveText("joining…");
      await expect(stage.locator(".st-agent")).toHaveText("Mac");
      await expect.poll(async () => (await shownCaption(stage.locator(".room-left .room-tile"))).text).toMatch(width < 480 ? /^Studio · 0:0\d$/ : /^Studio · left 0:0\d ago$/);
      await expect(stage.locator(".room-left").getByRole("button", { name: "Bring RVN in" })).toBeVisible();
      await expect(stage.locator(".room-count")).toHaveText("2 in the room");
      await expectJoined(stage.locator(".room-joined"), "RVN · Studio left · RVN · Mac joined");
      await expect(stage.locator(".room-say .sr-only[aria-live]")).toHaveText("RVN on Mac joined, RVN on Studio left");
      await request.post("/__mock/speak", { data: { agentId: "rvn", text: "Я на связи, продолжаем." } });
      await expect(stage.locator(".tline-agent").last()).toContainText("Я на связи, продолжаем.", { timeout: 10_000 });
      await expect(stage.locator(".rings")).not.toHaveClass(/ph-joining/);
    });

    test(`a refused press at ${width} px puts the tiles back and shows the server's sentence; the next press goes through`, async ({ page, request }) => {
      test.setTimeout(60_000);
      await trackMedia(page);
      await callRvn(page);
      await request.post("/__mock/config", { data: { switchError: "HeartBit is already in a call." } });
      const stage = page.getByRole("dialog", { name: "Call with RVN" });
      const tile = stage.getByRole("button", { name: "Bring HeartBit in" });
      await tile.click();
      await expect(page.locator(".toast")).toHaveText("HeartBit is already in a call.");
      const [toast, top, controls] = await Promise.all([page.locator(".toast").boundingBox(), stage.locator(".st-top").boundingBox(), stage.locator(".ctl-end").boundingBox()]);
      expect(toast!.y).toBeLessThan(top!.y + top!.height);
      expect(toast!.y + toast!.height).toBeLessThan(controls!.y);
      await expect(tile).not.toHaveClass(/is-pending/);
      await expect(tile).not.toHaveAttribute("aria-disabled", /.*/);
      await expect(stage.locator(".room-tile.is-held")).toHaveCount(0);
      await expect(stage.locator(".call-name")).toHaveText("RVN");
      await request.post("/__mock/config", { data: { switchError: "" } });
      await stage.getByRole("button", { name: "Bring RECAPP in" }).click();
      await expect(page.getByRole("dialog", { name: "Call with RECAPP" })).toBeVisible();
      const sent = await switches(request);
      expect(sent.map((f) => f.to)).toEqual([{ agentId: "heartbit" }, { agentId: "recapp" }]);
      expect(sent[0].clientId).not.toBe(sent[1].clientId);
    });

    test(`two fast presses at ${width} px send one switch: the pressed tile is pending and the others take no press`, async ({ page, request }) => {
      test.setTimeout(60_000);
      await trackMedia(page);
      await callRvn(page);
      await request.post("/__mock/config", { data: { handoverHold: true } });
      const stage = page.getByRole("dialog", { name: "Call with RVN" });
      const heartbit = stage.getByRole("button", { name: "Bring HeartBit in" });
      const recapp = stage.getByRole("button", { name: "Bring RECAPP in" });
      await expect(recapp).toBeVisible();
      await stage.evaluate((el) => {
        const tile = (name: string) => el.querySelector<HTMLButtonElement>(`.room-tile[aria-label="${name}"]`);
        tile("Bring HeartBit in")?.click();
        tile("Bring HeartBit in")?.click();
        tile("Bring RECAPP in")?.click();
      });
      await expect(heartbit).toHaveClass(/is-pending/);
      await expect(heartbit).toHaveAttribute("aria-busy", "true");
      await expect(heartbit.locator(".room-cap")).toHaveText("joining…");
      await expect(recapp).toHaveAttribute("aria-disabled", "true");
      await recapp.click({ force: true });
      await request.post("/__mock/release-transfer");
      await expect(page.getByRole("dialog", { name: "Call with HeartBit" })).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Call with HeartBit" }).locator(".room-tile.is-pending")).toHaveCount(0);
      expect((await switches(request)).map((f) => f.to)).toEqual([{ agentId: "heartbit" }]);
    });

    test(`keyboard only at ${width} px: the tiles are buttons in reading order with a visible focus ring, Enter presses, Escape leaves the call alone`, async ({ page, request, baseURL }) => {
      test.setTimeout(60_000);
      await twoServers(request, baseURL);
      await trackMedia(page);
      const callId = await callRvn(page);
      await request.post("/__mock/room", { data: { callId, room: [seat("rvn", "RVN"), seat("heartbit", "HeartBit", 40_000)] } });
      const stage = page.getByRole("dialog", { name: "Call with RVN" });
      await expect(stage.locator(".room-left .room-tile")).toHaveCount(1);
      const order = await stage.locator(".room-tile").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
      expect(order[0]).toBe("Bring HeartBit in");
      expect(order[order.length - 1]).toBe("Go to Mac");
      await stage.getByRole("button", { name: "Minimize call" }).focus();
      const reached: (string | null)[] = [];
      for (const _ of order) {
        await page.keyboard.press("Tab");
        reached.push(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null));
      }
      expect(reached).toEqual(order);
      const ring = await page.evaluate(() => {
        const style = getComputedStyle(document.activeElement as Element);
        return { style: style.outlineStyle, width: style.outlineWidth };
      });
      expect(ring).toEqual({ style: "solid", width: "2px" });
      expect(await fits(page).then((fit) => fit.tiles)).toBeGreaterThan(0);

      await page.keyboard.press("Escape");
      await expect(stage).toBeVisible();
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Go to Mac");
      expect((await frames(request)).filter((f) => f.t === "call.end" || f.t === "call.switch")).toEqual([]);

      for (const _ of order.slice(1)) await page.keyboard.press("Shift+Tab");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Bring HeartBit in");
      await page.keyboard.press("Enter");
      const sent = await expectFrame(request, { t: "call.switch", callId });
      expect(sent.to).toEqual({ agentId: "heartbit" });
      await expect(page.getByRole("dialog", { name: "Call with HeartBit" }).locator(".room-left .room-name")).toHaveText(["RVN"]);
      await expect(page.getByRole("dialog", { name: "Call with HeartBit" }).getByRole("button", { name: "Bring RVN in" })).toBeFocused();
    });
  });
}

function shownTiles(stage: Locator): Promise<{ heading: boolean; tiles: number }[]> {
  return stage.locator(".room-group").evaluateAll((groups) =>
    groups.map((group) => {
      const inside = (r: DOMRect, c: DOMRect): boolean => r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5 && r.left >= c.left - 0.5 && r.right <= c.right + 0.5;
      const view = new DOMRect(0, 0, innerWidth, innerHeight);
      const list = (group.querySelector(".room-tiles") as Element).getBoundingClientRect();
      const row = (group.closest(".room-groups") as Element).getBoundingClientRect();
      const heading = inside((group.querySelector(".room-h") as Element).getBoundingClientRect(), view);
      const tiles = [...group.querySelectorAll(".room-tile")].filter((tile) => {
        const r = tile.getBoundingClientRect();
        return inside(r, view) && inside(r, list) && inside(r, row);
      }).length;
      return { heading, tiles };
    })
  );
}

function closePanels(page: Page): Promise<void> {
  return page.addInitScript(() => localStorage.setItem("crew.ui", JSON.stringify({ left: "rail", right: "hidden" })));
}

for (const [width, height, mode, panels] of [
  [390, 844, "row", "open"],
  [600, 860, "stacked", "open"],
  [1280, 800, "stacked", "open"],
  [1280, 800, "columns", "closed"],
  [1440, 900, "columns", "open"]
] as const) {
  test.describe(`the groups at ${width}×${height} with the panels ${panels}`, () => {
    test.use({ viewport: { width, height } });

    test(`at ${width} px the groups are ${mode === "row" ? "one row with inline headings" : mode === "stacked" ? "rows under their headings" : "three columns"}, and a seat on another server reads in full`, async ({ page, request, baseURL }) => {
      test.setTimeout(60_000);
      if (panels === "closed") await closePanels(page);
      const { there } = await twoServers(request, baseURL, [{ name: "Helios", url: "http://helios.invalid" }]);
      await trackMedia(page);
      const callId = await callRvn(page);
      await request.post("/__mock/room", { data: { callId, room: [seat("rvn", "RVN"), seat("heartbit", "HeartBit", 40_000), seat("front", "Front", 185_000, { name: "Mac", url: there })] } });
      const stage = page.getByRole("dialog", { name: "Call with RVN" });
      await expect(stage.locator(".room-h")).toHaveText(["Were here", "On Studio", "Other servers"]);
      await expect(stage.locator(".tline-agent").last()).toContainText("Да, слушаю.");
      await settled(stage);
      const wide = await stage.evaluate((el) => el.getBoundingClientRect().width);
      expect(mode === "row" ? wide < 480 : mode === "stacked" ? wide >= 480 && wide < 720 : wide >= 720).toBe(true);
      const boxes = await groupBoxes(stage);
      for (const box of boxes) expect(box.tile.top).toBeGreaterThanOrEqual(box.head - 0.5);
      for (let i = 1; i < boxes.length; i++) {
        if (mode === "stacked") expect(boxes[i]!.top).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom - 0.5);
        else {
          expect(Math.abs(boxes[i]!.top - boxes[0]!.top)).toBeLessThan(1);
          expect(boxes[i]!.left).toBeGreaterThanOrEqual(boxes[i - 1]!.right - 0.5);
        }
      }
      if (mode !== "row") for (const box of boxes) expect(box.tile.top >= box.shown.top - 0.5 && box.tile.left >= 0 && box.tile.bottom <= Math.min(height, box.shown.bottom + 0.5) && box.tile.right <= width).toBe(true);
      if (mode === "columns") expect(await shownTiles(stage)).toEqual([{ heading: true, tiles: expect.any(Number) }, { heading: true, tiles: expect.any(Number) }, { heading: true, tiles: expect.any(Number) }]);
      if (mode === "columns") for (const group of await shownTiles(stage)) expect(group.tiles).toBeGreaterThanOrEqual(2);
      const fit = await fits(page);
      expect(fit).toMatchObject({ large: true, line: true, end: true });
      expect(fit.tiles).toBeGreaterThanOrEqual(3);
      const front = await shownCaption(stage.locator(".room-left").getByRole("button", { name: "Bring Front in" }));
      expect(front.text).toMatch(mode === "row" ? /^Mac · 3:0\d$/ : /^Mac · left 3:0\d ago$/);
      expect(front.cut).toBe(false);
    });
  });
}

for (const [width, mode] of [
  [479, "row"],
  [480, "stacked"],
  [719, "stacked"],
  [720, "columns"]
] as const) {
  test.describe(`a stage ${width} px wide`, () => {
    test.use({ viewport: { width, height: 900 } });

    test(`at ${width} px of stage width the groups are ${mode === "row" ? "one row" : mode === "stacked" ? "rows" : "columns"}, and a row that does not fit shows that it scrolls`, async ({ page, request, baseURL }) => {
      test.setTimeout(60_000);
      await twoServers(request, baseURL);
      await trackMedia(page);
      const callId = await callRvn(page);
      await request.post("/__mock/room", { data: { callId, room: [seat("rvn", "RVN"), seat("heartbit", "HeartBit", 40_000), seat("recapp", "RECAPP", 60_000), seat("life", "Жизнь", 80_000)] } });
      const stage = page.getByRole("dialog", { name: "Call with RVN" });
      await expect(stage.locator(".room-left .room-tile")).toHaveCount(3);
      await settled(stage);
      expect(await stage.evaluate((el) => el.getBoundingClientRect().width)).toBe(width);
      const boxes = await groupBoxes(stage);
      if (mode === "stacked") expect(boxes[1]!.top).toBeGreaterThanOrEqual(boxes[0]!.bottom - 0.5);
      else expect(Math.abs(boxes[1]!.top - boxes[0]!.top)).toBeLessThan(1);
      const tiles = await stage.locator(".room-left .room-tile").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
      if (mode === "columns") expect(tiles[1]!).toBeGreaterThan(tiles[0]!);
      else expect(tiles[1]!).toBe(tiles[0]!);
      const scroller = mode === "row" ? stage.locator(".room-groups") : stage.locator(".room-here .room-tiles");
      const cue = await scroller.evaluate((el) => ({ scrolls: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1, bar: getComputedStyle(el).scrollbarWidth, more: el.classList.contains("is-more-x") || el.classList.contains("is-more") }));
      if (cue.scrolls) expect(cue).toEqual({ scrolls: true, bar: "thin", more: true });
    });
  });
}

test("after a good ack the press waits 5 s more for the next leg, then puts the tiles back with the sentence for a lost move", async ({ page, request }) => {
  test.setTimeout(60_000);
  await trackMedia(page);
  await callRvn(page);
  await request.post("/__mock/config", { data: { switchNoLeg: true } });
  const stage = page.getByRole("dialog", { name: "Call with RVN" });
  const tile = stage.getByRole("button", { name: "Bring HeartBit in" });
  await tile.click();
  await expect(tile).toHaveClass(/is-pending/);
  await expectFrame(request, { t: "call.switch" });
  await expect(page.locator(".toast")).toHaveText("The call did not reach HeartBit", { timeout: 9_000 });
  await expect(tile).not.toHaveClass(/is-pending/);
  await expect(stage.getByRole("button", { name: "Bring RECAPP in" })).not.toHaveAttribute("aria-disabled", /.*/);
  await expect(stage.locator(".call-name")).toHaveText("RVN");
});

test("a leg that arrives after the press gave up is still followed, and the toast goes", async ({ page, request }) => {
  test.setTimeout(60_000);
  await trackMedia(page);
  await callRvn(page);
  await request.post("/__mock/config", { data: { switchAckEarly: true, handoverHold: true } });
  const stage = page.getByRole("dialog", { name: "Call with RVN" });
  await stage.getByRole("button", { name: "Bring HeartBit in" }).click();
  await expect(page.locator(".toast")).toHaveText("The call did not reach HeartBit", { timeout: 9_000 });
  await expect(stage.locator(".room-tile.is-pending")).toHaveCount(0);
  await request.post("/__mock/release-transfer");
  const next = page.getByRole("dialog", { name: "Call with HeartBit" });
  await expect(next.locator(".room-left .room-name")).toHaveText(["RVN"]);
  await expect(page.locator(".toast")).toHaveCount(0);
  await expect(next.locator(".tline-agent").last()).toContainText("Я на связи, продолжаем.", { timeout: 10_000 });
});

test("a move to another server reads as one sequence: the page he leaves draws the arriving bird, and both pages name each agent's server", async ({ page, request, baseURL }) => {
  test.setTimeout(60_000);
  const { there } = await twoServers(request, baseURL);
  await request.post("/__mock/agent", { data: { id: "life", look: { shape: "round", color: "green", crest: "tuft" } } });
  await trackMedia(page);
  await page.route(`${there}/healthz`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await route.continue().catch(() => {});
  });
  const callId = await callRvn(page);
  await request.post("/__mock/transfer-away", { data: { callId, agentId: "life", environment: { name: "Mac", url: there } } });
  const leaving = page.getByRole("dialog", { name: "Call with RVN" });
  await expect(leaving.locator(".call-name")).toHaveText("Жизнь");
  await expect(leaving.locator(".rings .avatar")).toHaveClass(/avatar-art/);
  await expectJoined(leaving.locator(".room-joined"), "RVN · Studio left · Жизнь · Mac joined");
  await page.waitForURL((url) => url.origin === there && url.hash === "#/life", { timeout: 15_000 });
  const arrived = page.getByRole("dialog", { name: "Call with Жизнь" });
  await expectJoined(arrived.locator(".room-joined"), "RVN · Studio left · Жизнь · Mac joined");
  await expect(arrived.locator(".room-say .sr-only[aria-live]")).toHaveText("Жизнь on Mac joined, RVN on Studio left");
  const [minutes, seconds] = (await arrived.locator(".call-timer").textContent())!.split(":").map(Number);
  expect(minutes! * 60 + seconds!).toBeGreaterThanOrEqual(2);
});

test("a press with no answer gives up after 30 s with «The call did not reach …» and puts the tiles back", async ({ page, request }) => {
  test.setTimeout(60_000);
  await trackMedia(page);
  await callRvn(page);
  await page.clock.install();
  await request.post("/__mock/config", { data: { switchSilent: true } });
  const stage = page.getByRole("dialog", { name: "Call with RVN" });
  const tile = stage.getByRole("button", { name: "Bring HeartBit in" });
  const recapp = stage.getByRole("button", { name: "Bring RECAPP in" });
  await tile.click();
  await expect(tile).toHaveClass(/is-pending/);
  await expect(recapp).toHaveAttribute("aria-disabled", "true");
  await page.clock.fastForward(29_000);
  await expect(tile).toHaveClass(/is-pending/);
  await expect(page.locator(".toast")).toHaveCount(0);
  await page.clock.fastForward(1_500);
  await expect(page.locator(".toast")).toHaveText("The call did not reach HeartBit");
  await expect(tile).not.toHaveClass(/is-pending/);
  await expect(recapp).not.toHaveAttribute("aria-disabled", /.*/);
  await expect(stage.locator(".call-name")).toHaveText("RVN");
});

test("a press on a task moves the call to its voice chat, captioned as a task with its title", async ({ page, request }) => {
  test.setTimeout(60_000);
  const at = new Date().toISOString();
  await request.post("/__mock/agent", { data: { id: "rvn", subagents: [{ id: "t-push", title: "Пуш-уведомления iOS", state: "active", runStatus: "completed", activity: null, activityAt: at, link: "", branch: null }] } });
  await trackMedia(page);
  const callId = await callRvn(page);
  const stage = page.getByRole("dialog", { name: "Call with RVN" });
  const task = stage.locator('.room-here [data-tile="task:t-push"]');
  await expect(task).toHaveAccessibleName("Bring Пуш-уведомления iOS in");
  await expect(task).toHaveClass(/is-task/);
  await expect(task.locator(".room-cap")).toHaveText("RVN · idle");
  await task.click();
  const sent = await expectFrame(request, { t: "call.switch", callId });
  expect(sent.to).toEqual({ threadId: "t-push" });
  const next = page.getByRole("dialog", { name: "Call with Пуш-уведомления iOS" });
  await expect(next.locator(".room-under")).toHaveText(/^task/);
  await expect(next.locator(".room-chip")).toHaveText("Пуш-уведомления iOS");
  await expect(next.locator(".room-left .room-name")).toHaveText(["RVN"]);
});

test.describe("with reduced motion", () => {
  test.use({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });

  test("a transfer cross-fades: opacity only, nothing moves", async ({ page, request }) => {
    test.setTimeout(60_000);
    await watchRoom(page, { agentId: "heartbit", name: "HeartBit", from: "RVN" });
    await trackMedia(page);
    const callId = await callRvn(page);
    await request.post("/__mock/transfer", { data: { callId, agentId: "heartbit" } });
    const stage = page.getByRole("dialog", { name: "Call with HeartBit" });
    await expectJoined(stage.locator(".room-joined"), "RVN left · HeartBit joined");
    await expect(stage.locator(".room-left").getByRole("button", { name: "Bring RVN in" })).toBeVisible();
    const marks = await roomMarks(page);
    expect(marks.keys).toContain("opacity");
    expect(marks.keys.filter((key) => key !== "opacity")).toEqual([]);
    expect(await stage.locator(".room-joined").evaluate((el) => getComputedStyle(el).transform)).toBe("none");
  });
});

test("the seats survive a reconnect: the call rebuilt from the snapshot keeps its room", async ({ page, request }) => {
  test.setTimeout(60_000);
  await trackMedia(page);
  const callId = await callRvn(page);
  await request.post("/__mock/transfer", { data: { callId, agentId: "heartbit" } });
  const stage = page.getByRole("dialog", { name: "Call with HeartBit" });
  await expect(stage.locator(".room-count")).toHaveText("2 in the room");
  await expect(stage.locator(".tline-agent").last()).toContainText("Я на связи, продолжаем.", { timeout: 10_000 });
  await request.post("/__mock/offline", { data: { on: true } });
  await expect(stage.locator(".call-phase-label")).toHaveText("offline");
  await request.post("/__mock/clear-frames");
  await request.post("/__mock/offline", { data: { on: false } });
  await goOnline(page);
  await expectFrame(request, { t: "call.accept" }, 15_000);
  await expect(stage.locator(".call-phase-label")).not.toHaveText("offline");
  await expect(stage.locator(".room-count")).toHaveText("2 in the room");
  await expect(stage.locator(".room-left .room-name")).toHaveText(["RVN"]);
});

test("«joining…» gives way to muted while he is muted, and lasts at most 10 s without the next agent's voice", async ({ page, request }) => {
  test.setTimeout(60_000);
  await trackMedia(page);
  const callId = await callRvn(page);
  await request.post("/__mock/config", { data: { legSpeechMs: 60_000 } });
  await request.post("/__mock/transfer", { data: { callId, agentId: "heartbit" } });
  const stage = page.getByRole("dialog", { name: "Call with HeartBit" });
  const pill = stage.locator(".call-phase-label");
  await expect(pill).toHaveText("joining…");
  await stage.getByRole("button", { name: "Mute microphone" }).click();
  await expect(pill).toHaveText("muted");
  await expect(stage.locator(".rings")).toHaveClass(/ph-joining/);
  await stage.getByRole("button", { name: "Unmute microphone" }).click();
  await expect(pill).toHaveText("joining…");
  await expect(pill).not.toHaveText("joining…", { timeout: 12_000 });
  await expect(stage.locator(".rings")).not.toHaveClass(/ph-joining/);
});

test.describe("with the stage collapsed into the call bar", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a move shows the transfer line in the bar for 6 s and is announced from outside the collapsed stage", async ({ page, request }) => {
    test.setTimeout(60_000);
    await trackMedia(page);
    const callId = await callRvn(page);
    await page.getByRole("dialog", { name: "Call with RVN" }).getByRole("button", { name: "Back to the chat" }).click();
    const bar = page.locator(".callbar");
    await expect(bar.locator(".bar-title")).toHaveText("Call with RVN");
    await request.post("/__mock/transfer", { data: { callId, agentId: "heartbit" } });
    await expect(bar.locator(".bar-title")).toHaveText("RVN left · HeartBit joined");
    await expect(bar.locator(".sr-only[aria-live]")).toHaveText("HeartBit joined, RVN left");
    await expect(bar).not.toHaveAttribute("aria-hidden", "true");
    await expect(page.locator(".call-stage")).toHaveAttribute("aria-hidden", "true");
    await expect(bar.locator(".bar-title")).toHaveText("Call with HeartBit", { timeout: 8_000 });
    await expect(bar.locator(".sr-only[aria-live]")).toHaveText("");
  });
});
