import { expect, test } from "@playwright/test";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { CallManager } from "../../server/voice/call.ts";
import { silentMp3 } from "../../server/voice/silence.ts";
import { boot, Clock, makeApp, type TestApp } from "../helpers.ts";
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

test("Crew hosts the microphone through a spoken server change, two live drawings and FIFO hand invitations", async ({ page }) => {
  test.setTimeout(110_000);
  const [studio, lab] = await Promise.all([localAddress(), localAddress()]);
  let next = "Now I want to listen to the Lab agent, describe kiwi";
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
          const text = next;
          if (text) { bytes = audio.length; received = Date.now(); next = ""; }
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
