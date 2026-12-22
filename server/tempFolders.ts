import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { lstat, readdir, readlink, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { errorText } from "./errors.ts";
import type { Store } from "./store.ts";
import { isTerminal, type T3 } from "./t3/types.ts";

export const TEMP_KEEP_MS = 3 * 24 * 60 * 60 * 1000;
export const TEMP_NAME_MAX = 200;

export type Leftover = { threadId: string; agentId: string; worktree: string; name: string; folder: string };

export type TempFoldersDeps = { store: Store; t3: T3; clock: () => Date; root: string | null; projectRoots(): string[] };

export function claudeTempRoot(env: NodeJS.ProcessEnv = process.env): string | null {
  const uid = process.getuid?.();
  const base = env.CLAUDE_CODE_TMPDIR || tmpdir();
  return uid === undefined || !isAbsolute(base) ? null : join(base, `claude-${uid}`);
}

export function tempFolderName(path: string): string | null {
  if (!isAbsolute(path) || resolve(path) !== path) return null;
  const name = path.replace(/[^a-zA-Z0-9]/g, "-");
  return name.length > TEMP_NAME_MAX ? null : name;
}

function missing(error: unknown): boolean {
  return (error as { code?: unknown }).code === "ENOENT";
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

async function ownFolder(path: string): Promise<boolean> {
  const info = await lstat(path);
  return info.isDirectory() && info.uid === process.getuid?.();
}

async function measure(folder: string): Promise<{ bytes: number; reason: string | null }> {
  const top = await lstat(folder);
  const linked = new Set<number>();
  const folders = [folder];
  let bytes = top.blocks * 512;
  for (let dir = folders.pop(); dir !== undefined; dir = folders.pop()) {
    for (const entry of await readdir(dir)) {
      const path = join(dir, entry);
      const info = await lstat(path);
      if (info.dev !== top.dev) return { bytes, reason: `another file system is mounted in it (${path})` };
      if (info.isDirectory()) {
        if (info.uid !== top.uid) return { bytes, reason: `it holds a folder of another user (${path})` };
        folders.push(path);
      } else if (info.nlink > 1) {
        if (linked.has(info.ino)) continue;
        linked.add(info.ino);
      }
      bytes += info.blocks * 512;
    }
  }
  return { bytes, reason: null };
}

function processText(pid: string): string[] {
  const at = `/proc/${pid}`;
  const quiet = <T>(read: () => T, none: T): T => {
    try {
      return read();
    } catch {
      return none;
    }
  };
  const fds = quiet(() => readdirSync(`${at}/fd`), []);
  return [
    ...["cwd", "root", "exe", ...fds.map((fd) => `fd/${fd}`)].map((name) => quiet(() => readlinkSync(`${at}/${name}`), "")),
    ...["cmdline", "environ", "maps", "mountinfo"].map((name) => quiet(() => readFileSync(`${at}/${name}`, "utf8"), "")),
  ];
}

export async function processUsing(marks: string[]): Promise<number | null> {
  await readlink("/proc/self/cwd");
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    if (processText(pid).some((text) => marks.some((mark) => text.includes(mark)))) return Number(pid);
    await setImmediate();
  }
  return null;
}

export class TempFolders {
  private readonly deps: TempFoldersDeps;
  private readonly told = new Map<string, string>();
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(deps: TempFoldersDeps) {
    this.deps = deps;
  }

  kick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.running ??= this.pass()
      .catch((error) => this.deps.store.addEvent("temp-folders-failed", null, { error: errorText(error) }))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.running;
  }

  async leftovers(): Promise<Leftover[]> {
    const root = await this.root();
    if (root === null) return [];
    const before = new Date(this.deps.clock().getTime() - TEMP_KEEP_MS).toISOString();
    const found: Leftover[] = [];
    for (const { threadId, agentId, path } of this.deps.store.removedWorktrees(before)) {
      const parent = await realpath(dirname(path)).catch(() => dirname(path));
      const worktree = join(parent, basename(path));
      const name = tempFolderName(worktree);
      if (name === null) continue;
      const folder = join(root, name);
      if (await exists(folder)) found.push({ threadId, agentId, worktree, name, folder });
    }
    return found;
  }

  async check(item: Leftover): Promise<{ bytes: number; reason: string | null }> {
    let bytes = 0;
    try {
      const early = await this.refusal(item);
      if (early !== null) return { bytes, reason: early };
      const measured = await measure(item.folder);
      bytes = measured.bytes;
      if (measured.reason !== null) return measured;
      const pid = await processUsing([item.name, item.worktree]);
      if (pid !== null) return { bytes, reason: `process ${pid} uses it` };
      return { bytes, reason: await this.refusal(item) };
    } catch (error) {
      return { bytes, reason: `it could not be checked: ${errorText(error)}` };
    }
  }

  private async root(): Promise<string | null> {
    if (this.deps.root === null) return null;
    try {
      return (await ownFolder(this.deps.root)) ? await realpath(this.deps.root) : null;
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
  }

  private async refusal(item: Leftover): Promise<string | null> {
    const { store, t3 } = this.deps;
    if (await exists(item.worktree)) return "its worktree exists again";
    if (!(await ownFolder(item.folder))) return "it is not a folder of this user";
    if ((await realpath(item.folder)) !== item.folder || dirname(item.folder) !== (await this.root())) return "it is not directly inside the temp folder";
    const sub = store.sub(item.threadId);
    if (!sub || !sub.worktree_removed_at || (sub.state !== "done" && sub.state !== "stopped")) return "its sub-agent is not closed";
    if ([sub.project_root, ...this.deps.projectRoots()].some((path) => tempFolderName(resolve(path)) === item.name)) return "it belongs to a project folder";
    if (!t3.workFolders) return "T3 cannot tell which threads work there";
    const threads = [item.threadId];
    for (const thread of t3.workFolders()) {
      if (thread.threadId === item.threadId || tempFolderName(resolve(thread.path)) !== item.name) continue;
      if (!thread.parents.includes(item.threadId)) return `T3 thread ${thread.threadId} works in the same folder`;
      threads.push(thread.threadId);
    }
    for (const threadId of threads) {
      const run = t3.latestRun(threadId);
      if (run && !isTerminal(run.status)) return `T3 thread ${threadId} is still running`;
    }
    return null;
  }

  private tell(kind: string, item: Leftover, detail: { reason: string } | { error: string }): void {
    const text = JSON.stringify([kind, detail]);
    if (this.told.get(item.folder) === text) return;
    this.told.set(item.folder, text);
    this.deps.store.addEvent(kind, item.agentId, { threadId: item.threadId, path: item.folder, ...detail });
  }

  private async pass(): Promise<void> {
    for (const item of await this.leftovers()) {
      if (this.stopped) return;
      const { bytes, reason } = await this.check(item);
      if (this.stopped) return;
      if (reason !== null) {
        this.tell("temp-folder-kept", item, { reason });
        continue;
      }
      try {
        await rm(item.folder, { recursive: true });
      } catch (error) {
        this.tell("temp-folder-remove-failed", item, { error: errorText(error) });
        continue;
      }
      this.told.delete(item.folder);
      this.deps.store.addEvent("temp-folder-removed", item.agentId, { threadId: item.threadId, path: item.folder, worktree: item.worktree, bytes });
    }
  }
}
