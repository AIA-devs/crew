import { randomUUID } from "node:crypto";
import { testBoard } from "../presentation-app.ts";
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { CallManager } from "../../server/voice/call.ts";
import { silentMp3 } from "../../server/voice/silence.ts";
import { pcmToWav } from "../../server/voice/wav.ts";
import { boot, Clock, fakeVoice, makeApp, type TestApp } from "../helpers.ts";
import { chromiumArgs, liveTracks, speechWav, trackMedia } from "./helpers.ts";

test.use({ launchOptions: { args: [...chromiumArgs, "--use-file-for-fake-audio-capture=" + speechWav] } });

async function localAddress() {
  const probe = createServer();
  await new Promise<void>((ready) => probe.listen(0, "127.0.0.1", ready));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((ready) => probe.close(() => ready()));
  return new URL("http://127.0.0.1:" + port);
}

async function draw(app: TestApp, url: URL, thread: string, title: string) {
  const response = await fetch(new URL("/api/cli/draw", url), {
    method: "POST",
    headers: { authorization: "Bearer " + app.token, "x-crew-thread": thread, "content-type": "application/json" },
    body: JSON.stringify({ op: "add", title, svg: '<text x="600" y="350" class="h">' + title + '</text>' })
  });
  expect(response.status, await response.text()).toBe(200);
}

test("connect me to bird Beta switches the voice and next instruction while I browse another chat", async ({ page }) => {
  test.setTimeout(75_000);
  const wav = readFileSync(speechWav);
  const start = wav.indexOf("data") + 8 + Math.round(1.05 * 16000) * 2;
  const response = pcmToWav(wav.subarray(start, start + 32000), 16000);
  let next = "";
  const app = makeApp({
    clock: new Clock(new Date().toISOString()),
    env: { CREW_WEB_DIST: fileURLToPath(new URL("../../web/dist", import.meta.url)) },
    agents: (agents) => [...agents, { ...agents[0], id: "gamma", name: "Gamma" }],
    overrides: { calls: (deps) => new CallManager({ ...deps, fillerDelayMs: 120000, voice: {
      async transcribe() {
        const text = next;
        next = "";
        return { text, language: "en" };
      },
      async speak() { return silentMp3(); },
      async *speakStream(text) {
        if (text.includes("Beta")) yield { bytes: response, mime: "audio/wav" };
        else yield { bytes: silentMp3(), mime: "audio/mpeg" };
      },
    } }) }
  });
  const audible: number[] = [];
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    if (typeof payload !== "string") return;
    const frame = JSON.parse(payload);
    if (frame.t === "call.diag" && frame.event === "floor-audible") audible.push(JSON.parse(frame.detail).version);
  }));
  try {
    const port = await app.listen();
    const threads = await boot(app);
    await trackMedia(page);
    await page.goto("http://127.0.0.1:" + port + "/#/alpha");
    await page.getByRole("button", { name: "Call Alpha" }).first().click();
    await page.getByRole("button", { name: "Minimize call" }).click();
    await page.locator('[data-agent="gamma"]').click();
    await expect(page.getByRole("region", { name: "Chat with Gamma" })).toBeVisible();
    const id = app.calls.activeCall("alpha")!.id;
    next = "Connect me to bird Beta.";
    await expect(page.locator(".callbar .bar-title")).toHaveText("Call with Beta", { timeout: 35_000 });
    await expect.poll(() => app.fake.messages(threads.beta).some((m) => m.text.includes("have the floor"))).toBe(true);
    await expect(page.locator(".contact[data-dot=call]")).toHaveAttribute("data-agent", "beta");
    await expect(page.locator(".bar-phase")).toContainText("thinking");
    app.fake.reply(threads.beta, "Beta here.");
    await app.supervisor.pollCalls();
    await expect.poll(() => audible).toEqual([2]);
    await expect(page.locator(".meet-captions p")).toHaveText(["Beta Beta here."]);
    app.ws.broadcastSnapshot();
    app.hub.setBanner("resync", "info", "Chat list refreshed");
    await expect(page.getByText("Chat list refreshed")).toBeVisible();
    await expect(page.locator(".meet-captions p")).toHaveText(["Beta Beta here."]);
    next = "Please check ticket 5638.";
    await expect.poll(() => app.fake.messages(threads.beta).filter((m) => m.text.includes("5638")), { timeout: 30_000 }).toHaveLength(1);
    expect(app.fake.messages(threads.alpha).some((m) => m.text.includes("5638"))).toBe(false);
    await expect(page).toHaveURL(/#\/gamma$/);
    expect(app.calls.activeCall("alpha")!.id).toBe(id);
    expect(await liveTracks(page)).toBe(1);
    await page.getByRole("button", { name: "End call" }).click();
  } finally {
    await page.close();
    await app.cleanup();
  }
});

test("Crew hosts the microphone through a spoken server change, two live drawings and FIFO hand invitations", async ({ page }) => {
  test.setTimeout(110_000);
  const [studio, lab] = await Promise.all([localAddress(), localAddress()]);
  let next = "Now I want to listen to the Lab agent, describe kiwi";
  let spoken = "";
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    if (typeof payload !== "string") return;
    const frame = JSON.parse(payload);
    if (frame.stream && (frame.t === "call.hearing" || frame.t === "call.bargein")) spoken = next;
  }));
  let received = 0;
  let bytes = 0;
  function side(name: string, url: URL) {
    return makeApp({
      clock: new Clock(new Date().toISOString()),
      env: {
        CREW_PORT: url.port, CREW_ENVIRONMENT: name, CREW_FRONT_AGENT: "alpha",
        CREW_PROJECT_ORCHESTRATORS: name === "Lab" ? "Orbit=beta" : "",
        CREW_ENVIRONMENTS: "Studio=" + studio.origin + ",Lab=" + lab.origin,
        CREW_WEB_DIST: fileURLToPath(new URL("../../web/dist", import.meta.url))
      },
      agents: ([alpha, beta]) => [
        { ...alpha, name: name === "Studio" ? "Alpha" : "Atlas" },
        name === "Lab" ? { ...beta, name: "Lark", projectRoot: String(beta!.projectRoot) + "/Orbit" } : beta!
      ],
      overrides: { calls: (deps) => new CallManager({ ...deps, fillerDelayMs: 120000, voice: {
        speak: async () => silentMp3(),
        transcribe: async (audio) => {
          const text = spoken;
          if (text) { bytes = audio.length; received = Date.now(); next = spoken = ""; }
          return { text, language: "en" };
        }
      } }) }
    });
  }
  const home = side("Studio", studio);
  const away = side("Lab", lab);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await Promise.all([home.listen(), away.listen()]);
    const [studioThreads, labThreads] = await Promise.all([boot(home), boot(away)]);
    await trackMedia(page);
    await page.addInitScript(() => {
      const log: Record<string, number> = {};
      Object.assign(window, { meetTimes: log });
      new MutationObserver(() => {
        if (log.shown || document.querySelector(".meet-bird.is-active .meet-name")?.textContent !== "Atlas") return;
        log.shown = Date.now();
      }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-current"] });
    });
    await page.goto(studio.origin + "/#/alpha");
    await page.getByRole("button", { name: "Call Alpha" }).first().click();
    const active = page.locator(".meet-bird.is-active");
    await expect(active).toContainText("Alpha");
    const id = home.calls.activeCall("alpha")!.id;
    const url = page.url();
    await expect(active).toContainText("Atlas", { timeout: 45_000 });
    expect(bytes).toBeGreaterThan(1000);
    const shown = await page.evaluate(() => (window as unknown as { meetTimes: { shown: number } }).meetTimes.shown);
    console.log("WAV received by fake transcription to remote speaker DOM update (ms)", shown - received);
    await expect.poll(() => away.fake.messages(labThreads.alpha).some((m) => m.text.includes("kiwi"))).toBe(true);
    expect(home.fake.messages(studioThreads.alpha).some((m) => m.text.includes("kiwi"))).toBe(false);
    await draw(away, lab, labThreads.alpha, "Lab board");
    const pane = page.locator(".meet-share");
    await expect(pane).toHaveAccessibleName("Presentation by Atlas · Lab");
    await expect(pane.frameLocator("iframe").locator("svg text").last()).toHaveText("Lab board");
    await page.getByRole("button", { name: /Switch to Alpha/ }).click();
    await expect(active).toContainText("Alpha");
    await expect(pane).toHaveAccessibleName("Presentation by Atlas · Lab");
    await draw(home, studio, studioThreads.alpha, "Studio board");
    await expect(pane).toHaveAccessibleName("Presentation by Alpha · Studio");
    await pane.getByRole("button", { name: /View Atlas/ }).click();
    await expect(pane).toHaveAccessibleName("Presentation by Atlas · Lab");
    await home.meeting.invite("alpha", { target: "beta" });
    expect(away.meeting.ready("alpha")).toBe(true);
    await expect(page.locator(".meet-rail .meet-hand")).toHaveCount(1);
    expect(home.meeting.ready("beta")).toBe(true);
    await expect(page.locator(".meet-rail .meet-hand")).toHaveText(["1", "2"]);
    await expect(active).toContainText("Alpha");
    next = "go ahead";
    await expect(active).toContainText("Atlas", { timeout: 45_000 });
    await expect(page.locator(".meet-rail .meet-hand")).toHaveCount(1);
    await page.getByRole("button", { name: /Switch to Beta/ }).click();
    await expect(active).toContainText("Beta");
    await expect(page.locator(".meet-rail .meet-hand")).toHaveCount(0);
    await page.getByRole("button", { name: "Message in call" }).click();
    const editor = page.getByRole("textbox", { name: /Type a message to Beta/ });
    await editor.fill("Please fix it");
    await editor.press("Enter");
    await expect.poll(() => home.fake.messages(studioThreads.beta).some((m) => m.text.includes("Please fix it"))).toBe(true);
    expect(away.fake.messages(labThreads.alpha).some((m) => m.text.includes("Please fix it"))).toBe(false);
    expect(home.fake.messages(studioThreads.alpha).some((m) => m.text.includes("Please fix it"))).toBe(false);
    expect(home.fake.messages(studioThreads.beta).some((m) => /kiwi|Lab board|Studio board/.test(m.text))).toBe(false);
    const people = page.getByRole("button", { name: /People, / });
    await people.click();
    const project = page.getByRole("button", { name: "Project Orbit · Lab, Lark" });
    const server = page.getByRole("button", { name: "Server Lab, Atlas" });
    await expect(server).toBeEnabled();
    await project.click();
    await expect(active).toContainText("Lark");
    next = "Switch to Lab";
    await expect(active).toContainText("Atlas", { timeout: 35_000 });
    next = "Switch to project Orbit";
    await expect(active).toContainText("Lark", { timeout: 35_000 });
    await people.click();
    await expect(project).toBeDisabled();
    await server.click();
    await expect(active).toContainText("Atlas");
    expect(away.fake.messages(labThreads.beta).some((m) => /kiwi|Please fix it|Lab board|Studio board/.test(m.text))).toBe(false);
    expect(page.url()).toBe(url);
    expect(home.calls.activeCall("alpha")!.id).toBe(id);
    expect(await liveTracks(page)).toBe(1);
    await page.getByRole("button", { name: "End call" }).click();
    await expect.poll(() => liveTracks(page)).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await home.cleanup();
    await away.cleanup();
  }
});

test("start a group, browse chats, Tasks and another server during a presentation and redial the actual group", async ({ page }) => {
  test.setTimeout(120_000);
  const [studio, lab] = await Promise.all([localAddress(), localAddress()]);
  const side = (name: string, url: URL) => makeApp({
    clock: new Clock(new Date().toISOString()),
    env: {
      CREW_PORT: url.port, CREW_ENVIRONMENT: name, CREW_FRONT_AGENT: "alpha", CREW_USAGE: "fake",
      CREW_ENVIRONMENTS: "Studio=" + studio.origin + ",Lab=" + lab.origin,
      CREW_WEB_DIST: fileURLToPath(new URL("../../web/dist", import.meta.url))
    },
    overrides: { calls: (deps) => new CallManager({ ...deps, voice: {
      speak: async () => silentMp3(),
      transcribe: async () => ({ text: "", language: "en" })
    } }) }
  });
  const home = side("Studio", studio);
  const away = side("Lab", lab);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const controls: string[] = [];
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    if (typeof payload !== "string") return;
    const frame = JSON.parse(payload);
    if (["call.start", "call.accept", "call.end", "call.switch"].includes(frame.t)) controls.push(frame.t);
  }));
  try {
    await Promise.all([home.listen(), away.listen()]);
    const [studioThreads] = await Promise.all([boot(home), boot(away)]);
    await trackMedia(page);
    await page.goto(studio.origin + "/#/beta");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const picker = page.getByRole("dialog", { name: "Meetings" });
    await button("Meetings").click();
    await picker.getByRole("checkbox", { name: "Alpha alpha · Lab" }).check();
    await expect(button("Start meeting")).toBeDisabled();
    await picker.getByRole("checkbox", { name: "Alpha alpha · Studio" }).check();
    await button("Start meeting").click();
    const active = page.locator(".meet-bird.is-active");
    await expect(active).toContainText("Studio");
    await expect(page.locator(".meet-rail")).toContainText("Lab");
    const id = home.calls.activeCall("alpha")!.id;
    await expect.poll(() => liveTracks(page), { timeout: 45_000 }).toBe(1);
    await draw(home, studio, studioThreads.alpha, "Studio board");
    const drawing = page.locator(".meet-share").frameLocator("iframe").locator("svg text").last();
    await expect(drawing).toHaveText("Studio board");
    await button("Hide sub-agents").click();
    await expect(page.locator(".app")).toHaveAttribute("data-right", "hidden");
    await button("Show sub-agents").click();
    await expect(page.locator(".app")).toHaveAttribute("data-right", "open");
    await expect(drawing).toBeVisible();
    await page.locator('[data-agent="beta"]').click();
    await expect(page.locator(".chat-name")).toHaveText("Beta");
    const bar = page.getByRole("region", { name: "Call with Alpha · Studio" });
    await expect(bar).toBeVisible();
    await bar.getByRole("button", { name: "Mute microphone" }).click();
    await page.locator(".inbox-row").click();
    await expect(page.getByRole("region", { name: "Tasks" })).toBeVisible();
    await expect(bar).toBeVisible();
    await button("Lab").click();
    await expect(bar.locator(".bar-title")).toHaveText("Call with Alpha · Studio");
    const other = page.frameLocator('iframe[title="Lab projects"]');
    await other.locator('[data-agent="beta"]').click();
    await expect(other.locator(".chat-name")).toHaveText("Beta");
    await expect(other.getByRole("button", { name: "Call Beta", exact: true })).toBeDisabled();
    await expect(other.getByRole("button", { name: "Record a voice message" })).toBeDisabled();
    await bar.getByRole("button", { name: "Open call screen" }).click();
    await expect(button("Unmute microphone")).toBeVisible();
    await expect(drawing).toBeVisible();
    await button("Minimize call").click();
    await expect(other.locator(".chat-name")).toHaveText("Beta");
    await button("Back to Studio").click();
    await expect(page.getByRole("region", { name: "Tasks" })).toBeVisible();
    await button("Open call screen").click();
    await expect(active).toContainText("Studio");
    expect(home.calls.activeCall("alpha")!.id).toBe(id);
    expect(home.calls.activeCall("alpha")!.floor?.floorVersion).toBe(1);
    expect(await liveTracks(page)).toBe(1);
    expect(await page.evaluate(() => (window as unknown as { __streams: MediaStream[] }).__streams.length)).toBe(1);
    expect(controls).toEqual(["call.start"]);
    await home.meeting.invite("alpha", { target: "beta" });
    await expect(page.getByRole("button", { name: /People, 3 in the call/ })).toBeVisible();
    await button("End call").click();
    await expect.poll(() => liveTracks(page)).toBe(0);
    await page.reload();
    await button("Meetings").click();
    await expect(picker.locator(".meeting-recent")).toContainText("Alpha · Studio");
    await expect(picker.locator(".meeting-recent")).toContainText("Alpha · Lab");
    await expect(picker.locator(".meeting-recent")).toContainText("Beta · Studio");
    await button("Call again").click();
    await expect(page.getByRole("button", { name: /People, 3 in the call/ })).toBeVisible();
    await expect(active).toContainText("Studio");
    await button("End call").click();
    await expect.poll(() => liveTracks(page)).toBe(0);
    expect(controls).toEqual(["call.start", "call.end", "call.start", "call.end"]);
    expect(errors).toEqual([]);
  } finally {
    await home.cleanup();
    await away.cleanup();
  }
});

test("only the guest presenting in a group gets a drawing selection and shared app input", async ({ page }) => {
  test.setTimeout(100_000);
  const target = await testBoard();
  const [studio, lab] = await Promise.all([localAddress(), localAddress()]);
  const side = (name: string, url: URL) => makeApp({
    clock: new Clock(new Date().toISOString()),
    env: {
      CREW_PORT: url.port, CREW_ENVIRONMENT: name, CREW_FRONT_AGENT: "alpha",
      CREW_ENVIRONMENTS: "Studio=" + studio.origin + ",Lab=" + lab.origin,
      CREW_DEMO_APPS: name === "Lab" ? JSON.stringify({ alpha: { projects: target.port } }) : "{}",
      CREW_WEB_DIST: fileURLToPath(new URL("../../web/dist", import.meta.url))
    },
    overrides: { calls: deps => new CallManager(deps), voice: { ...fakeVoice, speak: async () => silentMp3() } }
  });
  const home = side("Studio", studio);
  const away = side("Lab", lab);
  try {
    await Promise.all([home.listen(), away.listen()]);
    const [studioThreads, labThreads] = await Promise.all([boot(home), boot(away)]);
    await trackMedia(page);
    await page.goto(studio.origin + "/#/beta");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const picker = page.getByRole("dialog", { name: "Meetings" });
    await button("Meetings").click();
    for (const server of ["Lab", "Studio"]) await picker.getByRole("checkbox", { name: "Alpha alpha · " + server }).check();
    await button("Start meeting").click();
    const active = page.locator(".meet-bird.is-active");
    await expect(active).toContainText("Studio");
    const id = home.calls.activeCall("alpha")!.id;
    const speak = (text: string) => (home.calls as CallManager).utterance(id, Buffer.from("FAKE:" + text), "audio/wav", randomUUID());
    await expect.poll(() => liveTracks(page), { timeout: 20_000 }).toBe(1);
    await button("Mute microphone").click();
    await home.meeting.switch(id, { environment: "Lab", agentId: "alpha" }, "Show me the diagram.");
    await expect(active).toContainText("Lab");
    await draw(away, lab, labThreads.alpha, "Lab board");
    const pane = page.locator(".presentation");
    const item = pane.frameLocator("iframe").locator("svg text").last();
    await expect(item).toHaveText("Lab board");
    await item.click();
    await expect(item).toHaveAttribute("aria-pressed", "true");
    await speak("How does this work?");
    const prompts = () => away.fake.sentTo(labThreads.alpha);
    await expect.poll(() => prompts().find(text => text.includes("How does this work?"))).toContain("Lab board");
    const demo = async (body: object) => {
      const response = await fetch(new URL("/api/cli/demo", lab), {
        method: "POST",
        headers: { authorization: "Bearer " + away.token, "x-crew-thread": labThreads.alpha, "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(200);
      return result;
    };
    const { id: presentationId } = await demo({ op: "start", target: "projects" });
    await demo({ op: "fill", presentationId, target: "Name", value: "Only in Lab" });
    const live = pane.locator(".presentation-local");
    const app = live.contentFrame().frameLocator("iframe");
    const name = app.getByRole("textbox", { name: "Name", exact: true });
    await expect(name).toHaveValue("Only in Lab");
    await button("Minimize call").click();
    await button("Lab").click();
    await page.frameLocator('iframe[title="Lab projects"]').locator('[data-agent="beta"]').click();
    await button("Open call screen").click();
    await expect(name).toHaveValue("Only in Lab");
    await app.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => target.state().saved).toBe("Only in Lab");
    await expect(button("Give back")).toBeVisible();
    await speak("Which button was that?");
    await expect.poll(() => prompts().find(text => text.includes("Which button was that?"))).toContain("live demo");
    await home.meeting.switch(id, { agentId: "alpha" }, "Welcome back.");
    await expect(active).toContainText("Studio");
    await expect(live).toHaveAttribute("inert", "");
    await expect.poll(() => home.fake.sentTo(studioThreads.alpha).join(" ")).toContain("Welcome back.");
    for (const messages of [home.fake.sentTo(studioThreads.alpha), away.fake.sentTo(labThreads.beta)]) {
      expect(messages.join(" ")).not.toMatch(/Lab board|How does this work|Which button|Only in Lab|live demo/);
    }
    expect(target.state()).toMatchObject({ clicks: 1, blocked: 0 });
    expect(await liveTracks(page)).toBe(1);
    await button("End call").click();
  } finally {
    await page.close();
    await Promise.all([home.cleanup(), away.cleanup()]);
    target.close();
  }
});
