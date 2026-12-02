import { execFileSync } from "node:child_process";

const GIT_TIMEOUT_MS = 2_000;

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: GIT_TIMEOUT_MS }).trim();
}

export function withoutCredentials(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]+@/i, "$1");
}

export function repositoryNow(root: string): string {
  let branch: string;
  let remotes: string;
  try {
    branch = git(root, ["branch", "--show-current"]);
    remotes = git(root, ["remote", "-v"]);
  } catch {
    return "(not a git repository)";
  }
  const fetch = new Map<string, string>();
  for (const line of remotes.split("\n")) {
    const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
    if (match && !fetch.has(match[1]!)) fetch.set(match[1]!, withoutCredentials(match[2]!));
  }
  const parts = [branch ? `branch ${branch}` : "detached HEAD"];
  if (fetch.size === 0) parts.push("no remote");
  for (const [name, url] of fetch) parts.push(`${name} ${url}`);
  return parts.join(" · ");
}
