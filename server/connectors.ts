import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export const CONNECTORS = ["Claude Docs", "Figma", "Google Drive", "Linear", "Microsoft Learn", "Notion", "S&P Global", "Slack"];
const PREFIX = "claude.ai ";
const LOCAL = join(".claude", "settings.local.json");

type Entry = { serverName?: unknown };

function managed(entry: unknown): boolean {
  const name = (entry as Entry | null)?.serverName;
  return typeof name === "string" && name.startsWith(PREFIX);
}

export function withConnectors(current: Record<string, unknown>, keep: string[] | undefined): Record<string, unknown> {
  const denied: unknown[] = Array.isArray(current.deniedMcpServers) ? current.deniedMcpServers : [];
  const others = denied.filter((entry) => !managed(entry));
  const wanted = keep === undefined ? [] : CONNECTORS.filter((name) => !keep.some((kept) => kept.trim().toLowerCase() === name.toLowerCase())).map((name) => ({ serverName: `${PREFIX}${name}` }));
  const next: Record<string, unknown> = { ...current };
  const list = [...others, ...wanted];
  if (list.length > 0) next.deniedMcpServers = list;
  else delete next.deniedMcpServers;
  return next;
}

function excludeFromGit(projectRoot: string): void {
  let common: string;
  try {
    common = execFileSync("git", ["-C", projectRoot, "rev-parse", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return;
  }
  const dir = isAbsolute(common) ? common : join(projectRoot, common);
  const exclude = join(dir, "info", "exclude");
  const line = "/.claude/settings.local.json";
  const existing = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (existing.split("\n").some((row) => row.trim() === line)) return;
  mkdirSync(join(dir, "info"), { recursive: true });
  appendFileSync(exclude, `${existing && !existing.endsWith("\n") ? "\n" : ""}${line}\n`);
}

export function applyConnectors(projectRoot: string, keep: string[] | undefined): "written" | "unchanged" {
  const path = join(projectRoot, LOCAL);
  const exists = existsSync(path);
  if (!exists && keep === undefined) return "unchanged";
  const current = exists ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {};
  const next = withConnectors(current, keep);
  if (JSON.stringify(next) === JSON.stringify(current)) return "unchanged";
  if (!exists) {
    mkdirSync(join(projectRoot, ".claude"), { recursive: true });
    excludeFromGit(projectRoot);
  }
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  return "written";
}
