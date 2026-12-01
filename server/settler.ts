import { isReadError } from "./agents.ts";
import { errorText } from "./errors.ts";
import type { Store } from "./store.ts";
import type { T3 } from "./t3/types.ts";

export const SETTLE_RETRY_MS = 5 * 60_000;
export const INTERRUPTED_GRACE_MS = 10 * 60_000;
export const BACKGROUND_CAP_MS = 60 * 60_000;

export type SettlerDeps = { store: Store; t3: T3; clock: () => Date };

export class Settler {
  private readonly deps: SettlerDeps;
  private readonly tried = new Map<string, number>();
  private readonly gone = new Set<string>();
  private running: Promise<void> | null = null;

  constructor(deps: SettlerDeps) {
    this.deps = deps;
  }

  kick(): Promise<void> {
    this.running ??= this.pass().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  due(threadId: string): string | null {
    const { t3 } = this.deps;
    const thread = t3.thread(threadId);
    if (!thread) return null;
    if (thread.archivedAt || thread.deletedAt) {
      this.gone.add(threadId);
      return null;
    }
    if (thread.settled !== null) return null;
    const run = t3.latestRun(threadId);
    if (!run) return null;
    const now = this.deps.clock().getTime();
    if (run.status === "failed" && thread.limitAutoResume) return null;
    if (run.status === "interrupted") {
      const endedAt = Date.parse(run.completedAt ?? run.requestedAt);
      if (!(now - endedAt >= INTERRUPTED_GRACE_MS)) return null;
    } else if (!["completed", "cancelled", "failed", "rolled_back"].includes(run.status)) return null;
    if (t3.pendingRequests(threadId).length > 0) return null;
    if (t3.backgroundTasks(threadId) > 0) {
      const endedAt = Date.parse(run.completedAt ?? run.requestedAt);
      if (!(now - endedAt >= BACKGROUND_CAP_MS)) return null;
    }
    const at = this.tried.get(`${threadId} ${run.runId}`);
    if (at !== undefined && now - at < SETTLE_RETRY_MS) return null;
    return run.runId;
  }

  private async pass(): Promise<void> {
    const { store, t3 } = this.deps;
    const now = this.deps.clock().getTime();
    for (const [key, at] of this.tried) if (now - at >= SETTLE_RETRY_MS) this.tried.delete(key);
    for (const threadId of store.crewThreadIds()) {
      if (this.gone.has(threadId)) continue;
      let runId: string | null;
      try {
        runId = this.due(threadId);
      } catch (error) {
        if (isReadError(error)) return;
        throw error;
      }
      if (!runId) continue;
      this.tried.set(`${threadId} ${runId}`, this.deps.clock().getTime());
      try {
        await t3.settle(threadId, runId);
      } catch (error) {
        const agentId = store.agentForThread(threadId) ?? store.sub(threadId)?.agent_id ?? null;
        store.addEvent("settle-error", agentId, { threadId, runId, error: errorText(error) });
      }
    }
  }
}
