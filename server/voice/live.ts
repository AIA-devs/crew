import WebSocket from "ws";
import { normalizeLanguage } from "./language.ts";

export type Heard = { text: string; language: string | null; turnProbability?: number };

export interface LiveTranscription {
  push(pcm: Buffer): void;
  commit(timeoutMs: number): Promise<Heard>;
  close(): void;
}

export const LIVE_URL = "wss://api.elevenlabs.io/v1/speech-to-text/realtime";
export const LIVE_SAMPLE_RATE = 16_000;
const COMMIT_PAD = Buffer.alloc((LIVE_SAMPLE_RATE / 100) * 2);

export function tidyTranscript(text: string): string {
  return text.replace(/\s+([?!.,;:…])/gu, "$1").replace(/\s+/g, " ").trim();
}

export function openLiveTranscription(opts: { key: () => Promise<string>; model: string; url?: string }): LiveTranscription {
  const queue: Buffer[] = [];
  let ws: WebSocket | null = null;
  let failure: Error | null = null;
  let closed = false;
  let commitPending = false;
  let turnProbability: number | undefined;
  let waiter: { resolve: (heard: Heard) => void; reject: (error: Error) => void } | null = null;

  const fail = (error: Error) => {
    failure ??= error;
    waiter?.reject(failure);
    waiter = null;
  };
  const chunk = (pcm: Buffer, commit: boolean) => JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: pcm.toString("base64"), commit, sample_rate: LIVE_SAMPLE_RATE });

  void opts
    .key()
    .then((key) => {
      if (closed) return;
      const url = `${opts.url ?? LIVE_URL}?model_id=${encodeURIComponent(opts.model)}&audio_format=pcm_${LIVE_SAMPLE_RATE}&commit_strategy=manual&include_language_detection=true`;
      const socket = new WebSocket(url, { headers: { "xi-api-key": key } });
      ws = socket;
      socket.on("open", () => {
        for (const pcm of queue.splice(0)) socket.send(chunk(pcm, false));
        if (commitPending) socket.send(chunk(COMMIT_PAD, true));
      });
      socket.on("message", (data: WebSocket.RawData) => {
        let message: { message_type?: unknown; text?: unknown; language_code?: unknown; error?: unknown; message?: unknown };
        try {
          message = JSON.parse(data.toString());
        } catch {
          return;
        }
        const type = String(message.message_type ?? "");
        if (type === "partial_transcript" && typeof (message as { turn_probability?: unknown }).turn_probability === "number" && typeof message.text === "string" && message.text.trim()) turnProbability = (message as { turn_probability: number }).turn_probability;
        if (type === "committed_transcript_with_timestamps") {
          const text = typeof message.text === "string" ? tidyTranscript(message.text) : "";
          waiter?.resolve({ text, language: normalizeLanguage(message.language_code), ...(turnProbability === undefined ? {} : { turnProbability }) });
          waiter = null;
          return;
        }
        if (/error|exceeded|invalid|throttled|exhausted|overflow|unaccepted/.test(type)) fail(new Error(`live transcription ${type}: ${String(message.error ?? message.message ?? "")}`.trim()));
      });
      socket.on("unexpected-response", (_request: unknown, response: { statusCode?: number }) => fail(new Error(`live transcription refused (HTTP ${response.statusCode})`)));
      socket.on("error", (error: Error) => fail(new Error(`live transcription: ${error.message}`)));
      socket.on("close", () => fail(new Error("live transcription closed")));
    })
    .catch((error: Error) => fail(error));

  const api: LiveTranscription = {
    push(pcm: Buffer) {
      if (closed || failure) return;
      if (ws?.readyState === WebSocket.OPEN) ws.send(chunk(pcm, false));
      else queue.push(pcm);
    },
    commit(timeoutMs: number) {
      return new Promise<Heard>((resolve, reject) => {
        if (failure) {
          reject(failure);
          return;
        }
        const timer = setTimeout(() => fail(new Error(`live transcription gave no text in ${timeoutMs} ms`)), timeoutMs);
        waiter = {
          resolve: (heard) => {
            clearTimeout(timer);
            resolve(heard);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        };
        if (ws?.readyState === WebSocket.OPEN) ws.send(chunk(COMMIT_PAD, true));
        else commitPending = true;
      }).finally(() => api.close());
    },
    close() {
      if (closed) return;
      closed = true;
      const socket = ws;
      ws = null;
      if (socket) {
        socket.removeAllListeners("close");
        socket.on("error", () => {});
        socket.close();
      }
    },
  };
  return api;
}
