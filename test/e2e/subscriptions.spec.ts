import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { MODEL_SLUGS } from "../../server/agents.ts";
import { boot, Clock, makeApp } from "../helpers.ts";
import { shot } from "./helpers.ts";

const dist = fileURLToPath(new URL("../../web/dist", import.meta.url));

for (const phone of [false, true]) {
  test(phone ? "phone settings work when usage is off and reject stale edits" : "owner and bird share settings over real Crew connections", async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1280, height: 800 });
    const app = makeApp({
      clock: new Clock(new Date().toISOString()),
      env: { CREW_WEB_DIST: dist, CREW_USAGE: phone ? "off" : "fake" },
      overrides: {
        voices: ["Sun", "Moon"].map(name => ({ name, id: name.toLowerCase(), gender: "neutral", description: "", samples: {} })),
        random: () => 0,
      },
    });
    try {
      const { alpha } = await boot(app);
      await app.usage.check();
      const url = "http://127.0.0.1:" + await app.listen();
      const self = (voiceId: string) => fetch(url + "/api/cli/voice", {
        method: "POST",
        headers: { authorization: "Bearer " + app.token, "x-crew-thread": alpha, "content-type": "application/json" },
        body: JSON.stringify({ voiceId }),
      });
      await page.goto(url);
      await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
      if (!phone) await page.locator("button.usage").click();
      await page.getByRole("button", { name: "Subscriptions & birds" }).click();
      const dialog = page.getByRole("dialog", { name: "Subscriptions & birds" });
      await expect(dialog).toContainText("Alpha, Beta");
      await expect(dialog).toContainText("Usage unavailable");
      if (!phone) {
        await expect(dialog).toContainText("18.6% used");
        await expect(dialog).toContainText("Resets ");
      }
      await shot(page, phone ? "subscriptions-phone" : "subscriptions-desktop");
      await dialog.getByRole("button", { name: "Birds" }).click();
      const bird = dialog.getByRole("region", { name: "Alpha" });
      const model = bird.getByRole("combobox", { name: "Next model" });
      const voice = bird.getByRole("combobox", { name: "Voice" });
      const permission = bird.getByRole("checkbox");
      await expect(model).toHaveValue(MODEL_SLUGS.opus);
      await expect(voice).toHaveValue("sun");
      await expect(permission).not.toBeChecked();
      await shot(page, phone ? "birds-phone" : "birds-desktop");
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (phone) {
        app.fake.instanceList = [];
        await model.selectOption(MODEL_SLUGS.fable);
        await expect(dialog.getByRole("alert")).toContainText(/refresh/i);
        expect(app.agents.row("alpha").model).not.toBe(MODEL_SLUGS.fable);
        await dialog.getByRole("button", { name: "Refresh subscriptions" }).click();
        await expect(dialog.getByRole("alert")).toHaveCount(0);
        await expect(model).toBeDisabled();
        await expect(voice).toBeEnabled();
      } else {
        expect((await self("moon")).status).toBe(403);
        await model.selectOption(MODEL_SLUGS.fable);
        await expect(model).toHaveValue(MODEL_SLUGS.fable);
        await expect(bird).toContainText("Current · Claude (claudeAgent) · Opus 5.6");
        await expect(model.locator("option:checked")).toHaveText("Fable 5.2");
        await voice.selectOption("moon");
        await expect(voice).toHaveValue("moon");
        await permission.click();
        await expect(permission).toBeChecked();
        await expect(permission).toBeEnabled();
        expect((await self("sun")).status).toBe(200);
        await expect(voice).toHaveValue("sun");
        await permission.click();
        await expect(permission).not.toBeChecked();
        await expect(permission).toBeEnabled();
        expect((await self("moon")).status).toBe(403);
        expect(app.agents.row("alpha").model).toBe(MODEL_SLUGS.fable);
        expect(app.agents.row("beta").model).not.toBe(MODEL_SLUGS.fable);
      }
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    } finally {
      await page.close();
      await app.cleanup();
    }
  });
}

test("owner and bird switch between verified Codex choices through Crew and the actual CLI", async ({ page }) => {
  test.setTimeout(90_000);
  const astra = "gpt-6.3-astra";
  const other = "gpt-6.2-sol";
  const app = makeApp({
    env: { CREW_WEB_DIST: dist, CREW_USAGE: "off" },
    agents: ([a, b]) => [{ ...a, provider: ["codex"] }, b],
  });
  const provider = {
    instanceId: "codex", driver: "codex", enabled: true, installed: true, status: "ready", auth: { status: "authenticated" },
    models: [astra, other].map(slug => ({ slug, capabilities: { optionDescriptors: [{
      id: "reasoningEffort", type: "select", options: [{ id: "medium" }, { id: "xhigh" }],
    }] } })),
  };
  app.t3.cachedProviderModels = async () => ({ providers: [provider], sources: [] });
  try {
    app.store.updateAgent("alpha", { model: astra });
    const { alpha } = await boot(app);
    const port = await app.listen();
    const cli = async (...args: string[]) => (await promisify(execFile)(process.execPath, [
      "--no-warnings", fileURLToPath(new URL("../../cli/crew.ts", import.meta.url)), "model", ...args,
    ], { env: { HOME: app.fx.home, CREW_CONFIG_DIR: app.cfg.configDir, CREW_HOME: app.fx.home, CREW_PORT: String(port), T3CODE_THREAD_ID: alpha } })).stdout;
    await page.goto("http://127.0.0.1:" + port);
    await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
    await page.getByRole("button", { name: "Subscriptions & birds" }).click();
    const dialog = page.getByRole("dialog", { name: "Subscriptions & birds" });
    await dialog.getByRole("button", { name: "Birds" }).click();
    const bird = dialog.getByRole("region", { name: "Alpha" });
    const picker = bird.getByRole("combobox", { name: "Next model" });
    await expect(picker.locator("option")).toHaveText([astra, other]);
    await expect(picker).toHaveValue(astra);
    await picker.selectOption(other);
    await expect(picker).toHaveValue(other);
    await expect(picker).toBeEnabled();
    await expect(bird).toContainText("Current · Codex (codex) · " + astra);
    await expect(cli(astra)).rejects.toThrow(/Only the owner/);
    await bird.getByRole("checkbox").click();
    await expect(bird.getByRole("checkbox")).toBeChecked();
    expect(await cli()).toContain("crew model " + astra);
    await expect(cli("fable")).rejects.toThrow(/verify/);
    expect(await cli(astra)).toContain(astra);
    await expect(picker).toHaveValue(astra);
    await app.actions.andreiText("alpha", "Continue");
    expect(app.fake.selections.at(-1)?.modelSelection).toEqual({ instanceId: "codex", model: astra, options: [{ id: "reasoningEffort", value: "xhigh" }] });
    expect(app.agents.row("beta").model).toBeNull();
  } finally {
    await page.close();
    await app.cleanup();
  }
});
