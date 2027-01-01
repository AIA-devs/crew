import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { T3CliError } from "./cli.ts";

export const FINISHES_ANSWERS = "0.1.18";

export type T3Server = { pid: number; version: string | null; startedAt: string | null };

export function liveServer(runtimeFile: string): T3Server | null {
  let state: { pid?: unknown; serverVersion?: unknown; startedAt?: unknown } | null;
  try {
    state = JSON.parse(readFileSync(runtimeFile, "utf8"));
  } catch {
    return null;
  }
  const pid = state?.pid;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return null;
  }
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  return { pid, version: text(state!.serverVersion), startedAt: text(state!.startedAt) };
}

function versionKey(name: string): number[] {
  return name.split(/[.-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : -1));
}

function byVersion(a: string, b: string): number {
  const left = versionKey(a);
  const right = versionKey(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? -1) - (right[i] ?? -1);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

export function atLeast(version: string | null | undefined, wanted: string): boolean {
  return Boolean(version) && byVersion(version!, wanted) >= 0;
}

function newestBin(versions: string): string {
  let names: string[];
  try {
    names = readdirSync(versions);
  } catch {
    return "t3";
  }
  const newest = names.filter((name) => existsSync(join(versions, name, "t3"))).sort(byVersion).at(-1);
  return newest ? join(versions, newest, "t3") : "t3";
}

export function versionBin(versions: string, version: string | null): string {
  const own = version ? join(versions, version, "t3") : null;
  return own && existsSync(own) ? own : newestBin(versions);
}

export function runningBin(opts: { runtimeFile: string; versions: string; bin: string | null; find: (versions: string, version: string | null) => string }): string {
  const server = liveServer(opts.runtimeFile);
  if (!server) throw new T3CliError("T3 is not running");
  return opts.bin ?? opts.find(opts.versions, server.version);
}
