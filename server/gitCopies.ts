import { realpath } from "node:fs/promises";
import { relative, sep } from "node:path";
import { git, plural } from "./worktrees.ts";

export type GitCopy = { path: string; gitDir: string; bare: boolean; linked: boolean };
export type LinkedWorktree = { repository: string; path: string };
export type GitLimits = { copyMs: number; folderMs: number };

export const GIT_LIMITS: GitLimits = { copyMs: 10_000, folderMs: 45_000 };

const LISTED = 5;
const WHY_CHARS = 200;
const FROM_ELSEWHERE = /^(clone|checkout|reset|branch|fetch|initial pull)\b|: Fast-forward$/i;

function gitEnv(filters: string[]): NodeJS.ProcessEnv {
  const config = [
    ["core.fsmonitor", "false"],
    ["core.hooksPath", "/dev/null"],
    ...filters.flatMap((name) => [
      [`filter.${name}.clean`, ""],
      [`filter.${name}.smudge`, ""],
      [`filter.${name}.process`, ""],
      [`filter.${name}.required`, "false"],
    ]),
  ];
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: "none",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: String(config.length),
    ...Object.fromEntries(config.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value]])),
  };
}

function lines(text: string): string[] {
  return text.split("\n").filter(Boolean);
}

async function inspect(copy: GitCopy, folder: string, judged: Set<string>, until: number): Promise<{ unsaved: string[]; repository: string | null }> {
  const at = [`--git-dir=${copy.gitDir}`, ...(copy.bare ? [] : [`--work-tree=${copy.path}`])];
  let env = gitEnv([]);
  const run = async (args: string[], allowed = [0]): Promise<string> => {
    const left = until - Date.now();
    const result = left > 0 ? await git(folder, [...at, ...args], left, env) : null;
    if (result === null || (result.code !== 0 && Date.now() >= until)) throw new Error("not finished in time");
    if (!allowed.includes(result.code)) throw new Error(result.err.split("\n")[0]!.slice(0, WHY_CHARS) || `git ${args[0]} failed`);
    return result.out;
  };
  const settings = (await run(["config", "--list", "--name-only", "-z"])).split("\0");
  env = gitEnv([...new Set(settings.flatMap((name) => /^filter\.(.+)\.[^.]+$/s.exec(name)?.[1] ?? []))]);
  const common = await realpath((await run(["rev-parse", "--path-format=absolute", "--git-common-dir"])).replace(/\n$/, ""));
  const inside = common.startsWith(folder + sep);
  const unsaved: string[] = [];
  if (!copy.bare) {
    const changes = (await run(["status", "--porcelain", "-z", "--no-renames", "--untracked-files=normal", "--ignore-submodules=dirty"])).split("\0").filter(Boolean);
    const neverCheckedOut = changes.length > 0 && changes.every((line) => line.startsWith("D ")) && (await run(["ls-files", "-z"])) === "";
    if (changes.length > 0 && !neverCheckedOut) unsaved.push(plural(changes.length, "uncommitted change"));
  }
  if (!inside) {
    if ((await run(["symbolic-ref", "-q", "HEAD"], [0, 1])) === "") {
      const count = Number(await run(["rev-list", "--count", "HEAD", "--not", "--branches", "--remotes", "--tags"]));
      if (count > 0) unsaved.push(`${plural(count, "commit")} on no branch`);
    }
  } else if (!judged.has(common)) {
    judged.add(common);
    const local = lines(await run(["rev-list", "--all", "--not", "--remotes"]));
    if (local.length > 0) {
      const untagged = new Set(lines(await run(["rev-list", "--all", "--not", "--remotes", "--tags"])));
      const log = lines(await run(["log", "--walk-reflogs", "--all", "--no-show-signature", "--no-patch", "--format=%H %gs"]));
      const madeHere = new Set<string>();
      for (const line of log) {
        const commit = line.slice(0, line.indexOf(" "));
        const how = line.slice(commit.length + 1);
        if (how === "" ? untagged.has(commit) : !FROM_ELSEWHERE.test(how)) madeHere.add(commit);
      }
      const count = log.length === 0 ? local.length : local.filter((commit) => madeHere.has(commit)).length;
      if (count > 0) unsaved.push(`${count} ${count === 1 ? "commit or stash" : "commits or stashes"} in no remote branch`);
    }
  }
  return { unsaved, repository: inside ? null : common };
}

function listed(items: string[]): string {
  return items.length > LISTED ? `${items.slice(0, LISTED).join(", ")} and ${items.length - LISTED} more` : items.join(", ");
}

export async function unsavedGit(folder: string, copies: GitCopy[], limits = GIT_LIMITS, until = Date.now() + limits.folderMs): Promise<{ reason: string | null; worktrees: LinkedWorktree[] }> {
  const judged = new Set<string>();
  const unsaved: string[] = [];
  const unchecked: string[] = [];
  const worktrees: LinkedWorktree[] = [];
  for (const copy of copies.toSorted((a, b) => Number(a.linked) - Number(b.linked))) {
    const name = relative(folder, copy.path) || ".";
    try {
      const found = await inspect(copy, folder, judged, Math.min(until, Date.now() + limits.copyMs));
      if (found.unsaved.length > 0) unsaved.push(`${name} (${found.unsaved.join(", ")})`);
      if (found.repository !== null && copy.linked) worktrees.push({ repository: found.repository, path: copy.path });
    } catch (error) {
      unchecked.push(`${name} (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  const parts = [
    ...(unsaved.length > 0 ? [`git work in it is saved nowhere else: ${listed(unsaved)}`] : []),
    ...(unchecked.length > 0 ? [`git work in it could not be checked: ${listed(unchecked)}`] : []),
  ];
  return { reason: parts.length > 0 ? parts.join("; ") : null, worktrees };
}

export async function forgetWorktrees(worktrees: LinkedWorktree[]): Promise<void> {
  for (const { repository, path } of worktrees) await git(repository, [`--git-dir=${repository}`, "worktree", "remove", "--", path], GIT_LIMITS.copyMs, gitEnv([]));
}
