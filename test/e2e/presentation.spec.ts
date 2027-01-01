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

async function start(page: Page, app: TestApp, url: string) {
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

test("the meeting shows the bird's actual browser and backend writes, while keeping the previous drawing private", async ({ page }) => {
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
    await expect(layer).toHaveCSS("opacity", "0.25");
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
