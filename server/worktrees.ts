import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

export type WorktreeOutcome = { removed: true } | { removed: false; reason: string };

export type CloseWorktree = (input: { projectRoot: string; path: string; bases: string[] }) => Promise<WorktreeOutcome>;

function git(cwd: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    execFile("git", ["-C", cwd, ...args], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : 1) : 0;
      done({ code, out: String(stdout), err: String(stderr || (error ? error.message : "")).trim() });
    });
  });
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export const closeWorktree: CloseWorktree = async ({ projectRoot, path, bases }) => {
  const target = real(path);
  if (target === real(projectRoot)) return { removed: false, reason: "it runs in the project folder itself, not in a worktree" };
  const list = await git(projectRoot, ["worktree", "list", "--porcelain"]);
  if (list.code !== 0) return { removed: false, reason: `git worktree list failed: ${list.err.split("\n")[0]}` };
  const entries = list.out.split("\n\n").map((block) => block.split("\n").find((line) => line.startsWith("worktree "))?.slice("worktree ".length) ?? "");
  const index = entries.findIndex((entry) => entry && real(entry) === target);
  if (index < 0) return { removed: false, reason: `it is not a worktree of ${projectRoot}` };
  if (index === 0) return { removed: false, reason: "it is the main worktree of the project" };
  const status = await git(target, ["status", "--porcelain"]);
  if (status.code !== 0) return { removed: false, reason: `git status failed: ${status.err.split("\n")[0]}` };
  const changes = status.out.split("\n").filter((line) => line.trim() !== "").length;
  if (changes > 0) return { removed: false, reason: `${plural(changes, "uncommitted change")} (git status in the worktree)` };
  const head = await git(target, ["rev-parse", "HEAD"]);
  if (head.code !== 0) return { removed: false, reason: `git rev-parse HEAD failed: ${head.err.split("\n")[0]}` };
  const commit = head.out.trim();
  const refs = [...new Set(bases.map((base) => base.trim()).filter(Boolean))];
  if (refs.length === 0) return { removed: false, reason: "no base branch to check it against" };
  let merged = false;
  for (const ref of refs) {
    if ((await git(projectRoot, ["merge-base", "--is-ancestor", commit, ref])).code === 0) {
      merged = true;
      break;
    }
  }
  if (!merged) {
    const ahead = await git(projectRoot, ["rev-list", "--count", `${refs[0]}..${commit}`]);
    const count = ahead.code === 0 ? Number(ahead.out.trim()) : NaN;
    return { removed: false, reason: `${Number.isFinite(count) ? plural(count, "commit") : "commits"} not in ${refs.join(" or ")}` };
  }
  const removed = await git(projectRoot, ["worktree", "remove", "--", target]);
  if (removed.code !== 0) return { removed: false, reason: `git worktree remove failed: ${removed.err.split("\n")[0]}` };
  return { removed: true };
};
