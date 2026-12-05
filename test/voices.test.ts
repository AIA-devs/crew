import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { bundledFiles, VOICES_DIR } from "../scripts/bundle-voice-samples.ts";
import { repoRoot } from "../server/config.ts";
import { cachePath } from "../server/voice/cache.ts";
import type { VoiceProvider } from "../server/voice/provider.ts";
import { loadVoices, pickVoice, PREVIEW_TEXT, type Voice } from "../server/voice/voices.ts";
import { fakeVoice, fixture, makeApp, type TestApp, waitFor } from "./helpers.ts";

type Frame = { t: string; [key: string]: any };

function catalogue(size: number): Voice[] {
  return Array.from({ length: size }, (_, index) => ({ id: `voice${String(index).padStart(4, "0")}`, name: `Voice ${index}`, gender: index % 2 ? "male" : "female", description: `Voice number ${index}.`, samples: {} }));
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const THREE = [
  { id: "alpha", name: "Alpha", projectRoot: "/tmp/alpha", identity: "alpha.md", worktrees: false },
  { id: "beta", name: "Beta", projectRoot: "/tmp/beta", identity: "beta.md", worktrees: false },
  { id: "gamma", name: "Gamma", projectRoot: "/tmp/gamma", identity: "beta.md", worktrees: false },
];

class Client {
  readonly frames: Frame[] = [];
  readonly socket: WebSocket;

  constructor(port: number) {
    this.socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") this.frames.push(JSON.parse(event.data) as Frame);
    });
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.addEventListener("open", () => resolve());
      this.socket.addEventListener("error", () => reject(new Error("ws error")));
    });
  }

  send(frame: object): void {
    this.socket.send(JSON.stringify(frame));
  }

  find(predicate: (frame: Frame) => boolean): Promise<Frame> {
    return waitFor(() => this.frames.find(predicate));
  }
}

describe("voice catalogue", () => {
  test("the repository catalogue has the 18 voices with names, genders, descriptions and both samples", () => {
    const voices = loadVoices(join(repoRoot, "config/voices.json"), repoRoot);
    assert.equal(voices.length, 18);
    assert.equal(new Set(voices.map((voice) => voice.id)).size, 18);
    const byName = new Map(voices.map((voice) => [voice.name, voice.id]));
    assert.equal(byName.get("River"), "SAz9YHcvj6GT2YYXdXww");
    assert.equal(byName.get("Artem Lebedev"), "rQOBu7YxCDxGiFdTm28w");
    assert.equal(byName.get("Kari"), "Jbte7ht1CqapnZvc4KpK");
    for (const voice of voices) {
      assert.ok(["female", "male", "neutral"].includes(voice.gender), voice.name);
      assert.ok(voice.description.length > 10, voice.name);
      for (const language of ["ru", "en"] as const) assert.ok(voice.samples[language]?.startsWith(join(repoRoot, "research/voice-samples/")), `${voice.name} ${language}`);
    }
  });

  test("the iPhone and Mac app bundles both mp3 samples of every catalogue voice and nothing else", () => {
    const voices = loadVoices(join(repoRoot, "config/voices.json"), repoRoot);
    const bundled = readdirSync(VOICES_DIR).sort();
    assert.deepEqual(bundled, bundledFiles(voices).sort(), "run node --no-warnings scripts/bundle-voice-samples.ts <folder with research/voice-samples>");
    for (const file of bundled) {
      const head = readFileSync(join(VOICES_DIR, file)).subarray(0, 3);
      assert.ok(head.toString("latin1") === "ID3" || (head[0] === 0xff && (head[1]! & 0xe0) === 0xe0), `${file} is not an mp3`);
      assert.ok(statSync(join(VOICES_DIR, file)).size > 20_000, `${file} is too short for a sample`);
    }
  });

  test("a broken catalogue is rejected", () => {
    const fx = fixture();
    const file = join(fx.dir, "voices.json");
    writeFileSync(file, JSON.stringify([{ id: "voice0001", name: "A", gender: "female" }, { id: "voice0001", name: "B", gender: "male" }]));
    assert.throws(() => loadVoices(file, fx.dir), /duplicate voice id/);
    writeFileSync(file, JSON.stringify([{ id: "voice0001", name: "A", gender: "robot" }]));
    assert.throws(() => loadVoices(file, fx.dir), /invalid gender/);
  });

  test("pickVoice takes a free voice while there is one, then any", () => {
    const voices = catalogue(3);
    for (let seed = 1; seed < 50; seed += 1) {
      const random = seeded(seed);
      const taken: string[] = [];
      for (let round = 0; round < 3; round += 1) taken.push(pickVoice(voices, taken, random)!);
      assert.equal(new Set(taken).size, 3);
      const any = pickVoice(voices, taken, random);
      assert.ok(voices.some((voice) => voice.id === any));
    }
    assert.equal(pickVoice([], [], Math.random), null);
  });
});

describe("voices per agent", () => {
  let app: TestApp | null = null;
  let second: TestApp | null = null;
  afterEach(async () => {
    await second?.cleanup();
    await app?.cleanup();
    app = null;
    second = null;
  });

  test("agents without a voice get distinct random ones on first start, kept across restarts", async () => {
    const results = new Set<string>();
    for (let seed = 1; seed <= 12; seed += 1) {
      const run = makeApp({ agents: THREE, overrides: { voices: catalogue(18), random: seeded(seed) } });
      const voices = ["alpha", "beta", "gamma"].map((id) => run.store.agent(id)!.voice_id!);
      assert.equal(new Set(voices).size, 3);
      results.add(voices.join(","));
      assert.equal(run.store.events("voice-assigned").length, 3);
      await run.cleanup();
    }
    assert.ok(results.size > 6);
    app = makeApp({ agents: THREE, overrides: { voices: catalogue(18), random: seeded(7) } });
    const first = ["alpha", "beta", "gamma"].map((id) => app!.store.agent(id)!.voice_id);
    app.store.updateAgent("beta", { voice_id: "voice0005" });
    await app.stop();
    second = makeApp({ fx: app.fx, agents: THREE, overrides: { voices: catalogue(18), random: seeded(99) } });
    assert.deepEqual(["alpha", "beta", "gamma"].map((id) => second!.store.agent(id)!.voice_id), [first[0], "voice0005", first[2]]);
    assert.equal(second.store.events("voice-assigned").length, 3);
  });

  test("an unknown stored voice is replaced by a free one; with fewer voices than agents they are reused only when all are taken", async () => {
    app = makeApp({ agents: THREE, overrides: { voices: catalogue(2), random: seeded(3) } });
    const voices = ["alpha", "beta", "gamma"].map((id) => app!.store.agent(id)!.voice_id!);
    assert.equal(new Set(voices.slice(0, 2)).size, 2);
    assert.ok(catalogue(2).some((voice) => voice.id === voices[2]));
    app.store.updateAgent("alpha", { voice_id: "gone-voice" });
    app.store.updateAgent("beta", { voice_id: "voice0000" });
    app.store.updateAgent("gamma", { voice_id: "voice0000" });
    assert.deepEqual(app.agents.assignVoices(), ["alpha"]);
    assert.equal(app.store.agent("alpha")!.voice_id, "voice0001");
    assert.deepEqual(app.store.events("voice-assigned")[0]!.detail, { voiceId: "voice0001", previous: "gone-voice" });
  });

  test("the agent view carries the voice; a client frame changes it, stores it and broadcasts the view", async () => {
    app = makeApp({ overrides: { voices: catalogue(5), random: seeded(11) } });
    const port = await app.listen();
    const watcher = new Client(port);
    const client = new Client(port);
    await Promise.all([watcher.open(), client.open()]);
    const snapshot = await client.find((frame) => frame.t === "snapshot");
    const listed = await client.find((frame) => frame.t === "voices");
    assert.deepEqual(listed.voices[0], { id: "voice0000", name: "Voice 0", gender: "female", description: "Voice number 0.", preview: "/voices/voice0000/preview" });
    assert.equal(listed.voices.length, 5);
    assert.ok(client.frames.indexOf(snapshot) < client.frames.indexOf(listed));
    const before = snapshot.agents.find((agent: { id: string }) => agent.id === "alpha").voiceId;
    assert.equal(before, app.store.agent("alpha")!.voice_id);
    const target = catalogue(5).find((voice) => voice.id !== before && voice.id !== app!.store.agent("beta")!.voice_id)!.id;
    client.send({ t: "agent.voice", agentId: "alpha", voiceId: target });
    const pushed = await watcher.find((frame) => frame.t === "agent" && frame.agent.id === "alpha" && frame.agent.voiceId === target);
    assert.equal(pushed.agent.name, "Alpha");
    await client.find((frame) => frame.t === "agent" && frame.agent.voiceId === target);
    assert.equal(app.store.agent("alpha")!.voice_id, target);
    assert.deepEqual(app.store.events("voice")[0]!.detail, { voiceId: target });
    client.send({ t: "agent.voice", agentId: "alpha", voiceId: "no-such-voice" });
    const notice = await client.find((frame) => frame.t === "message" && frame.message.kind === "notice" && frame.message.body.text === "No such voice.");
    assert.equal(notice.message.agentId, "alpha");
    assert.equal(app.store.agent("alpha")!.voice_id, target);
    watcher.socket.close();
    client.socket.close();
  });

  test("a voice change reaches the calls: the next greeting is spoken with the new voice", async () => {
    const used: (string | null)[] = [];
    const voice: VoiceProvider = { ...fakeVoice, speak: async (text, _language, voiceId) => (used.push(text === "Да, слушаю." ? (voiceId ?? null) : "other"), Buffer.from("mp3")) };
    app = makeApp({ overrides: { voices: catalogue(4), random: seeded(5), voice, calls: undefined } });
    app.fake.autoReplyDelayMs = 10;
    app.fake.autoReply = () => "(silent)";
    const calls = app.calls as unknown as { start(agentId: string): { id: string }; end(callId: string): void; settled(callId: string): Promise<void> };
    const first = calls.start("alpha");
    await calls.settled(first.id);
    calls.end(first.id);
    const original = app.store.agent("alpha")!.voice_id!;
    const next = catalogue(4).find((entry) => entry.id !== original)!.id;
    app.agents.setVoice("alpha", next);
    const again = calls.start("alpha");
    await calls.settled(again.id);
    calls.end(again.id);
    assert.deepEqual(used.filter((entry) => entry !== "other"), [original, next]);
    assert.ok(cachePath(app.cfg.home, voice, "Да, слушаю.", "ru", original) !== cachePath(app.cfg.home, voice, "Да, слушаю.", "ru", next));
  });
});

describe("voice preview route", () => {
  let app: TestApp | null = null;
  afterEach(async () => {
    await app?.cleanup();
    app = null;
  });

  test("serves the sample file, otherwise synthesises a short line once and caches it", async () => {
    const fx = fixture();
    const sample = join(fx.dir, "sample-ru.mp3");
    writeFileSync(sample, Buffer.from("ID3-sample-ru"));
    const voices: Voice[] = [
      { id: "voice0001", name: "With sample", gender: "female", description: "Has a file.", samples: { ru: sample } },
      { id: "voice0002", name: "No sample", gender: "male", description: "Has none.", samples: { en: join(fx.dir, "missing.mp3") } },
    ];
    const asked: { text: string; language: string | null; voiceId: string | null }[] = [];
    let broken = false;
    const voice: VoiceProvider = {
      ...fakeVoice,
      async speak(text, language, voiceId) {
        if (broken) throw new Error("quota exceeded");
        asked.push({ text, language, voiceId: voiceId ?? null });
        return Buffer.from(`AUDIO:${voiceId}:${text}`);
      },
    };
    app = makeApp({ fx, overrides: { voices, voice } });
    const port = await app.listen();
    const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`);
    const fromFile = await get("/voices/voice0001/preview");
    assert.equal(fromFile.status, 200);
    assert.equal(fromFile.headers.get("content-type"), "audio/mpeg");
    assert.equal(Buffer.from(await fromFile.arrayBuffer()).toString(), "ID3-sample-ru");
    assert.deepEqual(asked, []);
    const english = await get("/voices/voice0001/preview?lang=en");
    assert.equal(Buffer.from(await english.arrayBuffer()).toString(), `AUDIO:voice0001:${PREVIEW_TEXT.en}`);
    for (let round = 0; round < 2; round += 1) {
      const made = await get("/voices/voice0002/preview?lang=en");
      assert.equal(made.status, 200);
      assert.equal(Buffer.from(await made.arrayBuffer()).toString(), `AUDIO:voice0002:${PREVIEW_TEXT.en}`);
    }
    assert.deepEqual(asked, [
      { text: PREVIEW_TEXT.en, language: "en", voiceId: "voice0001" },
      { text: PREVIEW_TEXT.en, language: "en", voiceId: "voice0002" },
    ]);
    assert.equal((await get("/voices/nobody/preview")).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/voices/voice0001/preview`, { method: "POST" })).status, 405);
    broken = true;
    assert.equal((await get("/voices/voice0002/preview")).status, 503);
  });
});
