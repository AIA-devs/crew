import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { chromium, webkit } from "@playwright/test";
import { holdSlot } from "./e2e/slot.ts";
import { LOCAL_DEMO_BUNDLE as wrapper, LOCAL_DEMO_SOURCE } from "../scripts/ios-local-demo.ts";

test("the Apple live app wrapper is identical to the shared page", () => {
  const page = readFileSync(LOCAL_DEMO_SOURCE, "utf8");
  assert.equal(readFileSync(wrapper, "utf8"), page, "Run node --no-warnings scripts/ios-local-demo.ts");
});

for (const engine of [chromium, webkit]) {
  test("native app bridge, input and same-page handback on " + engine.name(), async t => {
    await holdSlot(20 * 60_000);
    const browser = await engine.launch().catch(error => {
      if (error instanceof Error && error.message.includes("Executable doesn't exist")) return null;
      throw error;
    });
    if (!browser) return t.skip("Browser engine is not installed");
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 660 }, hasTouch: true });
    const outside: string[] = [];
    page.on("request", r => { if (/^(http|ws)s?:/i.test(r.url())) outside.push(r.url()); });
    type Wire = { op: string; n?: number; viewer?: string; token?: string; ok?: boolean; view?: { visible?: string[] } };
    type Runtime = { crewDemo: { receive(data: object): void; freeze(): void; resume(): void; release(): void }; messages: Wire[] };
    await page.addInitScript(() => {
      if (window !== parent) return;
      const messages: Wire[] = [];
      const crewDemo = { postMessage: (data: Wire) => messages.push(data) };
      Object.assign(window, { messages, webkit: { messageHandlers: { crewDemo } } });
    });
    const receive = (data: object) => page.evaluate(payload => {
      (window as unknown as Runtime).crewDemo.receive(payload);
    }, data);
    const pop = async (op: string) => {
      const result = await page.waitForFunction(op => {
        const queue = (window as unknown as Runtime).messages;
        const i = queue.findIndex(m => m.op === op);
        return i < 0 ? null : queue.splice(i, 1)[0];
      }, op, { timeout: 8000 });
      return (await result.jsonValue())!;
    };
    await page.goto(wrapper.href);
    const { viewer } = await pop("ready");
    assert.ok(viewer);
    await receive({ op: "bind", viewer, caller: false, token: "first", epoch: 1 });
    const request = await pop("request");
    assert.equal(request.token, "first");
    const html = '<!doctype html><h1>Draft</h1><input aria-label="Title"><select aria-label="Color"><option>Red</option><option>Green</option></select>' +
      '<button onclick="document.querySelector(\'h1\').textContent=\'Saved\'">Save</button>';
    await receive({ op: "response", n: request.n, token: "first", epoch: 1, contentType: "text/html", status: 200,
      path: "/", chunk: Buffer.from(html).toString("base64"), offset: 0, end: true });
    await pop("loaded");
    const frame = page.frameLocator("iframe");
    const input = frame.getByRole("textbox", { name: "Title" });
    await input.tap({ timeout: 5000 });
    assert.equal((await pop("take")).token, "first");
    await input.pressSequentially("Test draft", { timeout: 5000 });
    await frame.locator("select").selectOption({ label: "Green" });
    assert.equal(await input.inputValue(), "Test draft");
    assert.equal(await frame.locator("select").inputValue(), "Green");
    await receive({ op: "state", token: "first", epoch: 1, caller: true });
    await receive({ op: "run", token: "first", epoch: 1, n: 9, action: "click", target: "Save" });
    assert.equal((await pop("result")).ok, false);
    await page.evaluate(() => {
      const { crewDemo } = window as unknown as Runtime;
      crewDemo.release();
      crewDemo.release();
    });
    assert.equal((await pop("release")).token, "first");
    await receive({ op: "state", token: "first", epoch: 2, caller: false });
    assert.equal(await page.evaluate(() => (window as unknown as Runtime).messages.some(m => m.op === "release")), false);
    await receive({ op: "run", token: "first", epoch: 2, n: 12, action: "inspect" });
    assert.equal((await pop("result")).ok, true);
    assert.equal(await input.inputValue(), "Test draft");
    await page.evaluate(() => (window as unknown as Runtime).crewDemo.freeze());
    assert.equal(await page.locator("iframe").evaluate(el => el.hasAttribute("inert")), true);
    await page.evaluate(() => (window as unknown as Runtime).crewDemo.resume());
    assert.equal((await pop("ready")).viewer, viewer);
    await receive({ op: "bind", viewer, token: "second", epoch: 3, caller: false });
    await pop("loaded");
    await receive({ op: "run", token: "first", epoch: 1, n: 10, action: "click", target: "Save" });
    await receive({ op: "run", token: "second", epoch: 3, n: 11, action: "click", target: "Save" });
    const done = await pop("result");
    assert.equal(done.n, 11);
    assert.equal(done.ok, true);
    assert.equal(await frame.locator("h1").textContent(), "Saved");
    assert.equal(await frame.locator("select").inputValue(), "Green");
    assert.equal(await input.inputValue(), "Test draft");
    assert.ok(!JSON.stringify(done.view).includes("Test draft"));
    assert.deepEqual(outside, []);
  });
}
