import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { CallManager } from "../../server/voice/call.ts";
import { silentMp3 } from "../../server/voice/silence.ts";
import { boot, fakeVoice, makeApp } from "../helpers.ts";

test.use({ viewport: { width: 320, height: 650 }, hasTouch: true });

test("tap a link, update and expand the drawing, then ask the presenting bird by voice", async ({ page }) => {
  test.setTimeout(60_000);
  const app = makeApp({
    env: { CREW_WEB_DIST: fileURLToPath(new URL("../../web/dist", import.meta.url)) },
    overrides: { calls: deps => new CallManager({ ...deps, fillerDelayMs: 120000, voice: {
      ...fakeVoice, speak: async () => silentMp3(),
      transcribe: async audio => audio.toString().startsWith("FAKE:") ? fakeVoice.transcribe(audio, "audio/wav") : { text: "", language: "en" }
    } }) }
  });
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    const url = "http://127.0.0.1:" + await app.listen();
    const { alpha, beta } = await boot(app);
    let presentationId: string | undefined;
    const draw = async (body: object) => {
      const response = await fetch(url + "/api/cli/draw", {
        method: "POST",
        headers: { authorization: "Bearer " + app.token, "x-crew-thread": alpha, "content-type": "application/json" },
        body: JSON.stringify({ ...body, presentationId })
      });
      const reply = await response.json();
      expect(response.status, JSON.stringify(reply)).toBe(200);
      presentationId = reply.id;
    };
    await page.goto(url + "/#/alpha");
    await page.getByRole("button", { name: "Call Alpha" }).first().click();
    await expect(page.locator(".meet")).toBeVisible();
    const call = app.calls.activeCall("alpha")!;
    const speak = (text: string) => app.calls.utterance(call.id, Buffer.from("FAKE:" + text), "audio/wav", text);
    await speak("Describe the checkout.");
    const messages = () => app.fake.sentTo(alpha);
    await expect.poll(() => messages().some(text => text.includes("Describe the checkout."))).toBe(true);
    await draw({ op: "use", key: "grid", as: "pay", title: "Payment", params: {
      nodes: { 4: "Cart", 5: "Bank" }, links: [[4, 5, "Pay"]]
    } });
    const pane = page.locator(".presentation > .presentation-body").frameLocator("iframe");
    const link = pane.getByRole("button", { name: "Pay, link Cart → Bank" });
    await expect(link).toBeVisible();
    await page.getByRole("button", { name: "Hide presentation" }).focus();
    await page.keyboard.press("Tab");
    const first = pane.getByRole("button", { name: "Cart, node 4" });
    await expect(first).toBeFocused();
    await expect(pane.locator("#crew-focus")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(first).toHaveAttribute("aria-pressed", "true");
    await link.locator("text").tap();
    await expect(link).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => messages().some(text => text.includes('"label":"Pay"'))).toBe(true);
    await draw({ op: "use", key: "node", as: "receipt", params: { x: 900, y: 330, label: "Receipt" } });
    await page.getByRole("button", { name: "Full screen" }).click();
    await page.setViewportSize({ width: 1152, height: 720 });
    await expect(pane.getByRole("button", { name: "Receipt, node" })).toBeVisible();
    await expect(link).toHaveAttribute("aria-pressed", "true");
    await expect(pane.locator("#crew-selection")).toBeVisible();
    await speak("How does this work?");
    await expect.poll(() => messages().find(text => text.includes("How does this work?"))).toContain('"type":"link Cart → Bank","label":"Pay"');
    expect(JSON.stringify(app.calls.get(call.id)?.transcript)).not.toContain("Cart");
    await link.focus();
    await page.keyboard.press("Escape");
    await expect(link).toHaveAttribute("aria-pressed", "false");
    await speak("What happens next?");
    await expect.poll(() => messages().some(text => text.includes("What happens next?"))).toBe(true);
    expect(messages().find(text => text.includes("What happens next?"))).not.toContain("drawing selection");
    await page.keyboard.press("Enter");
    await expect(link).toHaveAttribute("aria-pressed", "true");
    await draw({ op: "clear" });
    await draw({ op: "use", key: "flow", as: "checkout", params: {
      items: ["Cart", { label: "Bank", kind: "service", inside: ["Read", { label: "Post", kind: "database", sublabel: "Ledger" }, "Notify"] }, "Receipt"]
    } });
    const bank = pane.getByRole("button", { name: "Bank, node 5" });
    await bank.locator(".rv-kind").tap();
    await expect(bank).toHaveAttribute("aria-expanded", "true");
    const post = pane.getByRole("button", { name: /Post.*step 2 in Bank/ });
    await post.locator(".rv-label").tap();
    await expect(post).toHaveAttribute("aria-pressed", "true");
    const detail = '"type":"step 2 in Bank","label":"Post","sublabel":"Ledger"';
    await expect.poll(() => messages().some(text => text.includes(detail))).toBe(true);
    await speak("How is this recorded?");
    await expect.poll(() => messages().find(text => text.includes("How is this recorded?"))).toContain(detail);
    expect(JSON.stringify(app.calls.get(call.id)?.transcript)).not.toContain("Ledger");
    await app.meeting.switch(call.id, { agentId: "beta" });
    await expect(pane.getByRole("button")).toHaveCount(0);
    expect(app.fake.sentTo(beta).join(" ")).not.toContain("Cart");
    expect(app.fake.sentTo(beta).join(" ")).not.toContain("Ledger");
    expect(errors).toEqual([]);
  } finally {
    await app.cleanup();
  }
});
