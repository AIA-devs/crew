import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

const CHERRY_TIMEOUT_MS = 20_000;

export type WorktreeOutcome = { removed: true } | { removed: false; reason: string; onlyUnmerged?: true };

export type CloseWorktree = (input: { projectRoot: string; path: string; bases: string[]; unmerged?: boolean }) => Promise<WorktreeOutcome>;

export function git(cwd: string, args: string[], timeout = 60_000, env?: NodeJS.ProcessEnv): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    execFile("git", ["-C", cwd, ...args], { timeout, maxBuffer: 16 * 1024 * 1024, env }, (error, stdout, stderr) => {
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

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

async function notIn(projectRoot: string, commit: string, refs: string[]): Promise<string | null> {
  if (refs.length === 0) return "no base branch to check it against";
  const checked: string[] = [];
  const failures: string[] = [];
  let missing: string[] = [];
  for (const ref of refs) {
    const cherry = await git(projectRoot, ["cherry", ref, commit], CHERRY_TIMEOUT_MS);
    if (cherry.code !== 0) {
      failures.push(`git cherry ${ref} failed: ${cherry.err.split("\n")[0]}`);
      continue;
    }
    const absent = cherry.out.split("\n").filter((line) => line !== "" && !line.startsWith("- "));
    missing = checked.length === 0 ? absent : missing.filter((line) => absent.includes(line));
    checked.push(ref);
  }
  if (checked.length === 0) return failures.join("; ");
  const where = checked.join(" or ");
  if (missing.length > 0) return [`${plural(missing.length, "commit")} not in ${where}`, ...failures].join("; ");
  const merges = await git(projectRoot, ["rev-list", "--count", "--min-parents=2", commit, "--not", ...checked]);
  if (merges.code !== 0) return `git rev-list failed: ${merges.err.split("\n")[0]}`;
  const count = merges.out.trim();
  if (count !== "0") return `${plural(Number(count), "merge commit")} not in ${where}, which may hold changes of ${count === "1" ? "its" : "their"} own (a resolved conflict); the other commits are there`;
  const branches = await git(projectRoot, ["for-each-ref", "--count=1", "--contains", commit, "refs/heads"]);
  if (branches.code !== 0) return `git for-each-ref failed: ${branches.err.split("\n")[0]}`;
  if (branches.out.trim() === "") return `its commits are in ${where} only under other hashes, and no branch holds the originals`;
  return null;
}

export const closeWorktree: CloseWorktree = async ({ projectRoot, path, bases, unmerged }) => {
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
  let merged = false;
  for (const ref of refs) {
    if ((await git(projectRoot, ["merge-base", "--is-ancestor", commit, ref])).code === 0) {
      merged = true;
      break;
    }
  }
  if (!merged) {
    const loose = await git(projectRoot, ["rev-list", "--count", commit, "--not", "--branches"]);
    const count = loose.code === 0 ? Number(loose.out) : null;
    if (!unmerged) {
      const reason = await notIn(projectRoot, commit, refs);
      if (reason) return { removed: false, reason, ...(count === 0 ? { onlyUnmerged: true } : {}) };
    } else if (count !== 0) {
      return { removed: false, reason: count === null ? `git rev-list failed: ${loose.err.split("\n")[0]}` : `${plural(count, "commit")} on no branch, which would be lost (git branch <name> in the worktree keeps ${count === 1 ? "it" : "them"})` };
    }
  }
  const removed = await git(projectRoot, ["worktree", "remove", "--", target]);
  if (removed.code !== 0) return { removed: false, reason: `git worktree remove failed: ${removed.err.split("\n")[0]}` };
  return { removed: true };
};
