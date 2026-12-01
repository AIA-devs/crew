import modelUrl from "@ricky0123/vad-web/dist/silero_vad_v5.onnx?url";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import type { SpeechScore, SpeechStream } from "./pipeline.ts";
import type { WorkerIn, WorkerOut } from "./sileroProtocol.ts";

export type LoadStep = { name: string; at: number; detail: string };
export type SileroEngine = { stream(): SpeechStream };

const STALL_MS = 15_000;
const START_TIMEOUT_MS = 60_000;

function megabytes(bytes: number): string {
  return (bytes / 1e6).toFixed(2);
}

export class SileroLoad {
  readonly startedAt = performance.now();
  readonly steps: LoadStep[] = [];
  readonly promise: Promise<SileroEngine>;
  engine: SileroEngine | null = null;
  error: unknown = null;
  private readonly listeners = new Set<(step: LoadStep) => void>();
  private readonly received = { model: 0, wasm: 0 };
  private readonly pending = new Map<number, { resolve(score: SpeechScore): void; reject(error: Error): void }>();
  private worker: Worker | null = null;
  private broken: Error | null = null;
  private nextRun = 1;
  private nextStream = 1;

  constructor() {
    this.promise = this.run();
    this.promise.then(
      (ready) => {
        this.engine = ready;
      },
      (error: unknown) => {
        this.error = error;
        this.worker?.terminate();
        this.worker = null;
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

  private post(message: WorkerIn, transfer: Transferable[] = []): void {
    this.worker?.postMessage(message, transfer);
  }

  private breakdown(error: Error): void {
    if (this.broken) return;
    this.broken = error;
    for (const waiting of this.pending.values()) waiting.reject(error);
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
  }

  private process(stream: number, frame: Float32Array): Promise<SpeechScore> {
    if (this.broken || !this.worker) return Promise.reject(this.broken ?? new Error("The Silero worker is gone"));
    const id = this.nextRun++;
    const copy = frame.slice();
    return new Promise<SpeechScore>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.post({ type: "run", id, stream, frame: copy }, [copy.buffer]);
    });
  }

  private ready(): SileroEngine {
    return {
      stream: () => {
        const stream = this.nextStream++;
        return { process: (frame: Float32Array) => this.process(stream, frame) };
      },
    };
  }

  private run(): Promise<SileroEngine> {
    return new Promise<SileroEngine>((resolve, reject) => {
      let started = false;
      let settled = false;
      const fail = (error: Error) => {
        if (settled) {
          this.breakdown(error);
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error(`The VAD worker did not start in ${START_TIMEOUT_MS / 1000} s`)), START_TIMEOUT_MS);
      let worker: Worker;
      try {
        worker = new Worker(new URL("./silero.worker.ts", import.meta.url), { type: "module" });
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      this.worker = worker;
      worker.onerror = (event) => {
        event.preventDefault();
        fail(new Error(started ? `The VAD worker crashed: ${event.message || "unknown error"}` : "The VAD worker could not start"));
      };
      worker.onmessage = (event: MessageEvent<WorkerOut>) => {
        const message = event.data;
        if (message.type === "hello") {
          started = true;
          clearTimeout(timer);
          this.step("vad-code", "worker");
          this.post({ type: "load", model: new URL(modelUrl, location.href).href, wasm: new URL(wasmUrl, location.href).href, stallMs: STALL_MS });
        } else if (message.type === "progress") {
          this.received[message.kind] = message.bytes;
        } else if (message.type === "step") {
          this.step(message.name, message.detail);
        } else if (message.type === "ready") {
          if (settled) return;
          settled = true;
          this.step("vad-ready", message.detail);
          resolve(this.ready());
        } else if (message.type === "failed") {
          fail(new Error(message.error));
        } else if (message.type === "result") {
          const waiting = this.pending.get(message.id);
          if (!waiting) return;
          this.pending.delete(message.id);
          if (message.error !== undefined || typeof message.value !== "number") waiting.reject(new Error(message.error ?? "Silero returned no output"));
          else waiting.resolve({ probability: message.value, ms: message.ms ?? 0 });
        }
      };
    });
  }
}

let current: SileroLoad | null = null;

export function loadSilero(): SileroLoad {
  if (!current || current.error) current = new SileroLoad();
  return current;
}
