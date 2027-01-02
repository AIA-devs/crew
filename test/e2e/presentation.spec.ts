import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CallManager } from "../../server/voice/call.ts";
import { pcmToWav } from "../../server/voice/wav.ts";
import { silentMp3 } from "../../server/voice/silence.ts";
import { boot, fakeVoice, makeApp, type TestApp } from "../helpers.ts";
import { testBoard } from "../presentation-app.ts";
import { liveTracks, speechWav, trackMedia } from "./helpers.ts";

const dist = process.env.CREW_PRESENT_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url));

async function setup(port: number) {
  const speech = readFileSync(speechWav);
  const hz = speech.readUInt32LE(24);
  const clip = pcmToWav(speech.subarray(44 + hz, 44 + hz + Math.round(hz * 0.173) * 2), hz);
  const voice = { ...fakeVoice, speak: async (text: string) => text.startsWith("Check ") ? clip : silentMp3() };
  const app = makeApp({
    env: { CREW_WEB_DIST: dist, CREW_SPEECH_RATE: "1", CREW_DEMO_APPS: JSON.stringify({ beta: { projects: port } }) },
    overrides: { voice, calls: (deps) => new CallManager({ ...deps, fillerDelayMs: 60000 }) }
  });
  const url = "http://127.0.0.1:" + await app.listen();
  const threads = await boot(app);
  const cli = async (...args: string[]) => {
    const script = fileURLToPath(new URL("../../cli/crew.ts", import.meta.url));
    const env = { CREW_HOME: app.fx.home, CREW_CONFIG_DIR: app.fx.cfg.configDir, CREW_PORT: new URL(url).port, T3CODE_THREAD_ID: threads.beta };
    const result = await promisify(execFile)(process.execPath, ["--no-warnings", script, "demo", ...args], { env, timeout: 10000 });
    return result.stdout.trim();
  };
  const issue = async (agent: keyof typeof threads, command: string, body: object, status = 200) => {
    const response = await fetch(url + "/api/cli/" + command, {
      method: "POST",
      headers: { authorization: "Bearer " + app.token, "x-crew-thread": threads[agent], "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(status);
    return data;
  };
  return { app, url, threads, issue, cli };
}

async function start(page: Page, app: TestApp, url: string, local = false) {
  if (!local) await page.addInitScript(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function(data) {
      if (typeof data === "string" && data.includes('"localDemo"')) {
        const frame = JSON.parse(data);
        delete frame.localDemo;
        data = JSON.stringify(frame);
      }
      send.call(this, data);
    };
  });
  await trackMedia(page);
  await page.addInitScript(() => {
    const marks: Record<string, number> = {};
    Object.assign(window, { marks });
    const play = AudioBufferSourceNode.prototype.start;
    let spoken = 0;
    AudioBufferSourceNode.prototype.start = function (...args) {
      play.apply(this, args);
      if (this.buffer && Math.abs(this.buffer.duration - 0.173) < 0.001 && this.context.state === "running") {
        marks["step" + spoken++] = Date.now() + Math.round(((args[0] ?? 0) - this.context.currentTime) * 1000);
      }
    };
    const frame = () => {
      const layers = document.querySelectorAll<SVGGElement>("#crew-layers > g");
      for (const layer of layers) {
        const name = layer.textContent!;
        const label = layer.querySelector("text");
        if (marks[name] || !label || Number(getComputedStyle(label).opacity) < 0.1) continue;
        marks[name] = Date.now();
      }
      requestAnimationFrame(frame);
    };
    if (window !== window.top) requestAnimationFrame(frame);
    else document.addEventListener("load", (event) => {
      const image = event.target;
      if (!(image instanceof HTMLImageElement) || !image.closest(".presentation > .presentation-body")) return;
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      const [red, green, blue] = ctx.getImageData(10, 10, 1, 1).data;
      const state = red < 50 && green > 140 ? "saved" : red < 80 && blue > 150 ? "persisted" : "ready";
      requestAnimationFrame(() => requestAnimationFrame(() => { marks[state] ??= Date.now(); }));
    }, true);
  });
  await page.goto(url + "/#/alpha");
  await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 15000 });
  await page.getByRole("button", { name: "Call Alpha" }).first().click();
  await expect(page.locator(".meet")).toBeVisible({ timeout: 15000 });
  await expect.poll(() => liveTracks(page), { timeout: 20000 }).toBeGreaterThan(0);
  return app.calls.activeCall("alpha")!.id;
}

async function painted(page: Page, key: string, drawing = false) {
  let time = 0;
  await expect.poll(async () => {
    const frame = drawing ? page.frames().find((frame) => frame.url().endsWith("/sheet.html")) : page;
    if (frame) time = await frame.evaluate((label) => (window as any).marks[label] ?? 0, key);
    return time;
  }, { timeout: 15000 }).toBeGreaterThan(0);
  return time;
}

test("legacy viewer: the meeting shows the bird's actual browser and backend writes, while keeping the previous drawing private", async ({ page }) => {
  test.setTimeout(90000);
  const target = await testBoard();
  const { url, app, threads, issue, cli } = await setup(target.port);
  let drawingId: string | undefined;
  let demoId: string | undefined;
  const draw = (body: object, status?: number) => issue("alpha", "draw", { ...body, presentationId: drawingId }, status);
  const demo = (body: object, status?: number) => issue("beta", "demo", { ...body, presentationId: demoId }, status);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    const callId = await start(page, app, url);
    await page.getByRole("button", { name: "Mute microphone", exact: true }).click();
    await expect.poll(() => (app.calls as CallManager).hearingNow(callId)).toBe(false);
    const timings: number[] = [];
    const offsets: number[] = [];
    for (const [index, label] of ["Input", "Mid", "Found"].entries()) {
      const now = Date.now();
      drawingId = (await draw({ op: "use", as: "n" + index, key: "node", params: { x: 80 + index * 350, y: 300, label }, say: "Check " + label + "." })).id;
      const visible = await painted(page, label, true);
      timings.push(visible - now);
      offsets.push(visible - await painted(page, "step" + index));
    }
    await draw({ op: "focus", id: "n1" });
    const pane = page.locator(".presentation");
    await expect(pane).toHaveAttribute("data-rev", "4");
    const layer = pane.frameLocator("iframe").locator('[data-layer="n0"]');
    await expect(layer).toHaveCSS("opacity", "0.56");
    await expect.poll(() => app.calls.activeCall("alpha")?.transcript.some((line) => line.text.includes("Input"))).toBe(true);
    await app.meeting.switch(callId, { agentId: "beta" });
    await expect(page.locator(".meet-bird.is-active")).toContainText("Beta");
    await expect(layer).toBeVisible();
    await draw({ op: "clear" }, 409);
    expect(app.fake.sentTo(threads.beta).join(" ")).not.toContain("Check Input");
    expect(await cli("list")).toBe("projects");
    await demo({ op: "start", target: url }, 403);
    const opened = Date.now();
    demoId = (await demo({ op: "start", target: "projects" })).id;
    const first = await painted(page, "ready") - opened;
    await expect(pane.getByRole("img", { name: "projects", exact: true })).toBeVisible();
    await issue("beta", "demo", { op: "click", target: "Save", presentationId: drawingId }, 409);
    const previous = pane.getByRole("button", { name: /View Alpha/ });
    await expect(previous).toBeVisible();
    const thumb = previous.locator("iframe");
    await expect(thumb).toBeAttached();
    expect((await thumb.boundingBox())!.width).toBeLessThan(80);
    await previous.click();
    await expect(pane.locator(":scope > .presentation-body").frameLocator("iframe").getByText("Input")).toBeVisible();
    await pane.getByRole("button", { name: /View Beta/ }).click();
    await page.getByRole("button", { name: "Full screen" }).click();
    await pane.getByRole("button", { name: "Pause" }).click();
    await expect(pane.getByRole("button", { name: "Resume" })).toBeVisible();
    await demo({ op: "click", target: "Save" }, 409);
    await demo({ op: "resume" }, 409);
    await pane.getByRole("button", { name: "Resume" }).click();
    await expect(pane.getByRole("button", { name: "Pause" })).toBeVisible();
    await demo({ op: "fill", target: "Secret", value: "invalid" }, 400);
    const name = "Test " + randomUUID().slice(0, 7);
    expect(await cli("--on", demoId!, "inspect")).toContain("Save");
    await cli("--on", demoId!, "fill", "Name", name);
    const commandAt = Date.now();
    await demo({ op: "click", target: "Save" });
    await expect(pane.getByRole("img", { name: "Click" })).toBeVisible();
    const green = await painted(page, "saved");
    const state = target.state();
    expect(state).toMatchObject({ saved: name, clicks: 1, blocked: 0 });
    console.log({ drawingMs: timings, relativeToAudioMs: offsets, demoStartMs: first, commandToPaintMs: green - commandAt, clickToPaintMs: green - state.clickAt });
    await demo({ op: "reload" });
    expect(await painted(page, "persisted")).toBeGreaterThan(green);
    await expect.poll(() => target.state().reads).toBeGreaterThan(state.reads);
    expect(target.state()).toMatchObject({ saved: name, clicks: 1, blocked: 0 });
    await page.getByRole("button", { name: "Return to room" }).click();
    const socket = app.hub.callSockets.get(callId)!;
    socket.terminate();
    await expect.poll(() => app.hub.callSockets.get(callId) != null && app.hub.callSockets.get(callId) !== socket, { timeout: 20000 }).toBe(true);
    await expect(pane.getByRole("button", { name: "Stop demo" })).toBeVisible({ timeout: 15000 });
    await expect(pane.getByRole("button", { name: "Resume" })).toBeVisible();
    await demo({ op: "click", target: "Save" }, 409);
    await pane.getByRole("button", { name: "Stop demo" }).click();
    await expect(pane.getByRole("img", { name: "projects", exact: true })).toHaveCount(0);
    await demo({ op: "click", target: "Save" }, 409);
    await app.meeting.switch(callId, { agentId: "alpha" });
    expect(app.fake.sentTo(threads.alpha).join(" ")).not.toContain(name);
    expect(app.calls.activeCall("alpha")!.id).toBe(callId);
    await expect.poll(() => liveTracks(page)).toBeGreaterThan(0);
    await page.getByRole("button", { name: "End call" }).click();
    await expect(pane).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await app.cleanup();
    target.close();
  }
});

test("legacy viewer: take over the same app, edit and navigate, ask the speaker, then leave a frozen view", async ({ page }) => {
  test.setTimeout(100_000);
  const target = await testBoard(160);
  const { url, app, threads, issue } = await setup(target.port);
  try {
    const callId = await start(page, app, url);
    const speak = (text: string) => (app.calls as CallManager).utterance(callId, Buffer.from("FAKE:" + text), "audio/wav", randomUUID());
    await speak("Switch to Beta.");
    await expect(page.locator(".meet-bird.is-active")).toContainText("Beta");
    const { id } = await issue("beta", "demo", { op: "start", target: "projects" });
    const demo = (body: object, status = 200) => issue("beta", "demo", { ...body, presentationId: id }, status);
    const pane = page.locator(".presentation");
    const live = pane.getByRole("application", { name: "Live test app" });
    const field = pane.getByRole("textbox", { name: "Test data" });
    const button = (name: string) => pane.getByRole("button", { name, exact: true });
    const at = async (x: number, y: number) => {
      const rect = (await live.boundingBox())!;
      return [rect.x + x * rect.width / 960, rect.y + y * rect.height / 600] as const;
    };
    const click = async (x: number, y: number) => page.mouse.click(...await at(x, y));
    await expect(live).toBeVisible();
    await painted(page, "ready");
    await demo({ op: "fill", target: "Name", value: "From the bird" });
    await click(545, 225);
    const first = await painted(page, "saved");
    expect(target.state()).toMatchObject({ saved: "From the bird", clicks: 1 });
    const { lastPoint } = target.state();
    expect(Math.abs(lastPoint.x - 545)).toBeLessThanOrEqual(1);
    expect(Math.abs(lastPoint.y - 225)).toBeLessThanOrEqual(1);
    console.log({ callerClickToPaintMs: first - target.state().clickAt, lastPoint });
    await demo({ op: "click", target: "Save" }, 409);
    await demo({ op: "resume" }, 409);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(button("Give back")).toBeVisible();
    await live.focus();
    await page.keyboard.press("ArrowLeft");
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Fast keys");
    await expect(field).toHaveValue("Fast keys");
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    await click(220, 390);
    await expect(pane.getByText("Choose a safe test control")).toBeVisible();
    await expect(field).toHaveCount(0);
    const socket = app.hub.callSockets.get(callId)!;
    let refreshed = false;
    const refresh = (data: unknown, binary: boolean) => {
      if (binary) return;
      const frame = JSON.parse(String(data));
      if (frame.t !== "call.present" || frame.input?.op !== "click") return;
      socket.off("message", refresh);
      refreshed = true;
      app.meeting.controlPresentation(callId, { action: "sync", floorVersion: frame.floorVersion });
    };
    socket.prependListener("message", refresh);
    await click(310, 225);
    await page.keyboard.type("Fast entry");
    await expect.poll(() => refreshed).toBe(true);
    await expect(field).toHaveValue("Fast entry");
    await field.press("Escape");
    await expect(live).toBeVisible();
    await click(310, 225);
    await expect(field).toBeVisible();
    const tooLong = "x".repeat(161);
    await field.fill(tooLong);
    await button("Apply").click();
    await expect(field).toHaveJSProperty("validationMessage", "Use at most 160 characters.");
    await expect(field).toHaveValue(tooLong);
    const privateText = "Fixture-" + randomUUID().repeat(3) + "-Osprey";
    await field.fill(privateText);
    await button("Zoom in").click();
    await button("Apply").click();
    await expect(field).toHaveCount(0);
    await expect(pane.getByText("Field filled. Drag to pan, then save in the app.")).toBeVisible();
    await button("Fit demo").click();
    await button("Give back").click();
    await expect(button("Take control")).toBeVisible();
    await demo({ op: "click", target: "Save" });
    await expect.poll(() => target.state().saved).toBe(privateText);
    await expect.poll(async () => (await demo({ op: "inspect" })).text).toContain("Write complete 2");
    expect((await demo({ op: "inspect" })).text).not.toMatch(/Fix…|Fixtur|O-s-p-r-e-y/);
    await speak("Has that test change appeared?");
    await expect.poll(() => app.fake.sentTo(threads.beta).join(" ")).toContain("that test change");
    expect(app.fake.sentTo(threads.beta).join(" ")).not.toMatch(/Fix…|Fixtur|O-s-p-r-e-y/);
    await click(690, 130);
    await expect(button("Give back")).toBeVisible();
    const view = async () => (await demo({ op: "inspect" })).text;
    await expect.poll(view).toContain("Project details");
    await page.mouse.move(...await at(740, 277));
    await page.mouse.down();
    for (const y of [224, 171, 120, 71, 20]) {
      await page.mouse.move(...await at(740, y));
      await page.waitForTimeout(60);
    }
    await page.mouse.up();
    await expect.poll(view).toContain("Earlier changes");
    expect(await view()).toContain('"scrollY":0');
    await page.mouse.move(...await at(440, 290));
    await page.mouse.wheel(0, 130);
    await expect.poll(view).toContain("More details");
    await speak("What did I just open?");
    await expect.poll(() => app.fake.sentTo(threads.beta).find(line => line.includes("just open"))).toContain("More details");
    const questions = app.fake.sentTo(threads.beta).join(" ");
    expect(questions).toContain("Details");
    expect(questions).toContain("Caller in control");
    expect(questions).not.toContain(privateText);
    await button("Back").click();
    await expect.poll(view).toContain("Project");
    await expect.poll(view).toContain("Save");
    await button("Forward").click();
    await expect.poll(view).toContain("More details");
    await speak("Switch to Alpha.");
    await expect(page.locator(".meet-bird.is-active")).toContainText("Alpha");
    await expect(live).toHaveCount(0);
    await expect(button("Give back")).toHaveCount(0);
    const frozen = pane.getByRole("img", { name: "projects", exact: true });
    await expect(frozen).toBeVisible();
    const before = await frozen.getAttribute("src");
    await pane.locator(".presentation-viewport").click();
    expect(await frozen.getAttribute("src")).toBe(before);
    await demo({ op: "click", target: "Save" }, 409);
    expect(app.fake.sentTo(threads.alpha).join(" ")).not.toMatch(/Fixture-|More details|lastCallerClick/);
    expect(target.state()).toMatchObject({ clicks: 2, blocked: 0 });
  } finally {
    await page.close();
    await app.cleanup();
    target.close();
  }
});

test("the local meeting app keeps one DOM through takeover, handback and reconnect", async ({ page }) => {
  test.setTimeout(100_000);
  const target = await testBoard(40);
  const { url, app, threads, issue } = await setup(target.port);
  try {
    const callId = await start(page, app, url, true);
    await page.getByRole("button", { name: "Mute microphone", exact: true }).click();
    await expect.poll(() => app.meeting.localDemo(callId)).toBe(true);
    await app.meeting.switch(callId, { agentId: "beta" });
    await expect(page.locator(".meet-bird.is-active")).toContainText("Beta");
    const { id } = await issue("beta", "demo", { op: "start", target: "projects" });
    const demo = (body: object, status = 200) => issue("beta", "demo", { ...body, presentationId: id }, status);
    const pane = page.locator(".presentation");
    const frame = page.frameLocator(".presentation-local").frameLocator("iframe");
    const field = frame.getByRole("textbox", { name: "Name", exact: true });
    const save = frame.getByRole("button", { name: "Save", exact: true });
    const button = (name: string) => pane.getByRole("button", { name, exact: true });
    const inspect = async () => (await demo({ op: "inspect" })).text;
    await expect(field).toBeVisible();
    await expect(pane.locator(".presentation-viewport img")).toHaveCount(0);
    await demo({ op: "fill", target: "Name", value: "From bird" });
    await expect(field).toHaveValue("From bird");
    await save.click();
    await expect.poll(() => target.state().saved).toBe("From bird");
    await expect(button("Give back")).toBeVisible();
    const text = "Private-z8907";
    await field.fill(text);
    await expect(field).toHaveValue(text);
    await expect(field).toBeFocused();
    await page.getByRole("button", { name: "Full screen" }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(field).toHaveValue(text);
    await demo({ op: "click", target: "Save" }, 409);
    await button("Give back").click();
    await expect(button("Take control")).toBeVisible();
    await demo({ op: "click", target: "Save" });
    await expect.poll(() => target.state().saved).toBe(text);
    await expect.poll(inspect).toContain("Write complete 2");
    expect(await inspect()).not.toContain(text);
    await page.setViewportSize({ width: 1200, height: 820 });
    await button("Pause").click();
    await expect(button("Resume")).toBeVisible();
    await demo({ op: "click", target: "Save" }, 409);
    await button("Resume").click();
    await expect(pane.getByText("Live", { exact: true })).toBeVisible();
    await expect(field).toHaveValue(text);
    const socket = app.hub.callSockets.get(callId)!;
    socket.terminate();
    await expect.poll(() => !!app.hub.callSockets.get(callId) && app.hub.callSockets.get(callId) !== socket, { timeout: 20000 }).toBe(true);
    await expect(button("Resume")).toBeVisible();
    await button("Resume").click();
    await expect(pane.getByText("Live", { exact: true })).toBeVisible();
    await expect(field).toHaveValue(text);
    await frame.getByRole("link", { name: "Details" }).click();
    await expect(frame.getByRole("heading", { name: "Project details" })).toBeVisible();
    await expect.poll(inspect).toContain("Project details");
    await (app.calls as CallManager).utterance(callId, Buffer.from("FAKE:What did I just open?"), "audio/wav", randomUUID());
    await expect.poll(() => app.fake.sentTo(threads.beta).find(line => line.includes("just open"))).toContain("Project details");
    expect(app.fake.sentTo(threads.beta).join(" ")).not.toContain(text);
    await button("Back").click();
    await expect(field).toBeVisible();
    await button("Forward").click();
    await expect(frame.getByText("Reveal")).toBeVisible();
    await app.meeting.switch(callId, { agentId: "alpha" });
    await expect(page.locator(".meet-bird.is-active")).toContainText("Alpha");
    await expect(page.locator(".presentation-local")).toHaveAttribute("inert", "");
    await expect(frame.getByText("Reveal")).toBeVisible();
    await demo({ op: "click", target: "Reveal" }, 409);
    expect(app.fake.sentTo(threads.alpha).join(" ")).not.toContain("Project details");
    expect(target.state()).toMatchObject({ saved: text, clicks: 1, blocked: 0 });
  } finally {
    await page.close();
    await app.cleanup();
    target.close();
  }
});
