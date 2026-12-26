import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { lstat, readdir, readlink, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { errorText } from "./errors.ts";
import { forgetWorktrees, GIT_LIMITS, type GitCopy, type LinkedWorktree, unsavedGit } from "./gitCopies.ts";
import type { Store, SubRow } from "./store.ts";
import { isTerminal, type T3 } from "./t3/types.ts";

export const TEMP_KEEP_MS = 3 * 24 * 60 * 60 * 1000;
export const TEMP_NAME_MAX = 200;

export type Leftover = { threadId: string; agentId: string; worktree: string; name: string; folder: string };

type Checked = { bytes: number; reason: string | null; unsaved: boolean; worktrees: LinkedWorktree[] };

export type TempFoldersDeps = { store: Store; t3: T3; clock: () => Date; root: string | null; projectRoots(): string[]; stamp(at: Date): string };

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

async function measure(folder: string, until = Number.POSITIVE_INFINITY): Promise<{ bytes: number; reason: string | null; copies: GitCopy[] }> {
  const top = await lstat(folder);
  const linked = new Set<number>();
  const copies: GitCopy[] = [];
  const folders: { dir: string; within: "none" | "tree" | "git" }[] = [{ dir: folder, within: "none" }];
  let bytes = top.blocks * 512;
  for (let place = folders.pop(); place !== undefined; place = folders.pop()) {
    if (Date.now() > until) return { bytes, reason: "it was not looked through in time", copies };
    const { dir } = place;
    let { within } = place;
    const entries = await readdir(dir);
    if (within === "none" && !entries.includes(".git") && ["HEAD", "objects", "refs"].every((name) => entries.includes(name))) {
      copies.push({ path: dir, gitDir: dir, bare: true, linked: false });
      within = "git";
    }
    if (within === "none" && entries.includes(".git")) within = "tree";
    const infos = await Promise.all(entries.map((entry) => lstat(join(dir, entry))));
    for (const [index, entry] of entries.entries()) {
      const path = join(dir, entry);
      const info = infos[index]!;
      if (info.dev !== top.dev) return { bytes, reason: `another file system is mounted in it (${path})`, copies };
      const git = entry === ".git" && within !== "git";
      if (git) copies.push({ path: dir, gitDir: path, bare: false, linked: !info.isDirectory() });
      if (info.isDirectory()) {
        if (info.uid !== top.uid) return { bytes, reason: `it holds a folder of another user (${path})`, copies };
        folders.push({ dir: path, within: git ? "git" : within });
      } else if (info.nlink > 1) {
        if (linked.has(info.ino)) continue;
        linked.add(info.ino);
      }
      bytes += info.blocks * 512;
    }
  }
  return { bytes, reason: null, copies };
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
      const item = await this.leftover(root, threadId, agentId, path);
      if (item !== null) found.push(item);
    }
    return found;
  }

  async check(item: Leftover, until?: number): Promise<Checked> {
    const checked: Checked = { bytes: 0, reason: null, unsaved: false, worktrees: [] };
    try {
      const early = await this.refusal(item);
      if (early !== null) return { ...checked, reason: early };
      const { bytes, reason, copies } = await measure(item.folder, until);
      checked.bytes = bytes;
      if (reason !== null) return { ...checked, reason };
      const pid = await processUsing([item.name, item.worktree]);
      if (pid !== null) return { ...checked, reason: `process ${pid} uses it` };
      const git = await unsavedGit(item.folder, copies, GIT_LIMITS, until);
      if (git.reason !== null) return { ...checked, reason: git.reason, unsaved: true };
      return { ...checked, reason: await this.refusal(item), worktrees: git.worktrees };
    } catch (error) {
      return { ...checked, reason: `it could not be checked: ${errorText(error)}` };
    }
  }

  async fate(sub: SubRow): Promise<string | null> {
    if (sub.linked || sub.bg || !sub.branch || (sub.state !== "done" && sub.state !== "stopped")) return null;
    const { store, t3, clock, stamp } = this.deps;
    let item: Leftover | null = null;
    try {
      const root = await this.root();
      const path = sub.worktree_removed_at ? store.removedWorktrees(sub.worktree_removed_at).find((removed) => removed.threadId === sub.thread_id)?.path : t3.thread(sub.thread_id)?.worktreePath;
      if (root !== null && path) item = await this.leftover(root, sub.thread_id, sub.agent_id, path);
    } catch {}
    if (item === null) return null;
    if (!sub.worktree_removed_at) return `temporary folder stays until three days after the worktree is removed: ${item.folder}`;
    const due = new Date(Date.parse(sub.worktree_removed_at) + TEMP_KEEP_MS);
    const overdue = due.getTime() <= clock().getTime();
    const { reason, unsaved } = await (overdue ? this.check(item, Date.now() + GIT_LIMITS.folderMs) : this.unsaved(item, Date.now() + GIT_LIMITS.folderMs));
    if (reason === null) return `temporary folder goes by itself ${overdue ? "within the hour" : `after ${stamp(due)}`}: ${item.folder}`;
    const next = unsaved ? "Save or drop it soon: the system may clear its temp folder. Then Crew removes the folder by itself." : "Crew looks at it again before it removes it.";
    return `temporary folder stays: ${item.folder}: ${reason}. ${next}`;
  }

  private async unsaved(item: Leftover, until: number): Promise<{ reason: string | null; unsaved: boolean }> {
    try {
      const { reason, copies } = await measure(item.folder, until);
      if (reason !== null) return { reason, unsaved: false };
      const git = await unsavedGit(item.folder, copies, GIT_LIMITS, until);
      return { reason: git.reason, unsaved: git.reason !== null };
    } catch (error) {
      return { reason: `it could not be checked: ${errorText(error)}`, unsaved: false };
    }
  }

  private async leftover(root: string, threadId: string, agentId: string, path: string): Promise<Leftover | null> {
    const parent = await realpath(dirname(path)).catch(() => dirname(path));
    const worktree = join(parent, basename(path));
    const name = tempFolderName(worktree);
    if (name === null) return null;
    const folder = join(root, name);
    return (await exists(folder)) ? { threadId, agentId, worktree, name, folder } : null;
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
      const { bytes, reason, worktrees } = await this.check(item);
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
      await forgetWorktrees(worktrees);
      this.told.delete(item.folder);
      this.deps.store.addEvent("temp-folder-removed", item.agentId, { threadId: item.threadId, path: item.folder, worktree: item.worktree, bytes });
    }
  }
}
