import type { Agents } from "./agents.ts";
import { errorText } from "./errors.ts";
import type { Fallback } from "./fallback.ts";
import { limitHit } from "./limits.ts";
import { loginLost, type Logins } from "./logins.ts";
import { closedSlugs, openSlugs, purgeArchive, readMemory, readPassFiles, writePassFiles } from "./memoryFiles.ts";
import { type Applied, applyPass, ARCHIVE_FILE, correctionPrompt, type LineRef, MEMORY_FILE, parsePass, type PassInput, type PassOutcome, passPrompt, RECENT_FILE, refsOf, type Said, takePart } from "./memoryPass.ts";
import { conversation } from "./memorySaid.ts";
import { MemoryDoc } from "./memoryDoc.ts";
import { CREW_MESSAGES, formatStamp } from "./protocol.ts";
import type { MemoryPassRow, Store } from "./store.ts";
import type { T3, T3Run } from "./t3/types.ts";
import { isTerminal, T3ReadError, threadGone } from "./t3/types.ts";
import { TEXT } from "./texts.ts";

export const PASSES_AT_ONCE = 3;
export const PASS_MAX_MS = 45 * 60_000;
export const PASS_NO_ROOM_MS = 15 * 60_000;
export const PASS_RETRY_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000, 6 * 60 * 60_000];
export const PASS_NOTICE_AFTER = 3;
export const NEWS_CHARS = 16_000;
export const NEWS_OLD_CHARS = 120;
export const NEWS_WAIT_MS = 10 * 60_000;
const NEWS_SECTIONS: ReadonlySet<string> = new Set(["State", "Decisions"]);

export type KeeperDeps = {
  store: Store;
  t3: T3;
  agents: Agents;
  clock: () => Date;
  timeZone: string;
  model: string;
  effort: string;
  fallback?: Fallback;
  logins?: Pick<Logins, "holds" | "failed" | "worked">;
  provider: string;
  enabled: boolean;
  notice(agentId: string, text: string): void;
};

export type MemoryNews = { ids: number[]; text: string; recent: string | null };

type Prepared = { input: PassInput & { closed: string[] }; rest: Said[] };

export class MemoryKeeper {
  private readonly deps: KeeperDeps;
  private busy = false;

  constructor(deps: KeeperDeps) {
    this.deps = deps;
  }

  private day(at: string): string {
    return formatStamp(new Date(at), this.deps.timeZone).slice(4, 14);
  }

  private keeps(agentId: string): boolean {
    return this.deps.enabled && this.deps.agents.has(agentId) && !this.deps.agents.config(agentId).sourceThreadId;
  }

  private contextStart(threadId: string): string | null {
    const { store } = this.deps;
    const started = store.agentThreadStartedAt(threadId);
    if (started === null) return null;
    const first = store.message(store.firstMessageOf(threadId) ?? 0);
    const from = first && first.createdAt < started ? first.createdAt : started;
    return new Date(Date.parse(from) - 1).toISOString();
  }

  dropped(agentId: string, threadId: string | null, upTo: string): void {
    if (!this.keeps(agentId)) return;
    const { store } = this.deps;
    const last = store.lastMemoryPass(agentId);
    const after = last?.upTo ?? (threadId === null ? null : this.contextStart(threadId));
    if (after === null || upTo <= after) return;
    if (last?.state === "queued") store.updateMemoryPass(last.id, { upTo });
    else store.addMemoryPass(agentId, after, upTo, last === null);
    store.addEvent("memory-pass-queued", agentId, { after: last?.state === "queued" ? last.afterAt : after, upTo, threadId });
  }

  pending(agentId: string): boolean {
    return this.deps.enabled && this.deps.store.openMemoryPasses(agentId).length > 0;
  }

  async tick(): Promise<void> {
    if (!this.deps.enabled || this.busy) return;
    this.busy = true;
    try {
      const rows = this.deps.store.openMemoryPasses().filter((row) => this.keeps(row.agentId));
      for (const row of rows.filter((item) => item.state === "running")) await this.guarded(row, () => this.check(row));
      let running = this.deps.store.openMemoryPasses().filter((row) => row.state === "running").length;
      const seen = new Set<string>();
      for (const { id } of rows) {
        const row = this.deps.store.memoryPass(id);
        if (!row || row.state === "done" || seen.has(row.agentId)) continue;
        seen.add(row.agentId);
        if (row.state !== "queued" || running >= PASSES_AT_ONCE) continue;
        if (row.nextAt !== null && Date.parse(row.nextAt) > this.deps.clock().getTime()) continue;
        if (await this.guarded(row, () => this.start(row))) running += 1;
      }
    } finally {
      this.busy = false;
    }
  }

  private async guarded(row: MemoryPassRow, work: () => Promise<boolean>): Promise<boolean> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof T3ReadError) return row.state === "running";
      await this.failed(row, errorText(error));
      return false;
    }
  }

  private said(row: MemoryPassRow): Said[] {
    const { store } = this.deps;
    const range = { after: row.afterAt, upTo: row.upTo };
    const messages = store.messagesBetween(row.agentId, range.after, range.upTo);
    const call = store.lastCallBefore(row.agentId, range.after);
    return conversation(call ? [call, ...messages] : messages, store.sendsBetween(row.agentId, range.after, range.upTo), range, (payload) => {
      if (typeof payload.subThreadId === "string") return store.sub(payload.subThreadId)?.task ?? null;
      return typeof payload.task === "string" ? payload.task : null;
    });
  }

  private input(row: MemoryPassRow, said: Said[], more: boolean): PassInput & { closed: string[] } {
    const { agents, store } = this.deps;
    const dir = agents.memoryDir(row.agentId);
    const topics = new Set(said.map((item) => item.topic).filter((topic): topic is string => topic !== null));
    const open = openSlugs(dir);
    return {
      name: agents.displayName(row.agentId),
      files: readPassFiles(dir, topics),
      otherTasks: open.filter((slug) => !topics.has(slug)),
      closed: closedSlugs(dir).filter((slug) => !open.includes(slug)),
      said,
      forgotten: store.forgotten(row.agentId),
      decisions: row.decisions,
      more,
      stamp: (at) => formatStamp(new Date(at), this.deps.timeZone),
    };
  }

  private prepare(row: MemoryPassRow): Prepared | null {
    const said = this.said(row);
    const whole = this.input(row, said, false);
    if (said.length === 0 && !(row.decisions && new MemoryDoc(whole.files.archive).items().length > 0)) return null;
    const { part, rest } = takePart(whole);
    return { input: rest.length > 0 ? this.input(row, part.said, true) : whole, rest };
  }

  private instance(agentId: string): { id: string } | { until: string | null } {
    const { fallback, model, provider } = this.deps;
    if (!fallback) return { id: provider };
    const id = fallback.pick("agent", model, agentId);
    if (id !== null) return { id };
    const until = fallback.chain("agent", agentId).map((item) => fallback.until(item, model)).filter((item): item is string => item !== null).sort()[0];
    return { until: until ?? null };
  }

  private title(row: MemoryPassRow): string {
    return `Memory · ${this.deps.agents.displayName(row.agentId)} · ${row.id}`;
  }

  private async start(row: MemoryPassRow): Promise<boolean> {
    const { store, t3, clock, agents, model, effort } = this.deps;
    const now = clock();
    const picked = this.instance(row.agentId);
    if ("id" in picked && this.deps.logins?.holds(picked.id)) return false;
    const prepared = this.prepare(row);
    if (prepared === null) {
      store.updateMemoryPass(row.id, { state: "done", doneAt: now.toISOString(), error: null });
      return false;
    }
    if (!("id" in picked)) {
      const until = picked.until !== null && Date.parse(picked.until) > now.getTime() ? picked.until : new Date(now.getTime() + PASS_NO_ROOM_MS).toISOString();
      store.updateMemoryPass(row.id, { nextAt: until, error: "no subscription has room" });
      return false;
    }
    if (prepared.rest.length > 0) {
      const cut = prepared.input.said.at(-1)!.at;
      store.tx(() => {
        store.updateMemoryPass(row.id, { upTo: cut });
        store.addMemoryPass(row.agentId, cut, row.upTo);
      });
    }
    const { projectRoot } = agents.config(row.agentId);
    const title = this.title(row);
    const found = row.startedAt === null ? null : t3.findThread({ projectRoot, title, since: new Date(Date.parse(row.startedAt) - 60_000).toISOString() });
    const refs = [...refsOf(prepared.input.files)];
    if (found && !found.archivedAt) await this.archive(found.threadId);
    store.updateMemoryPass(row.id, { startedAt: now.toISOString(), refs });
    const begun = await t3.startThread({ projectRoot, message: passPrompt(prepared.input), title, model, provider: picked.id, effort });
    store.updateMemoryPass(row.id, { state: "running", threadId: begun.threadId, runId: begun.runId || null, firstRunId: null, instance: picked.id, error: null });
    store.addEvent("memory-pass", row.agentId, { passId: row.id, threadId: begun.threadId, instance: picked.id, after: row.afterAt, upTo: store.memoryPass(row.id)!.upTo, said: prepared.input.said.length, left: prepared.rest.length });
    return true;
  }

  private runOf(row: MemoryPassRow): T3Run | null {
    const { t3 } = this.deps;
    if (row.runId === null) return t3.latestRun(row.threadId!);
    return t3.runs(row.threadId!, 0).find((run) => run.runId === row.runId) ?? null;
  }

  private async check(row: MemoryPassRow): Promise<boolean> {
    const { store, t3, clock, model } = this.deps;
    const age = clock().getTime() - Date.parse(row.startedAt!);
    const run = this.runOf(row);
    if (!run || !isTerminal(run.status)) {
      if (age <= PASS_MAX_MS && (run !== null || threadGone(t3.thread(row.threadId!)) === null || age < 2 * 60_000)) return true;
      await t3.stop?.(row.threadId!, "Crew: the memory pass took too long").catch(() => {});
      await this.failed(row, run ? "it did not finish in time" : "its thread is gone");
      return false;
    }
    const hit = limitHit(t3, run);
    if (hit) {
      this.deps.fallback?.record(row.instance ?? this.deps.provider, model, hit, t3.finalAssistantText(run.runId));
      await this.archive(row.threadId!);
      store.updateMemoryPass(row.id, { state: "queued", threadId: null, runId: null, firstRunId: null, nextAt: this.deps.fallback ? null : (hit.resetAt ?? new Date(clock().getTime() + PASS_NO_ROOM_MS).toISOString()), error: "usage limit" });
      store.addEvent("memory-pass-limit", row.agentId, { passId: row.id, instance: row.instance, resetAt: hit.resetAt });
      return false;
    }
    if (this.deps.logins && loginLost(t3, run)) {
      this.deps.logins.failed(row.instance ?? this.deps.provider, row.threadId!, run);
      await this.archive(row.threadId!);
      store.updateMemoryPass(row.id, { state: "queued", threadId: null, runId: null, firstRunId: null, nextAt: null, error: "login lost" });
      store.addEvent("memory-pass-login", row.agentId, { passId: row.id, instance: row.instance });
      return false;
    }
    if (run.status === "completed") this.deps.logins?.worked(row.instance ?? this.deps.provider, row.threadId!, run);
    const answered = run.status === "completed" ? run.runId : null;
    let outcome = this.outcome(row, answered);
    if (outcome && !row.firstRunId) {
      const again = outcome.again;
      if (again !== null) {
        try {
          const sent = await t3.send(row.threadId!, again);
          store.updateMemoryPass(row.id, { firstRunId: run.runId, runId: sent.runId });
          return true;
        } catch (error) {
          store.addEvent("memory-pass-correction-failed", row.agentId, { passId: row.id, error: errorText(error) });
          outcome = this.outcome(row, answered);
        }
      }
    }
    const final = outcome?.result ? outcome : row.firstRunId ? this.outcome(row, row.firstRunId) : null;
    if (!final?.result) {
      await this.failed(row, run.status === "completed" ? "its answer was not the JSON object asked for" : `its run ${run.status}`);
      return false;
    }
    await this.commit(row, final.result, final.before);
    return false;
  }

  private outcome(row: MemoryPassRow, runId: string | null): { result: PassOutcome | null; again: string | null; before: PassInput["files"] } | null {
    if (runId === null) return null;
    const parsed = parsePass(this.deps.t3.finalAssistantText(runId) ?? "");
    const said = this.said(row);
    const refs = new Map(row.refs as [string, LineRef][]);
    const input = this.input(row, said, false);
    const shown = new Set([...refs.values()].map((ref) => ref.file));
    const dir = this.deps.agents.memoryDir(row.agentId);
    const files = { ...input.files, tasks: [...input.files.tasks, ...openSlugs(dir).filter((slug) => shown.has(`tasks/${slug}.md`) && !input.files.tasks.some((task) => task.slug === slug)).map((slug) => ({ slug, file: `tasks/${slug}.md`, text: readMemory(dir, `tasks/${slug}.md`) }))] };
    if (!parsed) return { result: null, again: CREW_MESSAGES.memoryNotJson, before: files };
    const result = applyPass({ ...input, files }, refs, parsed, (at) => this.day(at), this.day(this.deps.clock().toISOString()));
    return { result, again: correctionPrompt(result), before: files };
  }

  private async commit(row: MemoryPassRow, outcome: PassOutcome, before: PassInput["files"]): Promise<void> {
    const { store, agents, clock } = this.deps;
    const dir = agents.memoryDir(row.agentId);
    const written = writePassFiles(dir, before, outcome.files, outcome.facts, outcome.earlier);
    for (const line of outcome.forgotten) store.addForgotten(row.agentId, line);
    if (outcome.forgotten.length > 0) purgeArchive(dir, store.forgotten(row.agentId).slice(-outcome.forgotten.length));
    const agent = agents.row(row.agentId);
    const live = agent.current_thread_id !== null && agent.stale === 0;
    store.updateMemoryPass(row.id, {
      state: "done",
      doneAt: clock().toISOString(),
      tries: 0,
      nextAt: null,
      error: null,
      refs: null,
      told: written.length === 0 || (!live && !agents.isRefreshing(row.agentId)) ? "yes" : "no",
      result: { applied: outcome.applied, refused: outcome.refused, left: outcome.left, missing: outcome.missing, written },
    });
    store.addEvent("memory-pass-done", row.agentId, { passId: row.id, threadId: row.threadId, applied: outcome.applied.length, refused: outcome.refused.length, written });
    await this.archive(row.threadId!);
  }

  private async failed(row: MemoryPassRow, why: string): Promise<void> {
    const { store, clock, agents } = this.deps;
    const tries = row.tries + 1;
    const wait = PASS_RETRY_MS[Math.min(tries, PASS_RETRY_MS.length) - 1]!;
    if (row.threadId) await this.archive(row.threadId);
    store.updateMemoryPass(row.id, { state: "queued", tries, nextAt: new Date(clock().getTime() + wait).toISOString(), threadId: null, runId: null, firstRunId: null, error: why });
    store.addEvent("memory-pass-failed", row.agentId, { passId: row.id, threadId: row.threadId, tries, error: why });
    if (tries !== PASS_NOTICE_AFTER) return;
    const name = agents.displayName(row.agentId);
    const keeper = agents.crewMaintainer();
    if (keeper === null) {
      this.deps.notice(row.agentId, TEXT.memoryPassFailing(name));
      return;
    }
    agents.queue(keeper, CREW_MESSAGES.memoryFailing(formatStamp(clock(), this.deps.timeZone), name, tries, why), "watchdog", { summary: `memory of ${name}: ${why}` });
    void agents.kick(keeper).catch(() => {});
  }

  private async archive(threadId: string): Promise<void> {
    try {
      await this.deps.t3.archive?.(threadId);
    } catch {}
  }

  news(agentId: string, threadId: string): MemoryNews | null {
    if (!this.deps.enabled) return null;
    const { store, agents, clock } = this.deps;
    const rows = store.untoldMemoryPasses(agentId);
    if (rows.length === 0) return null;
    const now = clock().getTime();
    const open = store.openMemoryPasses(agentId);
    const reading = open.some((row) => row.state === "running" || row.nextAt === null || Date.parse(row.nextAt) <= now);
    const fresh = rows.filter((row) => row.told === "no");
    if (reading && !fresh.some((row) => now - Date.parse(row.doneAt!) >= NEWS_WAIT_MS)) return null;
    const dir = agents.memoryDir(agentId);
    const lines = changedLines(dir, settled(fresh.flatMap((row) => (row.result as { applied?: Applied[] } | null)?.applied ?? [])));
    const recent = reading ? null : readMemory(dir, RECENT_FILE);
    const parts = [...(recent === null ? [] : changedRecent(store.agentThreadRecent(threadId), recent)), ...lines];
    const ids = (reading ? fresh : rows).map((row) => row.id);
    if (parts.length === 0) {
      if (!reading) store.setMemoryTold(ids, "yes");
      return null;
    }
    return { ids, recent, text: [CREW_MESSAGES.memoryNewsHead, CREW_MESSAGES.memoryNews, ...parts, ...(open.length > 0 ? ["", CREW_MESSAGES.memoryNewsRest] : [])].join("\n") };
  }

  toldBefore(agentId: string, at: string): void {
    const { store } = this.deps;
    store.setMemoryTold(store.untoldMemoryPasses(agentId).filter((row) => row.doneAt !== null && row.doneAt <= at).map((row) => row.id), "yes");
  }
}

const quoted = (text: string) => `«${text.length > NEWS_OLD_CHARS ? `${text.slice(0, NEWS_OLD_CHARS - 1)}…` : text}»`;

export function settled(applied: Applied[]): Applied[] {
  const out: Applied[] = [];
  for (const item of applied) {
    const before = item.old === null ? undefined : out.find((other) => other.file === item.file && other.now === item.old);
    if (before) Object.assign(before, { ...item, old: before.old });
    else out.push({ ...item });
  }
  return out.filter((item) => item.old !== item.now);
}

function changedLine(item: Applied): string {
  if (item.now === null) return `- removed: ${quoted(item.old!)}${item.words ? ` (he said: «${item.words}»)` : item.why.startsWith("moved to ") ? ` (${item.why})` : ""}`;
  return item.old === null ? `- ${item.section}, new: ${item.now}` : `- ${item.section}: ${item.now}\n  instead of: ${quoted(item.old)}`;
}

function changedLines(dir: string, applied: Applied[]): string[] {
  const docs = new Map([...new Set(applied.map((item) => item.file))].filter((file) => file !== ARCHIVE_FILE).map((file) => [file, new MemoryDoc(readMemory(dir, file))]));
  const files = [...docs.keys()].sort((a, b) => Number(b === MEMORY_FILE) - Number(a === MEMORY_FILE));
  const out: string[] = [];
  const again: string[] = [];
  let left = NEWS_CHARS;
  for (const file of files) {
    const standing = applied.filter((item) => item.file === file && (item.now === null ? !docs.get(file)!.has(item.old!) : docs.get(file)!.has(item.now)));
    const kept: string[] = [];
    for (const item of standing) {
      const line = changedLine(item);
      if ((file !== MEMORY_FILE && !NEWS_SECTIONS.has(item.section)) || line.length > left) continue;
      kept.push(line);
      left -= line.length;
    }
    if (kept.length > 0) out.push("", `## What changed in ${file}`, ...kept);
    if (kept.length < standing.length) again.push(file);
  }
  return again.length > 0 ? [...out, "", CREW_MESSAGES.memoryNewsFiles(again)] : out;
}

function changedRecent(before: string | null, after: string): string[] {
  const lines = (text: string) => new MemoryDoc(text).items().map((item) => item.text);
  const now = lines(after);
  const had = lines(before ?? "");
  const fresh = now.filter((line) => !had.includes(line));
  const gone = had.filter((line) => !now.includes(line));
  if (had.length === 0 || fresh.length === now.length) return now.length === 0 && had.length === 0 && before !== null ? [] : ["", `## ${RECENT_FILE} as it is now`, ...(now.length > 0 ? now.map((line) => `- ${line}`) : ["(empty)"])];
  if (fresh.length === 0 && gone.length === 0) return [];
  return ["", `## What changed in ${RECENT_FILE}`, ...fresh.map((line) => `- new: ${line}`), ...gone.map((line) => `- removed: ${quoted(line)}`), CREW_MESSAGES.memoryNewsSame(now.length - fresh.length)];
}
