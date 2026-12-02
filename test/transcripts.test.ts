import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AUDIO_MAX_BYTES } from "../server/files.ts";
import { durationLabel, formatTranscript, timestamp, transcribeTimeoutMs, transcriptLine, Transcripts, transcriptName } from "../server/transcripts.ts";
import type { LongWord } from "../server/voice/longform.ts";
import { fakeVoice, m4a, makeApp } from "./helpers.ts";

function spoken(lines: [speaker: string, start: number, text: string][]): LongWord[] {
  const words: LongWord[] = [];
  for (const [speaker, start, text] of lines) {
    text.split(" ").forEach((word, index) => {
      if (words.length > 0) words.push({ text: " ", start, end: start, type: "spacing", speaker });
      words.push({ text: word, start: start + index * 0.4, end: start + index * 0.4 + 0.3, type: "word", speaker });
    });
  }
  return words;
}

describe("transcripts", () => {
  test("lengths read the way Andrei says them", () => {
    assert.equal(durationLabel(12.4), "12 s");
    assert.equal(durationLabel(59.4), "59 s");
    assert.equal(durationLabel(59.6), "1 min");
    assert.equal(durationLabel(47 * 60 + 12), "47 min");
    assert.equal(durationLabel(3600), "1 h");
    assert.equal(durationLabel(72 * 60 + 20), "1 h 12 min");
    assert.equal(timestamp(75.9), "01:15");
    assert.equal(timestamp(3 * 3600 + 5), "3:00:05");
    assert.equal(transcriptName("Новая запись 12.m4a"), "Новая запись 12.transcript.md");
  });

  test("paragraphs start on a new speaker, or after a minute at the end of a sentence, and never run past two minutes", () => {
    const words = spoken([
      ["speaker_0", 0, "Начнём с релиза."],
      ["speaker_0", 40, "Он в пятницу."],
      ["speaker_0", 61, "Теперь про найм"],
      ["speaker_0", 70, "и бюджет."],
      ["speaker_1", 75, "Согласен."],
      ["speaker_1", 200, "Ещё одно"],
      ["speaker_0", 3700, "Последнее."],
    ]);
    const { text, words: count, speakers } = formatTranscript("planning.m4a", { text: "", language: "ru", duration: 3702, words });
    assert.equal(count, 15);
    assert.equal(speakers, 2);
    assert.equal(
      text,
      [
        "# Transcript of planning.m4a",
        "",
        "- Length: 1:01:42",
        "- Language: Russian",
        "- Speakers: 2 (told apart by the transcriber, who may mix them up)",
        "- Words: 15",
        "",
        "[00:00] Speaker 1: Начнём с релиза. Он в пятницу.",
        "",
        "[01:01] Speaker 1: Теперь про найм и бюджет.",
        "",
        "[01:15] Speaker 2: Согласен.",
        "",
        "[03:20] Speaker 2: Ещё одно",
        "",
        "[1:01:40] Speaker 1: Последнее.",
        "",
      ].join("\n"),
    );
  });

  test("one voice gets no speaker labels, and a transcript without words keeps the plain text", () => {
    const one = formatTranscript("memo.m4a", { text: "", language: "en", duration: 3, words: spoken([["speaker_0", 0, "Just me talking."]]) });
    assert.match(one.text, /\n\[00:00\] Just me talking\.\n$/);
    assert.equal(one.speakers, 1);
    const plain = formatTranscript("memo.m4a", { text: "Просто текст без слов", language: null, duration: null, words: [] });
    assert.equal(plain.text, "# Transcript of memo.m4a\n\n- Words: 4\n\nПросто текст без слов\n");
  });

  test("the transcriber gets 30 minutes, or half the recording's length when that is longer, and a job cut off by the limit says so", async () => {
    assert.equal(transcribeTimeoutMs(null), 30 * 60_000);
    assert.equal(transcribeTimeoutMs(3600), 30 * 60_000);
    assert.equal(transcribeTimeoutMs(4 * 3600), 2 * 3600_000);
    const app = makeApp();
    try {
      const transcripts = new Transcripts({ store: app.store, files: app.files, chat: app.chat, voice: () => fakeVoice, kick: () => {}, log: (kind, agentId, detail) => app.store.addEvent(kind, agentId, detail), timeoutMs: 50 });
      const saved = await app.files.saveStream("alpha", "slow.m4a", "audio/mp4", (async function* () {
        yield m4a(0.05, "[wait 5000] не успеет");
      })(), AUDIO_MAX_BYTES);
      assert.ok(typeof saved === "object");
      const { pending } = transcripts.prepare([{ ...saved, path: app.files.pathOf(saved) }]);
      transcripts.start(pending);
      await transcripts.idle();
      assert.deepEqual(app.files.get(saved.id)!.transcript, { state: "failed", error: "The transcriber didn’t answer in time." });
    } finally {
      await app.cleanup();
    }
  });

  test("the line the agent reads names the transcript path and what is known about it, or why there is none", () => {
    const done = transcriptLine({ name: "a.m4a", duration: 2832, transcript: { state: "done", id: "f1", name: "a.transcript.md", words: 8912, language: "ru", speakers: 2, duration: 2831.7 } }, "/crew/files");
    assert.equal(done, "(transcript of a.m4a: /crew/files/f1/a.transcript.md · 47 min · Russian · 2 speakers · 8,912 words)");
    assert.equal(transcriptLine({ name: "b.m4a", transcript: { state: "done", id: "f2", name: "b.transcript.md", words: 3, speakers: 1 } }, "/crew/files"), "(transcript of b.m4a: /crew/files/f2/b.transcript.md · 3 words)");
    assert.equal(transcriptLine({ name: "c.m4a", transcript: { state: "failed", error: "Transcription failed." } }, "/x"), "(no transcript of c.m4a: Transcription failed.)");
    assert.equal(transcriptLine({ name: "d.m4a", transcript: { state: "pending" } }, "/x"), null);
    assert.equal(transcriptLine({ name: "e.m4a" }, "/x"), null);
  });
});
