export type WorkerIn =
  | { type: "load"; model: string; wasm: string; stallMs: number }
  | { type: "run"; id: number; stream: number; frame: Float32Array };

export type WorkerOut =
  | { type: "hello" }
  | { type: "progress"; kind: "model" | "wasm"; bytes: number }
  | { type: "step"; name: string; detail: string }
  | { type: "ready"; detail: string }
  | { type: "failed"; error: string }
  | { type: "result"; id: number; value?: number; ms?: number; error?: string };
