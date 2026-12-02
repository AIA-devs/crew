import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { errorText } from "./errors.ts";

export type PullRequest = {
  repo: string;
  number: number;
  title: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  review: "approved" | "changes_requested" | "review_required" | null;
  checks: "passing" | "failing" | "running" | null;
  conflicts: boolean;
};

export type OwnedPullRequest = { agentId: string | null; pr: PullRequest };

export const DEFAULT_PR_QUERY = "is:pr is:open draft:false archived:false author:@me";
export const PR_LIMIT = 50;
export const PR_TIMEOUT_MS = 20_000;
export const PR_REFRESH_MIN_MS = 30_000;
export const PR_SUBDIRS_MAX = 40;

const GRAPHQL = `query($q: String!, $n: Int!) {
  search(query: $q, type: ISSUE, first: $n) {
    nodes {
      ... on PullRequest {
        number title url isDraft createdAt updatedAt reviewDecision mergeable
        repository { nameWithOwner }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`;

const REVIEW: Record<string, PullRequest["review"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", REVIEW_REQUIRED: "review_required" };
const CHECKS: Record<string, PullRequest["checks"]> = { SUCCESS: "passing", FAILURE: "failing", ERROR: "failing", PENDING: "running", EXPECTED: "running" };

export function parsePullRequests(json: unknown): PullRequest[] {
  const nodes = (json as { data?: { search?: { nodes?: unknown[] } } })?.data?.search?.nodes;
  if (!Array.isArray(nodes)) throw new Error("unexpected GitHub answer");
  const out: PullRequest[] = [];
  for (const raw of nodes) {
    const node = raw as Record<string, any>;
    if (!node || typeof node.number !== "number" || typeof node.url !== "string" || node.isDraft === true) continue;
    const repo = typeof node.repository?.nameWithOwner === "string" ? node.repository.nameWithOwner : "";
    if (!repo) continue;
    const rollup = node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
    out.push({
      repo,
      number: node.number,
      title: typeof node.title === "string" ? node.title : "",
      url: node.url,
      createdAt: String(node.createdAt ?? ""),
      updatedAt: String(node.updatedAt ?? node.createdAt ?? ""),
      review: REVIEW[String(node.reviewDecision)] ?? null,
      checks: CHECKS[String(rollup)] ?? null,
      conflicts: node.mergeable === "CONFLICTING",
    });
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.repo.localeCompare(b.repo) || a.number - b.number);
}

export function githubRepo(url: string): string | null {
  const match = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::\d+)?\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

export function remoteRepos(remoteV: string): string[] {
  const out: string[] = [];
  for (const line of remoteV.split("\n")) {
    const match = /^\S+\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
    const repo = match ? githubRepo(match[1]!) : null;
    if (repo && !out.includes(repo)) out.push(repo);
  }
  return out;
}

export type Runner = (cmd: string, args: string[], opts: { cwd?: string; timeoutMs: number }) => Promise<string>;

export const execRunner: Runner = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd: opts.cwd, timeout: opts.timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).trim().split("\n")[0] || "failed"));
      else resolve(stdout);
    });
  });

export async function subdirectories(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => join(root, entry.name))
    .sort();
}

export type PullRequestsDeps = {
  query: string | null;
  pollMs: number;
  agents(): { id: string; projectRoot: string }[];
  onChange(): void;
  log(kind: string, detail: unknown): void;
  run?: Runner;
  subdirs?(root: string): Promise<string[]>;
  now?(): number;
};

export class PullRequests {
  private readonly deps: PullRequestsDeps;
  private items: OwnedPullRequest[] = [];
  private json = "[]";
  private running: Promise<void> | null = null;
  private lastAt = Number.NEGATIVE_INFINITY;
  private lastError: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: PullRequestsDeps) {
    this.deps = deps;
  }

  get enabled(): boolean {
    return this.deps.query !== null;
  }

  list(): OwnedPullRequest[] {
    return this.items;
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), this.deps.pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  refresh(): Promise<void> | null {
    if (!this.enabled) return null;
    if (this.running) return this.running;
    if (this.now() - this.lastAt < PR_REFRESH_MIN_MS) return null;
    return this.check();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  check(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    if (this.running) return this.running;
    this.lastAt = this.now();
    this.running = this.fetch().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async remotesOf(root: string): Promise<string[]> {
    const run = this.deps.run ?? execRunner;
    try {
      return remoteRepos(await run("git", ["-C", root, "remote", "-v"], { timeoutMs: 2_000 }));
    } catch {
      return [];
    }
  }

  private async owners(): Promise<Map<string, string>> {
    const owners = new Map<string, string>();
    for (const agent of this.deps.agents()) {
      let repos = await this.remotesOf(agent.projectRoot);
      if (repos.length === 0) {
        let dirs: string[] = [];
        try {
          dirs = await (this.deps.subdirs ?? subdirectories)(agent.projectRoot);
        } catch {}
        for (const dir of dirs.slice(0, PR_SUBDIRS_MAX)) repos = [...repos, ...(await this.remotesOf(dir))];
      }
      for (const repo of repos) if (!owners.has(repo)) owners.set(repo, agent.id);
    }
    return owners;
  }

  private async fetch(): Promise<void> {
    const run = this.deps.run ?? execRunner;
    let prs: PullRequest[];
    try {
      const out = await run("gh", ["api", "graphql", "-f", `query=${GRAPHQL}`, "-f", `q=${this.deps.query}`, "-F", `n=${PR_LIMIT}`], { timeoutMs: PR_TIMEOUT_MS });
      prs = parsePullRequests(JSON.parse(out));
    } catch (error) {
      const message = errorText(error).slice(0, 300);
      if (message !== this.lastError) this.deps.log("prs-error", { error: message });
      this.lastError = message;
      return;
    }
    if (this.lastError !== null) this.deps.log("prs-ok", { count: prs.length });
    this.lastError = null;
    const owners = await this.owners();
    const items = prs.map((pr) => ({ agentId: owners.get(pr.repo.toLowerCase()) ?? null, pr }));
    const json = JSON.stringify(items);
    if (json === this.json) return;
    this.json = json;
    this.items = items;
    this.deps.onChange();
  }
}
