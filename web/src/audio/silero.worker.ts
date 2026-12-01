import * as ort from "onnxruntime-web/wasm";
import type { InferenceSession, Tensor } from "onnxruntime-web/wasm";
import type { WorkerIn, WorkerOut } from "./sileroProtocol.ts";

type Scope = {
  onmessage: ((event: MessageEvent<WorkerIn>) => void) | null;
  postMessage(message: WorkerOut): void;
};

const scope = self as unknown as Scope;
const CONTEXT_SAMPLES = 64;
const PROGRESS_STEP = 256 * 1024;
const MAX_STREAMS = 8;

type StreamState = { state: Tensor; context: Float32Array };

let session: InferenceSession | null = null;
let rate: Tensor | null = null;
const streams = new Map<number, StreamState>();
let chain: Promise<unknown> = Promise.resolve();

function send(message: WorkerOut): void {
  scope.postMessage(message);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function transferred(url: string): string {
  try {
    const entry = (performance.getEntriesByName(url) as PerformanceResourceTiming[]).at(-1);
    return entry ? `${entry.transferSize}` : "?";
  } catch {
    return "?";
  }
}

function join(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

async function download(url: string, kind: "model" | "wasm", stallMs: number, abort: AbortController): Promise<Uint8Array> {
  const began = performance.now();
  let received = 0;
  let reported = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const touch = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => abort.abort(new Error(`${kind} download stalled: no data for ${stallMs / 1000} s after ${received} bytes`)), stallMs);
  };
  touch();
  try {
    const response = await fetch(url, { signal: abort.signal });
    if (!response.ok) throw new Error(`${kind} download failed: HTTP ${response.status}`);
    touch();
    let bytes: Uint8Array;
    const reader = response.body?.getReader();
    if (!reader) bytes = new Uint8Array(await response.arrayBuffer());
    else {
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        touch();
        chunks.push(value);
        received += value.length;
        if (received - reported >= PROGRESS_STEP) {
          reported = received;
          send({ type: "progress", kind, bytes: received });
        }
      }
      bytes = join(chunks, received);
    }
    send({ type: "progress", kind, bytes: bytes.length });
    const took = Math.round(performance.now() - began);
    await new Promise((resolve) => setTimeout(resolve, 20));
    send({ type: "step", name: `vad-${kind}`, detail: `bytes=${bytes.length} ms=${took} transfer=${transferred(url)} encoding=${response.headers.get("content-encoding") ?? "none"}` });
    return bytes;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function load(model: string, wasm: string, stallMs: number): Promise<void> {
  const abort = new AbortController();
  let modelBytes: Uint8Array;
  let wasmBytes: Uint8Array;
  try {
    [modelBytes, wasmBytes] = await Promise.all([download(model, "model", stallMs, abort), download(wasm, "wasm", stallMs, abort)]);
  } catch (error) {
    if (!abort.signal.aborted) abort.abort(error);
    const reason: unknown = abort.signal.reason;
    throw reason instanceof Error ? reason : error;
  }
  ort.env.logLevel = "error";
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmBinary = wasmBytes;
  const began = performance.now();
  session = await ort.InferenceSession.create(modelBytes);
  rate = new ort.Tensor("int64", BigInt64Array.from([16000n]));
  await run(0, new Float32Array(512));
  streams.delete(0);
  send({ type: "ready", detail: `session=${Math.round(performance.now() - began)}ms worker=true` });
}

async function run(stream: number, frame: Float32Array): Promise<number> {
  if (!session || !rate) throw new Error("Silero is not loaded");
  let current = streams.get(stream);
  if (!current) {
    current = { state: new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]), context: new Float32Array(CONTEXT_SAMPLES) };
    streams.set(stream, current);
    while (streams.size > MAX_STREAMS) streams.delete(streams.keys().next().value as number);
  }
  const input = new Float32Array(CONTEXT_SAMPLES + frame.length);
  input.set(current.context, 0);
  input.set(frame, CONTEXT_SAMPLES);
  current.context = frame.slice(-CONTEXT_SAMPLES);
  const out = await session.run({ input: new ort.Tensor("float32", input, [1, input.length]), state: current.state, sr: rate });
  const next = out["stateN"];
  const value = out["output"]?.data[0];
  if (!next || typeof value !== "number") throw new Error("Silero returned no output");
  current.state = next;
  return value;
}

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === "load") {
    load(message.model, message.wasm, message.stallMs).catch((error: unknown) => send({ type: "failed", error: errorText(error) }));
  } else if (message.type === "run") {
    const work = chain.then(async () => {
      const began = performance.now();
      const value = await run(message.stream, message.frame);
      return { value, ms: performance.now() - began };
    });
    chain = work.catch(() => undefined);
    work.then(
      ({ value, ms }) => send({ type: "result", id: message.id, value, ms }),
      (error: unknown) => send({ type: "result", id: message.id, error: errorText(error) }),
    );
  }
};

send({ type: "hello" });
