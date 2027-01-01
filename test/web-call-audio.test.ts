import { strict as assert } from "node:assert";
import { test } from "node:test";
import { SpeechPipeline } from "../web/src/audio/pipeline.ts";
import { FRAME_SAMPLES } from "../web/src/audio/segmenter.ts";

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
