import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { cachedSpeech, cachePath } from "../server/voice/cache.ts";
import { readElevenLabsKey } from "../server/voice/key.ts";
import { normalizeLanguage } from "../server/voice/language.ts";
import { elevenLabsTranscribeFile } from "../server/voice/longform.ts";
import { createVoiceProvider, finishedSentences, isDegraded, type SpeechChunk, splitSentences, type VoiceConfig, type VoiceProvider, waitPhrase } from "../server/voice/provider.ts";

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

describe("finishedSentences", () => {
  test("ends after the last sentence that more text already follows", () => {
    const text = "[[topic: x]]\nРаз. Версия 2.5, т.е. новая. Три";
    assert.equal(text.slice(0, finishedSentences(text)), "[[topic: x]]\nРаз. Версия 2.5, т.е. новая.");
    assert.equal(finishedSentences("Раз."), 0);
    assert.equal(finishedSentences("[[topic: x"), 0);
    assert.equal(finishedSentences("[[topic: x]]\nОн просто соглашается.\n\n(sil"), 0, "never before a bracket that may open (silent)");
    const aside = "Готово. (Заняло час.) Дальше";
    assert.equal(aside.slice(0, finishedSentences(aside)), "Готово. (Заняло час.)");
  });

  test("goes on from where the last piece ended", () => {
    const text = "Раз. Два. Три";
    assert.equal(text.slice(4, finishedSentences(text, 4)), " Два.");
    assert.equal(finishedSentences(text, 9), 9);
  });

  test("never ends a piece inside a code block that is still open", () => {
    assert.equal(finishedSentences("Вот код:\n```\nfoo. bar"), 0);
    const closed = "Смотри. ```\nfoo. bar\n``` Готово. Дальше";
    assert.equal(closed.slice(0, finishedSentences(closed)), "Смотри. ```\nfoo. bar\n``` Готово.");
    const open = "Смотри. Код: ```\nfoo. bar";
    assert.equal(open.slice(0, finishedSentences(open)), "Смотри.");
  });
});

describe("waitPhrase", () => {
  test("is Russian by default and English for English, and names other work only when there is some", () => {
    for (const language of ["ru", null, "de"]) assert.deepEqual([waitPhrase(language, true), waitPhrase(language, false)], ["Секунду, я тут, доделываю одно дело.", "Секунду, я тут."]);
    for (const language of ["en", "eng", "en-US"]) assert.deepEqual([waitPhrase(language, true), waitPhrase(language, false)], ["One second, I'm here, just finishing something.", "One second, I'm here."]);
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

  function turbo(): VoiceConfig {
    return { mode: "elevenlabs", voiceId: "voice-1", ttsModel: "eleven_v4_turbo", fallbackModel: "eleven_flash_v2_5", sttModel: "scribe_v3", home: tempHome() };
  }

  function pcm(length: number, start = 0): Buffer {
    return Buffer.from(Array.from({ length }, (_, index) => (start + index) % 251));
  }

  function streamed(pieces: Buffer[], fail?: Error): Response {
    const queue = [...pieces];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const piece = queue.shift();
        if (piece) controller.enqueue(new Uint8Array(piece));
        else if (fail) controller.error(fail);
        else controller.close();
      },
    });
    return new Response(body, { status: 200 });
  }

  async function drain(chunks: AsyncIterable<SpeechChunk>): Promise<SpeechChunk[]> {
    const all: SpeechChunk[] = [];
    for await (const chunk of chunks) all.push(chunk);
    return all;
  }

  function body(index: number): Record<string, unknown> {
    return JSON.parse(String(requests[index]!.init.body)) as Record<string, unknown>;
  }

  test("speakStream asks for PCM on the streaming endpoint with the agent's voice and turns it into WAV chunks", async () => {
    const source = pcm(30_001);
    answers.push(streamed([source.subarray(0, 3001), source.subarray(3001, 5000), source.subarray(5000, 20_000), source.subarray(20_000)]));
    const voice = createVoiceProvider(turbo());
    const chunks = await drain(voice.speakStream!("Привет", "rus", "voice-9"));
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.url, "https://api.elevenlabs.io/v1/text-to-speech/voice-9/stream?output_format=pcm_24000");
    assert.deepEqual(body(0), { text: "Привет", model_id: "eleven_v4_turbo", language_code: "ru" });
    assert.ok(chunks.length >= 3);
    for (const chunk of chunks) {
      assert.equal(chunk.mime, "audio/wav");
      assert.equal(chunk.bytes.toString("ascii", 0, 4), "RIFF");
      assert.equal(chunk.bytes.toString("ascii", 8, 12), "WAVE");
      assert.equal(chunk.bytes.readUInt16LE(20), 1);
      assert.equal(chunk.bytes.readUInt16LE(22), 1);
      assert.equal(chunk.bytes.readUInt32LE(24), 24_000);
      assert.equal(chunk.bytes.readUInt16LE(34), 16);
      assert.equal(chunk.bytes.readUInt32LE(40), chunk.bytes.length - 44);
      assert.equal((chunk.bytes.length - 44) % 2, 0);
      assert.equal(chunk.bytes.readUInt32LE(4), chunk.bytes.length - 8);
    }
    assert.ok(chunks[0]!.bytes.length - 44 >= 4800 && chunks[0]!.bytes.length - 44 < 6000);
    assert.deepEqual(Buffer.concat(chunks.map((chunk) => chunk.bytes.subarray(44))), source.subarray(0, 30_000));
  });

  test("speakStream hands over the first chunk before the stream has finished", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    answers.push(new Response(new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) }), { status: 200 }));
    const voice = createVoiceProvider(turbo());
    const iterator = voice.speakStream!("Привет", "ru")[Symbol.asyncIterator]();
    const first = iterator.next();
    controller.enqueue(new Uint8Array(pcm(6000)));
    const got = await first;
    assert.equal(got.done, false);
    assert.equal(got.value!.bytes.length - 44, 6000);
    assert.equal(requests[0]!.url, "https://api.elevenlabs.io/v1/text-to-speech/voice-1/stream?output_format=pcm_24000");
    controller.close();
    assert.equal((await iterator.next()).done, true);
  });

  test("a refused stream falls back to the full request on the same model", async () => {
    answers.push(new Response("server error", { status: 500 }));
    answers.push(new Response(new Uint8Array([0xff, 0xfb, 7]), { status: 200 }));
    const voice = createVoiceProvider(turbo());
    const chunks = await drain(voice.speakStream!("Привет", "ru", "voice-2"));
    assert.deepEqual(chunks.map((chunk) => [chunk.mime, [...chunk.bytes]]), [["audio/mpeg", [0xff, 0xfb, 7]]]);
    assert.equal(requests.length, 2);
    assert.equal(requests[1]!.url, "https://api.elevenlabs.io/v1/text-to-speech/voice-2?output_format=mp3_44100_128");
    assert.equal(body(1).model_id, "eleven_v4_turbo");
    assert.equal(isDegraded(chunks[0]!.bytes), false);
  });

  test("a stream without audio falls back as well", async () => {
    answers.push(streamed([]));
    answers.push(new Response(new Uint8Array([0xff, 0xfb]), { status: 200 }));
    const voice = createVoiceProvider(turbo());
    const chunks = await drain(voice.speakStream!("Привет", "ru"));
    assert.deepEqual(chunks.map((chunk) => chunk.mime), ["audio/mpeg"]);
    assert.equal(requests.length, 2);
  });

  test("when the full request fails too, Flash speaks and its audio is marked as a fallback", async () => {
    answers.push(new Response("server error", { status: 500 }));
    answers.push(new Response("server error", { status: 503 }));
    answers.push(new Response(new Uint8Array([0xff, 0xfb, 9]), { status: 200 }));
    const voice = createVoiceProvider(turbo());
    const chunks = await drain(voice.speakStream!("Привет", "ru", "voice-3"));
    assert.equal(requests.length, 3);
    assert.equal(requests[2]!.url, "https://api.elevenlabs.io/v1/text-to-speech/voice-3?output_format=mp3_44100_128");
    assert.deepEqual(body(2), { text: "Привет", model_id: "eleven_flash_v2_5", language_code: "ru" });
    assert.deepEqual([...chunks[0]!.bytes], [0xff, 0xfb, 9]);
    assert.equal(isDegraded(chunks[0]!.bytes), true);
  });

  test("a stream that breaks after its first chunk is not repeated", async () => {
    answers.push(streamed([pcm(6000)], new Error("connection reset")));
    const voice = createVoiceProvider(turbo());
    const seen: SpeechChunk[] = [];
    await assert.rejects(async () => {
      for await (const chunk of voice.speakStream!("Привет", "ru")) seen.push(chunk);
    }, /connection reset/);
    assert.equal(seen.length, 1);
    assert.equal(requests.length, 1);
  });

  test("a rejected key or an aborted stream gets no fallback", async () => {
    answers.push(new Response(JSON.stringify({ detail: { message: "invalid api key" } }), { status: 401 }));
    const voice = createVoiceProvider(turbo());
    await assert.rejects(drain(voice.speakStream!("Привет", "ru")), /401/);
    assert.equal(requests.length, 1);
    requests = [];
    const abort = new AbortController();
    abort.abort();
    answers.push(new Response("server error", { status: 500 }));
    await assert.rejects(drain(voice.speakStream!("Привет", "ru", null, abort.signal)), /500/);
    assert.equal(requests.length, 1);
  });

  test("speak falls back to Flash, and a Flash answer never reaches the audio cache", async () => {
    const cfg = turbo();
    const voice = createVoiceProvider(cfg);
    answers.push(new Response("overloaded", { status: 503 }));
    answers.push(new Response(new Uint8Array([0xff, 0xfb, 1]), { status: 200 }));
    const degraded = await cachedSpeech(voice, cfg.home, "Да, слушаю.", "ru", "voice-4");
    assert.deepEqual([...degraded], [0xff, 0xfb, 1]);
    assert.deepEqual([body(0).model_id, body(1).model_id], ["eleven_v4_turbo", "eleven_flash_v2_5"]);
    assert.ok(!existsSync(cachePath(cfg.home, voice, "Да, слушаю.", "ru", "voice-4")));
    answers.push(new Response(new Uint8Array([0xff, 0xfb, 2]), { status: 200 }));
    await cachedSpeech(voice, cfg.home, "Да, слушаю.", "ru", "voice-4");
    assert.ok(existsSync(cachePath(cfg.home, voice, "Да, слушаю.", "ru", "voice-4")));
    assert.equal(requests.length, 3);
    assert.match(requests[2]!.url, /\/v1\/text-to-speech\/voice-4\?/);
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

  test("transcribeFile streams a recording from disk as one multipart upload asking for speakers and word times, retries once when busy, and reads words and speakers", async () => {
    type Seen = { key: unknown; declared: number; received: number; form: FormData };
    const seen: Seen[] = [];
    const replies: [number, unknown][] = [];
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", async () => {
        const raw = Buffer.concat(chunks);
        const form = await new Request("http://local/", { method: "POST", headers: { "content-type": String(req.headers["content-type"]) }, body: raw }).formData();
        seen.push({ key: req.headers["xi-api-key"], declared: Number(req.headers["content-length"]), received: raw.length, form });
        const [status, reply] = replies.shift() ?? [500, { detail: "no scripted reply" }];
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(reply));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const home = tempHome();
    const path = join(home, "Новая запись.m4a");
    const audio = randomBytes(3 * 1024 * 1024 + 7);
    writeFileSync(path, audio);
    const answer = {
      language_code: "rus",
      audio_duration_secs: 12.5,
      text: "Привет. Да.",
      words: [
        { text: "Привет.", start: 0.1, end: 0.6, type: "word", speaker_id: "speaker_0", logprob: -0.1 },
        { text: " ", start: 0.6, end: 0.7, type: "spacing", speaker_id: "speaker_0" },
        { text: "Да.", start: 1, end: 1.2, type: "word", speaker_id: "speaker_1" },
      ],
    };
    try {
      replies.push([200, answer]);
      const voice = createVoiceProvider({ ...config("elevenlabs"), api });
      const heard = await voice.transcribeFile!(path, "audio/x-m4a");
      assert.deepEqual(heard, {
        text: "Привет. Да.",
        language: "ru",
        duration: 12.5,
        words: [
          { text: "Привет.", start: 0.1, end: 0.6, type: "word", speaker: "speaker_0" },
          { text: " ", start: 0.6, end: 0.7, type: "spacing", speaker: "speaker_0" },
          { text: "Да.", start: 1, end: 1.2, type: "word", speaker: "speaker_1" },
        ],
      });
      const first = seen[0]!;
      assert.equal(first.key, "test-key-123");
      assert.equal(first.declared, first.received);
      assert.equal(first.form.get("model_id"), "scribe_v3");
      assert.equal(first.form.get("diarize"), "true");
      assert.equal(first.form.get("timestamps_granularity"), "word");
      assert.equal(first.form.get("tag_audio_events"), "false");
      const file = first.form.get("file") as File;
      assert.equal(file.name, "recording.m4a");
      assert.equal(file.type, "audio/x-m4a");
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), audio);

      replies.push([429, { detail: { status: "system_busy", message: "busy" } }], [200, answer]);
      const retried = await elevenLabsTranscribeFile({ key: "k", model: "scribe_v3", path, mime: "audio/mp4", api, retryPauseMs: 5 });
      assert.equal(retried.words.length, 3);
      assert.equal(seen.length, 3);

      replies.push([401, { detail: { status: "quota_exceeded", message: "This request exceeds your quota." } }]);
      await assert.rejects(elevenLabsTranscribeFile({ key: "k", model: "scribe_v3", path, mime: "audio/mp4", api, retryPauseMs: 5 }), (error: Error & { status?: number }) => {
        assert.equal(error.status, 401);
        assert.match(error.message, /quota_exceeded: This request exceeds your quota/);
        return true;
      });
      assert.equal(seen.length, 4, "a refused key is not retried");
    } finally {
      server.close();
    }
  });
});

describe("ElevenLabs key lookup", () => {
  test("prefers the environment and otherwise reads the configured key file; nothing in the home folder is guessed", () => {
    const realKey = process.env.ELEVENLABS_API_KEY;
    const realHome = process.env.HOME;
    const home = tempHome();
    const file = join(home, "keys", "elevenlabs.key");
    try {
      process.env.HOME = home;
      process.env.ELEVENLABS_API_KEY = "  from-env  ";
      assert.equal(readElevenLabsKey(file), "from-env");
      delete process.env.ELEVENLABS_API_KEY;
      assert.equal(readElevenLabsKey(file), null);
      mkdirSync(join(home, ".recapp"));
      writeFileSync(join(home, ".recapp", "elevenlabs.key"), "legacy\n");
      assert.equal(readElevenLabsKey(), null);
      mkdirSync(join(home, "keys"));
      writeFileSync(file, "from-file\n");
      assert.equal(readElevenLabsKey(file), "from-file");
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

  test("keys the cache by the agent's voice and the model", () => {
    const home = tempHome();
    const turbo = createVoiceProvider({ ...config("elevenlabs"), ttsModel: "eleven_v4_turbo" });
    const flash = createVoiceProvider(config("elevenlabs"));
    const paths = new Set([
      cachePath(home, turbo, "Да, слушаю.", "ru", "voice-a"),
      cachePath(home, turbo, "Да, слушаю.", "ru", "voice-b"),
      cachePath(home, flash, "Да, слушаю.", "ru", "voice-a"),
    ]);
    assert.equal(paths.size, 3);
    assert.equal(cachePath(home, turbo, "Да, слушаю.", "ru", null), cachePath(home, turbo, "Да, слушаю.", "ru", "voice-1"));
  });

  test("the real providers carry distinct cache identities", () => {
    const home = tempHome();
    const fake = createVoiceProvider(config("fake"));
    const eleven = createVoiceProvider(config("elevenlabs"));
    assert.notEqual(cachePath(home, fake, "x", "ru"), cachePath(home, eleven, "x", "ru"));
  });
});
