import { errorText } from "./errors.ts";
import { limitHit } from "./limits.ts";
import { loginLost } from "./logins.ts";
import type { Store } from "./store.ts";
import { isTerminal, type T3, type T3Run, threadGone } from "./t3/types.ts";

export const RELEASE_RETRY_MS = [60_000, 5 * 60_000];

export type HeldDeps = { store: Store; t3: T3; clock: () => Date; blocked: (threadId: string) => boolean };

const keyOf = (runs: T3Run[]) => runs.map((run) => run.runId).join(" ");

export class HeldQueue {
  private readonly deps: HeldDeps;
  private readonly tried = new Map<string, { runs: string; at: number; tries: number }>();

  constructor(deps: HeldDeps) {
    this.deps = deps;
  }

  private lastExecuted(threadId: string): T3Run | null {
    const { t3 } = this.deps;
    return t3.runs(threadId, 0).findLast((run) => run.status !== "queued" && (run.status !== "cancelled" || (t3.continuation?.(run) ?? null) !== null)) ?? null;
  }

  ready(threadId: string): T3Run[] {
    const { t3 } = this.deps;
    const held = t3.heldRuns?.(threadId) ?? [];
    if (held.length === 0 || threadGone(t3.thread(threadId)) !== null || this.deps.blocked(threadId)) return [];
    const last = this.lastExecuted(threadId);
    if (!last || last.status === "completed") return held;
    if (!isTerminal(last.status) || limitHit(t3, last) !== null || loginLost(t3, last)) return [];
    const continued = t3.continuation?.(last) ?? null;
    if (continued !== null) return continued.state === "due" ? [] : held;
    const ended = last.completedAt ?? last.requestedAt;
    return held.some((run) => run.requestedAt > ended && !this.steeredInto(last, run)) ? held : [];
  }

  private steeredInto(last: T3Run, run: T3Run): boolean {
    const messageId = this.deps.t3.origin?.(run.runId)?.messageId ?? null;
    return messageId !== null && this.deps.store.steer(messageId)?.runId === last.runId;
  }

  releasing(threadId: string): boolean {
    const ready = this.ready(threadId);
    return ready.length > 0 && this.tried.get(threadId)?.runs !== keyOf(ready);
  }

  async release(threadId: string, agentId: string): Promise<void> {
    const { store, t3 } = this.deps;
    const ready = this.ready(threadId);
    if (ready.length === 0) {
      if ((t3.heldRuns?.(threadId) ?? []).length === 0) this.tried.delete(threadId);
      return;
    }
    const now = this.deps.clock().getTime();
    const runs = keyOf(ready);
    const before = this.tried.get(threadId);
    const tries = before?.runs === runs ? before.tries : 0;
    if (tries > 0 && now - before!.at < RELEASE_RETRY_MS[Math.min(tries, RELEASE_RETRY_MS.length) - 1]!) return;
    this.tried.set(threadId, { runs, at: now, tries: tries + 1 });
    const runIds = ready.map((run) => run.runId);
    try {
      await t3.releaseHeld!(threadId);
      store.addEvent("held-released", agentId, { threadId, runIds, ...(tries > 0 ? { tries: tries + 1 } : {}) });
    } catch (error) {
      if (tries === 0) store.addEvent("held-release-failed", agentId, { threadId, runIds, error: errorText(error) });
    }
  }
}
