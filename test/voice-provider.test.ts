import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { cachedSpeech, cachePath } from "../server/voice/cache.ts";
import { readElevenLabsKey } from "../server/voice/key.ts";
import { normalizeLanguage } from "../server/voice/language.ts";
import { createVoiceProvider, fillerPhrase, splitSentences, type VoiceConfig, type VoiceProvider } from "../server/voice/provider.ts";

const homes: string[] = [];

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "crew-voice-provider-"));
  homes.push(home);
  return home;
}

after(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

function config(mode: VoiceConfig["mode"]): VoiceConfig {
  return { mode, voiceId: "voice-1", ttsModel: "eleven_flash_v2_5", sttModel: "scribe_v3", home: tempHome() };
}

describe("splitSentences", () => {
  test("splits Russian and English sentences on terminal punctuation", () => {
    assert.deepEqual(splitSentences("Привет! Как дела? Всё хорошо. Done… Next one."), ["Привет!", "Как дела?", "Всё хорошо.", "Done…", "Next one."]);
  });

  test("keeps closing quotes and brackets with their sentence", () => {
    assert.deepEqual(splitSentences("Он сказал «готово». Потом (тихо) ушёл. She said \"yes.\" Then left."), ["Он сказал «готово».", "Потом (тихо) ушёл.", "She said \"yes.\"", "Then left."]);
  });

  test("does not split decimals, abbreviations or initials", () => {
    assert.deepEqual(splitSentences("Версия 2.5 вышла, т.е. можно ставить. Автор А. С. Пушкин. Use e.g. this one."), ["Версия 2.5 вышла, т.е. можно ставить.", "Автор А. С. Пушкин.", "Use e.g. this one."]);
  });

  test("treats line breaks as boundaries and drops empty parts", () => {
    assert.deepEqual(splitSentences("First line\n\nSecond line.  \n  Third"), ["First line", "Second line.", "Third"]);
  });

  test("attaches fragments without letters to the previous sentence", () => {
    assert.deepEqual(splitSentences("Ну что ж. ..."), ["Ну что ж. ..."]);
  });

  test("returns nothing for empty text", () => {
    assert.deepEqual(splitSentences(""), []);
    assert.deepEqual(splitSentences("   \n "), []);
  });

  test("keeps a single sentence without punctuation", () => {
    assert.deepEqual(splitSentences("Сейчас посмотрю"), ["Сейчас посмотрю"]);
  });
});

describe("fillerPhrase", () => {
  test("is Russian by default and English for English", () => {
    assert.equal(fillerPhrase("ru"), "Секунду, смотрю.");
    assert.equal(fillerPhrase(null), "Секунду, смотрю.");
    assert.equal(fillerPhrase("en"), "One moment, let me check.");
    assert.equal(fillerPhrase("eng"), "One moment, let me check.");
    assert.equal(fillerPhrase("en-US"), "One moment, let me check.");
  });
});

describe("normalizeLanguage", () => {
  test("maps Scribe's three-letter codes to two-letter codes", () => {
    assert.equal(normalizeLanguage("rus"), "ru");
    assert.equal(normalizeLanguage("eng"), "en");
    assert.equal(normalizeLanguage("ukr"), "uk");
    assert.equal(normalizeLanguage("ru"), "ru");
    assert.equal(normalizeLanguage("EN-gb"), "en");
    assert.equal(normalizeLanguage("xyz"), null);
    assert.equal(normalizeLanguage(undefined), null);
    assert.equal(normalizeLanguage(""), null);
  });
});

describe("fake provider", () => {
  test("transcribes to the fixed test phrase", async () => {
    const voice = createVoiceProvider(config("fake"));
    assert.deepEqual(await voice.transcribe(Buffer.from([1, 2, 3]), "audio/wav"), { text: "тестовая фраза", language: "ru" });
  });

  test("transcribes FAKE: buffers to the text after the prefix", async () => {
    const voice = createVoiceProvider(config("fake"));
    assert.deepEqual(await voice.transcribe(Buffer.from("FAKE:What is going on?"), "audio/wav"), { text: "What is going on?", language: "en" });
    assert.deepEqual(await voice.transcribe(Buffer.from("FAKE:Что там с задачей?"), "audio/wav"), { text: "Что там с задачей?", language: "ru" });
    assert.equal((await voice.transcribe(Buffer.from("FAKE:"), "audio/wav")).text, "");
  });

  test("speaks a short silent mp3", async () => {
    const voice = createVoiceProvider(config("fake"));
    const audio = await voice.speak("Привет", "ru");
    assert.ok(audio.length > 500 && audio.length < 4000);
    assert.equal(audio[0], 0xff);
    assert.equal((audio[1] ?? 0) & 0xe0, 0xe0);
    const frame = 104;
    for (let at = 0; at < audio.length; at += frame) assert.equal(audio[at], 0xff);
  });
});

describe("ElevenLabs provider", () => {
  const realFetch = globalThis.fetch;
  const realKey = process.env.ELEVENLABS_API_KEY;
  let requests: { url: string; init: RequestInit }[] = [];
  let answers: Response[] = [];

  beforeEach(() => {
    process.env.ELEVENLABS_API_KEY = "test-key-123";
    requests = [];
    answers = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), init: init ?? {} });
      const answer = answers.shift();
      if (!answer) throw new Error("no scripted answer");
      return answer;
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = realKey;
  });

  test("speak posts to text-to-speech with the model, voice and language", async () => {
    answers.push(new Response(new Uint8Array([0xff, 0xfb, 1, 2]), { status: 200, headers: { "content-type": "audio/mpeg" } }));
    const voice = createVoiceProvider(config("elevenlabs"));
    const audio = await voice.speak("Привет", "rus");
    assert.deepEqual([...audio], [0xff, 0xfb, 1, 2]);
    assert.equal(requests.length, 1);
    const request = requests[0]!;
    assert.equal(request.url, "https://api.elevenlabs.io/v1/text-to-speech/voice-1?output_format=mp3_44100_128");
    assert.equal(request.init.method, "POST");
    assert.equal((request.init.headers as Record<string, string>)["xi-api-key"], "test-key-123");
    assert.deepEqual(JSON.parse(String(request.init.body)), { text: "Привет", model_id: "eleven_flash_v2_5", language_code: "ru" });
  });

  test("speak omits language_code when unknown", async () => {
    answers.push(new Response(new Uint8Array([0xff, 0xfb]), { status: 200 }));
    const voice = createVoiceProvider(config("elevenlabs"));
    await voice.speak("Hello", null);
    assert.deepEqual(JSON.parse(String(requests[0]!.init.body)), { text: "Hello", model_id: "eleven_flash_v2_5" });
  });

  test("speak retries once without the language when it is refused", async () => {
    answers.push(new Response(JSON.stringify({ detail: { message: "unsupported language" } }), { status: 400 }));
    answers.push(new Response(new Uint8Array([0xff, 0xfb]), { status: 200 }));
    const voice = createVoiceProvider(config("elevenlabs"));
    await voice.speak("Hallo", "de");
    assert.equal(requests.length, 2);
    assert.equal(JSON.parse(String(requests[0]!.init.body)).language_code, "de");
    assert.equal(JSON.parse(String(requests[1]!.init.body)).language_code, undefined);
  });

  test("speak waits about 800 ms and retries once when ElevenLabs is busy", async () => {
    answers.push(new Response("too many concurrent requests", { status: 429 }));
    answers.push(new Response(new Uint8Array([0xff, 0xfb]), { status: 200 }));
    const voice = createVoiceProvider(config("elevenlabs"));
    const started = Date.now();
    await voice.speak("Hi", "en");
    assert.equal(requests.length, 2);
    assert.ok(Date.now() - started >= 750);
    assert.equal(JSON.parse(String(requests[1]!.init.body)).language_code, "en");
  });

  test("speak gives up after the second busy answer", async () => {
    answers.push(new Response("busy", { status: 429 }));
    answers.push(new Response("busy", { status: 429 }));
    const voice = createVoiceProvider(config("elevenlabs"));
    await assert.rejects(voice.speak("Hi", "en"), /429/);
    assert.equal(requests.length, 2);
  });

  test("speak reports a refusal without leaking the key", async () => {
    answers.push(new Response(JSON.stringify({ detail: { message: "invalid api key" } }), { status: 401 }));
    const voice = createVoiceProvider(config("elevenlabs"));
    await assert.rejects(voice.speak("Hi", "en"), (error: Error) => {
      assert.match(error.message, /401 invalid api key/);
      assert.doesNotMatch(error.message, /test-key-123/);
      return true;
    });
    assert.equal(requests.length, 1);
  });

  test("transcribe uploads the audio with the model and normalises the language", async () => {
    answers.push(new Response(JSON.stringify({ text: " Привет, как дела? ", language_code: "rus", language_probability: 0.99 }), { status: 200 }));
    const voice = createVoiceProvider(config("elevenlabs"));
    const heard = await voice.transcribe(Buffer.from("RIFF0000WAVE"), "audio/wav");
    assert.deepEqual(heard, { text: "Привет, как дела?", language: "ru" });
    const request = requests[0]!;
    assert.equal(request.url, "https://api.elevenlabs.io/v1/speech-to-text");
    assert.equal((request.init.headers as Record<string, string>)["xi-api-key"], "test-key-123");
    const form = request.init.body as FormData;
    assert.equal(form.get("model_id"), "scribe_v3");
    assert.equal(form.get("tag_audio_events"), "false");
    const file = form.get("file") as File;
    assert.equal(file.type, "audio/wav");
    assert.equal(file.name, "speech.wav");
    assert.equal(Buffer.from(await file.arrayBuffer()).toString("latin1"), "RIFF0000WAVE");
  });
});

describe("ElevenLabs key lookup", () => {
  test("prefers the environment and otherwise reads ~/.recapp/elevenlabs.key", () => {
    const realKey = process.env.ELEVENLABS_API_KEY;
    const realHome = process.env.HOME;
    const home = tempHome();
    try {
      process.env.HOME = home;
      process.env.ELEVENLABS_API_KEY = "  from-env  ";
      assert.equal(readElevenLabsKey(), "from-env");
      delete process.env.ELEVENLABS_API_KEY;
      assert.equal(readElevenLabsKey(), null);
      mkdirSync(join(home, ".recapp"));
      writeFileSync(join(home, ".recapp", "elevenlabs.key"), "from-file\n");
      assert.equal(readElevenLabsKey(), "from-file");
    } finally {
      process.env.HOME = realHome;
      if (realKey === undefined) delete process.env.ELEVENLABS_API_KEY;
      else process.env.ELEVENLABS_API_KEY = realKey;
    }
  });
});

describe("filler cache", () => {
  function countingVoice(identity: string): VoiceProvider & { identity: string; spoken: string[] } {
    const spoken: string[] = [];
    return {
      identity,
      spoken,
      async transcribe() {
        return { text: "", language: null };
      },
      async speak(text: string) {
        spoken.push(text);
        await new Promise((resolve) => setTimeout(resolve, 10));
        return Buffer.from(`AUDIO:${text}`);
      },
    };
  }

  test("synthesises once and then reads from CREW_HOME/audio-cache", async () => {
    const home = tempHome();
    const voice = countingVoice("v1");
    const [first, second] = await Promise.all([cachedSpeech(voice, home, "Секунду, смотрю.", "ru"), cachedSpeech(voice, home, "Секунду, смотрю.", "ru")]);
    assert.equal(first.toString(), "AUDIO:Секунду, смотрю.");
    assert.equal(second.toString(), "AUDIO:Секунду, смотрю.");
    const third = await cachedSpeech(voice, home, "Секунду, смотрю.", "ru");
    assert.equal(third.toString(), "AUDIO:Секунду, смотрю.");
    assert.deepEqual(voice.spoken, ["Секунду, смотрю."]);
    assert.ok(existsSync(cachePath(home, voice, "Секунду, смотрю.", "ru")));
    assert.deepEqual(readdirSync(join(home, "audio-cache")).filter((name) => name.endsWith(".tmp")), []);
  });

  test("keys the cache by voice, text and language", () => {
    const home = tempHome();
    const a = countingVoice("elevenlabs:voice-1:eleven_flash_v2_5");
    const b = countingVoice("elevenlabs:voice-2:eleven_flash_v2_5");
    const c = countingVoice("elevenlabs:voice-1:eleven_v4");
    const paths = new Set([
      cachePath(home, a, "One moment, let me check.", "en"),
      cachePath(home, b, "One moment, let me check.", "en"),
      cachePath(home, c, "One moment, let me check.", "en"),
      cachePath(home, a, "Секунду, смотрю.", "en"),
      cachePath(home, a, "One moment, let me check.", "ru"),
    ]);
    assert.equal(paths.size, 5);
    for (const path of paths) assert.ok(path.startsWith(join(home, "audio-cache")));
  });

  test("the real providers carry distinct cache identities", () => {
    const home = tempHome();
    const fake = createVoiceProvider(config("fake"));
    const eleven = createVoiceProvider(config("elevenlabs"));
    assert.notEqual(cachePath(home, fake, "x", "ru"), cachePath(home, eleven, "x", "ru"));
  });
});
