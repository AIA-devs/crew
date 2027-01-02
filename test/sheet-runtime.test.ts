import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { type Browser, type BrowserType, chromium, type Frame, type Page, webkit } from "@playwright/test";
import { buildDrawingPage, DRAWING_PAGE } from "../scripts/ios-drawing.ts";
import { VisualLibrary } from "../server/presentation/library.ts";
import { pick } from "../server/presentation/selection.ts";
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

function listenToPicks(page: Page) {
  return page.evaluate(() => {
    const picks: number[] = [];
    Object.assign(window, { picks });
    addEventListener("message", event => {
      if (event.data?.type === "select") picks.push(event.data.object);
    });
  });
}

async function pickedObject(page: Page, index: number): Promise<number> {
  await page.waitForFunction(i => (window as unknown as { picks: number[] }).picks.length > i, index, {timeout:FRAME_MS});
  return page.evaluate(i => (window as unknown as { picks: number[] }).picks[i]!, index);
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

    test("a five-node scene reflows with its labels, link and selected identity across themes and sizes", async () => {
      const { frame, page, send, close } = await open(browser, base, true);
      try {
        const svg = new VisualLibrary(app.fx.home).render("grid", {
          nodes: { 4: "Browser", 5: "Upload API", 6: "File store", 8: "Job queue", 9: "Worker" },
          links: [[4,5,"Upload"],[5,6,"Save"],[5,8,"Queue"],[8,9,"Job"]],
        });
        const layer = {id:"upload",svg,at:1};
        await listenToPicks(page);
        await send({type:"init",rev:1,theme:THEME,sheet:sheetOf([layer])});
        const api = frame.getByRole("button", {name:"Upload API, node 5"});
        const start = frame.getByRole("button", {name:"Browser, node 4"});
        const storage = frame.getByRole("button", {name:"File store, node 6"});
        const edge = frame.getByRole("button", {name:"Save, link Upload API → File store"});
        await api.waitFor();
        assert.equal(await frame.getByRole("button").count(),9);
        assert.equal(await frame.locator(".rv-kind").count(),5);
        assert.equal(await storage.locator("path.rv-body").count(),1);
        const light = await api.locator(".rv-body").evaluate(el=>getComputedStyle(el).fill);
        assert.ok((await api.boundingBox())!.x > (await start.boundingBox())!.x);
        await edge.locator("text").click();
        assert.equal(await edge.getAttribute("aria-pressed"),"true");
        assert.equal(pick(layer, await pickedObject(page,0))?.type,"link Upload API → File store");
        await page.setViewportSize({width:526,height:555});
        await frame.waitForFunction(() => {
          const [a,b] = document.querySelectorAll("g.rv-node");
          return b.getBoundingClientRect().top > a.getBoundingClientRect().bottom;
        });
        assert.ok((await api.locator("text").boundingBox())!.height > 16);
        assert.equal(await edge.getAttribute("aria-pressed"),"true");
        await send({type:"theme",theme:{scheme:"dark"}});
        await page.setViewportSize({width:304,height:266});
        await frame.waitForFunction(() => document.querySelector("text.rv-label")?.getAttribute("font-size") === "46");
        assert.notEqual(await api.locator(".rv-body").evaluate(el=>getComputedStyle(el).fill),light);
        assert.equal(await edge.getAttribute("aria-pressed"),"true");
        assert.ok(await frame.locator("#crew-selection.is-line").isVisible());
        const outside = await frame.locator("#crew-layers text, .rv-body").evaluateAll(els => els.filter(el => {
          const b = el.getBoundingClientRect();
          return b.width <= 0 || b.left < 0 || b.right > innerWidth || b.top < 0 || b.bottom > innerHeight;
        }).length);
        assert.equal(outside,0);
        await storage.locator(".rv-kind").click();
        assert.equal(pick(layer,await pickedObject(page,1))?.label,"File store");
        const previous = svg.replace(/ data-(?:slot|cx|cy|from|to)="\d+"/g,"").replaceAll("arrow c1","arrow c2");
        await send({type:"init",rev:2,sheet:sheetOf([{...layer,svg:previous}])});
        await frame.locator('.rv-edge[data-tone="c2"]').first().waitFor();
        assert.ok((await api.boundingBox())!.y > (await start.boundingBox())!.y);
        await edge.locator("text").click();
        assert.equal(pick({...layer,svg:previous},await pickedObject(page,2))?.type,"link Upload API → File store");
      } finally {
        await close();
      }
    });

    test("a nested target keeps the original SVG ordinal and never overlaps an added layer", async () => {
      const { frame, page, send, close } = await open(browser, base, true);
      try {
        const library = new VisualLibrary(app.fx.home);
        const layer = {id:"main",at:1,svg:library.render("flow", {
          items:["App",{label:"Service",kind:"service",inside:["Read",{label:"Store",kind:"database",sublabel:"Local"},"Reply"]},"Browser"]
        })};
        await page.setViewportSize({width:320,height:330});
        await listenToPicks(page);
        await send({type:"init",sheet:sheetOf([layer]),rev:1});
        const parent = frame.getByRole("button",{name:"Service, node 5"});
        const child = frame.getByRole("button",{name:"Store, Local, step 2 in Service"});
        await parent.waitFor();
        assert.equal(await child.count(),0);
        await parent.click();
        assert.equal(await parent.getAttribute("aria-expanded"),"true");
        await child.locator("text").last().click();
        const object = await pickedObject(page,1);
        assert.equal(pick(layer,object)?.sublabel,"Local");
        const extra = { id:"more",at:2,svg:library.render("grid",{nodes:{8:"Footer"}}) };
        await send({type:"op",rev:2,op:{kind:"add",layer:extra},selection:{layer:"main",object}});
        const footer = frame.getByRole("button",{name:"Footer, node 8"});
        await footer.waitFor();
        const box = (await footer.boundingBox())!;
        assert.ok((await child.boundingBox())!.y > box.y+box.height);
        assert.equal(await child.getAttribute("aria-pressed"),"true");
        await child.focus();
        await page.keyboard.press("Enter");
        assert.equal(await parent.getAttribute("aria-expanded"),"false");
        assert.ok(await parent.evaluate(el=>el === document.activeElement));
        await page.keyboard.press("Space");
        await child.focus();
        await page.keyboard.press("Escape");
        assert.ok(await parent.evaluate(el=>el === document.activeElement));
        assert.equal(await parent.getAttribute("aria-expanded"),"false");
        assert.equal(await child.count(),0);
        assert.equal(await frame.locator("#crew-selection").isVisible(),false);
        await parent.click();
        await send({type:"op",rev:3,op:{kind:"erase",ids:["main"]},selection:null});
        await painted(frame,FRAME_MS);
        assert.equal(await child.count(),0);
        assert.equal(await frame.locator("#crew-selection").isVisible(),false);
      } finally {
        await close();
      }
    });

    test("a custom node name preserves authored geometry and in-bounds edits keep template scale", async () => {
      const { frame, send, close } = await open(browser,base,true);
      try {
        const svg = '<g data-object="node 1"><rect class="box" x="100" y="100" width="70" height="40"/><text class="t" x="135" y="120">A</text></g><path class="arrow" d="M170 120h80"/>' +
          '<g data-object="node"><rect class="box" display="none" x="30" y="30" width="270" height="120"/><text class="t" data-fit="240" display="none">Database</text></g>';
        await send({type:"init",rev:1,sheet:sheetOf([{id:"custom",svg,at:1}])});
        await painted(frame,FRAME_MS);
        assert.equal(await frame.locator("rect.box").first().getAttribute("width"),"70");
        assert.equal(await frame.locator(".rv-kind,.rv-body").count(),0);
        assert.equal(await frame.getByRole("button",{name:/Database/}).count(),0);
        const library = new VisualLibrary(app.fx.home);
        await send({type:"init",rev:1,sheet:sheetOf([{id:"card",at:1,svg:library.render("grid",{nodes:{5:"Center"}})}])});
        const card = frame.getByRole("button",{name:"Center, node 5"});
        await card.waitFor();
        const original = (await card.boundingBox())!;
        await send({type:"op",rev:2,op:{kind:"add",layer:{id:"dot",svg:'<circle cx="600" cy="375" r="3"/>',at:2}}});
        await frame.locator("circle").waitFor();
        assert.deepEqual(await card.boundingBox(),original);
      } finally {
        await close();
      }
    });

    test("a small off-centre diagram fills a narrow phone, stays put on focus, and refits on erase and resize", async () => {
      const { page, frame, send, close } = await open(browser, base, true);
      try {
        await page.setViewportSize({ width: 320, height: 440 });
        const svg = '<rect width="1200" height="750" fill="red" fill-opacity="0" stroke="none"/><circle/>' +
          '<g transform="translate(902 603) scale(.4)" data-object="storage"><rect class="box" width="160" height="90"/><text x="80" y="45" class="t">Disk</text></g>';
        const small = { id: "small", svg, at: 1 };
        await send({ type: "init", rev: 1, sheet: sheetOf([small]) });
        const button = frame.getByRole("button", { name: "Disk, storage" });
        await button.waitFor();
        assert.equal(await frame.getByRole("button").count(), 1);
        const initial = (await button.boundingBox())!;
        assert.ok(initial.width > 285 && initial.width <= 310, JSON.stringify(initial));
        assert.ok(Math.abs(initial.x + initial.width / 2 - 160) < 1);
        assert.ok(Math.abs(initial.y + initial.height / 2 - 220) < 1);
        await button.click();
        assert.equal(await button.getAttribute("aria-pressed"), "true");
        const view = () => frame.locator("#stage").getAttribute("viewBox");
        const original = await view();
        const selection = { layer: "small", object: 2 };
        await send({ type: "op", rev: 2, op: { kind: "focus", id: "small" }, selection });
        await painted(frame, FRAME_MS);
        assert.equal(await view(), original);
        await send({ type: "op", rev: 3, op: { kind: "add", layer: { id: "far", at: 3, svg: '<path class="arrow" d="M5 5h90" stroke-width="8"/>' } }, selection });
        await frame.getByRole("button", { name: /arrow/ }).waitFor({ state: "attached" });
        assert.notEqual(await view(), original);
        for (const [width, height] of [[320, 440], [1300, 360], [420, 230]]) {
          await page.setViewportSize({ width, height });
          await painted(frame, FRAME_MS);
          const extents = await frame.locator('[role="button"], [data-crew="head"]').evaluateAll(nodes =>
            nodes.map(node => node.getBoundingClientRect().toJSON()));
          assert.ok(extents.every(b => b.x >= 0 && b.y >= 0 && b.right <= width && b.bottom <= height), JSON.stringify(extents));
          assert.equal(await button.getAttribute("aria-pressed"), "true");
        }
        await send({ type: "op", rev: 4, op: { kind: "erase", ids: ["far"] }, selection });
        await frame.getByRole("button", { name: /arrow/ }).waitFor({ state: "detached" });
        assert.ok((await button.boundingBox())!.width > 340);
        await send({ type: "op", rev: 5, op: { kind: "focus", id: null }, selection: null });
        await painted(frame, FRAME_MS);
        assert.equal(await button.getAttribute("aria-pressed"), "false");
        await send({ type: "init", rev: 5, frozen: true, sheet: sheetOf([small]), selection });
        await painted(frame, FRAME_MS);
        assert.equal(await frame.getByRole("button").count(), 0);
        assert.equal(await frame.locator("#crew-selection").isVisible(), false);
      } finally {
        await close();
      }
    });

    test("transparent backdrops and hidden words cannot steal another object's tap or caption", async () => {
      const { frame, send, close } = await open(browser, base);
      try {
        const svg = '<rect x="200" y="200" width="100" height="80" class="box" aria-label="First"/>' +
          '<g data-object="step"><rect width="1200" height="750" fill="red" stroke="none" fill-opacity="0"/>' +
          '<text> </text><g opacity="0.0"><text>Wrong</text></g><g fill-opacity="0"><text>Blank</text></g>' +
          '<text x="400" y="200">Sh<tspan display="none">Wrong</tspan>own</text></g>';
        await send({ type: "init", rev: 1, sheet: sheetOf([{ id: "shape", svg, at: 1 }]) });
        const first = frame.getByRole("button", { name: "First, rect" });
        await first.click({ timeout: FRAME_MS });
        assert.equal(await first.getAttribute("aria-pressed"), "true");
        assert.equal(await frame.getByRole("button", { name: "Shown, step" }).count(), 1);
        assert.equal(await frame.getByRole("button").count(), 2);
      } finally {
        await close();
      }
    });

    test("expanding after focus keeps the old object on-screen throughout the transition", async () => {
      const { frame, close } = await open(browser, base);
      try {
        const samples = await frame.evaluate(async () => {
          const receive = (msg: object) => (window as any).crewSheet.receive({ crewSheet: 1, ...msg });
          const node = (id: string, x: number) => ({ id, svg: `<rect class="box" x="${x}" y="50" width="145" height="80"/>` });
          receive({ type: "init", rev: 1, sheet: { kind: "drawing", layers: [node("a", 900)] } });
          receive({ type: "op", rev: 2, op: { kind: "focus", id: "a" } });
          await Promise.all(document.getAnimations().map(anim => anim.finished));
          receive({ type: "op", rev: 3, op: { kind: "add", layer: node("b", 50) } });
          const layer = document.querySelector<SVGGElement>('[data-layer="a"]')!;
          const slide = layer.getAnimations()[0]!;
          slide.pause();
          return [0, .3, .6, 1].map(f => {
            slide.currentTime = Number(slide.effect!.getTiming().duration) * f;
            const r = layer.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
          });
        });
        assert.ok(samples.every(b => b.left > 0 && b.top > 0 && b.right < 1100 && b.bottom < 700), JSON.stringify(samples));
        assert.ok(samples[0]!.width > 5 * samples.at(-1)!.width, JSON.stringify(samples));
      } finally {
        await close();
      }
    });

    test("on a narrow screen the keyboard outline leaves the vertical link caption clear", async () => {
      const { page, frame, send, close } = await open(browser, base);
      try {
        await page.setViewportSize({ width: 304, height: 266 });
        const svg = new VisualLibrary(app.fx.home).render("grid", {
          nodes: { 2: "Job", 4: "Queue", 5: "Online?", 6: "Print", 9: "Receipt" },
          links: [[2, 5, "Send"], [5, 4, "No"], [5, 6, "Yes"], [6, 9, "Done"]],
        });
        await send({ type: "init", rev: 1, sheet: sheetOf([{ id: "route", svg, at: 1 }]) });
        await frame.getByRole("button", { name: "Job, node 2" }).waitFor();
        await page.keyboard.press("Tab");
        const ring = (await frame.locator("#crew-focus").boundingBox())!;
        const caption = (await frame.getByText("Send", { exact: true }).boundingBox())!;
        assert.ok(ring.y + ring.height + 2 <= caption.y, JSON.stringify({ ring, caption }));
      } finally {
        await close();
      }
    });

    test("the offline bundle sends only revision and object references on body, arrow and keyboard input", async () => {
      const page = await browser.newPage({ offline: true, hasTouch: true, viewport: { width: 320, height: 260 } });
      try {
        await page.goto(DRAWING_PAGE.href);
        const library = new VisualLibrary(app.fx.home);
        const svg = library.render("decision", { x: 200, y: 170, label: "Ready?" }) +
          library.render("flow", { x: 402, y: 242, w: 168 });
        const layer = { id: "gate", svg, at: 1 };
        await page.evaluate(sheet => {
          const messages: object[] = [];
          const crewDrawing = { postMessage: (msg: object) => messages.push(msg) };
          Object.assign(window, { messages, webkit: { messageHandlers: { crewDrawing } } });
          (window as any).crewSheet.receive({ crewSheet: 1, type: "init", rev: 8, sheet });
        }, sheetOf([layer]));
        const gate = page.getByRole("button", { name: "Ready?, decision" });
        const box = (await gate.boundingBox())!;
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * .18);
        assert.equal(await gate.getAttribute("aria-pressed"), "true");
        const line = page.getByRole("button", { name: /flow/ });
        const arrow = (await line.boundingBox())!;
        await page.touchscreen.tap(arrow.x + arrow.width / 2, arrow.y + 7);
        assert.equal(await line.getAttribute("aria-pressed"), "true");
        assert.ok(await line.evaluate(el => document.activeElement === el));
        await gate.focus();
        await page.keyboard.press("Space");
        await page.keyboard.press("Escape");
        const picked = (object: number | null) => ({ crewSheet: 1, type: "select", rev: 8, layer: object === null ? null : "gate", object });
        assert.deepEqual(await page.evaluate(() => (window as any).messages), [picked(0), picked(3), picked(0), picked(null)]);
      } finally {
        await page.close();
      }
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

    test("its own walk drops every render bomb of the review that the server refuses, and paints at once", async t => {
      const view = await open(browser, base);
      try {
        for (const [name, svg] of [...RENDER_BOMBS, ...STRUCTURE_BOMBS]) {
          assert.equal(checkSvg(svg).ok, false, name);
          const start = performance.now();
          await view.send({ type: "init", sheet: sheetOf([{ id: "l1", svg, at: 0 }, { id: "l2", svg, at: 0 }]), animate: true, theme: THEME });
          assert.equal(await painted(view.frame, FRAME_MS), true, `${name}: no frame in ${FRAME_MS} ms`);
          if (name.endsWith("arrows")) t.diagnostic(`${name} to two frames: ${Math.round(performance.now() - start)} ms`);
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

    test("a phone limits overdraw on coincident arrows and keeps all targets selectable", async () => {
      const { frame, page, send, close } = await open(browser, base);
      try {
        await page.setViewportSize({ width: 320, height: 266 });
        const svg = '<path class="arrow2 hl dash" d="M0 0h9"/>'.repeat(320);
        assert.deepEqual(checkSvg(svg), { ok: true });
        await send({ type: "init", rev: 1, sheet: sheetOf([{ id: "links", svg, at: 0 }]) });
        assert.ok(await painted(frame, FRAME_MS));
        const counts = () => frame.evaluate(() => {
          const drawn = (selector: string) => Array.from(document.querySelectorAll(selector))
            .filter(el => Number(getComputedStyle(el).strokeOpacity) > 0).length;
          return { lines: drawn(".arrow2"), heads: drawn('[data-crew="head"] path') };
        });
        const visible = await counts();
        assert.ok(visible.lines > 0 && visible.lines <= 10, JSON.stringify(visible));
        assert.equal(visible.heads, 2 * visible.lines);
        const links = frame.getByRole("button");
        assert.equal(await links.count(), 320);
        const under = links.nth(10);
        await under.focus();
        await page.keyboard.press("Enter");
        assert.equal(await under.getAttribute("aria-pressed"), "true");
        const outline = await frame.locator("#crew-selection").boundingBox();
        assert.ok(outline && outline.height > 150 && outline.width > 280);
        await page.mouse.click(160, 133);
        assert.equal(await links.last().getAttribute("aria-pressed"), "true");
        assert.deepEqual(await frame.locator("#crew-selection").boundingBox(), outline);
        await send({ type: "theme", theme: { ink: "rgba(255,0,0,.2)" } });
        assert.ok(await painted(frame, FRAME_MS));
        assert.deepEqual(await counts(), { lines: 320, heads: 640 });
        await send({ type: "theme", theme: THEME });
        assert.ok(await painted(frame, FRAME_MS));
        assert.deepEqual(await counts(), visible);
      } finally {
        await close();
      }
    });

    test("each repeated path still counts against the dash budget", async () => {
      const { frame, send, close } = await open(browser, base);
      try {
        const svg = '<path stroke-dasharray="1 1" d="M0 0h1000"/>'.repeat(60);
        await send({ type: "init", rev: 1, sheet: sheetOf([{ id: "paths", svg, at: 0 }]) });
        assert.ok(await painted(frame, FRAME_MS));
        const patterns = await frame.locator("#crew-layers path").evaluateAll(els => els.map(el => getComputedStyle(el).strokeDasharray !== "none"));
        assert.deepEqual(patterns, Array.from({ length: 60 }, (_, i) => i < 40));
      } finally {
        await close();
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

    test("it keeps at most 4 000 elements of a sheet, at init, on add and on replace", async t => {
      const view = await open(browser, base);
      try {
        const full = '<rect width="5" height="5"/>'.repeat(400);
        const layers = Array.from({ length: 12 }, (_, index) => ({ id: `l${index}`, svg: full, at: 0 }));
        const total = () => view.frame.evaluate(() => document.querySelectorAll("#crew-layers > g *").length);
        const start = performance.now();
        await view.send({ type: "init", sheet: sheetOf(layers), animate: false, theme: THEME });
        assert.equal(await painted(view.frame, FRAME_MS), true);
        t.diagnostic(`4,000 overlapping rectangles to two frames: ${Math.round(performance.now() - start)} ms`);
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

    test("coincident opaque shapes share paint but keep all accessible targets and original order", async t => {
      const { frame, send, close } = await open(browser, base);
      try {
        const full = '<rect width="5" height="5"/>'.repeat(400);
        const layers = Array.from({ length: 10 }, (_, index) => ({ id: `l${index}`, svg: full, at: 1 }));
        const start = performance.now();
        await send({ type: "init", rev: 1, sheet: sheetOf(layers) });
        assert.ok(await painted(frame, FRAME_MS));
        t.diagnostic(`4,000 live targets to two frames: ${Math.round(performance.now() - start)} ms`);
        const report = await frame.evaluate(() => {
          const nodes = Array.from(document.querySelectorAll<SVGRectElement>('#crew-layers rect[role="button"][tabindex="0"]'));
          return {
            count: nodes.length,
            painted: nodes.filter(node => Number(getComputedStyle(node).strokeOpacity) > 0).length,
            top: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.getAttribute("aria-label"),
            width: nodes[0]?.getBoundingClientRect().width
          };
        });
        assert.equal(report.count, 4000);
        assert.ok(report.painted >= 10 && report.painted <= 100, JSON.stringify(report));
        assert.equal(report.top, "l9 400, rect");
        assert.ok(report.width > 400, JSON.stringify(report));
        const bottom = frame.locator('[aria-label="l0 5, rect"]');
        await bottom.focus();
        await frame.page().keyboard.press("Enter");
        assert.equal(await bottom.getAttribute("aria-pressed"), "true");
        assert.ok(await frame.locator("#crew-selection").isVisible());
      } finally {
        await close();
      }
    });

    test("reused layers preserve alpha, distinct ink, transforms and sanitization", async () => {
      const { frame, send, close } = await open(browser, base);
      try {
        const faded = '<circle cx="160" cy="90" r="32" fill="#345" fill-opacity="0.3"/>';
        const colored = '<rect x="200" width="40" height="30" stroke="rgba(90,40,60,0.5)"/>';
        const different = Array.from({ length: 20 }, (_, i) => `<rect x="${300 + i * 40}" width="38" height="30"/>`).join("");
        const svg = faded.repeat(10) + colored.repeat(10) + different + '<g transform="translate(20,30)"><text onload="bad()">End</text></g>';
        await send({ type: "init", rev: 1, sheet: sheetOf(["one", "one", "two"].map(id => ({ id, svg, at: 1 }))) });
        assert.ok(await painted(frame, FRAME_MS));
        assert.equal(await frame.locator("#crew-layers > g").count(), 2);
        assert.equal(await frame.locator("#crew-layers [onload], #crew-layers [stroke-opacity='0']").count(), 0);
        assert.equal(await frame.getByRole("button").count(), 82);
        assert.equal(await frame.locator('circle[fill-opacity="0.3"]').count(), 20);
        const labels = await frame.getByText("End", { exact: true }).evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()));
        assert.equal(labels.length, 2);
        assert.ok(labels.every(b => b.x >= 0 && b.y >= 0 && b.width > 0 && b.right <= 1100 && b.bottom <= 700), JSON.stringify(labels));
        const stacked = '<rect width="100" height="80" stroke-opacity="1"/>'.repeat(12);
        await send({ type: "init", rev: 2, sheet: sheetOf([{ id: "color", svg: stacked, at: 2 }]) });
        const lines = frame.locator('[data-layer="color"] rect[stroke-opacity="1"]');
        await lines.first().waitFor();
        assert.ok(await lines.count() < 12);
        await send({ type: "theme", theme: { ink: "rgba(255,0,0,.2)" } });
        await painted(frame, FRAME_MS);
        assert.equal(await lines.count(), 12);
        await send({ type: "theme", theme: THEME });
        await painted(frame, FRAME_MS);
        assert.ok(await lines.count() < 12);
      } finally {
        await close();
      }
    });

    test("it keeps at most 120 layers of a sheet", async () => {
      const view = await open(browser, base);
      try {
        const layers = Array.from({ length: 130 }, (_, index) => ({ id: `l${index}`, svg: "<rect/>", at: 0 }));
        const groups = () => view.frame.evaluate(() => document.querySelectorAll("#crew-layers > g").length);
        await view.send({ type: "init", sheet: sheetOf(layers), animate: false, theme: THEME });
        await view.frame.locator('#crew-layers > g[data-layer="l0"]').waitFor({ state: "attached", timeout: FRAME_MS });
        assert.equal(await groups(), 120);
        await view.send({ type: "op", op: { kind: "add", layer: { id: "more", svg: "<rect/>", at: 0 } } });
        assert.equal(await groups(), 120);
        await view.send({ type: "op", op: { kind: "add", layer: { id: "l5", svg: "<circle/>", at: 0 } } });
        await view.frame.locator('#crew-layers > g[data-layer="l5"] circle').waitFor({ state: "attached", timeout: FRAME_MS });
        assert.equal(await view.frame.locator('#crew-layers > g[data-layer="more"]').count(), 0);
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
        assert.equal(await view.frame.locator('[data-layer="l0"]').evaluate((g) => (g as SVGElement).style.opacity), "0.56");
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
        assert.deepEqual(await dimmed(), [1, 0.56]);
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
