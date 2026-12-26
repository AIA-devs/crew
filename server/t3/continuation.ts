import { isTerminal, type T3Continuation, type T3Run } from "./types.ts";
import type { T3Server } from "./runtime.ts";

export const EFFECT_STUCK_MS = 5 * 60_000;
export const SOON_MS = 20_000;
export const RETRY_NOTED_MS = 10_000;

export type ContinuationFacts = { by: string | null; effect: { status: string; availableAt: string } | null; cut: boolean; continues: boolean; empty: boolean };

export function continuationState(facts: ContinuationFacts, run: T3Run, server: T3Server | null, now: number): T3Continuation | null {
  if (!isTerminal(run.status) || run.status === "completed") return null;
  if (facts.by !== null) return { state: "started", runId: facts.by };
  const ended = Date.parse(run.completedAt ?? run.requestedAt);
  const started = server?.startedAt ? Date.parse(server.startedAt) : ended;
  const since = Math.max(started, ended);
  const due: T3Continuation = { state: "due", soon: server !== null && now - since < SOON_MS };
  if (facts.effect && (facts.effect.status === "pending" || facts.effect.status === "running")) {
    const from = Math.max(since, Date.parse(facts.effect.availableAt) || 0);
    return server !== null && now - from > EFFECT_STUCK_MS ? { state: "refused" } : due;
  }
  if (facts.cut) return server !== null && started >= ended ? { state: "refused" } : due;
  if (!facts.continues || run.status !== "failed") return null;
  if (now - ended < RETRY_NOTED_MS) return due;
  return facts.empty ? { state: "refused" } : null;
}
