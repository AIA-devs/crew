import type { SpeechChunk } from "./provider.ts";

export type Pulled = { chunk: SpeechChunk; error: null } | { chunk: null; error: Error | null };

export async function* single(make: () => Promise<SpeechChunk>): AsyncGenerator<SpeechChunk> {
  yield await make();
}

export class Prefetch {
  private readonly chunks: SpeechChunk[] = [];
  private finished = false;
  private failure: Error | null = null;
  private wake: (() => void) | null = null;

  constructor(source: () => AsyncIterable<SpeechChunk>) {
    void this.pump(source);
  }

  async next(): Promise<Pulled> {
    while (this.chunks.length === 0 && !this.finished) await new Promise<void>((resolve) => (this.wake = resolve));
    const chunk = this.chunks.shift();
    if (chunk) return { chunk, error: null };
    return { chunk: null, error: this.failure };
  }

  private async pump(source: () => AsyncIterable<SpeechChunk>): Promise<void> {
    try {
      for await (const chunk of source()) {
        this.chunks.push(chunk);
        this.notify();
      }
    } catch (error) {
      this.failure = error instanceof Error ? error : new Error(String(error));
    }
    this.finished = true;
    this.notify();
  }

  private notify(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }
}
