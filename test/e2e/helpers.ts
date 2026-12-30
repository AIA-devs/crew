import { expect, type APIRequestContext, type Locator, type Page, type TestType } from "@playwright/test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const shots = join(here, "..", "..", "test-results", "screens");
export const speechWav = join(here, "audio", "fixtures", "speech-ru.wav");
export const chromiumArgs = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"];

export type Frame = Record<string, unknown> & { t: string; binarySize?: number };

export async function frames(request: APIRequestContext): Promise<Frame[]> {
  const res = await request.get("/__mock/frames");
  return (await res.json()) as Frame[];
}

export async function expectFrame(request: APIRequestContext, match: Partial<Frame>, timeout = 7_000): Promise<Frame> {
  let found: Frame | undefined;
  await expect
    .poll(
      async () => {
        const all = await frames(request);
        found = all.find((f) => Object.entries(match).every(([k, v]) => f[k] === v));
        return !!found;
      },
      { timeout }
    )
    .toBe(true);
  return found as Frame;
}

export async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

export async function open(page: Page, hash = ""): Promise<void> {
  await page.goto(`/${hash}`);
  await expect(page.locator(".conn")).toHaveAttribute("data-conn", "open");
  await expect(page.locator(".contact").first()).toBeVisible();
}

export function trackPage(test: TestType<any, any>): void {
  let errors: string[] = [];
  test.beforeEach(async ({ page, request }: { page: Page; request: APIRequestContext }) => {
    errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await request.post("/__mock/reset");
  });
  test.afterEach(() => {
    expect(errors).toEqual([]);
  });
}

export async function previews(request: APIRequestContext): Promise<string[]> {
  const res = await request.get("/__mock/previews");
  return (await res.json()) as string[];
}

export async function ignoredFrames(request: APIRequestContext): Promise<Frame[]> {
  const res = await request.get("/__mock/ignored");
  return (await res.json()) as Frame[];
}

export type Note = { title: string; tag: string; body: string; closed: boolean; silent: boolean };

export async function stubNotifications(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const log: { title: string; tag: string; body: string; closed: boolean; silent: boolean }[] = [];
    (window as unknown as { __notes: typeof log }).__notes = log;
    class FakeNotification {
      static permission = "granted";
      static requestPermission(): Promise<string> {
        return Promise.resolve("granted");
      }
      onclick: (() => void) | null = null;
      onclose: (() => void) | null = null;
      private entry: { title: string; tag: string; body: string; closed: boolean; silent: boolean };
      constructor(title: string, opts: { tag?: string; body?: string; silent?: boolean } = {}) {
        this.entry = { title, tag: opts.tag ?? "", body: opts.body ?? "", closed: false, silent: opts.silent === true };
        log.push(this.entry);
      }
      close(): void {
        this.entry.closed = true;
        this.onclose?.();
      }
    }
    (window as unknown as { Notification: unknown }).Notification = FakeNotification;
    document.hasFocus = () => false;
  });
}

export async function notes(page: Page): Promise<Note[]> {
  return page.evaluate(() => (window as unknown as { __notes: Note[] }).__notes.map((n) => ({ ...n })));
}

export async function trackSounds(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const played: number[] = [];
    (window as unknown as { __sounds: number[] }).__sounds = played;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, ...args: Parameters<AudioBufferSourceNode["start"]>) {
      if (this.buffer) played.push(this.buffer.duration);
      return start.apply(this, args);
    };
  });
}

export async function chirps(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __sounds: number[] }).__sounds.filter((seconds) => seconds > 0.2 && seconds < 1).length);
}

export async function trackMedia(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const md = navigator.mediaDevices;
    const orig = md.getUserMedia.bind(md);
    const streams: MediaStream[] = [];
    (window as unknown as { __streams: MediaStream[] }).__streams = streams;
    md.getUserMedia = async (c?: MediaStreamConstraints) => {
      const s = await orig(c);
      streams.push(s);
      return s;
    };
  });
}

export async function liveTracks(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __streams: MediaStream[] }).__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === "live").length
  );
}

export async function goOnline(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
}

export async function expectJoined(line: Locator, text: string, timeout = 7_000): Promise<void> {
  await expect(line).toHaveText(text, { timeout });
  await expect(line).toHaveClass(/is-on/);
  await expect(line).toHaveCSS("opacity", "1");
}
