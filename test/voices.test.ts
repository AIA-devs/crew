import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { repoRoot } from "../server/config.ts";
import { cachePath } from "../server/voice/cache.ts";
import type { VoiceProvider } from "../server/voice/provider.ts";
import { loadVoices, pickVoice, type Voice } from "../server/voice/voices.ts";
import { fakeVoice, fixture, makeApp, type TestApp } from "./helpers.ts";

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

  test("a voice change reaches the calls: the next greeting is spoken with the new voice", async () => {
    const used: (string | null)[] = [];
    const voice: VoiceProvider = { ...fakeVoice, speak: async (text, _language, voiceId) => (used.push(text === "Да, слушаю." ? (voiceId ?? null) : "other"), Buffer.from("mp3")) };
    app = makeApp({ overrides: { voices: catalogue(4), random: seeded(5), voice, calls: undefined } });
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
