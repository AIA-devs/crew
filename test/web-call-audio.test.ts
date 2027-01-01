import { strict as assert } from "node:assert";
import { test } from "node:test";
import { SpeechPipeline } from "../web/src/audio/pipeline.ts";
import { createPlayer } from "../web/src/audio/player.ts";
import { FRAME_SAMPLES } from "../web/src/audio/segmenter.ts";

test("a slow decoder for the previous bird cannot block the next bird or mark its mic busy", async (t) => {
  const played: number[] = [];
  let release!: () => void;
  const decoding = new Promise<void>((ready) => { release = ready; });
  const original = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "AudioContext", original);
    else Reflect.deleteProperty(globalThis, "AudioContext");
  });
  Object.assign(globalThis, { AudioContext: class {
    currentTime = 0;
    async decodeAudioData(data: ArrayBuffer) {
      if (data.byteLength === 1) await decoding;
      return { duration: data.byteLength };
    }
    createGain() { return { context: this, gain: {}, connect() {} }; }
    createAnalyser() { return {}; }
    createBufferSource() {
      return { buffer: { duration: 0 }, connect() {}, disconnect() {}, stop() {}, start() { played.push(this.buffer.duration); } };
    }
  } });
  const player = createPlayer();
  player.enqueue(new ArrayBuffer(1));
  player.stopAll();
  assert.equal(player.isPlaying(), false);
  player.enqueue(new ArrayBuffer(2));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(played, [2]);
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(played, [2]);
  assert.equal(player.isPlaying(), true);
  player.stopAll();
  assert.equal(player.isPlaying(), false);
});

test("muting sends confirmed speech once and releases a false start without an utterance", async () => {
  const events: string[] = [];
  const pipeline = new SpeechPipeline({
    onSpeechStart: () => events.push("start"),
    onSpeechGone: () => events.push("gone"),
    onUtterance: (samples) => events.push("sent " + samples.length / FRAME_SAMPLES),
    diag() {}
  });
  pipeline.useSilero({ process: async () => ({ probability: 1, ms: 1 }) });
  async function speak(frames: number) {
    for (let i = 0; i < frames; i++) pipeline.feed(new Float32Array(FRAME_SAMPLES).fill(0.1), { loud: false, any: false });
    await pipeline.idle();
  }

  await speak(3);
  pipeline.finish();
  assert.deepEqual(events, ["gone"]);
  await speak(20);
  pipeline.finish();
  pipeline.finish();
  assert.equal(pipeline.inSpeech, false);
  assert.deepEqual(events, ["gone", "start", "sent 20"]);
  await speak(12);
  pipeline.finish();
  assert.deepEqual(events, ["gone", "start", "sent 20", "start", "sent 12"]);
});
