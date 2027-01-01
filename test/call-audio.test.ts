import { strict as assert } from "node:assert";
import { describe, test } from "node:test";
import { CUE_ACCEPT_WINDOW_MS, CUE_NOTES, CUE_TICK_AFTER_MS, CUE_TICK_EVERY_MS, ThinkingCues } from "../web/src/audio/cues.ts";
import { Downsampler } from "../web/src/audio/downsampler.ts";
import { EnergyDetector, frameDb } from "../web/src/audio/energy.ts";
import { FramePace, NORMAL, PACE_WINDOW, SpeechPipeline, WHILE_PLAYING, type SpeechScore, type SpeechStream } from "../web/src/audio/pipeline.ts";
import { echoGuard, setPlaying, setSounding, type EchoGuard } from "../web/src/audio/playback.ts";
import { FRAME_MS, FRAME_SAMPLES, Segmenter, type SegmentEvent } from "../web/src/audio/segmenter.ts";
import { clampSpeechRate, stretchChannels } from "../web/src/audio/stretch.ts";

const OPTIONS = { positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35, minSpeechMs: 250, redemptionMs: 1100, preSpeechPadMs: 400, maxSpeechMs: 60_000 };

function tone(db: number, seed = 1): Float32Array {
  const amplitude = Math.sqrt(2) * 10 ** (db / 20);
  const frame = new Float32Array(FRAME_SAMPLES);
  for (let index = 0; index < frame.length; index += 1) frame[index] = amplitude * Math.sin((index + seed * 7) * 0.31);
  return frame;
}

function noise(db: number, state = { value: 12345 }): Float32Array {
  const amplitude = Math.sqrt(3) * 10 ** (db / 20);
  const frame = new Float32Array(FRAME_SAMPLES);
  for (let index = 0; index < frame.length; index += 1) {
    state.value = (state.value * 1103515245 + 12345) % 2147483648;
    frame[index] = amplitude * (2 * (state.value / 2147483648) - 1);
  }
  return frame;
}

function run(segmenter: Segmenter, probabilities: number[]): { events: SegmentEvent[]; at: number[] } {
  const events: SegmentEvent[] = [];
  const at: number[] = [];
  probabilities.forEach((probability, index) => {
    const frame = new Float32Array(FRAME_SAMPLES).fill(index);
    for (const event of segmenter.push(frame, probability)) {
      events.push(event);
      at.push(index);
    }
  });
  return { events, at };
}

describe("call audio segmenter", () => {
  test("speech becomes start, real start and one utterance with the pre-speech pad", () => {
    const segmenter = new Segmenter(OPTIONS);
    const { events, at } = run(segmenter, [...Array(20).fill(0), ...Array(30).fill(0.9), ...Array(40).fill(0)]);
    assert.deepEqual(
      events.map((event) => event.type),
      ["start", "real-start", "end"],
    );
    assert.deepEqual(at.slice(0, 2), [20, 26]);
    const end = events[2] as { type: "end"; audio: Float32Array };
    assert.equal(end.audio.length / FRAME_SAMPLES, 12 + 30 + 34);
    assert.equal(end.audio[0], 8);
    assert.equal(segmenter.speaking, false);
  });

  test("a short burst is a misfire, not an utterance", () => {
    const { events } = run(new Segmenter(OPTIONS), [...Array(5).fill(0), 0.9, 0.9, 0.9, ...Array(40).fill(0)]);
    assert.deepEqual(
      events.map((event) => event.type),
      ["start", "misfire"],
    );
  });

  test("frames between the thresholds neither end the segment nor count as speech", () => {
    const { events } = run(new Segmenter(OPTIONS), [...Array(10).fill(0.9), ...Array(60).fill(0.4), ...Array(40).fill(0)]);
    const end = events.find((event) => event.type === "end") as { type: "end"; audio: Float32Array };
    assert.ok(end);
    assert.equal(end.audio.length / FRAME_SAMPLES, 10 + 60 + 34);
  });

  test("a segment longer than maxSpeechMs is cut into an utterance", () => {
    const { events } = run(new Segmenter({ ...OPTIONS, maxSpeechMs: 3200 }), Array(250).fill(0.9));
    const ends = events.filter((event) => event.type === "end") as { type: "end"; audio: Float32Array }[];
    assert.equal(ends.length, 2);
    assert.equal(ends[0]!.audio.length / FRAME_SAMPLES, 100);
  });

  test("raised thresholds while the agent plays ignore what normal ones accept", () => {
    const segmenter = new Segmenter(OPTIONS);
    segmenter.setOptions({ positiveSpeechThreshold: 0.8, minSpeechMs: 500 });
    assert.deepEqual(run(segmenter, [...Array(30).fill(0.7), ...Array(40).fill(0)]).events, []);
    const loud = run(segmenter, [...Array(30).fill(0.9), ...Array(40).fill(0)]).events.map((event) => event.type);
    assert.deepEqual(loud, ["start", "real-start", "end"]);
  });

  test("drain hands back the held frames and resets the state", () => {
    const segmenter = new Segmenter(OPTIONS);
    run(segmenter, [...Array(20).fill(0), ...Array(5).fill(0.9)]);
    assert.equal(segmenter.speaking, true);
    const held = segmenter.drain();
    assert.equal(held.length, 12 + 5);
    assert.deepEqual(
      held.map((entry) => entry.probability),
      [...Array(12).fill(0), ...Array(5).fill(0.9)],
    );
    assert.equal(held[0]!.frame[0], 8);
    assert.equal(segmenter.speaking, false);
    assert.deepEqual(run(segmenter, Array(40).fill(0)).events, []);
  });
});

describe("call audio energy detector", () => {
  function held(detector: EnergyDetector, frame: () => Float32Array, playing: boolean, frames = 5): number {
    let probability = 0;
    for (let index = 0; index < frames; index += 1) probability = detector.process(frame(), playing);
    return probability;
  }

  test("speech well above a quiet floor scores high; the floor itself scores zero", () => {
    const state = { value: 7 };
    const quiet = () => {
      const detector = new EnergyDetector();
      assert.equal(held(detector, () => noise(-70, state), false, 60), 0);
      return detector;
    };
    assert.ok(held(quiet(), () => tone(-30), false) > 0.9);
    assert.ok(held(quiet(), () => tone(-47), false) >= 0.5);
    assert.ok(held(quiet(), () => tone(-52), false) < 0.35);
  });

  test("a single loud frame is not speech; a held syllable is", () => {
    const detector = new EnergyDetector();
    held(detector, () => noise(-75), false, 60);
    assert.ok(detector.process(tone(-10), false) < 0.35);
    assert.ok(held(detector, () => noise(-75), false) < 0.35);
    assert.ok(held(detector, () => tone(-25), false, 4) >= 0.5);
  });

  test("the floor follows a louder room within a few seconds, so steady noise stops counting as speech", () => {
    const detector = new EnergyDetector();
    const state = { value: 99 };
    held(detector, () => noise(-75, state), false, 30);
    const scores: number[] = [];
    for (let index = 0; index < 125; index += 1) scores.push(detector.process(noise(-40, state), false));
    assert.ok(Math.max(...scores.slice(0, 20)) >= 0.5);
    const settled = scores.findIndex((probability, index) => index > 20 && probability < 0.35);
    assert.ok(settled > 0 && settled * 32 < 3500, `settled after ${settled * 32} ms`);
    assert.ok(scores.slice(settled).every((probability) => probability < 0.35));
    assert.ok(detector.floorDb > -52, `floor ${detector.floorDb}`);
    assert.ok(held(detector, () => tone(-15), false) > 0.9);
  });

  test("a dip between words pulls the floor down at once", () => {
    const detector = new EnergyDetector();
    for (let index = 0; index < 10; index += 1) detector.process(tone(-25, index), false);
    assert.ok(detector.floorDb > -30);
    detector.process(noise(-75), false);
    assert.equal(detector.floorDb, -60);
    assert.ok(held(detector, () => tone(-25), false) > 0.9);
  });

  test("all-zero frames (mic start, unmute) do not pull the floor down, so room noise right after them is not speech", () => {
    const state = { value: 5 };
    const fresh = new EnergyDetector();
    held(fresh, () => new Float32Array(FRAME_SAMPLES), false, 3);
    const first: number[] = [];
    for (let index = 0; index < 60; index += 1) first.push(fresh.process(noise(-40, state), false));
    assert.ok(Math.max(...first) < 0.35, `max ${Math.max(...first)}`);
    assert.ok(fresh.floorDb > -42);
    held(fresh, () => new Float32Array(FRAME_SAMPLES), false, 40);
    assert.ok(fresh.floorDb > -42);
    const after: number[] = [];
    for (let index = 0; index < 60; index += 1) after.push(fresh.process(noise(-40, state), false));
    assert.ok(Math.max(...after) < 0.35, `max ${Math.max(...after)}`);
    assert.ok(held(fresh, () => tone(-15), false) > 0.9);
  });

  test("while the agent plays, quiet echo stays below the raised threshold and clear speech still passes", () => {
    const silent = () => {
      const detector = new EnergyDetector();
      held(detector, () => noise(-75), true, 60);
      return detector;
    };
    assert.ok(held(silent(), () => tone(-42), true) < 0.35);
    assert.ok(held(silent(), () => tone(-41), false) >= 0.8);
    assert.ok(held(silent(), () => tone(-25), true) >= 0.8);
  });

  test("frameDb measures the RMS level in dBFS", () => {
    assert.ok(Math.abs(frameDb(tone(-20)) + 20) < 0.5);
    assert.ok(frameDb(new Float32Array(FRAME_SAMPLES)) < -100);
  });
});

describe("call audio downsampler", () => {
  for (const rate of [44100, 48000, 16000]) {
    test(`${rate} Hz input becomes 16 kHz frames of ${FRAME_SAMPLES} samples`, () => {
      const downsampler = new Downsampler(rate);
      const frames: Float32Array[] = [];
      const seconds = 2;
      const input = new Float32Array(rate * seconds);
      for (let index = 0; index < input.length; index += 1) input[index] = Math.sin((2 * Math.PI * 440 * index) / rate) * 0.5;
      for (let at = 0; at < input.length; at += 128) downsampler.push(input.subarray(at, at + 128), (frame) => frames.push(frame));
      assert.equal(frames.length, Math.floor((16000 * seconds) / FRAME_SAMPLES));
      assert.ok(frames.every((frame) => frame.length === FRAME_SAMPLES));
      assert.notEqual(frames[0], frames[1]);
      const db = frameDb(frames[10]!);
      assert.ok(db > -11 && db < -8, `level ${db}`);
    });
  }
});

describe("call audio echo guard", () => {
  test("the greeting counts as sound for the guard but not as loud playback", () => {
    const owner = {};
    setSounding(owner, true, 1000);
    assert.deepEqual(echoGuard(300, 1100), { loud: false, any: true });
    setSounding(owner, false, 2000);
    assert.deepEqual(echoGuard(300, 2200), { loud: false, any: true });
    assert.deepEqual(echoGuard(300, 2400), { loud: false, any: false });
  });

  test("the agent's audio guards both detectors and keeps guarding for 300 ms after the clip ends", () => {
    const owner = {};
    setPlaying(owner, true, 10_000);
    setSounding(owner, true, 10_000);
    assert.deepEqual(echoGuard(300, 10_100), { loud: true, any: true });
    setPlaying(owner, false, 11_000);
    setSounding(owner, false, 11_000);
    assert.deepEqual(echoGuard(300, 11_250), { loud: true, any: true });
    assert.deepEqual(echoGuard(300, 11_350), { loud: false, any: false });
  });
});

describe("call audio pipeline", () => {
  const NONE: EchoGuard = { loud: false, any: false };

  function marked(frame: Float32Array, index: number): Float32Array {
    frame[0] = (index + 1) * 1e-5;
    return frame;
  }

  function markers(audio: Float32Array): number[] {
    const out: number[] = [];
    for (let at = 0; at < audio.length; at += FRAME_SAMPLES) out.push(Math.round((audio[at] ?? 0) / 1e-5) - 1);
    return out;
  }

  function setup() {
    const seen = { starts: 0, maybe: 0, gone: 0, utterances: [] as Float32Array[], diag: [] as string[], streamed: [] as { frames: Float32Array[]; first: boolean }[] };
    const pipeline = new SpeechPipeline({
      onSpeechStart: () => {
        seen.starts += 1;
      },
      onSpeechMaybe: () => {
        seen.maybe += 1;
      },
      onSpeechGone: () => {
        seen.gone += 1;
      },
      onSpeechFrames: (frames, first) => {
        seen.streamed.push({ frames, first });
      },
      onUtterance: (audio) => seen.utterances.push(audio),
      diag: (event, detail) => seen.diag.push(`${event} ${detail}`),
    });
    let index = 0;
    const state = { value: 3 };
    const feed = async (count: number, kind: "quiet" | "speech" | "echo", guard: EchoGuard = NONE, burst = false) => {
      for (let n = 0; n < count; n += 1) {
        const frame = kind === "speech" ? tone(-20, index) : kind === "echo" ? tone(-42, index) : noise(-70, state);
        pipeline.feed(marked(frame, index), guard);
        index += 1;
        if (!burst) await pipeline.idle();
      }
      await pipeline.idle();
    };
    return { pipeline, seen, feed, count: () => index };
  }

  function silero(options: { failAt?: number; cost?: (call: number) => number; speech?: number; delayMs?: number } = {}): SpeechStream & { calls: number; order: number[] } {
    const fake = {
      calls: 0,
      order: [] as number[],
      async process(frame: Float32Array): Promise<SpeechScore> {
        fake.calls += 1;
        const call = fake.calls;
        fake.order.push(Math.round((frame[0] ?? 0) / 1e-5) - 1);
        if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        if (call === options.failAt) throw new Error("boom");
        return { probability: frameDb(frame) > -40 ? (options.speech ?? 0.95) : 0.02, ms: options.cost?.(call) ?? 1 };
      },
    };
    return fake;
  }

  test("the first speech frame announces possible speech at once; a blip that never becomes speech is called off", async () => {
    const { seen, feed } = setup();
    await feed(10, "quiet");
    await feed(3, "speech");
    assert.deepEqual([seen.maybe, seen.starts], [1, 0], "possible speech is known within the first frames, before it is confirmed");
    await feed(60, "quiet");
    assert.deepEqual([seen.gone, seen.starts, seen.utterances.length], [1, 0, 0]);
    await feed(40, "speech");
    await feed(60, "quiet");
    assert.deepEqual([seen.maybe, seen.starts, seen.gone, seen.utterances.length], [2, 1, 1, 1]);
  });

  test("the pipeline tells whether he is in the middle of confirmed speech, from the speech start until the utterance or a misfire", async () => {
    const { pipeline, feed } = setup();
    await feed(20, "quiet");
    await feed(3, "speech");
    assert.equal(pipeline.inSpeech, false, "not before the speech is confirmed");
    await feed(20, "speech");
    assert.equal(pipeline.inSpeech, true);
    await feed(10, "quiet");
    assert.equal(pipeline.inSpeech, true, "a short pause inside his phrase still counts as speaking");
    await feed(40, "quiet");
    assert.equal(pipeline.inSpeech, false, "over once the utterance is cut");
    await feed(20, "speech");
    pipeline.reset();
    assert.equal(pipeline.inSpeech, false, "a reset (mute) ends it too");
  });

  test("while he speaks the frames of the utterance stream out once, in order, from the speech start; together they are the utterance", async () => {
    const { seen, feed } = setup();
    await feed(20, "quiet");
    await feed(4, "speech");
    assert.equal(seen.streamed.length, 0, "nothing streams before the speech is confirmed");
    await feed(40, "speech");
    await feed(40, "quiet");
    assert.equal(seen.utterances.length, 1);
    assert.equal(seen.streamed[0]!.first, true);
    assert.ok(seen.streamed.slice(1).every((part) => !part.first));
    const streamed = seen.streamed.flatMap((part) => part.frames);
    const utterance = markers(seen.utterances[0]!);
    const sent = streamed.map((frame) => Math.round((frame[0] ?? 0) / 1e-5) - 1);
    assert.deepEqual(sent, utterance.slice(0, sent.length), "the streamed frames are the utterance's own, without repeats");
    assert.ok(sent.length >= utterance.length - Math.ceil(NORMAL.redemptionMs / FRAME_MS) - 1, "everything up to the trailing silence was streamed");
    await feed(10, "speech");
    await feed(40, "quiet");
    assert.equal(seen.streamed.filter((part) => part.first).length, 2, "the next utterance starts a new stream");
  });

  test("an utterance ends after 0.6 s of silence, in and out of the agent's speech", () => {
    assert.equal(NORMAL.redemptionMs, 600);
    assert.equal(WHILE_PLAYING.redemptionMs, 600);
  });

  test("over the agent's own speech, speech is confirmed after 250 ms instead of 500", () => {
    assert.equal(WHILE_PLAYING.minSpeechMs, 250);
    assert.ok(WHILE_PLAYING.positiveSpeechThreshold > NORMAL.positiveSpeechThreshold, "still a stricter threshold against echo");
  });

  test("a corrected energy trigger and a reset explicitly release a hearing hold without an utterance", async () => {
    for (const reset of [true, false]) {
      const { pipeline, seen, feed } = setup();
      await feed(20, "quiet");
      await feed(20, "speech");
      assert.equal(seen.starts, 1);
      if (reset) pipeline.reset();
      else pipeline.offerSilero(silero({ speech: 0.02 }));
      await feed(25, "quiet");
      assert.equal(seen.gone, 1);
      assert.equal(seen.utterances.length, 0);
      assert.equal(pipeline.inSpeech, false);
    }
  });

  test("Silero taking over in the middle of a phrase loses no audio and does not repeat the speech start", async () => {
    const { pipeline, seen, feed, count } = setup();
    await feed(20, "quiet");
    await feed(30, "speech");
    assert.equal(seen.starts, 1);
    assert.equal(pipeline.detector, "energy");
    const fake = silero();
    pipeline.offerSilero(fake);
    await feed(30, "speech");
    assert.equal(pipeline.detector, "silero");
    await feed(50, "quiet");
    assert.equal(seen.starts, 1);
    assert.equal(seen.utterances.length, 1);
    const frames = markers(seen.utterances[0]!);
    assert.ok(frames[0]! <= 20, `starts at frame ${frames[0]}`);
    assert.deepEqual(frames, Array.from({ length: frames.length }, (_, n) => frames[0]! + n));
    assert.ok(frames.at(-1)! >= 80 + Math.floor(NORMAL.redemptionMs / FRAME_MS) - 1);
    assert.ok(frames.at(-1)! < count());
    assert.ok(seen.diag.some((line) => /^detector silero replayed=(\d+)\/\1 wasSpeaking=true speaking=true/.test(line)), seen.diag.join("\n"));
  });

  test("a Silero error during the replay hands the rest of the held phrase to the energy detector", async () => {
    const { pipeline, seen, feed } = setup();
    await feed(20, "quiet");
    await feed(30, "speech");
    pipeline.offerSilero(silero({ failAt: 5 }));
    await feed(20, "speech");
    await feed(60, "quiet");
    assert.equal(pipeline.detector, "energy");
    assert.ok(seen.diag.some((line) => line.startsWith("detector energy reason=silero-error Error: boom during replay")), seen.diag.join("\n"));
    assert.equal(seen.starts, 1);
    assert.equal(seen.utterances.length, 1);
    const frames = markers(seen.utterances[0]!);
    assert.deepEqual(frames, Array.from({ length: frames.length }, (_, n) => frames[0]! + n));
    assert.ok(frames[0]! <= 20 && frames.at(-1)! >= 70);
  });

  test("one slow Silero frame keeps Silero; sustained slowness falls back to energy", async () => {
    const spike = setup();
    spike.pipeline.useSilero(silero({ cost: (call) => (call === 40 ? 900 : 2) }));
    await spike.feed(100, "quiet");
    assert.equal(spike.pipeline.detector, "silero");
    const slow = setup();
    slow.pipeline.useSilero(silero({ cost: (call) => (call > 20 ? 40 : 2) }));
    await slow.feed(100, "quiet");
    assert.equal(slow.pipeline.detector, "energy");
    assert.ok(slow.seen.diag.some((line) => line.startsWith("detector energy reason=silero-error slow median=40.0ms/frame")));
  });

  test("the pace check uses the median of the last frames", () => {
    const pace = new FramePace();
    for (let n = 0; n < PACE_WINDOW - 1; n += 1) assert.equal(pace.add(n === 10 ? 2000 : 3), false);
    assert.equal(pace.add(3), false);
    for (let n = 0; n < PACE_WINDOW / 2; n += 1) pace.add(30);
    assert.equal(pace.add(30), true);
  });

  test("on the energy detector a greeting raises the bar: residual echo is not speech, clear speech still is", async () => {
    const greeting: EchoGuard = { loud: false, any: true };
    const echo = setup();
    await echo.feed(40, "quiet", greeting);
    await echo.feed(40, "echo", greeting);
    await echo.feed(40, "quiet", greeting);
    assert.equal(echo.seen.starts, 0);
    assert.equal(echo.seen.utterances.length, 0);
    const unguarded = setup();
    await unguarded.feed(40, "quiet");
    await unguarded.feed(40, "echo");
    assert.equal(unguarded.seen.starts, 1);
    const speech = setup();
    await speech.feed(40, "quiet", greeting);
    await speech.feed(40, "speech", greeting);
    await speech.feed(40, "quiet", greeting);
    assert.equal(speech.seen.starts, 1);
    assert.equal(speech.seen.utterances.length, 1);
    assert.ok(speech.seen.diag.some((line) => line.startsWith("speech-start n=1 detector=energy guarded=true")));
  });

  test("on Silero the greeting keeps normal thresholds, so a short word still interrupts it; loud playback raises them", async () => {
    const greeting = setup();
    greeting.pipeline.useSilero(silero({ speech: 0.6 }));
    await greeting.feed(20, "quiet", { loud: false, any: true });
    await greeting.feed(12, "speech", { loud: false, any: true });
    assert.equal(greeting.seen.starts, 1);
    const playing = setup();
    playing.pipeline.useSilero(silero({ speech: 0.6 }));
    await playing.feed(20, "quiet", { loud: true, any: true });
    await playing.feed(30, "speech", { loud: true, any: true });
    assert.equal(playing.seen.starts, 0);
  });

  test("frames reach Silero in order even when they arrive faster than it answers and a swap happens in between", async () => {
    const { pipeline, seen, feed } = setup();
    await feed(20, "quiet");
    await feed(15, "speech");
    const fake = silero({ delayMs: 2 });
    pipeline.offerSilero(fake);
    await feed(25, "speech", NONE, true);
    await feed(40, "quiet", NONE, true);
    await feed(20, "speech", NONE, true);
    await feed(50, "quiet", NONE, true);
    assert.equal(pipeline.detector, "silero");
    assert.deepEqual(fake.order, Array.from({ length: fake.order.length }, (_, n) => fake.order[0]! + n));
    assert.equal(fake.order.at(-1), 169);
    assert.ok(fake.order[0]! <= 23);
    assert.equal(seen.utterances.length, 2);
    assert.equal(seen.starts, 2);
    for (const audio of seen.utterances) {
      const frames = markers(audio);
      assert.deepEqual(frames, Array.from({ length: frames.length }, (_, n) => frames[0]! + n));
    }
    assert.equal(pipeline.backlog, 0);
  });

  test("Silero speed is judged by its own compute time, so a slow answer caused by a busy page does not switch it off", async () => {
    const { pipeline, feed } = setup();
    pipeline.useSilero(silero({ delayMs: 40, cost: () => 3 }));
    await feed(40, "quiet");
    assert.equal(pipeline.detector, "silero");
    assert.ok(pipeline.sileroMs <= 3);
  });
});

function voiced(seconds: number, sampleRate: number, pitch = 140): Float32Array {
  const samples = new Float32Array(Math.round(seconds * sampleRate));
  for (let index = 0; index < samples.length; index += 1) {
    const t = index / sampleRate;
    samples[index] = 0.4 * Math.sin(2 * Math.PI * pitch * t) + 0.2 * Math.sin(2 * Math.PI * 2 * pitch * t + 0.5) + 0.1 * Math.sin(2 * Math.PI * 3 * pitch * t + 1);
  }
  return samples;
}

function pitchOf(samples: Float32Array, sampleRate: number): number {
  const middle = samples.subarray(Math.floor(samples.length / 4), Math.floor((samples.length * 3) / 4));
  const scores: number[] = [];
  const first = Math.floor(sampleRate / 400);
  for (let lag = first; lag <= Math.ceil(sampleRate / 60); lag += 1) {
    let score = 0;
    for (let index = 0; index + lag < middle.length; index += 1) score += middle[index]! * middle[index + lag]!;
    scores.push(score / (middle.length - lag));
  }
  const top = Math.max(...scores);
  for (let index = 1; index < scores.length - 1; index += 1) {
    if (scores[index]! >= 0.9 * top && scores[index]! >= scores[index - 1]! && scores[index]! >= scores[index + 1]!) return sampleRate / (first + index);
  }
  return 0;
}

function largestStep(samples: Float32Array): number {
  let step = 0;
  for (let index = 1; index < samples.length; index += 1) step = Math.max(step, Math.abs(samples[index]! - samples[index - 1]!));
  return step;
}

describe("call audio speech rate", () => {
  test("the rate is clamped to 1–2 and anything else plays at 1", () => {
    assert.deepEqual([1.5, 0.5, 3, Number.NaN, undefined, "1.5"].map(clampSpeechRate), [1.5, 1, 2, 1, 1, 1]);
  });

  test("at rate 1 the audio is left as it is", () => {
    const channels = [voiced(0.5, 48_000)];
    assert.equal(stretchChannels(channels, 48_000, 1), channels);
  });

  for (const sampleRate of [24_000, 44_100, 48_000]) {
    test(`at ${sampleRate} Hz a 2 s phrase plays 1.5x faster at the same pitch`, () => {
      const input = voiced(2, sampleRate);
      const [output] = stretchChannels([input], sampleRate, 1.5);
      assert.ok(Math.abs(output!.length / (input.length / 1.5) - 1) < 0.02, `length ${output!.length} for ${input.length}`);
      assert.ok(Math.abs(pitchOf(output!, sampleRate) / pitchOf(input, sampleRate) - 1) < 0.02, `pitch ${pitchOf(output!, sampleRate)} vs ${pitchOf(input, sampleRate)}`);
      assert.ok(largestStep(output!) <= largestStep(input) * 1.2);
    });
  }

  test("streamed chunks stretched one by one join without clicks and keep the total rate", () => {
    const sampleRate = 48_000;
    const input = voiced(1.6, sampleRate, 110);
    const sizes = [0.1, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25].map((seconds) => Math.round(seconds * sampleRate));
    const pieces: Float32Array[] = [];
    let at = 0;
    for (const size of sizes) {
      const chunk = input.slice(at, at + size);
      const [out] = stretchChannels([chunk], sampleRate, 1.5);
      assert.equal(out![0], chunk[0]);
      assert.ok(Math.abs(out!.at(-1)! - chunk.at(-1)!) < 1e-6);
      pieces.push(out!);
      at += size;
    }
    const joined = new Float32Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
    let offset = 0;
    for (const piece of pieces) {
      joined.set(piece, offset);
      offset += piece.length;
    }
    assert.ok(Math.abs(joined.length / (at / 1.5) - 1) < 0.05, `length ${joined.length} for ${at}`);
    assert.ok(largestStep(joined) <= largestStep(input) * 1.2);
    assert.ok(Math.abs(pitchOf(joined, sampleRate) / 110 - 1) < 0.02);
  });

  test("every channel is stretched the same way", () => {
    const left = voiced(1, 44_100);
    const [a, b] = stretchChannels([left, left.slice()], 44_100, 1.5);
    assert.deepEqual(a, b);
  });
});

describe("call thinking cues", () => {
  test("a soft cue says his phrase was taken when the call turns to thinking right after it was sent, and only then", () => {
    const cues = new ThinkingCues();
    assert.deepEqual(cues.phaseChanged("listening", 0), []);
    cues.utteranceSent(1000);
    assert.deepEqual(cues.phaseChanged("thinking", 1300), ["accept"]);
    assert.deepEqual(cues.phaseChanged("thinking", 1400), [], "no second cue while it stays thinking");
    assert.deepEqual(cues.phaseChanged("speaking", 4000), []);
    assert.deepEqual(cues.phaseChanged("thinking", 6000), [], "thinking again after the agent spoke is not a new phrase of his");
    cues.utteranceSent(10_000);
    assert.deepEqual(cues.phaseChanged("listening", 10_100), []);
    assert.deepEqual(cues.phaseChanged("thinking", 10_000 + CUE_ACCEPT_WINDOW_MS + 1), [], "too long after it was sent to belong to it");
  });

  test("while the agent thinks for long a quiet tick comes every 2 s from 3 s on, and stops when anything is heard or the phase changes", () => {
    const cues = new ThinkingCues();
    cues.utteranceSent(0);
    cues.phaseChanged("thinking", 100);
    assert.deepEqual(cues.poll(100 + CUE_TICK_AFTER_MS - 1, false), []);
    assert.deepEqual(cues.poll(100 + CUE_TICK_AFTER_MS, false), ["tick"]);
    assert.deepEqual(cues.poll(100 + CUE_TICK_AFTER_MS + CUE_TICK_EVERY_MS - 1, false), []);
    assert.deepEqual(cues.poll(100 + CUE_TICK_AFTER_MS + CUE_TICK_EVERY_MS, false), ["tick"]);
    assert.deepEqual(cues.poll(10_000, true), [], "nothing over the agent's voice or his speech");
    assert.deepEqual(cues.poll(10_000 + CUE_TICK_AFTER_MS - 1, false), [], "and the wait starts again after it");
    assert.deepEqual(cues.poll(10_000 + CUE_TICK_AFTER_MS, false), ["tick"]);
    cues.quiet(20_000);
    assert.deepEqual(cues.poll(20_000 + CUE_TICK_AFTER_MS - 1, false), []);
    cues.phaseChanged("speaking", 21_000);
    assert.deepEqual(cues.poll(60_000, false), [], "no tick once the agent speaks");
    cues.phaseChanged("thinking", 61_000);
    cues.reset();
    assert.deepEqual(cues.poll(90_000, false), [], "nothing after the call");
  });

  test("the cues are short and quiet next to the agent's voice", () => {
    for (const notes of Object.values(CUE_NOTES)) {
      for (const note of notes) {
        assert.ok(note.level <= 0.06, `${note.hz} Hz at ${note.level}`);
        assert.ok(note.at + note.seconds <= 0.25);
      }
    }
  });
});
