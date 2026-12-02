import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, test } from "node:test";
import { WebSocketServer } from "ws";
import { openLiveTranscription, tidyTranscript } from "../server/voice/live.ts";

let server: Server;
let wss: WebSocketServer;
let url = "";
let seen: { headers: Record<string, unknown>; query: Record<string, string>; chunks: { message_type: string; audio_base_64: string; commit: boolean; sample_rate: number }[] }[] = [];
let partial: object | null = null;
let reply: (commit: boolean) => object | null = () => ({ message_type: "committed_transcript_with_timestamps", text: "Привет , как дела ?", language_code: "rus", words: [] });

before(async () => {
  wss = new WebSocketServer({ noServer: true });
  server = createServer((_req, res) => res.writeHead(404).end());
  server.on("upgrade", (req, socket, head) => {
    const parsed = new URL(req.url ?? "/", "http://x");
    if (req.headers["xi-api-key"] !== "key-1") {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const entry = { headers: req.headers as Record<string, unknown>, query: Object.fromEntries(parsed.searchParams), chunks: [] as never[] };
      seen.push(entry);
      ws.send(JSON.stringify({ message_type: "session_started", session_id: "s" }));
      ws.on("message", (data) => {
        const chunk = JSON.parse(data.toString());
        (entry.chunks as unknown[]).push(chunk);
        if (!chunk.commit) return;
        const answer = reply(true);
        if (partial) ws.send(JSON.stringify(partial));
        if (answer) {
          ws.send(JSON.stringify({ message_type: "committed_transcript", text: "x" }));
          ws.send(JSON.stringify(answer));
        }
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/v1/speech-to-text/realtime`;
});

after(async () => {
  wss.close();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  seen = [];
  partial = null;
  reply = () => ({ message_type: "committed_transcript_with_timestamps", text: "Привет , как дела ?", language_code: "rus", words: [] });
});

describe("live transcription", () => {
  test("audio pushed before the socket opens is sent in order, then a commit returns the tidied text and language", async () => {
    const live = openLiveTranscription({ key: async () => "key-1", model: "scribe_v3_live", url });
    live.push(Buffer.from([1, 2]));
    live.push(Buffer.from([3, 4]));
    const heard = await live.commit(2000);
    assert.deepEqual(heard, { text: "Привет, как дела?", language: "ru" });
    assert.equal(seen.length, 1);
    assert.deepEqual(
      [seen[0]!.query.model_id, seen[0]!.query.audio_format, seen[0]!.query.commit_strategy, seen[0]!.query.include_language_detection],
      ["scribe_v3_live", "pcm_16000", "manual", "true"],
    );
    const chunks = seen[0]!.chunks;
    assert.deepEqual(chunks.slice(0, 2).map((c) => [Buffer.from(c.audio_base_64, "base64").toString("hex"), c.commit, c.sample_rate, c.message_type]), [
      ["0102", false, 16000, "input_audio_chunk"],
      ["0304", false, 16000, "input_audio_chunk"],
    ]);
    assert.equal(chunks.at(-1)!.commit, true);
  });

  test("audio pushed after the socket opened goes straight out", async () => {
    const live = openLiveTranscription({ key: async () => "key-1", model: "scribe_v3_live", url });
    await new Promise((resolve) => setTimeout(resolve, 150));
    live.push(Buffer.from([9]));
    await live.commit(2000);
    assert.equal(Buffer.from(seen[0]!.chunks[0]!.audio_base_64, "base64").toString("hex"), "09");
  });

  test("no answer, a refused key or an error message fail the commit so the caller can fall back", async () => {
    reply = () => null;
    await assert.rejects(openLiveTranscription({ key: async () => "key-1", model: "m", url }).commit(300), /no text in 300 ms/);
    await assert.rejects(openLiveTranscription({ key: async () => "wrong", model: "m", url }).commit(2000), /refused \(HTTP 401\)|closed/);
    reply = () => ({ message_type: "quota_exceeded", error: "out of credits" });
    await assert.rejects(openLiveTranscription({ key: async () => "key-1", model: "m", url }).commit(2000), /quota_exceeded: out of credits/);
  });

  test("the turn probability of the last partial comes with the committed text", async () => {
    partial = { message_type: "partial_transcript", text: "Работу по", turn_probability: 0.02 };
    const heard = await openLiveTranscription({ key: async () => "key-1", model: "scribe_v3_live", url }).commit(2000);
    assert.equal(heard.turnProbability, 0.02);
  });

  test("spaces before punctuation are removed", () => {
    assert.equal(tidyTranscript(" по рассылке ?  да ! "), "по рассылке? да!");
  });
});
