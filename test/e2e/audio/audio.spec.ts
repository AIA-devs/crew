import { expect, test, chromium, type Browser, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { build, createServer as createViteServer } from "vite";
import { silentMp3 } from "../../../server/voice/silence.ts";
import { pcmToWav } from "../../../server/voice/wav.ts";
import { vadAssetNames } from "../../../web/vite.config.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const outDir = join(root, "test-results", "audio-fixture");
const speechWav = join(here, "fixtures", "speech-ru.wav");
const live = process.env.CREW_LIVE_VOICE === "1";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".onnx": "application/octet-stream",
};

type Served = { path: string; status: number };

let server: Server;
let origin = "";
let browser: Browser;
let page: Page;
const served: Served[] = [];
const outside: string[] = [];

type Diag = { at: number; event: string; detail: string };
type Crew = {
  state: { utterances: { at: number; wav: string; duringPlayback: boolean }[]; speechStarts: number[]; diag: Diag[]; stalls: string[]; maxLevel: number; callStartedAt: number; callReadyAt: number };
  failedStart(): Promise<{ error: string | null; liveTracks: number }>;
  failedStartWith(kind: "no-track"): Promise<{ error: string | null; liveTracks: number }>;
  playInBackground(clip: string, greeting?: boolean): void;
  stopBackground(): void;
  playbackSignal(longClip: string, shortClip: string): Promise<{ before: boolean; rightAway: boolean; whilePlaying: boolean; afterStop: boolean; afterIdle: boolean }>;
  constraints: unknown[];
  startCall(): Promise<void>;
  prewarm(): Promise<{ ms: number; longTasks: number[]; mainThread: string[] }>;
  mute(muted: boolean): void;
  stopCall(): void;
  liveTracks(): number;
  player(clips: string[], stopAfterMs: number | null, rate?: number): Promise<{ playingRightAway: boolean; playingAfterStop?: boolean; idle: number; idleAfterMs: number[]; doneAfterMs?: number; started: { duration: number; when: number; at: number; hz: number }[]; playingAtEnd: boolean }>;
  ringtone(ringMs: number): Promise<{ during: number; afterStop: number }>;
  intro(clip: string, pickUpAfterMs: number): Promise<{ wait: number; tones: number; tonesAfter: number; soundingRightAway: boolean; greetingDelay: number | null; clicks: number[] }>;
  voiceMessage(recordMs: number): Promise<{ size: number; mime: string; head: number[]; data: string; liveTracks: number }>;
  cancelledVoiceMessage(): Promise<{ liveTracks: number }>;
};

declare global {
  interface Window {
    crew: Crew;
  }
}

function parseWav(bytes: Buffer) {
  return {
    riff: bytes.toString("latin1", 0, 4),
    wave: bytes.toString("latin1", 8, 12),
    fmt: bytes.toString("latin1", 12, 16),
    format: bytes.readUInt16LE(20),
    channels: bytes.readUInt16LE(22),
    sampleRate: bytes.readUInt32LE(24),
    byteRate: bytes.readUInt32LE(28),
    blockAlign: bytes.readUInt16LE(32),
    bits: bytes.readUInt16LE(34),
    data: bytes.toString("latin1", 36, 40),
    dataBytes: bytes.readUInt32LE(40),
    riffBytes: bytes.readUInt32LE(4),
  };
}

function peak(bytes: Buffer): number {
  let max = 0;
  for (let at = 44; at + 1 < bytes.length; at += 2) max = Math.max(max, Math.abs(bytes.readInt16LE(at)));
  return max;
}

async function transcribeLive(audio: Buffer, mime: string) {
  const { createVoiceProvider } = await import("../../../server/voice/provider.ts");
  const voice = createVoiceProvider({ mode: "elevenlabs", voiceId: "SAz9YHcvj6GT2YYXdXww", ttsModel: "eleven_flash_v2_5", sttModel: "scribe_v3", home: outDir });
  const started = performance.now();
  const heard = await voice.transcribe(audio, mime);
  return { ...heard, ms: Math.round(performance.now() - started) };
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  await build({
    configFile: false,
    root: join(here, "fixture"),
    publicDir: false,
    logLevel: "warn",
    build: { outDir, emptyOutDir: true, rollupOptions: { output: { assetFileNames: vadAssetNames } } },
    worker: { format: "es", rollupOptions: { output: { assetFileNames: vadAssetNames } } },
  });
  server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname);
    const file = normalize(join(outDir, path === "/" ? "index.html" : path));
    const ok = file.startsWith(outDir) && statSync(file, { throwIfNoEntry: false })?.isFile();
    served.push({ path, status: ok ? 200 : 404 });
    if (!ok) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${speechWav}`, "--autoplay-policy=no-user-gesture-required"],
  });
  page = await browser.newPage();
  page.on("request", (request) => {
    if (!request.url().startsWith(origin) && !request.url().startsWith("data:") && !request.url().startsWith("blob:")) outside.push(request.url());
  });
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`[page] ${message.text()}`);
  });
  await page.goto(`${origin}/`);
  await page.waitForSelector("body[data-ready='1']", { state: "attached" });
});

test.afterAll(async () => {
  await browser?.close();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
});

test("VAD turns real speech from the microphone into a 16 kHz mono 16-bit WAV utterance", async () => {
  const startedAt = Date.now();
  await page.evaluate(() => window.crew.startCall());
  await page.waitForFunction(() => window.crew.state.utterances.length >= 1, undefined, { timeout: 30_000 });
  const firstAfterMs = Date.now() - startedAt;
  const state = await page.evaluate(() => window.crew.state);
  const first = state.utterances[0]!;
  expect(state.speechStarts.length).toBeGreaterThanOrEqual(1);
  expect(state.speechStarts[0]!).toBeLessThan(first.at);
  expect(state.maxLevel).toBeGreaterThan(0.05);
  const wav = Buffer.from(first.wav, "base64");
  const header = parseWav(wav);
  expect(header).toMatchObject({ riff: "RIFF", wave: "WAVE", fmt: "fmt ", format: 1, channels: 1, sampleRate: 16000, byteRate: 32000, blockAlign: 2, bits: 16, data: "data" });
  expect(header.dataBytes).toBe(wav.length - 44);
  expect(header.riffBytes).toBe(wav.length - 8);
  const seconds = header.dataBytes / 32000;
  expect(seconds).toBeGreaterThan(3);
  expect(seconds).toBeLessThan(9);
  expect(peak(wav)).toBeGreaterThan(2000);
  mkdirSync(join(root, "test-results", "audio"), { recursive: true });
  writeFileSync(join(root, "test-results", "audio", "utterance.wav"), wav);
  const constraints = await page.evaluate(() => window.crew.constraints);
  expect(constraints[0]).toEqual({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  console.log(`utterance: ${seconds.toFixed(2)} s, first utterance ${firstAfterMs} ms after start, speech start ${Math.round(first.at - state.speechStarts[0]!)} ms before the utterance`);
  if (live) {
    const heard = await transcribeLive(wav, "audio/wav");
    console.log(`live Scribe on the VAD utterance (${heard.ms} ms): ${heard.language} «${heard.text}»`);
    expect(heard.language).toBe("ru");
    expect(heard.text.toLowerCase()).toContain("рассылк");
  }
});

test("VAD assets come from our own origin under versioned /vad/ names and nothing is fetched elsewhere", async () => {
  const vad = served.filter((entry) => entry.path.startsWith("/vad/")).map((entry) => entry.path);
  expect(vad.some((path) => /^\/vad\/silero_vad_v5-[\w-]{6,}\.onnx$/.test(path))).toBe(true);
  expect(vad.some((path) => /^\/vad\/ort-wasm-simd-threaded-[\w-]{6,}\.wasm$/.test(path))).toBe(true);
  expect(new Set(vad).size).toBe(2);
  expect(vad).toHaveLength(2);
  expect(served.filter((entry) => entry.status !== 200)).toEqual([]);
  expect(outside).toEqual([]);
  const diag = await page.evaluate(() => window.crew.state.diag);
  const events = diag.map((entry) => entry.event);
  for (const event of ["vad-loading", "mic-open", "capture", "first-frame", "detector", "vad-model", "vad-wasm", "vad-ready"]) expect(events).toContain(event);
});

test("while the player plays, the guarded VAD still hears clear speech", async () => {
  const long = Buffer.concat(Array.from({ length: 50 }, () => silentMp3())).toString("base64");
  const before = await page.evaluate(() => window.crew.state.utterances.length);
  await page.evaluate((clip) => window.crew.playInBackground(clip), long);
  await page.waitForFunction((count) => window.crew.state.utterances.length > count, before, { timeout: 30_000 });
  const latest = await page.evaluate(() => window.crew.state.utterances.at(-1)!);
  await page.evaluate(() => window.crew.stopBackground());
  expect(latest.duringPlayback).toBe(true);
  expect(Buffer.from(latest.wav, "base64").length).toBeGreaterThan(32000 * 2);
});

test("muting stops utterances and unmuting brings them back", async () => {
  await page.evaluate(() => window.crew.mute(true));
  const count = await page.evaluate(() => window.crew.state.utterances.length);
  await page.waitForTimeout(9000);
  expect(await page.evaluate(() => window.crew.state.utterances.length)).toBe(count);
  await page.evaluate(() => window.crew.mute(false));
  await page.waitForFunction((before) => window.crew.state.utterances.length > before, count, { timeout: 20_000 });
});

test("stopping the call releases the microphone", async () => {
  expect(await page.evaluate(() => window.crew.liveTracks())).toBeGreaterThan(0);
  await page.evaluate(() => window.crew.stopCall());
  await page.waitForFunction(() => window.crew.liveTracks() === 0, undefined, { timeout: 5000 });
});

test("the player plays queued mp3 clips in order, back to back, and reports idle", async () => {
  const one = silentMp3();
  const three = Buffer.concat([one, one, one]);
  const two = Buffer.concat([one, one]);
  const result = await page.evaluate((clips) => window.crew.player(clips, null), [one, three, two].map((clip) => clip.toString("base64")));
  expect(result.playingRightAway).toBe(true);
  expect(result.started.length).toBe(4);
  const [a, b, c] = result.started;
  expect(a!.duration).toBeCloseTo(0.313, 2);
  expect(b!.duration).toBeCloseTo(0.94, 1);
  expect(c!.duration).toBeCloseTo(0.627, 2);
  expect(b!.when).toBeCloseTo(a!.when + a!.duration, 3);
  expect(c!.when).toBeCloseTo(b!.when + b!.duration, 3);
  expect(result.idle).toBe(2);
  expect(result.idleAfterMs[0]!).toBeGreaterThan(1700);
  expect(result.playingAtEnd).toBe(false);
});

test("the player plays streamed 24 kHz WAV chunks back to back without gaps", async () => {
  const tone = Buffer.alloc(24_000 * 2 * 1.2);
  for (let index = 0; index < tone.length / 2; index += 1) tone.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * index) / 24_000) * 8000), index * 2);
  const sizes = [4_800, 12_000, 12_000, 12_000, tone.length - 40_800];
  const chunks: string[] = [];
  let at = 0;
  for (const size of sizes) {
    chunks.push(pcmToWav(tone.subarray(at, at + size), 24_000).toString("base64"));
    at += size;
  }
  const result = await page.evaluate((clips) => window.crew.player(clips, null), chunks);
  expect(result.started.length).toBe(sizes.length + 1);
  sizes.forEach((size, index) => expect(result.started[index]!.duration).toBeCloseTo(size / 2 / 24_000, 3));
  for (let index = 1; index < sizes.length; index += 1) expect(result.started[index]!.when).toBeCloseTo(result.started[index - 1]!.when + result.started[index - 1]!.duration, 4);
  expect(result.playingAtEnd).toBe(false);
});

test("at speech rate 1.5 the player plays streamed chunks 1.5x faster at the same pitch, still back to back", async () => {
  const seconds = 1.6;
  const tone = Buffer.alloc(24_000 * 2 * seconds);
  for (let index = 0; index < tone.length / 2; index += 1) tone.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * index) / 24_000) * 8000), index * 2);
  const sizes = [4_800, 12_000, 12_000, 12_000, 12_000, 12_000, tone.length - 64_800];
  const chunks: string[] = [];
  let at = 0;
  for (const size of sizes) {
    chunks.push(pcmToWav(tone.subarray(at, at + size), 24_000).toString("base64"));
    at += size;
  }
  const plain = await page.evaluate((clips) => window.crew.player(clips, null), chunks);
  const fast = await page.evaluate((clips) => window.crew.player(clips, null, 1.5), chunks);
  const played = (result: typeof fast) => result.started.slice(0, sizes.length).reduce((sum, start) => sum + start.duration, 0);
  expect(played(plain)).toBeCloseTo(seconds, 2);
  expect(played(fast) / (seconds / 1.5)).toBeGreaterThan(0.95);
  expect(played(fast) / (seconds / 1.5)).toBeLessThan(1.05);
  for (const start of fast.started.slice(1, sizes.length)) expect(Math.abs(start.hz / 220 - 1)).toBeLessThan(0.05);
  for (let index = 1; index < sizes.length; index += 1) expect(fast.started[index]!.when).toBeCloseTo(fast.started[index - 1]!.when + fast.started[index - 1]!.duration, 4);
  expect(fast.doneAfterMs!).toBeLessThan(plain.doneAfterMs! - 400);
  expect(fast.playingAtEnd).toBe(false);
});

test("stopAll silences the player at once", async () => {
  const long = Buffer.concat(Array.from({ length: 20 }, () => silentMp3()));
  const result = await page.evaluate((clips) => window.crew.player(clips, 300), [long.toString("base64"), long.toString("base64")]);
  expect(result.playingRightAway).toBe(true);
  expect(result.playingAfterStop).toBe(false);
  expect(result.idle).toBe(1);
  expect(result.idleAfterMs[0]!).toBeLessThan(500);
  expect(result.playingAtEnd).toBe(false);
});

test("the playback signal that drives the echo guard follows the player", async () => {
  const long = Buffer.concat(Array.from({ length: 20 }, () => silentMp3())).toString("base64");
  const result = await page.evaluate(([a, b]) => window.crew.playbackSignal(a!, b!), [long, silentMp3().toString("base64")]);
  expect(result).toEqual({ before: false, rightAway: true, whilePlaying: true, afterStop: false, afterIdle: false });
});

test("speech in the first second becomes an utterance while the VAD files are still held back, then Silero takes over", async () => {
  const held = await browser.newPage();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const waiting: string[] = [];
  try {
    await held.route("**/vad/**", async (route) => {
      waiting.push(new URL(route.request().url()).pathname);
      await gate;
      await route.continue();
    });
    await held.goto(`${origin}/`);
    await held.waitForSelector("body[data-ready='1']", { state: "attached" });
    await held.evaluate(() => window.crew.startCall());
    await held.waitForFunction(() => window.crew.state.utterances.length >= 1, undefined, { timeout: 15_000 });
    const early = await held.evaluate(() => window.crew.state);
    expect(waiting.length).toBeGreaterThanOrEqual(2);
    expect(early.callReadyAt - early.callStartedAt).toBeLessThan(1000);
    expect(early.speechStarts[0]! - early.callStartedAt).toBeLessThan(2500);
    const firstFrame = early.diag.find((entry) => entry.event === "first-frame")!;
    expect(Number(/ms=(\d+)/.exec(firstFrame.detail)![1])).toBeLessThan(1000);
    expect(firstFrame.detail).toContain("detector=energy");
    expect(early.diag.some((entry) => entry.event === "vad-ready")).toBe(false);
    expect(early.diag.find((entry) => entry.event === "utterance")!.detail).toContain("detector=energy");
    expect(early.stalls).toEqual([]);
    const wav = Buffer.from(early.utterances[0]!.wav, "base64");
    expect(parseWav(wav)).toMatchObject({ riff: "RIFF", sampleRate: 16000, channels: 1, bits: 16 });
    const seconds = parseWav(wav).dataBytes / 32000;
    expect(seconds).toBeGreaterThan(3);
    expect(seconds).toBeLessThan(9);
    expect(peak(wav)).toBeGreaterThan(2000);
    release();
    await held.waitForFunction(() => window.crew.state.diag.some((entry) => entry.event === "detector" && entry.detail.startsWith("silero")), undefined, { timeout: 30_000 });
    const before = await held.evaluate(() => window.crew.state.utterances.length);
    await held.waitForFunction((count) => window.crew.state.utterances.length > count, before, { timeout: 30_000 });
    const later = await held.evaluate(() => window.crew.state.diag.filter((entry) => entry.event === "utterance").at(-1)!.detail);
    expect(later).toContain("detector=silero");
    await held.evaluate(() => window.crew.stopCall());
    await held.waitForFunction(() => window.crew.liveTracks() === 0, undefined, { timeout: 5000 });
  } finally {
    release();
    await held.close();
  }
});

test("on the energy detector the greeting is guarded against echo and clear speech over it is still heard", async () => {
  const guarded = await browser.newPage();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  try {
    await guarded.route("**/vad/**", async (route) => {
      await gate;
      await route.continue().catch(() => {});
    });
    await guarded.goto(`${origin}/`);
    await guarded.waitForSelector("body[data-ready='1']", { state: "attached" });
    const greeting = Buffer.concat(Array.from({ length: 50 }, () => silentMp3())).toString("base64");
    await guarded.evaluate((clip) => {
      void window.crew.startCall();
      window.crew.playInBackground(clip, true);
    }, greeting);
    await guarded.waitForFunction(() => window.crew.state.utterances.length >= 1, undefined, { timeout: 20_000 });
    const diag = await guarded.evaluate(() => window.crew.state.diag);
    expect(diag.find((entry) => entry.event === "speech-start")?.detail).toContain("detector=energy guarded=true");
    expect(diag.find((entry) => entry.event === "utterance")?.detail).toContain("detector=energy guarded=true");
    expect(diag.some((entry) => entry.event === "vad-ready")).toBe(false);
    await guarded.evaluate(() => {
      window.crew.stopBackground();
      window.crew.stopCall();
    });
    await guarded.waitForFunction(() => window.crew.liveTracks() === 0, undefined, { timeout: 5000 });
  } finally {
    release();
    await guarded.close();
  }
});

test("a stalled VAD download is dropped after 15 s of silence and retried during the call", async () => {
  test.setTimeout(90_000);
  const stalled = await browser.newPage();
  let first = true;
  try {
    await stalled.route("**/vad/*.wasm", async (route) => {
      if (first) {
        first = false;
        return;
      }
      await route.continue();
    });
    await stalled.goto(`${origin}/`);
    await stalled.waitForSelector("body[data-ready='1']", { state: "attached" });
    await stalled.evaluate(() => window.crew.startCall());
    await stalled.waitForFunction(() => window.crew.state.diag.some((entry) => entry.event === "vad-failed"), undefined, { timeout: 30_000 });
    await stalled.waitForFunction(() => window.crew.state.diag.some((entry) => entry.event === "detector" && entry.detail.startsWith("silero")), undefined, { timeout: 40_000 });
    const diag = await stalled.evaluate(() => window.crew.state.diag);
    const failed = diag.find((entry) => entry.event === "vad-failed")!;
    expect(failed.detail).toMatch(/wasm download stalled: no data for 15 s/);
    const retry = diag.find((entry) => entry.event === "vad-retry")!;
    expect(retry.at - failed.at).toBeGreaterThan(4000);
    expect(diag.filter((entry) => entry.event === "vad-ready")).toHaveLength(1);
    expect(failed.at - diag.find((entry) => entry.event === "vad-loading")!.at).toBeGreaterThan(14_000);
    await stalled.evaluate(() => window.crew.stopCall());
  } finally {
    await stalled.close();
  }
});

test("the prewarm loads Silero off the main thread without long tasks, and the next call starts on Silero", async () => {
  const warm = await browser.newPage();
  try {
    await warm.goto(`${origin}/`);
    await warm.waitForSelector("body[data-ready='1']", { state: "attached" });
    const prewarm = await warm.evaluate(() => window.crew.prewarm());
    console.log(`prewarm: ${prewarm.ms} ms, long tasks: ${JSON.stringify(prewarm.longTasks)}`);
    expect(prewarm.longTasks).toEqual([]);
    expect(prewarm.mainThread).toEqual([]);
    await warm.evaluate(() => window.crew.startCall());
    const diag = await warm.evaluate(() => window.crew.state.diag);
    expect(diag.find((entry) => entry.event === "vad-ready")?.detail).toMatch(/^prewarmed/);
    expect(diag.find((entry) => entry.event === "first-frame")?.detail).toContain("detector=silero");
    await warm.waitForFunction(() => window.crew.state.utterances.length >= 1, undefined, { timeout: 20_000 });
    const after = await warm.evaluate(() => window.crew.state.diag);
    expect(after.find((entry) => entry.event === "utterance")?.detail).toContain("detector=silero");
    expect(after.some((entry) => entry.event === "detector" && entry.detail.startsWith("energy"))).toBe(false);
    await warm.evaluate(() => window.crew.stopCall());
  } finally {
    await warm.close();
  }
});

test("a call whose VAD model cannot load keeps hearing speech on the energy detector and releases the microphone on stop", async () => {
  const failing = await browser.newPage();
  try {
    await failing.route("**/vad/*.onnx", (route) => route.fulfill({ status: 404, body: "" }));
    await failing.goto(`${origin}/`);
    await failing.waitForSelector("body[data-ready='1']", { state: "attached" });
    await failing.evaluate(() => window.crew.startCall());
    await failing.waitForFunction(() => window.crew.state.utterances.length >= 1, undefined, { timeout: 20_000 });
    const diag = await failing.evaluate(() => window.crew.state.diag);
    expect(diag.find((entry) => entry.event === "vad-failed")?.detail).toMatch(/HTTP 404/);
    expect(diag.some((entry) => entry.event === "detector" && entry.detail.startsWith("energy"))).toBe(true);
    expect(diag.some((entry) => entry.event === "detector" && entry.detail.startsWith("silero"))).toBe(false);
    await failing.evaluate(() => window.crew.stopCall());
    await failing.waitForFunction(() => window.crew.liveTracks() === 0, undefined, { timeout: 5000 });
  } finally {
    await failing.close();
  }
});

test("a call whose VAD code fails to load still hears speech on the energy detector", async () => {
  const failing = await browser.newPage();
  try {
    await failing.goto(`${origin}/`);
    await failing.waitForSelector("body[data-ready='1']", { state: "attached" });
    await failing.route("**/assets/**", (route) => route.abort());
    await failing.evaluate(() => window.crew.startCall());
    await failing.waitForFunction(() => window.crew.state.utterances.length >= 1, undefined, { timeout: 20_000 });
    const diag = await failing.evaluate(() => window.crew.state.diag);
    expect(diag.some((entry) => entry.event === "vad-failed")).toBe(true);
    await failing.evaluate(() => window.crew.stopCall());
    await failing.waitForFunction(() => window.crew.liveTracks() === 0, undefined, { timeout: 5000 });
  } finally {
    await failing.close();
  }
});

test("a call whose microphone stream has no audio track fails and leaves nothing open", async () => {
  const failing = await browser.newPage();
  try {
    await failing.goto(`${origin}/`);
    await failing.waitForSelector("body[data-ready='1']", { state: "attached" });
    const result = await failing.evaluate(() => window.crew.failedStartWith("no-track"));
    expect(result.error).not.toBeNull();
    expect(result.liveTracks).toBe(0);
  } finally {
    await failing.close();
  }
});

test("calling an agent rings back until the agent picks up: at least one second of tone, a click, then the greeting", async () => {
  const clip = Buffer.concat([silentMp3(), silentMp3(), silentMp3()]).toString("base64");
  const quick = await page.evaluate(([c, ms]) => window.crew.intro(c as string, ms as number), [clip, 300]);
  expect(quick.soundingRightAway, "the ringback guards the microphone against its own tone").toBe(true);
  expect(quick.tones).toBe(1);
  expect(quick.tonesAfter, "no more tones after the pick-up").toBe(0);
  expect(quick.clicks.length).toBe(1);
  expect(quick.wait, "a quick pick-up still lets the first tone play its full second").toBeGreaterThan(0.85);
  expect(quick.greetingDelay!).toBeGreaterThanOrEqual(quick.wait - 0.15);
  const slow = await page.evaluate(([c, ms]) => window.crew.intro(c as string, ms as number), [clip, 4500]);
  expect(slow.tones, "it keeps ringing while the agent gets ready").toBeGreaterThanOrEqual(2);
  expect(slow.tonesAfter).toBe(0);
  expect(slow.wait, "a late pick-up answers at once").toBeLessThan(0.5);
  expect(slow.greetingDelay!).toBeLessThan(0.6);
});

test("the ringtone repeats until stopped and then goes quiet", async () => {
  const result = await page.evaluate(() => window.crew.ringtone(3000));
  expect(result.during).toBeGreaterThanOrEqual(16);
  expect(result.afterStop).toBe(0);
});

test("a voice message records the microphone and returns the data with its type", async () => {
  const result = await page.evaluate(() => window.crew.voiceMessage(5000));
  expect(result.mime).toBe("audio/webm");
  expect(result.head).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
  expect(result.size).toBeGreaterThan(5000);
  expect(result.liveTracks).toBe(0);
  if (live) {
    const heard = await transcribeLive(Buffer.from(result.data, "base64"), result.mime);
    console.log(`live Scribe on the voice message (${heard.ms} ms): ${heard.language} «${heard.text}»`);
    expect(heard.text.length).toBeGreaterThan(5);
  }
  const cancelled = await page.evaluate(() => window.crew.cancelledVoiceMessage());
  expect(cancelled.liveTracks).toBe(0);
});

test("the VAD also works under the Vite dev server", async () => {
  const dev = await createViteServer({ configFile: false, root: join(here, "fixture"), publicDir: false, logLevel: "warn", worker: { format: "es" }, server: { host: "127.0.0.1", port: 0 } });
  await dev.listen();
  const devOrigin = `http://127.0.0.1:${(dev.httpServer!.address() as AddressInfo).port}`;
  const devPage = await browser.newPage();
  const problems: string[] = [];
  devPage.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  devPage.on("response", (response) => {
    if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
  });
  try {
    await devPage.goto(`${devOrigin}/`);
    await devPage.waitForSelector("body[data-ready='1']", { state: "attached" });
    await devPage.evaluate(() => window.crew.startCall());
    await devPage.waitForFunction(() => window.crew.state.utterances.length >= 1, undefined, { timeout: 30_000 });
    const wav = Buffer.from(await devPage.evaluate(() => window.crew.state.utterances[0]!.wav), "base64");
    expect(parseWav(wav)).toMatchObject({ riff: "RIFF", sampleRate: 16000, channels: 1, bits: 16 });
    await devPage.waitForFunction(() => window.crew.state.diag.some((entry) => entry.event === "vad-ready"), undefined, { timeout: 30_000 });
    await devPage.evaluate(() => window.crew.stopCall());
    expect(problems).toEqual([]);
  } finally {
    await devPage.close();
    await dev.close();
  }
});
