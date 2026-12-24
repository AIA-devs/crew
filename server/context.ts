import { isTerminal } from "./t3/types.ts";

export const ANDREI_QUIET_MS = 2 * 60 * 1000;
export const CHECKPOINT_LEAD_MS = 10 * 60 * 1000;
export const CHECKPOINT_TIMEOUT_MS = 20 * 60 * 1000;
export const BACKGROUND_CAP_MS = 4 * 60 * 60 * 1000;

export const AUTO_COMPACTS_AT = 367_000;
export const COMPACT_RESERVE = 33_000;
export const COMPACT_MARGIN = 37_000;
export const COMPACTED_REASON = "compacted by Claude Code";

export function sizeLimit(compactsAt: number | null, modelWindow: number | null): number {
  return Math.min(compactsAt ?? AUTO_COMPACTS_AT, (modelWindow || Infinity) - COMPACT_RESERVE) - COMPACT_MARGIN;
}

export type ContextInput = {
  now: number;
  hasThread: boolean;
  stale: boolean;
  threadGone: string | null;
  prepareRunId: string | null;
  prepareRunStatus: string | null;
  prepareRunRequestedAt: number | null;
  prepareReason: string | null;
  runActive: boolean;
  unprocessed: boolean;
  queued: boolean;
  callActive: boolean;
  lastAndreiAt: number | null;
  resetRequested: boolean;
  resetReason: string | null;
  lastTwoFailed: boolean;
  limitPaused?: boolean;
  moveWaits?: boolean;
  moveBack?: string | null;
  contextUsed: number | null;
  compacted?: boolean;
  background: boolean;
  cacheExpiresAt: number | null;
  lastRealTurnAt: number | null;
  lastRunCompletedAt: number | null;
  quiet: boolean;
  capTokens: number;
  hardCapTokens: number;
  capPauseMs: number;
  idleDropTokens: number;
  keepWarmMs: number;
  keepAliveEveryMs: number;
};

export type ContextDecision =
  | { action: "none" }
  | { action: "stale"; reason: string }
  | { action: "checkpoint"; reason: string }
  | { action: "prepare" }
  | { action: "keepalive" };

const NONE: ContextDecision = { action: "none" };

export function decideContext(input: ContextInput): ContextDecision {
  if (!input.hasThread || input.stale) return NONE;
  if (input.threadGone) return { action: "stale", reason: input.threadGone };
  if (input.limitPaused) return NONE;
  if (input.prepareRunId) {
    if (input.prepareRunStatus !== null && isTerminal(input.prepareRunStatus)) return { action: "stale", reason: input.prepareReason ?? "checkpoint" };
    if (input.prepareRunRequestedAt !== null && input.now - input.prepareRunRequestedAt >= CHECKPOINT_TIMEOUT_MS) return { action: "stale", reason: "checkpoint took too long" };
    return NONE;
  }
  if (input.runActive || input.unprocessed || input.queued || input.callActive) return NONE;
  if (input.lastAndreiAt !== null && input.now - input.lastAndreiAt < ANDREI_QUIET_MS) return NONE;
  if (input.lastTwoFailed) return { action: "stale", reason: "two failed runs in a row" };
  if (input.resetRequested) return { action: "stale", reason: input.resetReason ?? "reset requested" };
  if (input.moveWaits) return NONE;
  const held = input.background && input.lastRunCompletedAt !== null && input.now - input.lastRunCompletedAt < BACKGROUND_CAP_MS;
  if (input.compacted && !held) return { action: "stale", reason: COMPACTED_REASON };
  const cacheDead = input.cacheExpiresAt === null || input.now >= input.cacheExpiresAt;
  if (input.moveBack) return cacheDead ? { action: "stale", reason: `${input.moveBack}, cache already expired` } : { action: "checkpoint", reason: input.moveBack };
  const used = input.contextUsed;
  if (used !== null && used >= input.capTokens) {
    const paused = input.lastAndreiAt === null || input.now - input.lastAndreiAt >= input.capPauseMs;
    if (used >= input.hardCapTokens || (paused && !held)) return { action: "prepare" };
  }
  const lastReal = input.lastRealTurnAt ?? input.lastRunCompletedAt;
  if (lastReal === null) return NONE;
  if (input.now < lastReal + input.keepWarmMs) {
    if (input.quiet || cacheDead || input.lastRunCompletedAt === null) return NONE;
    return input.now >= input.lastRunCompletedAt + input.keepAliveEveryMs ? { action: "keepalive" } : NONE;
  }
  if (used === null || used < input.idleDropTokens || held) return NONE;
  const why = "cold and large";
  if (cacheDead) return { action: "stale", reason: `${why}, cache already expired` };
  if (input.now >= input.cacheExpiresAt! - CHECKPOINT_LEAD_MS) return { action: "checkpoint", reason: why };
  return NONE;
}
