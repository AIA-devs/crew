import { linkSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { getPriority, homedir, setPriority } from "node:os";
import { join } from "node:path";

export type Holder = { pid: number; at: number; cwd: string };

export type SlotOptions = {
  dir: string;
  max: number;
  staleMs: number;
  pid: number;
  cwd: string;
  now: () => number;
  alive: (pid: number) => boolean;
};

export const SLOT_ENV = "CREW_E2E_SLOT";
export const DEFAULT_MAX = 1;
export const NICE = 10;
export const POLL_MS = 2_000;
export const REPORT_EVERY_MS = 60_000;

export function slotsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CREW_E2E_SLOTS || join(homedir(), ".cache", "crew-e2e-slots");
}

export function slotsMax(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.CREW_E2E_MAX);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX;
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function threadIds(): number[] {
  try {
    return readdirSync("/proc/self/task").map(Number);
  } catch {
    return [process.pid];
  }
}

export function lowerPriority(ids = threadIds(), set = setPriority): void {
  for (const id of ids) {
    try {
      if (getPriority(id) < NICE) set(id, NICE);
    } catch {}
  }
}

function readRaw(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function parseHolder(raw: string | null): Holder | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Holder>;
    if (typeof parsed.pid !== "number" || typeof parsed.at !== "number") return null;
    return { pid: parsed.pid, at: parsed.at, cwd: String(parsed.cwd ?? "") };
  } catch {
    return null;
  }
}

function linked(draft: string, path: string): boolean {
  try {
    linkSync(draft, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

export function tryTake(opts: SlotOptions): { path: string } | { busy: Holder[] } {
  mkdirSync(opts.dir, { recursive: true });
  const draft = join(opts.dir, `.draft-${opts.pid}`);
  writeFileSync(draft, JSON.stringify({ pid: opts.pid, at: opts.now(), cwd: opts.cwd } satisfies Holder));
  const busy: Holder[] = [];
  try {
    for (let index = 0; index < opts.max; index += 1) {
      const path = join(opts.dir, `slot-${index}`);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (linked(draft, path)) return { path };
        const raw = readRaw(path);
        if (raw === null) continue;
        const holder = parseHolder(raw);
        if (holder && opts.alive(holder.pid) && opts.now() - holder.at < opts.staleMs) {
          busy.push(holder);
          break;
        }
        if (readRaw(path) !== raw) continue;
        try {
          unlinkSync(path);
        } catch {}
      }
    }
    return { busy };
  } finally {
    try {
      unlinkSync(draft);
    } catch {}
  }
}

export function release(path: string, pid: number): void {
  if (parseHolder(readRaw(path))?.pid !== pid) return;
  try {
    unlinkSync(path);
  } catch {}
}

function holders(list: Holder[]): string {
  return list.map((holder) => `pid ${holder.pid} since ${new Date(holder.at).toTimeString().slice(0, 8)} in ${holder.cwd}`).join("; ");
}

export async function takeSlot(opts: SlotOptions, log: (line: string) => void, sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))): Promise<string> {
  let reported = -Infinity;
  for (;;) {
    const result = tryTake(opts);
    if ("path" in result) return result.path;
    if (opts.now() - reported >= REPORT_EVERY_MS) {
      const slots = opts.max === 1 ? "the only e2e slot of this server is busy" : `all ${opts.max} e2e slots of this server are busy`;
      log(`e2e: ${slots} (${holders(result.busy)}); waiting for one to free up.`);
      reported = opts.now();
    }
    await sleep(POLL_MS);
  }
}

export async function holdSlot(staleMs: number): Promise<void> {
  if (process.env[SLOT_ENV]) return;
  const opts: SlotOptions = { dir: slotsDir(), max: slotsMax(), staleMs, pid: process.pid, cwd: process.cwd(), now: Date.now, alive: pidAlive };
  const path = await takeSlot(opts, (line) => console.error(line));
  process.env[SLOT_ENV] = path;
  process.on("exit", () => release(path, opts.pid));
}
