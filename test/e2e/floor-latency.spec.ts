import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { CallManager } from "../../server/voice/call.ts";
import { silentMp3 } from "../../server/voice/silence.ts";
import { pcmToWav } from "../../server/voice/wav.ts";
import { boot, Clock, makeApp, waitFor } from "../helpers.ts";
import { chromiumArgs, liveTracks, speechWav, trackMedia } from "./helpers.ts";

test.use({ launchOptions: { args: [...chromiumArgs, "--use-file-for-fake-audio-capture=" + speechWav + "%noloop"] } });

async function port(): Promise<number> {
  const net = createServer();
  await new Promise<void>((ok) => net.listen(0, "127.0.0.1", ok));
  const port = (net.address() as AddressInfo).port;
  await new Promise<void>((ok) => net.close(() => ok()));
  return port;
}

for (const legacy of [true, false]) test("spoken turn to rendered speech " + (legacy ? "legacy handoff" : "continuous floor"), async ({ page }) => {
  test.setTimeout(60_000);
  const a = await port(), b = await port();
  const wav = readFileSync(speechWav);
  const start = wav.indexOf("data") + 8 + Math.round(1.05 * 16000) * 2;
  const response = pcmToWav(wav.subarray(start, start + 32000), 16000);
  const marks: Record<string, number> = {};
  await page.exposeFunction("markMeeting", (name: string, value: number) => { marks[name] ??= value; });
  await page.addInitScript(({ legacy, b }) => {
    const mark = (name: string, value = performance.now()) => (window as any).markMeeting(name, performance.timeOrigin + value);
    let voice = false;
    let target = false;
    const original = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === "string" && data.startsWith("{")) {
        const f = JSON.parse(data);
        if (legacy && (f.t === "call.start" || f.t === "call.accept")) {
          delete f.meeting;
          data = JSON.stringify(f);
        }
        if (f.t === "call.utterance") voice = true;
        if (f.t === "call.diag" && f.event === "floor-audible") mark("reported");
      } else if (voice && data instanceof ArrayBuffer) {
        voice = false;
        const samples = new Int16Array(data, 44);
        let last = samples.length - 1;
        while (last >= 0 && Math.abs(samples[last]!) < 260) last--;
        if (last > 0) {
          mark("end", performance.now() - (samples.length - 1 - last) / 16);
          mark("vad");
        }
      }
      return original.call(this, data);
    };
    const Ws = WebSocket;
    (window as any).WebSocket = class extends Ws {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        this.addEventListener("message", (e) => {
          if (typeof e.data !== "string") return;
          const frame = JSON.parse(e.data);
          if (frame.t === "call" && frame.call.status === "active" && (legacy ? location.port === String(b) : frame.call.floor?.floorVersion === 2)) mark("floor");
          if (frame.t === "call.audio" && (legacy ? location.port === String(b) : frame.floorVersion === 2)) {
            target = true;
            mark("receive");
          }
        });
      }
    };
    const play = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (target && this.buffer) {
        const context = this.context as AudioContext;
        const meter = context.createScriptProcessor(256, 1, 1);
        this.connect(meter);
        meter.connect(context.destination);
        meter.onaudioprocess = (event) => {
          if (!event.inputBuffer.getChannelData(0).some((v) => Math.abs(v) > 0.008)) return;
          mark("rendered");
          meter.disconnect();
          meter.onaudioprocess = null;
        };
      }
      return play.apply(this, args);
    };
  }, { legacy, b });
  const request = "Now I want to listen to the Helios agent.";
  let used = false;
  function side(name: string, port: number) {
    return makeApp({
      clock: new Clock(new Date().toISOString()),
      env: { CREW_PORT: String(port), CREW_ENVIRONMENTS: "Studio1=http://127.0.0.1:" + a + ",Helios=http://127.0.0.1:" + b, CREW_ENVIRONMENT: name, CREW_FRONT_AGENT: "alpha", CREW_WEB_DIST: fileURLToPath(new URL("../../web/dist", import.meta.url)) },
      overrides: { calls: (deps) => new CallManager({ ...deps, voice: {
        async transcribe() {
          const text = used ? "" : request;
          used = true;
          return { text, language: "en" };
        },
        async speak() { return silentMp3(); },
        async *speakStream(text) {
          if (text.includes("status")) yield { bytes: response, mime: "audio/wav" };
          else yield { bytes: silentMp3(), mime: "audio/mpeg" };
        },
      } }) },
    });
  }
  const home = side("Studio1", a), away = side("Helios", b);
  try {
    await Promise.all([home.listen(), away.listen()]);
    const [ha, hb] = await Promise.all([boot(home), boot(away)]);
    await trackMedia(page);
    const url = "http://127.0.0.1:" + a + "/#/alpha";
    await page.goto(url);
    await page.getByRole("button", { name: "Call Alpha" }).first().click();
    if (legacy) {
      await waitFor(() => home.fake.messages(ha.alpha).some((m) => m.text.includes(request)), 25_000, 5);
      await home.transfers.transfer("alpha", { target: "Helios" });
    }
    await waitFor(() => away.fake.messages(hb.alpha).some((m) => m.text.includes(legacy ? "transferred this live call" : "have the floor")), 25_000, 5);
    away.fake.reply(hb.alpha, "Here is my status.");
    await away.supervisor.pollCalls();
    await waitFor(() => marks.rendered, 15000);
    if (!legacy) {
      await waitFor(() => marks.reported, 2500);
      expect(page.url()).toBe(url);
      expect(await liveTracks(page)).toBe(1);
    }
    expect(marks.end).toBeTruthy();
    expect(marks.floor).toBeGreaterThanOrEqual(marks.end!);
    expect(marks.rendered).toBeGreaterThanOrEqual(marks.receive!);
    console.log(JSON.stringify({ legacy, vadMs: Math.round(marks.vad! - marks.end!), routingMs: Math.round(marks.floor! - marks.vad!), floorMs: Math.round(marks.floor! - marks.end!), firstPacketMs: Math.round(marks.receive! - marks.end!), renderedMs: Math.round(marks.rendered! - marks.end!) }));
  } finally {
    await page.close();
    await Promise.all([home.cleanup(), away.cleanup()]);
  }
});
