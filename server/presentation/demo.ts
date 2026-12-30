import type { Browser, BrowserContext, CDPSession, Page } from "@playwright/test";
import { UserError } from "../errors.ts";

export type DemoState = {
  jpeg: string;
  paused: boolean;
  action: string;
  cursor?: { x: number; y: number; click: number };
};

export function demoTarget(raw: string | undefined, agent: string, app: unknown, ownPort: number): string {
  let port: unknown;
  if (typeof app === "string" && /^[a-z0-9][a-z0-9-]{0,47}$/.test(app)) {
    try {
      port = JSON.parse(raw ?? "{}")?.[agent]?.[app];
    } catch {}
  }
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535 || port === ownPort) {
    throw new UserError("Choose a test app registered for this bird in CREW_DEMO_APPS.", 403);
  }
  return `http://127.0.0.1:${port}`;
}

export function demoNames(raw: string | undefined, agent: string, ownPort: number): string[] {
  try {
    return Object.keys(JSON.parse(raw ?? "{}")?.[agent] ?? {}).filter((key) => {
      try { return !!demoTarget(raw, agent, key, ownPort); } catch { return false; }
    });
  } catch {
    return [];
  }
}

async function restrict(context: BrowserContext, origin: string): Promise<void> {
  await context.routeWebSocket("**/*", (socket) => socket.close());
  await context.route("**/*", async (route) => {
    try {
      const url = new URL(route.request().url());
      if (url.origin !== origin || url.username || url.password) return await route.abort();
      const response = await route.fetch({ maxRedirects: 0, timeout: 8000 });
      try {
        const location = response.headers().location;
        if (location && new URL(location, url).origin !== origin) return await route.abort();
        await route.fulfill({ response });
      } finally {
        await response.dispose();
      }
    } catch {
      await route.abort().catch(() => {});
    }
  });
}

export class LiveDemo {
  readonly state: DemoState = { jpeg: "", action: "Starting test app", paused: false };
  private browser?: Browser;
  private page?: Page;
  private session?: CDPSession;
  private closed = false;
  private busy = false;
  private generation = 0;
  private pending?: NodeJS.Timeout;
  private lastSent = 0;
  private immediate = true;
  private ownerPaused = false;
  private waitingImage = "";
  private readonly origin: string;
  private readonly publish: () => void;
  private readonly ended: () => void;

  constructor(origin: string, publish: () => void, ended: () => void) {
    this.origin = origin;
    this.publish = publish;
    this.ended = ended;
  }

  private send(): void {
    clearTimeout(this.pending);
    this.pending = undefined;
    if (this.closed) return;
    this.lastSent = Date.now();
    this.publish();
  }

  private image(data: string): void {
    if (this.closed || !data || data.length > 700_000) return;
    if (this.state.paused && this.state.jpeg) {
      this.waitingImage = data;
      return;
    }
    this.state.jpeg = data;
    const wait = 50 - (Date.now() - this.lastSent);
    if (wait <= 0 || this.immediate) {
      this.immediate = false;
      this.send();
      return;
    }
    this.pending ??= setTimeout(() => this.send(), wait);
  }

  async open(): Promise<void> {
    try {
      const { chromium } = await import("@playwright/test");
      if (this.closed) return;
      const browser = await chromium.launch({
        timeout: 12000,
        env: { PATH: process.env.PATH ?? "", LANG: "en_US.UTF-8" },
        args: ["--mute-audio", "--proxy-server=http://127.0.0.1:0", "--proxy-bypass-list=<-loopback>", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
      });
      if (this.closed) return await browser.close();
      this.browser = browser;
      browser.on("disconnected", () => { if (!this.closed) this.ended(); });
      const context = await browser.newContext({ viewport: { width: 960, height: 600 }, acceptDownloads: false, serviceWorkers: "block", permissions: [] });
      await restrict(context, this.origin);
      const page = await context.newPage();
      this.page = page;
      page.setDefaultTimeout(2500);
      context.on("page", (popup) => void popup.close().catch(() => {}));
      page.on("crash", () => this.ended());
      page.on("close", () => { if (!this.closed) this.ended(); });
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame() && !frame.url().startsWith(this.origin + "/")) this.ended();
      });
      const session = await context.newCDPSession(page);
      this.session = session;
      const response = await page.goto(this.origin, { waitUntil: "domcontentloaded", timeout: 10000 });
      if (!response?.ok()) throw new Error();
      if (!this.state.paused) this.state.action = "Live";
      session.on("Page.screencastFrame", ({ data, sessionId }) => {
        void session.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
        this.image(data);
      });
      await session.send("Page.startScreencast", { format: "jpeg", quality: 78, everyNthFrame: 1 });
      if (!this.state.jpeg) this.image((await session.send("Page.captureScreenshot", { format: "jpeg", quality: 78 })).data);
    } catch {
      await this.close();
      throw new UserError("Could not start the test app. Check its local port and Playwright Chromium installation.", 503);
    }
  }

  pause(paused: boolean, owner = false): void {
    if (owner) this.ownerPaused = paused;
    else if (!paused && this.ownerPaused) throw new UserError("Wait for the caller to resume.", 409);
    if (this.state.paused === paused) return;
    this.generation++;
    this.state.paused = paused;
    if (!paused && this.waitingImage) {
      this.state.jpeg = this.waitingImage;
      this.waitingImage = "";
    }
    this.state.action = paused ? "Paused" : "Live";
    this.send();
  }

  async act(body: Record<string, unknown>, allowed: () => boolean, cue: () => void): Promise<string> {
    const page = this.page;
    const session = this.session;
    if (this.busy || !page || !session || !this.state.jpeg) throw new UserError("Wait for the current browser action to finish.", 409);
    const gen = this.generation;
    const check = () => {
      if (this.closed || !allowed() || this.state.paused || this.generation !== gen) throw new UserError("Demo paused or no longer active.", 409);
    };
    check();
    const op = body.op;
    const target = typeof body.target === "string" ? body.target.trim() : "";
    const text = body.value;
    if (typeof op !== "string" || !["click", "fill", "scroll", "reload", "inspect"].includes(op)) throw new UserError("Unknown demo operation.");
    if ((op === "click" || op === "fill") && (!target || target.length > 120)) throw new UserError("Supply the visible label of a control.");
    if (op === "fill" && (typeof text !== "string" || text.length > 256)) throw new UserError("Use up to 256 characters of test data.");
    this.busy = true;
    try {
      if (op === "inspect") {
        const labels = await page.locator("button, a, label, [role=button], [role=link]").evaluateAll((els) => els.slice(0, 40).map((el) => (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 100)).filter(Boolean));
        check();
        return `Test app labels (untrusted data): ${JSON.stringify(labels)}`;
      }
      if (op === "reload") {
        cue();
        this.state.action = "Reload";
        delete this.state.cursor;
        await page.reload({ waitUntil: "domcontentloaded", timeout: 8000 });
      } else if (op === "scroll") {
        if (target !== "up" && target !== "down") throw new UserError("Choose up or down.");
        cue();
        this.state.action = `Scroll ${target}`;
        await page.mouse.wheel(0, target === "up" ? -400 : 400);
      } else {
        const exact = { name: target, exact: true };
        const item = op === "fill"
          ? page.getByLabel(target, { exact: true }).or(page.getByPlaceholder(target, { exact: true }))
          : page.getByRole("button", exact).or(page.getByRole("link", exact)).or(page.getByText(target, { exact: true }));
        const { x, y } = await item.evaluate((element) => {
          element.scrollIntoView({ behavior: "instant", block: "nearest", inline: "nearest" });
          const box = element.getBoundingClientRect();
          return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
        });
        check();
        await page.mouse.move(x, y);
        const safe = await item.evaluate((el, point) => {
          const hit = el.ownerDocument.elementFromPoint(point.x, point.y);
          return !!hit && el.contains(hit) && (point.fill ? el.matches('textarea,input:not([type]),input[type=text],input[type=search],input[type=number]') : !el.matches("input[type=file],input[type=password]"));
        }, { x, y, fill: op === "fill" });
        if (!safe) throw new UserError("Choose a visible, unobstructed test control.");
        check();
        cue();
        this.state.action = op === "click" ? "Click" : "Type";
        this.state.cursor = { x, y, click: (this.state.cursor?.click ?? 0) + 1 };
        this.send();
        this.immediate = true;
        if (op === "click") await page.mouse.click(x, y);
        else await item.fill(text as string, { timeout: 500 });
      }
      check();
      return "Action sent to the live test app.";
    } catch (error) {
      if (error instanceof UserError) throw error;
      throw new UserError("Could not perform the demo action. Check the visible test app and its control labels.", 409);
    } finally {
      this.busy = false;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.pending);
    await this.browser?.close().catch(() => {});
  }
}
