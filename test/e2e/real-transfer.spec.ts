import { expect, test, type Page } from "@playwright/test";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CallManager } from "../../server/voice/call.ts";
import { BOOT_INPUT, fakeVoice, makeApp, type TestApp } from "../helpers.ts";
import { expectJoined, liveTracks, trackMedia } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === "string" && data.startsWith("{")) {
        const frame = JSON.parse(data);
        if (frame.t === "call.start" || frame.t === "call.accept") {
          delete frame.meeting;
          data = JSON.stringify(frame);
        }
      }
      return send.call(this, data);
    };
  });
});

const TICKET = /^[A-Za-z0-9_-]{22}$/;
const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");

type Side = { url: string; app: TestApp; manager: CallManager; threads: Record<string, string> };

function silenceMp3(ms: number): Buffer {
  const frameBytes = 104;
  const frames = Math.max(1, Math.ceil(ms / 26.122));
  const buf = Buffer.alloc(frameBytes * frames);
  for (let i = 0; i < frames; i++) {
    buf[i * frameBytes] = 0xff;
    buf[i * frameBytes + 1] = 0xfb;
    buf[i * frameBytes + 2] = 0x10;
    buf[i * frameBytes + 3] = 0xc4;
  }
  return buf;
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function side(name: string, port: number, environments: string, agents: { id: string; name: string }[]): Promise<Side> {
  let manager: CallManager | null = null;
  const app = makeApp({
    env: { CREW_PORT: String(port), CREW_ENVIRONMENTS: environments, CREW_ENVIRONMENT: name, CREW_WEB_DIST: dist, CREW_FRONT_AGENT: agents[0].id },
    agents: (defaults) => agents.map((agent, index) => ({ ...defaults[index % defaults.length], id: agent.id, name: agent.name })),
    overrides: {
      calls: (deps) => (manager = new CallManager({ ...deps, fillerDelayMs: 60_000, voice: { transcribe: fakeVoice.transcribe, speak: async () => silenceMp3(900) } }))
    }
  });
  const listened = await app.listen();
  await app.supervisor.poll();
  for (const agent of agents) await app.agents.sendToAgent(agent.id, BOOT_INPUT, "other");
  const threads = Object.fromEntries(agents.map((agent) => [agent.id, app.store.agent(agent.id)!.current_thread_id!]));
  for (const agent of agents) app.fake.reply(threads[agent.id], "[[topic: general]]\n(silent)");
  await app.supervisor.poll();
  return { url: `http://127.0.0.1:${listened}`, app, manager: manager!, threads };
}

async function say(s: Side, agentId: string, text: string): Promise<void> {
  s.app.fake.reply(s.threads[agentId], text);
  await s.app.supervisor.pollCalls();
}

async function ask(page: Page, s: Side, agentId: string, name: string, words: string): Promise<void> {
  const callId = s.manager.activeCall(agentId)!.id;
  const field = page.getByRole("textbox", { name: `Type a message to ${name} in the call` });
  await field.fill(words);
  await field.press("Enter");
  await expect.poll(() => s.manager.get(callId)!.transcript.some((line) => line.who === "andrei"), { timeout: 10_000 }).toBe(true);
  await s.app.agents.kick(agentId);
}

async function transfer(s: Side, agentId: string, target: string, note: string): Promise<number> {
  const res = await fetch(`${s.url}/api/cli/transfer`, {
    method: "POST",
    headers: { authorization: `Bearer ${s.app.token}`, "x-crew-thread": s.threads[agentId], "content-type": "application/json" },
    body: JSON.stringify({ target, note })
  });
  return res.status;
}

test("a call moves between two real Crew servers: to another agent on the same server, then to an agent on another server, and ends there", async ({ page }) => {
  test.setTimeout(120_000);
  const [pa, pb] = [await freePort(), await freePort()];
  const environments = `Studio=http://127.0.0.1:${pa},Mac=http://127.0.0.1:${pb}`;
  const studio = await side("Studio", pa, environments, [
    { id: "alpha", name: "Alpha" },
    { id: "beta", name: "Beta" }
  ]);
  const mac = await side("Mac", pb, environments, [{ id: "gamma", name: "Gamma" }]);
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  try {
    await trackMedia(page);
    await page.goto(`${studio.url}/#/alpha`);
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 15_000 });
    await page.getByRole("button", { name: "Call Alpha" }).first().click();
    const alpha = page.getByRole("dialog", { name: "Call with Alpha" });
    await expect(alpha.locator(".st-agent")).toHaveText("Studio", { timeout: 15_000 });
    await expect.poll(() => liveTracks(page), { timeout: 30_000 }).toBeGreaterThan(0);
    const first = studio.manager.activeCall("alpha")!;

    await ask(page, studio, "alpha", "Alpha", "Дай мне Бету");
    await say(studio, "alpha", "Переключаю на Бету.");
    expect(await transfer(studio, "alpha", "beta", "Он хочет обсудить релиз.")).toBe(200);
    const beta = page.getByRole("dialog", { name: "Call with Beta" });
    await expectJoined(beta.locator(".room-joined"), "Alpha left · Beta joined", 15_000);
    await expect(beta.locator(".room-say .sr-only[aria-live]")).toHaveText("Beta joined, Alpha left");
    await expect(beta.locator(".room-left").getByRole("button", { name: "Bring Alpha in" })).toBeVisible();
    await expect(page).toHaveURL(/#\/beta$/);
    const second = studio.manager.activeCall("beta")!;
    expect(second.id).not.toBe(first.id);
    expect(second.from).toMatchObject({ agentId: "alpha", callId: first.id });
    await say(studio, "beta", "Я Бета, слушаю тебя.");
    await expect(beta.locator(".tline-agent").filter({ hasText: "Я Бета, слушаю тебя." })).toBeVisible({ timeout: 10_000 });
    await expect(beta.locator(".st-agent")).toHaveText("Studio", { timeout: 8_000 });

    await ask(page, studio, "beta", "Beta", "Переключи меня на Гамму на Маке");
    await say(studio, "beta", "Передаю на Мак.");
    expect(await transfer(studio, "beta", "Mac/gamma", "Он просил Гамму.")).toBe(200);
    await page.waitForURL((url) => url.origin === mac.url && url.hash === "#/gamma", { timeout: 20_000 });
    expect(studio.manager.get(second.id)!.to).toMatchObject({ agentId: "gamma", environment: { name: "Mac" }, ticket: expect.stringMatching(TICKET) });
    const gamma = page.getByRole("dialog", { name: "Call with Gamma" });
    await expectJoined(gamma.locator(".room-joined"), "Beta · Studio left · Gamma · Mac joined", 15_000);
    await expect(gamma.locator(".room-say .sr-only[aria-live]")).toHaveText("Gamma on Mac joined, Beta on Studio left");
    await expect(gamma.locator(".room-left .room-name")).toHaveText(["Beta", "Alpha"]);
    await expect(gamma.locator(".room-left").getByRole("button", { name: "Bring Beta in" })).toBeVisible();
    await expect.poll(() => mac.manager.activeCall("gamma")?.from?.environment?.name, { timeout: 15_000 }).toBe("Studio");
    await expect.poll(() => liveTracks(page), { timeout: 30_000 }).toBeGreaterThan(0);
    await say(mac, "gamma", "Я Гамма на Маке, слушаю.");
    await expect(gamma.locator(".tline-agent").filter({ hasText: "Я Гамма на Маке, слушаю." })).toBeVisible({ timeout: 10_000 });
    await expect(gamma.locator(".st-agent")).toHaveText("Mac", { timeout: 8_000 });
    await expect(page.locator(".toast")).toHaveCount(0);

    const third = mac.manager.activeCall("gamma")!;
    await gamma.getByRole("button", { name: "End call" }).click();
    await expect.poll(() => mac.manager.get(third.id)!.status, { timeout: 8_000 }).toBe("ended");
    await expect.poll(() => liveTracks(page), { timeout: 8_000 }).toBe(0);
    expect([studio.manager.activeCall("alpha"), studio.manager.activeCall("beta"), mac.manager.activeCall("gamma")]).toEqual([null, null, null]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await studio.app.cleanup();
    await mac.app.cleanup();
  }
});

test("a press on Beta's tile on a real Crew server moves the call from Alpha to Beta: Beta speaks, Alpha is in Were here", async ({ page }) => {
  test.setTimeout(90_000);
  const port = await freePort();
  const studio = await side("Studio", port, `Studio=http://127.0.0.1:${port}`, [
    { id: "alpha", name: "Alpha" },
    { id: "beta", name: "Beta" }
  ]);
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  try {
    await trackMedia(page);
    await page.goto(`${studio.url}/#/alpha`);
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open", { timeout: 15_000 });
    await page.getByRole("button", { name: "Call Alpha" }).first().click();
    const alpha = page.getByRole("dialog", { name: "Call with Alpha" });
    await expect.poll(() => liveTracks(page), { timeout: 30_000 }).toBeGreaterThan(0);
    const first = studio.manager.activeCall("alpha")!;

    await alpha.getByRole("button", { name: "Bring Beta in" }).click();
    const beta = page.getByRole("dialog", { name: "Call with Beta" });
    await expect(beta.locator(".room-left").getByRole("button", { name: "Bring Alpha in" })).toBeVisible({ timeout: 15_000 });
    await expectJoined(beta.locator(".room-joined"), "Alpha left · Beta joined");
    await expect.poll(() => studio.manager.activeCall("beta")?.from?.callId, { timeout: 15_000 }).toBe(first.id);
    await say(studio, "beta", "Я Бета, слушаю тебя.");
    await expect(beta.locator(".tline-agent").filter({ hasText: "Я Бета, слушаю тебя." })).toBeVisible({ timeout: 10_000 });
    await expect(beta.locator(".call-phase-label")).not.toHaveText("joining…");
    await expect(beta.locator(".room-count")).toHaveText("2 in the room");
    await expect(page.locator(".toast")).toHaveCount(0);

    const second = studio.manager.activeCall("beta")!;
    await beta.getByRole("button", { name: "End call" }).click();
    await expect.poll(() => studio.manager.get(second.id)!.status, { timeout: 8_000 }).toBe("ended");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await studio.app.cleanup();
  }
});
