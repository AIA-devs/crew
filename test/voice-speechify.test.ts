import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { loadConfig } from "../server/config.ts";
import { cachePath } from "../server/voice/cache.ts";
import { createVoiceProvider, type VoiceConfig } from "../server/voice/provider.ts";
import { loadVoices } from "../server/voice/voices.ts";
import { makeApp, tempDir } from "./helpers.ts";

const cfg: VoiceConfig = { mode: "speechify", voiceId: "vasilisa", ttsModel: "simba-3.5", sttModel: "scribe_v3", home: "/unused" };

test("Speechify has its own catalogue, key and cache while keeping Scribe", () => {
  const config = loadConfig({ CREW_VOICE: "speechify", CREW_CONFIG_DIR: "/config" });
  assert.equal(config.voiceMode, "speechify");
  assert.equal(config.speechifyKeyFile, "/config/keys/speechify.key");
  assert.equal(config.voiceId, "vasilisa");
  assert.equal(config.ttsModel, "simba-3.5");
  assert.equal(config.sttLiveModel, "scribe_v3_live");
  const voices = loadVoices(config.voicesFile, config.repoRoot);
  assert.ok(voices.some(v => v.id === config.voiceId));
  assert.ok(voices.some(v => v.id === "wyatt_32"));
  assert.ok(voices.every(v => !v.samples.ru && !v.samples.en));
  const path = (options: VoiceConfig) => cachePath("/home", createVoiceProvider(options), "Hi", "en");
  assert.notEqual(path(cfg), path({ ...cfg, mode: "elevenlabs" }));
  assert.notEqual(path(cfg), path({ ...cfg, voiceId: "savva" }));
});

test("the picker and calls share a persistent choice separate from the original ElevenLabs voice", async () => {
  const first = makeApp();
  const original = first.agents.voiceId("alpha");
  const fx = first.fx;
  await first.stop();
  const { voiceMode, voiceId, voicesFile } = loadConfig({ CREW_VOICE: "speechify" });
  fx.cfg = { ...fx.cfg, voiceMode, voiceId, voicesFile };
  const app = makeApp({ fx });
  try {
    assert.equal(app.agents.voiceId("alpha"), "vasilisa");
    assert.notEqual(app.agents.voiceId("beta"), "vasilisa");
    assert.equal(app.agents.setVoice("alpha", "savva"), true);
    assert.equal(app.supervisor.agentView("alpha").voiceId, "savva");
    assert.equal(app.store.agent("alpha")?.voice_id, original);
    assert.throws(() => app.agents.setVoice("alpha", "bad-id"), /unknown voice/);
  } finally {
    await app.stop();
  }
  const restarted = makeApp({ fx });
  try {
    assert.equal(restarted.agents.voiceId("alpha"), "savva");
  } finally {
    await restarted.cleanup();
  }
});

describe("Speechify synthesis", () => {
  const originalFetch = globalThis.fetch;
  const env = { ...process.env };
  let requests: Request[];
  let answers: Response[];
  beforeEach(() => {
    process.env.SPEECHIFY_API_KEY = "speechify-test";
    process.env.ELEVENLABS_API_KEY = "eleven-test";
    requests = [];
    answers = [];
    globalThis.fetch = async (url, init) => {
      requests.push(new Request(url, init));
      const answer = answers.shift();
      if (!answer) throw new Error("unexpected request");
      return answer;
    };
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const name of ["SPEECHIFY_API_KEY", "ELEVENLABS_API_KEY"]) {
      if (env[name] === undefined) delete process.env[name];
      else process.env[name] = env[name];
    }
  });

  test("streams playable PCM as 24 kHz WAV before the response ends, preserving split samples", async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { source = c; } });
    answers.push(new Response(body, { headers: { "content-type": "audio/L16;rate=24000;channels=1" } }));
    const voice = createVoiceProvider(cfg);
    const stream = voice.speakStream!("Привет!", "rus", "darina")[Symbol.asyncIterator]();
    source.enqueue(new Uint8Array(4801).fill(42));
    source.enqueue(new Uint8Array(4800).fill(42));
    const first = await stream.next();
    assert.equal(first.value.mime, "audio/wav");
    assert.equal(first.value.bytes.readUInt32LE(24), 24000);
    assert.equal(first.value.bytes.length, 9644);
    source.enqueue(Uint8Array.of(7));
    source.close();
    assert.deepEqual((await stream.next()).value.bytes.subarray(44), Buffer.from([42, 7]));
    assert.equal((await stream.next()).done, true);
    const req = requests[0]!;
    assert.equal(req.url, "https://api.speechify.ai/v1/audio/stream");
    assert.equal(req.headers.get("authorization"), "Bearer speechify-test");
    assert.equal(req.headers.has("xi-api-key"), false);
    assert.deepEqual(await req.json(), { input: "Привет!", model: "simba-3.5", voice_id: "darina", language: "ru", output_format: "pcm_24000" });
  });

  test("greetings and previews are MP3, transcription still goes to ElevenLabs", async () => {
    answers.push(new Response(Uint8Array.of(0xff, 0xfb, 12), { headers: { "content-type": "audio/mpeg" } }), Response.json({ text: "Hi", language_code: "eng" }));
    const voice = createVoiceProvider(cfg);
    assert.deepEqual(await voice.speak("Hi", "en-US"), Buffer.from([0xff, 0xfb, 12]));
    assert.deepEqual(await requests[0]!.json(), { input: "Hi", model: "simba-3.5", voice_id: "vasilisa", language: "en", output_format: "mp3_24000_128" });
    assert.deepEqual(await voice.transcribe(Buffer.from("audio"), "audio/wav"), { text: "Hi", language: "en" });
    assert.equal(requests[1]!.url, "https://api.elevenlabs.io/v1/speech-to-text");
    assert.equal(requests[1]!.headers.get("xi-api-key"), "eleven-test");
    assert.equal(requests[1]!.headers.has("authorization"), false);
  });

  test("reads rotated keys on every request and fails without spending ElevenLabs credits", async () => {
    delete process.env.SPEECHIFY_API_KEY;
    const file = join(tempDir(), "speechify.key");
    const voice = createVoiceProvider({ ...cfg, speechifyKeyFile: file });
    await assert.rejects(voice.speak("Hi", "en"), /Speechify key/);
    assert.equal(requests.length, 0);
    for (const key of ["first", "second"]) {
      writeFileSync(file, key + "\n");
      answers.push(new Response("secret " + key, { status: 401 }));
      await assert.rejects(voice.speak("Hi", "en"), (error: Error) => /401/.test(error.message) && !error.message.includes(key));
      assert.equal(requests.at(-1)!.headers.get("authorization"), "Bearer " + key);
    }
    assert.equal(requests.length, 2);
  });

  test("a brief throttle retries once, before sending any audio", async () => {
    answers.push(new Response(null, { status: 429, headers: { "retry-after": "0" } }),
      new Response(new Uint8Array(512), { headers: { "content-type": "audio/l16" } }));
    const chunks = [];
    for await (const chunk of createVoiceProvider(cfg).speakStream!("Hi", "en")) chunks.push(chunk);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]!.bytes.length, 556);
    assert.equal(requests.length, 2);
    assert.equal(requests[1]!.url, requests[0]!.url);
  });

  test("unexpected or empty audio never gets played or cached", async () => {
    answers.push(Response.json({ error: "private input" }), new Response(null, { headers: { "content-type": "audio/mpeg" } }));
    const voice = createVoiceProvider(cfg);
    await assert.rejects(voice.speakStream!("Hi", "en")[Symbol.asyncIterator]().next(), /Unexpected Speechify audio format/);
    await assert.rejects(voice.speak("Hi", "en"), /without audio/);
    assert.equal(requests.length, 2);
  });

  test("a stream failure after playback starts is never replayed", async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { source = c; } });
    answers.push(new Response(body, { headers: { "content-type": "audio/l16" } }));
    const stream = createVoiceProvider(cfg).speakStream!("Hello", "en")[Symbol.asyncIterator]();
    source.enqueue(new Uint8Array(9600));
    assert.equal((await stream.next()).done, false);
    source.error(new Error("disconnected"));
    await assert.rejects(stream.next(), /disconnected/);
    assert.equal(requests.length, 1);
  });

  test("aborting a call cancels synthesis and never starts a fallback", async () => {
    const controller = new AbortController();
    controller.abort();
    const voice = createVoiceProvider(cfg);
    await assert.rejects(voice.speak("Hi", "en", null, controller.signal), { name: "AbortError" });
    assert.equal(requests.length, 0);
    const live = new AbortController();
    answers.push(new Response(null, { status: 429 }));
    const result = voice.speak("Hi", "en", null, live.signal);
    await new Promise(resolve => setImmediate(resolve));
    live.abort();
    await assert.rejects(result, { name: "AbortError" });
    assert.equal(requests.length, 1);
  });
});
