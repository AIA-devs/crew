import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { type Browser, type BrowserType, chromium, type Frame, type Page, webkit } from "@playwright/test";
import { buildDrawingPage, DRAWING_PAGE } from "../scripts/ios-drawing.ts";
import { VisualLibrary } from "../server/presentation/library.ts";
import { sheetPolicy } from "../server/sheet/runtime.ts";
import { checkSvg } from "../server/sheet/svg.ts";
import { makeApp, type TestApp } from "./helpers.ts";
import { DASH_BOMBS, RENDER_BOMBS, STRUCTURE_BOMBS } from "./sheet-payloads.ts";

type Engine = { name: string; type: BrowserType };
type Rendered = { elements: number; depth: number; names: string[]; attributes: string[]; dashes: string[]; ids: string[]; stage: string; text: number; filtered: number; styled: string[] };
type Layer = { id: string; svg: string; at: number };

async function launchable(engine: Engine): Promise<boolean> {
  try {
    const browser = await engine.type.launch();
    await browser.close();
    return true;
  } catch {
    return false;
  }
}

const CANDIDATES: Engine[] = [
  { name: "chromium", type: chromium },
  { name: "webkit", type: webkit },
];
const ENGINES: Engine[] = [];
for (const engine of CANDIDATES) if (await launchable(engine)) ENGINES.push(engine);

const THEME = { scheme: "light", ink: "#18181b", muted: "#6c6c74", surface: "#ffffff", accent: "#5b5bd6", ok: "#1e9e57", warn: "#d98200", danger: "#e5484d" };
const FRAME_MS = 4000;

function sheetOf(layers: Layer[], focus: string | null = null) {
  return { id: "s1", agentId: "alpha", kind: "drawing", title: "T", rev: layers.length + 1, layers, focus, src: null, createdAt: 0, updatedAt: 0, closedAt: null };
}

function host(base: string): string {
  return `<!doctype html><html><head><style>html,body{margin:0;height:100%;color-scheme:light}iframe{border:0;width:100%;height:100%;display:block}</style></head><body><iframe id="f" sandbox="allow-scripts" src="${base}/sheet.html"></iframe><script>
const f = document.getElementById("f");
window.ready = new Promise((r) => addEventListener("message", (e) => { if (e.source === f.contentWindow && e.data && e.data.crewSheet === 1 && e.data.type === "ready") r(true); }));
window.send = (m) => f.contentWindow.postMessage(m, "*");
</script></body></html>`;
}

async function open(browser: Browser, base: string, reduced = false): Promise<{ page: Page; frame: Frame; send(message: object): Promise<void>; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1100, height: 700 }, reducedMotion: reduced ? "reduce" : "no-preference" });
  const page = await context.newPage();
  await page.route(`${base}/sheet-host`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: host(base) }));
  await page.goto(`${base}/sheet-host`);
  await page.evaluate(() => (window as unknown as { ready: Promise<boolean> }).ready);
  const frame = page.frames().find((item) => item !== page.mainFrame())!;
  return {
    page,
    frame,
    send: (message) => page.evaluate((m) => (window as unknown as { send(m: object): void }).send(m), { crewSheet: 1, ...message }),
    close: () => context.close(),
  };
}

function painted(frame: Frame, ms: number): Promise<boolean> {
  const paint = frame.evaluate(() => new Promise<boolean>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  return Promise.race([paint, late]).catch(() => false).finally(() => clearTimeout(timer));
}

test("the Apple drawing page matches the shared renderer and authorizes only the bundled script", () => {
  const html = readFileSync(DRAWING_PAGE, "utf8");
  assert.equal(html, buildDrawingPage(), "run node --no-warnings scripts/ios-drawing.ts");
  assert.doesNotMatch(html, /__CREW_|\b(?:src|href)\s*=/);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  const hash = createHash("sha256").update(scripts[0][1]).digest("base64");
  assert.ok(html.includes(`default-src 'none'; script-src 'sha256-${hash}';`));
  assert.match(scripts[0][1], /function placeGridLabels\(/);
});

test("the sheet runtime is isolated from the app and each response uses a fresh nonce", async () => {
  const app = makeApp();
  try {
    const url = `http://127.0.0.1:${await app.listen()}/sheet.html`;
    const nonces = new Set<string>();
    for (const method of ["GET", "GET", "HEAD"]) {
      const response = await fetch(url, { method });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
      const policy = response.headers.get("content-security-policy") ?? "";
      const nonce = /script-src 'nonce-([A-Za-z0-9+/=]+)'/.exec(policy)?.[1] ?? "";
      assert.ok(nonce.length >= 16);
      assert.equal(policy, sheetPolicy(nonce));
      assert.equal(policy, `sandbox allow-scripts; default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`);
      nonces.add(nonce);
      const text = await response.text();
      if (method === "HEAD") assert.equal(text, "");
      else {
        assert.ok(text.includes(`<script nonce="${nonce}">`));
        assert.equal(text.match(/<script\b/g)?.length, 1);
        assert.doesNotMatch(text, /\b(src|href)\s*=|https?:\/\/(?!www\.w3\.org\/)|<link\b|__CREW_NONCE__/);
      }
    }
    assert.equal(nonces.size, 3);
    assert.equal((await fetch(url, { method: "POST" })).status, 405);
  } finally {
    await app.cleanup();
  }
});

function rendered(frame: Frame): Promise<Rendered> {
  return frame.evaluate(() => {
    const root = document.getElementById("crew-layers")!;
    let depth = 0;
    let elements = 0;
    let text = 0;
    const names = new Set<string>();
    const attributes = new Set<string>();
    const dashes: string[] = [];
    const ids: string[] = [];
    const styled = new Set<string>();
    let filtered = 0;
    for (const group of Array.from(root.children)) {
      const walk = (node: Element, level: number) => {
        for (const child of Array.from(node.childNodes)) {
          if (child.nodeType === 3 && (child.textContent ?? "").trim() && !["text", "tspan", "title", "desc"].includes((node as Element).localName)) text += 1;
          if (child.nodeType !== 1) continue;
          const element = child as Element;
          if (element.hasAttribute("data-crew")) continue;
          elements += 1;
          depth = Math.max(depth, level);
          names.add(element.localName);
          for (const attr of Array.from(element.attributes)) if (attr.name !== "style") attributes.add(attr.name.toLowerCase());
          const own = (element as SVGElement).style;
          for (let index = 0; index < own.length; index += 1) styled.add(own.item(index));
          if (getComputedStyle(element).filter !== "none") filtered += 1;
          const dash = element.getAttribute("stroke-dasharray");
          if (dash !== null) dashes.push(dash);
          if (element.id) ids.push(element.id);
          walk(element, level + 1);
        }
      };
      walk(group, 1);
    }
    return { elements, depth, names: [...names].sort(), attributes: [...attributes].sort(), dashes, ids, stage: getComputedStyle(document.getElementById("stage")!).display, text, filtered, styled: [...styled].sort() };
  });
}

const RENDERER_STYLES = new Set(["opacity", "transform-box", "transform-origin", "stroke-dasharray", "fill", "stroke", "stroke-opacity", "stroke-width", "stroke-linecap", "stroke-linejoin"]);
const ALLOWED = new Set(["g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "title", "desc", "defs", "linearGradient", "radialGradient", "stop"]);

for (const engine of ENGINES) {
  describe(`the sheet renderer in ${engine.name}`, () => {
    let app: TestApp;
    let base = "";
    let browser: Browser;

    before(async () => {
      app = makeApp();
      base = `http://127.0.0.1:${await app.listen()}`;
      browser = await engine.type.launch();
    });

    after(async () => {
      await browser?.close();
      await app?.cleanup();
    });

    test("the bundled drawing opens offline and handles snapshots and updates at phone and desktop widths", async () => {
      const library = new VisualLibrary(app.fx.home);
      const grid = library.render("grid", { nodes: { 1: "App", 3: "API" }, links: [[1, 3, "Read"], [3, 1, "Reply"]] });
      const strip = library.render("strip", { items: [2, 4, 8], index: true, at: 1, tag: "4 < 8" });
      const table = library.render("table", { head: ["Item", "Qty"], rows: [["Pen", 2]] });
      const page = await browser.newPage({ offline: true });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      try {
        await page.goto(DRAWING_PAGE.href);
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: width < 400 ? 330 : 800 });
          for (const [svg, expected] of [[grid, "Reply"], [strip, "4 < 8"], [table, "Qty"]] as const) {
            const layer = { id: "step", svg, at: 0 };
            const message = svg === grid ? { type: "init", sheet: sheetOf([layer]), theme: THEME } : { type: "op", op: { kind: "replace", layer } };
            await page.evaluate(m => {
              const host = window as unknown as { crewSheet: { receive(message: object): void } };
              host.crewSheet.receive(m);
            }, { crewSheet: 1, ...message });
            await page.locator("#crew-layers").getByText(expected, { exact: true }).first().waitFor({ timeout: FRAME_MS });
            const outside = await page.locator("#crew-layers text").evaluateAll(nodes => nodes.filter(node => {
              const rect = node.getBoundingClientRect();
              return rect.width <= 0 || rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight;
            }).map(node => node.textContent));
            assert.deepEqual(outside, []);
          }
        }
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });

    test("its own walk drops every render bomb of the review that the server refuses, and paints at once", async () => {
      const view = await open(browser, base);
      try {
        for (const [name, svg] of [...RENDER_BOMBS, ...STRUCTURE_BOMBS]) {
          assert.equal(checkSvg(svg).ok, false, name);
          await view.send({ type: "init", sheet: sheetOf([{ id: "l1", svg, at: 0 }, { id: "l2", svg, at: 0 }]), animate: true, theme: THEME });
          assert.equal(await painted(view.frame, FRAME_MS), true, `${name}: no frame in ${FRAME_MS} ms`);
          const seen = await rendered(view.frame);
          assert.deepEqual(seen.names.filter((tag) => !ALLOWED.has(tag)), [], name);
          assert.deepEqual(seen.attributes.filter((attr) => attr === "filter" || attr.startsWith("on")), [], name);
          assert.deepEqual(seen.styled.filter((property) => !RENDERER_STYLES.has(property.replace(/-[xyz]$/, ""))), [], name);
          assert.equal(seen.filtered, 0, name);
          assert.deepEqual(seen.dashes.filter((dash) => dash.split(/[\s,]+/).some((part) => !(parseFloat(part) >= 1))), [], name);
          assert.ok(seen.depth <= 32 && seen.elements <= 800, `${name}: depth ${seen.depth}, ${seen.elements} elements`);
          assert.deepEqual(seen.ids.filter((id) => /^(stage$|crew-)/i.test(id)), [], name);
          assert.equal(seen.stage, "block", name);
        }
      } finally {
        await view.close();
      }
    });

    test("it keeps at most 400 elements of a layer, 32 levels deep, and no words outside text", async () => {
      const view = await open(browser, base);
      try {
        const layers = [
          { id: "many", svg: '<rect width="5" height="5"/>'.repeat(450), at: 0 },
          { id: "deep", svg: `${"<g>".repeat(40)}<rect width="5" height="5"/>${"</g>".repeat(40)}`, at: 0 },
          { id: "words", svg: 'My title <rect width="5" height="5"/><g>loose</g><text x="5" y="5">kept</text>', at: 0 },
          { id: "ids", svg: '<g id="stage"><rect id="crew-defs" width="5" height="5"/></g><g id="ok-id"/>', at: 0 },
        ];
        await view.send({ type: "init", sheet: sheetOf(layers), animate: false, theme: THEME });
        assert.equal(await painted(view.frame, FRAME_MS), true);
        const counts = await view.frame.evaluate(() =>
          Array.from(document.querySelectorAll("#crew-layers > g")).map((group) => {
            let deepest = 0;
            for (const element of Array.from(group.querySelectorAll("*"))) {
              let level = 0;
              for (let node: Element | null = element; node && node !== group; node = node.parentElement) level += 1;
              deepest = Math.max(deepest, level);
            }
            return { id: (group as SVGGElement).dataset.layer, elements: group.querySelectorAll("*").length, deepest, words: group.textContent, ids: Array.from(group.querySelectorAll("[id]")).map((element) => element.id) };
          }),
        );
        assert.deepEqual(counts, [
          { id: "many", elements: 400, deepest: 1, words: "", ids: [] },
          { id: "deep", elements: 32, deepest: 32, words: "", ids: [] },
          { id: "words", elements: 3, deepest: 1, words: "kept", ids: [] },
          { id: "ids", elements: 3, deepest: 2, words: "", ids: ["ok-id"] },
        ]);
      } finally {
        await view.close();
      }
    });

    test("it keeps at most 4 000 elements of a sheet, at init, on add and on replace", async () => {
      const view = await open(browser, base);
      try {
        const full = '<rect width="5" height="5"/>'.repeat(400);
        const layers = Array.from({ length: 12 }, (_, index) => ({ id: `l${index}`, svg: full, at: 0 }));
        const total = () => view.frame.evaluate(() => document.querySelectorAll("#crew-layers > g *").length);
        await view.send({ type: "init", sheet: sheetOf(layers), animate: false, theme: THEME });
        assert.equal(await painted(view.frame, FRAME_MS), true);
        assert.equal(await total(), 4000);
        await view.send({ type: "op", op: { kind: "add", layer: { id: "more", svg: full, at: 0 } } });
        assert.equal(await total(), 4000);
        await view.send({ type: "op", op: { kind: "erase", ids: ["l0"] } });
        await view.send({ type: "op", op: { kind: "replace", layer: { id: "l1", svg: '<rect width="5" height="5"/>'.repeat(10), at: 0 } } });
        await new Promise((resolve) => setTimeout(resolve, 600));
        assert.equal(await total(), 3210);
        await view.send({ type: "op", op: { kind: "replace", layer: { id: "l9", svg: full, at: 0 } } });
        await view.send({ type: "op", op: { kind: "add", layer: { id: "again", svg: full, at: 0 } } });
        await new Promise((resolve) => setTimeout(resolve, 600));
        assert.equal(await total(), 3610);
        await view.send({ type: "op", op: { kind: "add", layer: { id: "last", svg: full, at: 0 } } });
        assert.equal(await total(), 4000);
      } finally {
        await view.close();
      }
    });

    test("it keeps at most 120 layers of a sheet", async () => {
      const view = await open(browser, base);
      try {
        const layers = Array.from({ length: 130 }, (_, index) => ({ id: `l${index}`, svg: "<rect/>", at: 0 }));
        const groups = () => view.frame.evaluate(() => document.querySelectorAll("#crew-layers > g").length);
        await view.send({ type: "init", sheet: sheetOf(layers), animate: false, theme: THEME });
        assert.equal(await groups(), 120);
        await view.send({ type: "op", op: { kind: "add", layer: { id: "more", svg: "<rect/>", at: 0 } } });
        assert.equal(await groups(), 120);
        await view.send({ type: "op", op: { kind: "add", layer: { id: "l5", svg: "<circle/>", at: 0 } } });
        assert.equal(await view.frame.evaluate(() => document.querySelectorAll('#crew-layers > g[data-layer="l5"] circle').length), 1);
      } finally {
        await view.close();
      }
    });

    test("a new sheet's close and open, then two adds right after, still animate", async () => {
      const view = await open(browser, base);
      try {
        await view.send({ type: "init", sheet: sheetOf([{ id: "old", svg: '<rect class="box" width="50" height="50"/>', at: 0 }]), animate: false, theme: THEME });
        await new Promise((resolve) => setTimeout(resolve, 200));
        const drawing = (id: string) => ({ crewSheet: 1, type: "op", op: { kind: "add", layer: { id, svg: '<path class="line" d="M100 100h900"/><rect class="box" x="100" y="200" width="300" height="200"/>', at: 0 } } });
        await view.page.evaluate((ops) => {
          const send = (window as unknown as { send(m: object): void }).send;
          for (const op of ops) send(op);
        }, [{ crewSheet: 1, type: "op", op: { kind: "close" } }, { crewSheet: 1, type: "op", op: { kind: "open", sheet: sheetOf([]) } }, drawing("a"), drawing("b")]);
        const animated = await view.frame.evaluate(() => ["a", "b"].map((id) => Array.from(document.querySelectorAll(`#crew-layers > g[data-layer="${id}"] *`)).some((element) => element.getAnimations().length > 0)));
        assert.deepEqual(animated, [true, true]);
      } finally {
        await view.close();
      }
    });

    test("live steps start drawing immediately even while the preceding line is still drawing", async (t) => {
      const view = await open(browser, base);
      try {
        const times = await view.frame.evaluate(async () => {
          const sheet = (window as unknown as { crewSheet: { receive(m: object): void } }).crewSheet;
          const next = () => new Promise<void>((ready) => requestAnimationFrame(() => ready()));
          const results = [];
          for (let i = 0; i < 6; i++) {
            const layer = { id: `line${i}`, svg: `<path class="line" d="M100 ${100 + i * 90}h900"/><text class="t" x="500" y="${65 + i * 90}">Step ${i}</text>`, at: 0 };
            const now = performance.now();
            if (i === 0) sheet.receive({ crewSheet: 1, type: "init", sheet: { kind: "drawing", layers: [layer] }, animate: true });
            else sheet.receive({ crewSheet: 1, type: "op", op: { kind: "add", layer } });
            const line = document.querySelector(`g[data-layer="${layer.id}"] path`)!;
            const delay = line.getAnimations()[0]?.effect?.getTiming().delay ?? 0;
            const offset = () => parseFloat(getComputedStyle(line).strokeDashoffset);
            while (offset() > 800 && performance.now() - now < 4000) await next();
            await next();
            results.push({ delay, offset: offset(), ms: Math.round(performance.now() - now) });
          }
          return results;
        });
        t.diagnostic(`Renderer receipt to 100 of 900 stroke units and next frame, ms (first then updates): ${times.map(({ ms }) => ms).join(", ")}`);
        for (const { delay, offset } of times) {
          assert.equal(delay, 0);
          assert.ok(offset <= 800);
        }
      } finally {
        await view.close();
      }
    });

    test("ops that come in a burst apply at once, so a storm of replaces or focus changes cannot stall it", async (t) => {
      const view = await open(browser, base);
      try {
        const arrows = '<path class="arrow dash" d="M100 100h900"/>'.repeat(400);
        const layers = Array.from({ length: 40 }, (_, index) => ({ id: `l${index}`, svg: '<path class="arrow" d="M100 100h900"/>'.repeat(20), at: 0 }));
        await view.send({ type: "init", sheet: sheetOf(layers), animate: false, theme: THEME });
        assert.equal(await painted(view.frame, FRAME_MS), true);
        const start = performance.now();
        await view.page.evaluate((svg) => {
          const send = (window as unknown as { send(m: object): void }).send;
          for (let index = 0; index < 100; index += 1) send({ crewSheet: 1, type: "op", op: { kind: "replace", layer: { id: "storm", svg, at: 0 } } });
          for (let index = 0; index < 600; index += 1) send({ crewSheet: 1, type: "op", op: { kind: "focus", id: index % 2 === 0 ? `l${index % 40}` : null } });
          send({ crewSheet: 1, type: "op", op: { kind: "title", title: "after the storm" } });
        }, arrows);
        assert.equal(await painted(view.frame, FRAME_MS), true, `no frame in ${FRAME_MS} ms`);
        const frameAt = performance.now();
        await view.frame.waitForFunction(() => document.getElementById("stage")?.getAttribute("aria-label") === "after the storm");
        t.diagnostic(`400-arrow stress, two frames in ${Math.round(frameAt - start)} ms, final title in ${Math.round(performance.now() - start)} ms`);
        await new Promise((resolve) => setTimeout(resolve, 600));
        const after = await view.frame.evaluate(() => ({
          storm: document.querySelectorAll('#crew-layers > g[data-layer="storm"] > path.arrow').length,
          groups: document.querySelectorAll("#crew-layers > g").length,
          dimmed: Array.from(document.querySelectorAll<SVGGElement>("#crew-layers > g")).filter((group) => getComputedStyle(group).opacity !== "1").length,
        }));
        assert.deepEqual(after, { storm: 400, groups: 41, dimmed: 0 });
      } finally {
        await view.close();
      }
    });

    test("a burst of valid changing replacements keeps the final value and focus", async (t) => {
      const view = await open(browser, base);
      try {
        const arrows = '<path class="arrow dash" d="M100 100h900"/>'.repeat(350);
        assert.ok(Buffer.byteLength(arrows + "<text>99</text>") <= 16 * 1024);
        assert.deepEqual(checkSvg(arrows + "<text>99</text>"), { ok: true });
        const layers = Array.from({ length: 40 }, (_, index) => ({ id: `l${index}`, svg: '<path class="arrow" d="M100 100h900"/>'.repeat(20), at: 0 }));
        layers.push({ id: "storm", svg: "<rect/>", at: 0 });
        await view.send({ type: "init", sheet: sheetOf(layers), animate: false, theme: THEME });
        assert.equal(await painted(view.frame, FRAME_MS), true);
        const start = performance.now();
        await view.page.evaluate((svg) => {
          const send = (window as unknown as { send(m: object): void }).send;
          for (let i = 0; i < 100; i++) send({ crewSheet: 1, type: "op", op: { kind: "replace", layer: { id: "storm", svg: svg + `<text>${i}</text>`, at: i } } });
          for (let i = 0; i < 600; i++) send({ crewSheet: 1, type: "op", op: { kind: "focus", id: i % 2 === 0 ? null : "storm" } });
          send({ crewSheet: 1, type: "op", op: { kind: "title", title: "settled" } });
        }, arrows);
        assert.equal(await painted(view.frame, FRAME_MS), true);
        const frameAt = performance.now();
        await view.frame.waitForFunction(() => document.getElementById("stage")?.getAttribute("aria-label") === "settled");
        t.diagnostic(`350-arrow varying replacements, two frames in ${Math.round(frameAt - start)} ms, final title in ${Math.round(performance.now() - start)} ms`);
        const storm = view.frame.locator('[data-layer="storm"]');
        assert.equal(await storm.locator("text").textContent(), "99");
        assert.equal(await storm.locator("path.arrow").count(), 350);
        assert.equal(await view.frame.locator('[data-layer="l0"]').evaluate((g) => (g as SVGElement).style.opacity), "0.25");
      } finally {
        await view.close();
      }
    });

    test("dashes that would be too many to draw are drawn solid, so a dash pattern of 1 cannot stall it either", async () => {
      const view = await open(browser, base);
      try {
        for (const [name, svg] of DASH_BOMBS) {
          assert.deepEqual(checkSvg(svg), { ok: true }, name);
          assert.ok(Buffer.byteLength(svg) <= 16 * 1024, name);
          await view.send({ type: "init", sheet: sheetOf([{ id: "l1", svg, at: 0 }]), animate: true, theme: THEME });
          assert.equal(await painted(view.frame, FRAME_MS), true, `${name}: no frame in ${FRAME_MS} ms`);
          await view.send({ type: "init", sheet: sheetOf([{ id: "l1", svg, at: 0 }]), animate: false, theme: THEME });
          assert.equal(await painted(view.frame, FRAME_MS), true, `${name}: no frame at rest in ${FRAME_MS} ms`);
          const solid = await view.frame.evaluate(() => Array.from(document.querySelectorAll("#crew-layers > g :is(path, text)")).every((element) => getComputedStyle(element).strokeDasharray === "none"));
          assert.equal(solid, true, name);
        }
        const ordinary = '<path class="line dash" d="M100 100 H1100"/><path class="line" stroke-dasharray="6 4" d="M100 200 H1100"/><path class="flow" d="M100 300 H1100"/>';
        await view.send({ type: "init", sheet: sheetOf([{ id: "l1", svg: ordinary, at: 0 }]), animate: false, theme: THEME });
        assert.equal(await painted(view.frame, FRAME_MS), true);
        const kept = await view.frame.evaluate(() => Array.from(document.querySelectorAll("#crew-layers > g > path")).map((element) => getComputedStyle(element).strokeDasharray !== "none"));
        assert.deepEqual(kept, [true, true, true]);
      } finally {
        await view.close();
      }
    });

    test("a frozen share cannot animate or accept stale operations, including pending replacements", async () => {
      const view = await open(browser, base);
      try {
        const sheet = sheetOf([{ id: "original", svg: '<path class="arrow flow" d="M100 100h900"/><circle class="pulse" r="20"/>', at: 0 }]);
        const moving = () => view.frame.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length);
        await view.send({ type: "init", sheet, animate: true, theme: THEME });
        await view.send({ type: "freeze", frozen: true });
        await view.send({ type: "op", op: { kind: "clear" } });
        assert.ok(await painted(view.frame, FRAME_MS));
        assert.equal(await moving(), 0);
        assert.equal(await view.frame.locator(".flow").count(), 1);
        await view.send({ type: "freeze", frozen: false });
        assert.equal(await moving(), 2);
        await view.frame.evaluate((snapshot) => {
          const api = (window as unknown as { crewSheet: { receive(m: object): void } }).crewSheet;
          api.receive({ crewSheet: 1, type: "op", op: { kind: "replace", layer: { id: "late", svg: '<rect width="100"/>'.repeat(300), at: 0 } } });
          api.receive({ crewSheet: 1, type: "init", frozen: true, animate: true, sheet: snapshot });
        }, sheet);
        await view.frame.waitForTimeout(100);
        assert.equal(await moving(), 0);
        assert.equal(await view.frame.locator('[data-layer="late"]').count(), 0);
      } finally {
        await view.close();
      }
    });

    test("flow and pulse move at most 24 elements of a sheet, and nothing moves with reduced motion", async () => {
      const lines = Array.from({ length: 20 }, (_, index) => `<path class="arrow flow" d="M100 ${30 + index * 30} H500"/>`).join("");
      const more = Array.from({ length: 10 }, (_, index) => `<line class="flow" x1="600" y1="${30 + index * 30}" x2="900" y2="${30 + index * 30}"/>`).join("");
      const dots = Array.from({ length: 5 }, (_, index) => `<circle class="pulse c4" cx="${1000 + index * 30}" cy="100" r="10"/>`).join("");
      const group = '<g class="arrow flow"><path d="M100 700 H400"/><path d="M500 700 H800"/></g>';
      const layers = [
        { id: "a", svg: lines, at: 0 },
        { id: "b", svg: more + dots, at: 0 },
        { id: "c", svg: group, at: 0 },
      ];
      const moving = (frame: Frame) =>
        frame.evaluate(() => document.getAnimations().filter((animation) => animation.effect?.getTiming().iterations === Infinity && animation.playState !== "idle").length);
      const view = await open(browser, base);
      try {
        await view.send({ type: "init", sheet: sheetOf(layers), animate: false, theme: THEME });
        assert.equal(await painted(view.frame, FRAME_MS), true);
        assert.equal(await moving(view.frame), 24);
        const flowing = await view.frame.evaluate(() => getComputedStyle(document.querySelector("#crew-layers .flow")!).strokeDasharray);
        assert.notEqual(flowing, "none");
        await view.send({ type: "op", op: { kind: "erase", ids: ["a"] } });
        await new Promise((resolve) => setTimeout(resolve, 400));
        assert.equal(await moving(view.frame), 4);
        await view.send({ type: "op", op: { kind: "add", layer: { id: "d", svg: lines, at: 0 } } });
        await new Promise((resolve) => setTimeout(resolve, 3200));
        assert.equal(await moving(view.frame), 24);
      } finally {
        await view.close();
      }
      const calm = await open(browser, base, true);
      try {
        await calm.send({ type: "init", sheet: sheetOf(layers), animate: true, theme: THEME });
        await calm.send({ type: "op", op: { kind: "add", layer: { id: "d", svg: lines, at: 0 } } });
        await new Promise((resolve) => setTimeout(resolve, 600));
        assert.equal(await moving(calm.frame), 0);
        assert.notEqual(await calm.frame.evaluate(() => getComputedStyle(document.querySelector("#crew-layers .flow")!).strokeDasharray), "none");
      } finally {
        await calm.close();
      }
    });

    test("an add turns the focus off; text t is 38 and s is 32 on the 1200 wide stage", async () => {
      const view = await open(browser, base);
      try {
        const layers = [
          { id: "a", svg: '<text class="t" x="100" y="100">Big</text><text class="s" x="100" y="200">small</text><text x="100" y="300">plain</text>', at: 0 },
          { id: "b", svg: '<rect class="box" x="400" y="100" width="100" height="100"/>', at: 0 },
        ];
        await view.send({ type: "init", sheet: sheetOf(layers, "a"), animate: false, theme: THEME });
        assert.equal(await painted(view.frame, FRAME_MS), true);
        const sizes = await view.frame.evaluate(() => Array.from(document.querySelectorAll("#crew-layers text")).map((element) => getComputedStyle(element).fontSize));
        assert.deepEqual(sizes, ["38px", "32px", "38px"]);
        const dimmed = () => view.frame.evaluate(() => Array.from(document.querySelectorAll("#crew-layers > g")).map((group) => Number(getComputedStyle(group).opacity)));
        assert.deepEqual(await dimmed(), [1, 0.25]);
        await view.send({ type: "op", op: { kind: "add", layer: { id: "c", svg: '<circle cx="900" cy="300" r="40"/>', at: 0 } } });
        await new Promise((resolve) => setTimeout(resolve, 600));
        assert.deepEqual(await dimmed(), [1, 1, 1]);
      } finally {
        await view.close();
      }
    });
  });
}

describe("the sheet renderer in a browser", () => {
  test("runs where Playwright has a browser", { skip: ENGINES.length > 0 ? false : "no Playwright browser is installed" }, () => {
    assert.ok(ENGINES.length > 0);
  });
});
