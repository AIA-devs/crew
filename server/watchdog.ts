import type { Agents } from "./agents.ts";
import type { Config } from "./config.ts";
import { errorText } from "./errors.ts";
import { ownerName } from "./protocol.ts";
import type { Store, SubRow } from "./store.ts";
import type { Supervisor } from "./supervisor.ts";
import { type Finding as WatchFinding, readPark, readWatch, subHeader } from "./supervisor.ts";
import type { T3 } from "./t3/types.ts";
import { isTerminal } from "./t3/types.ts";
import { TEXT } from "./texts.ts";

export const STUCK_MS = 40 * 60 * 1000;
export const IDLE_MS = 60 * 60 * 1000;
export const BACKOFF_MS = [3 * 60 * 60 * 1000, 12 * 60 * 60 * 1000, 24 * 60 * 60 * 1000];
export const CLI_ERROR_WINDOW_MS = 60 * 60 * 1000;
export const LINKED_INTERRUPTED_MS = 10 * 60 * 1000;

export type Finding = { agentId: string | null; threadId: string | null; kind: string; text: string };

export type WatchdogDeps = {
  cfg: Config;
  store: Store;
  t3: T3;
  agents: Agents;
  supervisor: Supervisor;
  clock: () => Date;
  banner(key: string, level: "info" | "error", text: string | null): void;
  limits?: { held(threadId: string): boolean };
};

function ago(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 90) return `${minutes} min`;
  return `${Math.round(minutes / 6) / 10} h`;
}

export class Watchdog {
  private readonly deps: WatchdogDeps;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<Finding[]> | null = null;

  constructor(deps: WatchdogDeps) {
    this.deps = deps;
  }

  start(): void {
    void this.pass();
    this.timer = setInterval(() => void this.pass(), this.deps.cfg.watchdogMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  pass(): Promise<Finding[]> {
    if (this.running) return this.running;
    this.running = this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<Finding[]> {
    const findings: Finding[] = [];
    const store = this.deps.store;
    const health = this.deps.t3.health();
    if (!health.dbOk) {
      findings.push({ agentId: null, threadId: null, kind: "t3-db", text: health.dbError ?? "unreadable" });
      this.deps.banner("t3db", "error", TEXT.t3Unreadable);
      store.addEvent("watchdog", null, { findings });
      return findings;
    }
    this.deps.banner("t3db", "error", null);
    const cliRecent = health.cliErrorAt !== null && this.deps.clock().getTime() - Date.parse(health.cliErrorAt) < CLI_ERROR_WINDOW_MS;
    if (!health.cliOk && cliRecent) {
      findings.push({ agentId: null, threadId: null, kind: "t3-cli", text: health.cliError ?? "failing" });
      this.deps.banner("t3cli", "error", TEXT.t3NotAnswering);
    }
    try {
      const perAgent = new Map<string, string[]>();
      for (const sub of store.activeSubs()) {
        if (!this.deps.agents.has(sub.agent_id)) continue;
        const found = await this.checkSub(sub);
        for (const finding of found) {
          findings.push(finding);
          if (finding.kind === "resumed") continue;
          const lines = perAgent.get(sub.agent_id) ?? [];
          lines.push(finding.text);
          perAgent.set(sub.agent_id, lines);
        }
      }
      for (const [agentId, lines] of perAgent) {
        await this.deps.agents.sendToAgent(agentId, ["[Watchdog]", ...lines.map((line) => `- ${line}`)].join("\n"), "watchdog", { payload: { count: lines.length }, summary: `watchdog: ${lines.join(" / ").replace(/\s+/g, " ").slice(0, 260)}` });
      }
      for (const agent of this.deps.agents.list) {
        const decision = await this.deps.agents.checkTriggers(agent.id);
        if (decision.action !== "none") findings.push({ agentId: agent.id, threadId: null, kind: `agent-${decision.action}`, text: "reason" in decision ? decision.reason : decision.action });
      }
    } catch (error) {
      findings.push({ agentId: null, threadId: null, kind: "error", text: errorText(error) });
    }
    store.addEvent("watchdog", null, { findings });
    return findings;
  }

  static backoff(count: number): number {
    return BACKOFF_MS[Math.min(Math.max(count, 1), BACKOFF_MS.length) - 1]!;
  }

  static previous(value: WatchFinding | string | undefined): WatchFinding | null {
    if (!value) return null;
    if (typeof value === "string") return { at: value, count: 1 };
    return value;
  }

  async checkSub(sub: SubRow): Promise<Finding[]> {
    const t3 = this.deps.t3;
    const now = this.deps.clock().getTime();
    if (this.deps.limits?.held(sub.thread_id)) return [];
    const latest = t3.latestRun(sub.thread_id);
    if (!latest) return [];
    const findings: Finding[] = [];
    const watch = readWatch(sub);
    const header = subHeader(sub);
    const parked = readPark(sub)?.run === latest.runId;
    if (latest.status === "interrupted" && watch.resumedRun !== latest.runId && !sub.linked) {
      const resumed = await this.deps.supervisor.handleInterruptedSub(sub, latest);
      if (resumed) findings.push({ agentId: sub.agent_id, threadId: sub.thread_id, kind: "resumed", text: `${header}: resumed after an interrupted run` });
      return findings;
    }
    const present = new Map<string, string>();
    const endedAgo = latest.completedAt ? now - Date.parse(latest.completedAt) : null;
    if (latest.status === "failed") {
      const advice = sub.linked ? "Crew does not restart threads it did not start; look at it with crew sub show." : "Look at it (crew sub show) and nudge it, restart the work or close it.";
      present.set("failed", `${header}: its last run failed${endedAgo !== null ? ` ${ago(endedAgo)} ago` : ""}. ${advice}`);
    } else if (!isTerminal(latest.status)) {
      const activity = t3.lastActivity(sub.thread_id);
      const since = Math.max(Date.parse(latest.requestedAt), activity ? Date.parse(activity.at) : 0);
      if (now - since >= STUCK_MS) present.set("stuck", `${header}: its run is active but it has written nothing for ${ago(now - since)}. It may be stuck; check it with crew sub show.`);
    } else if (sub.linked) {
      if (latest.status === "interrupted" && endedAgo !== null && endedAgo >= LINKED_INTERRUPTED_MS) present.set("interrupted", `${header}: its last run was interrupted ${ago(endedAgo)} ago and nothing has resumed it. Crew does not resume threads it did not start.`);
    } else if (!parked && latest.completedAt && now - Date.parse(latest.completedAt) >= IDLE_MS && t3.backgroundTasks(sub.thread_id) === 0) {
      present.set("idle", `${header}: idle for ${ago(now - Date.parse(latest.completedAt))} and not marked done. Nudge it, close it (crew sub done), park it if it waits for events by design (crew sub park), or leave it if it waits for ${ownerName()}.`);
    }
    const before = watch.found ?? {};
    const found: Record<string, WatchFinding> = {};
    for (const [kind, text] of present) {
      const previous = Watchdog.previous(before[kind]);
      if (previous && now - Date.parse(previous.at) < Watchdog.backoff(previous.count)) {
        found[kind] = previous;
        continue;
      }
      found[kind] = { at: new Date(now).toISOString(), count: (previous?.count ?? 0) + 1 };
      findings.push({ agentId: sub.agent_id, threadId: sub.thread_id, kind, text });
    }
    if (JSON.stringify(found) !== JSON.stringify(before)) {
      const fresh = this.deps.store.sub(sub.thread_id);
      const current = fresh ? readWatch(fresh) : watch;
      this.deps.store.updateSub(sub.thread_id, { watchdog_json: JSON.stringify({ ...current, found }) });
    }
    return findings;
  }
}
