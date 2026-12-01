import modelUrl from "@ricky0123/vad-web/dist/silero_vad_v5.onnx?url";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import type { InferenceSession, Tensor } from "onnxruntime-web/wasm";

type Ort = typeof import("onnxruntime-web/wasm");

export type LoadStep = { name: string; at: number; detail: string };
export type SileroStream = { process(frame: Float32Array): Promise<number> };
export type SileroEngine = { stream(): SileroStream };

const CONTEXT_SAMPLES = 64;
const STALL_MS = 15_000;
const CODE_TIMEOUT_MS = 60_000;

function megabytes(bytes: number): string {
  return (bytes / 1e6).toFixed(2);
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

function transferred(url: string): string {
  try {
    const entries = performance.getEntriesByName(new URL(url, location.href).href) as PerformanceResourceTiming[];
    const entry = entries.at(-1);
    if (!entry) return "?";
    return `${entry.transferSize}`;
  } catch {
    return "?";
  }
}

function engine(ort: Ort, session: InferenceSession): SileroEngine {
  const rate = new ort.Tensor("int64", BigInt64Array.from([16000n]));
  let chain: Promise<unknown> = Promise.resolve();
  return {
    stream() {
      let state: Tensor = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
      let context = new Float32Array(CONTEXT_SAMPLES);
      return {
        process(frame: Float32Array): Promise<number> {
          const run = chain.then(async () => {
            const input = new Float32Array(CONTEXT_SAMPLES + frame.length);
            input.set(context, 0);
            input.set(frame, CONTEXT_SAMPLES);
            context = frame.slice(-CONTEXT_SAMPLES);
            const out = await session.run({ input: new ort.Tensor("float32", input, [1, input.length]), state, sr: rate });
            const next = out["stateN"];
            const value = out["output"]?.data[0];
            if (!next || typeof value !== "number") throw new Error("Silero returned no output");
            state = next;
            return value;
          });
          chain = run.catch(() => undefined);
          return run;
        },
      };
    },
  };
}

export class SileroLoad {
  readonly startedAt = performance.now();
  readonly steps: LoadStep[] = [];
  readonly promise: Promise<SileroEngine>;
  engine: SileroEngine | null = null;
  error: unknown = null;
  private readonly listeners = new Set<(step: LoadStep) => void>();
  private readonly received = { model: 0, wasm: 0 };
  private readonly abort = new AbortController();

  constructor() {
    this.promise = this.run();
    this.promise.then(
      (ready) => {
        this.engine = ready;
      },
      (error: unknown) => {
        this.error = error;
        this.step("vad-failed", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
      },
    );
  }

  elapsed(): number {
    return Math.round(performance.now() - this.startedAt);
  }

  progress(): string {
    return `model=${megabytes(this.received.model)}MB wasm=${megabytes(this.received.wasm)}MB after=${this.elapsed()}ms`;
  }

  listen(listener: (step: LoadStep) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private step(name: string, detail: string): void {
    const entry = { name, at: this.elapsed(), detail };
    this.steps.push(entry);
    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        void 0;
      }
    }
  }

  private async download(url: string, kind: "model" | "wasm"): Promise<Uint8Array> {
    const began = performance.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const touch = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => this.abort.abort(new Error(`${kind} download stalled: no data for ${STALL_MS / 1000} s after ${this.received[kind]} bytes`)), STALL_MS);
    };
    touch();
    try {
      const response = await fetch(url, { signal: this.abort.signal });
      if (!response.ok) throw new Error(`${kind} download failed: HTTP ${response.status}`);
      touch();
      let bytes: Uint8Array;
      const reader = response.body?.getReader();
      if (!reader) bytes = new Uint8Array(await response.arrayBuffer());
      else {
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          touch();
          chunks.push(value);
          total += value.length;
          this.received[kind] = total;
        }
        bytes = join(chunks, total);
      }
      this.received[kind] = bytes.length;
      const took = Math.round(performance.now() - began);
      await new Promise((resolve) => setTimeout(resolve, 20));
      this.step(`vad-${kind}`, `bytes=${bytes.length} ms=${took} transfer=${transferred(url)} encoding=${response.headers.get("content-encoding") ?? "none"}`);
      return bytes;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private code(): Promise<Ort> {
    return new Promise<Ort>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`VAD code did not load in ${CODE_TIMEOUT_MS / 1000} s`)), CODE_TIMEOUT_MS);
      import("onnxruntime-web/wasm").then(
        (ort) => {
          clearTimeout(timer);
          this.step("vad-code", "loaded");
          resolve(ort);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  private async run(): Promise<SileroEngine> {
    let ort: Ort;
    let modelBytes: Uint8Array;
    let wasmBytes: Uint8Array;
    try {
      [ort, modelBytes, wasmBytes] = await Promise.all([this.code(), this.download(modelUrl, "model"), this.download(wasmUrl, "wasm")]);
    } catch (error) {
      if (!this.abort.signal.aborted) this.abort.abort(error);
      const reason: unknown = this.abort.signal.reason;
      throw reason instanceof Error ? reason : error;
    }
    ort.env.logLevel = "error";
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmBinary = wasmBytes;
    const began = performance.now();
    const session = await ort.InferenceSession.create(modelBytes);
    const ready = engine(ort, session);
    await ready.stream().process(new Float32Array(512));
    this.step("vad-ready", `session=${Math.round(performance.now() - began)}ms`);
    return ready;
  }
}

let current: SileroLoad | null = null;

export function loadSilero(): SileroLoad {
  if (!current || current.error) current = new SileroLoad();
  return current;
}
