import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { atLeast, FINISHES_ANSWERS, versionBin } from "./runtime.ts";

export type T3Host = {
  readonly id: "real" | "talia";
  readonly home: (env: NodeJS.ProcessEnv) => string;
  readonly bin: (versions: string, version: string | null) => string;
  readonly args: (home: string) => string[];
  readonly finishesAnswers: (version: string | null) => boolean;
  readonly tool: (name: string) => string;
  readonly origins: readonly [string, ...string[]];
  readonly rules: string;
};

const T3_ORIGIN = "https://app.t3.codes";

export const T3_CODE: T3Host = {
  id: "real",
  home: (env) => env.T3_HOME || env.T3CODE_HOME || "~/.t3",
  bin: versionBin,
  args: () => [],
  finishesAnswers: (version) => atLeast(version, FINISHES_ANSWERS),
  tool: (name) => `t3_${name}`,
  origins: [T3_ORIGIN],
  rules: "",
};

export const TALIA: T3Host = {
  id: "talia",
  home: (env) => env.T3_HOME || "~/.talia",
  bin: () => {
    const installed = join(homedir(), ".local", "share", "talia-app", "talia");
    return existsSync(installed) ? realpathSync(installed) : "talia";
  },
  args: (home) => ["--base-dir", home],
  finishesAnswers: () => true,
  tool: (name) => name,
  origins: ["https://app.talialabs.dev", T3_ORIGIN],
  rules: [
    "## T3 is Talia here",
    "",
    "Your threads run in Talia. Where these rules, a message of Crew or a file say T3 or T3 Code, Talia is meant. Its tools have no `t3_` in front and their full names begin with `mcp__talia__`: where a file says `t3_thread_read`, load `mcp__talia__thread_read`.",
  ].join("\n"),
};

export function hostOf(value: string | undefined): T3Host {
  const name = value?.trim().toLowerCase() ?? "";
  if (name === TALIA.id) return TALIA;
  if (["", T3_CODE.id, "fake"].includes(name)) return T3_CODE;
  throw new Error(`CREW_T3: expected "talia", or nothing for T3 Code, not ${JSON.stringify(value)}`);
}

let current = T3_CODE;

export function t3Host(): T3Host {
  return current;
}

export function setT3Host(host: T3Host): void {
  current = host;
}
