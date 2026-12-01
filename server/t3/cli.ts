import { spawn } from "node:child_process";
import type { StartInput } from "./types.ts";

export class T3CliError extends Error {}

export type CliResult = Record<string, unknown>;

function lastLine(text: string): string {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  return (lines[lines.length - 1] ?? "").slice(0, 300);
}

function parseJson(stdout: string): CliResult {
  const trimmed = stdout.trim();
  try {
    return JSON.parse(trimmed) as CliResult;
  } catch {}
  const start = trimmed.lastIndexOf("\n{");
  const candidate = start >= 0 ? trimmed.slice(start + 1) : trimmed.slice(trimmed.indexOf("{"));
  try {
    return JSON.parse(candidate) as CliResult;
  } catch {
    throw new T3CliError(`t3 printed no JSON: ${lastLine(stdout) || "(empty output)"}`);
  }
}

export class T3Cli {
  private readonly bin: string;
  private readonly timeoutMs: number;
  lastError: string | null = null;
  lastErrorAt: string | null = null;
  lastOkAt: string | null = null;

  constructor(bin: string, opts: { timeoutMs?: number } = {}) {
    this.bin = bin;
    this.timeoutMs = opts.timeoutMs ?? 90_000;
  }

  run(args: string[], input: string, opts: { json?: boolean } = {}): Promise<CliResult> {
    const label = `t3 ${args.slice(0, 2).join(" ")}`;
    return new Promise<CliResult>((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        this.lastError = message;
        this.lastErrorAt = new Date().toISOString();
        reject(new T3CliError(message));
      };
      let child;
      try {
        child = spawn(this.bin, args, { stdio: ["pipe", "pipe", "pipe"], env: process.env });
      } catch (error) {
        fail(`${label}: ${(error as Error).message}`);
        return;
      }
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        fail(`${label}: timed out after ${Math.round(this.timeoutMs / 1000)} s`);
      }, this.timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", (error: Error) => {
        clearTimeout(timer);
        fail(`${label}: ${error.message}`);
      });
      child.on("close", (code: number | null) => {
        clearTimeout(timer);
        if (settled) return;
        if (code !== 0) {
          fail(`${label} failed (exit ${code}): ${lastLine(stderr) || lastLine(stdout) || "no output"}`);
          return;
        }
        try {
          const result = opts.json === false ? {} : parseJson(stdout);
          settled = true;
          this.lastError = null;
          this.lastOkAt = new Date().toISOString();
          resolve(result);
        } catch (error) {
          fail(`${label}: ${(error as Error).message}`);
        }
      });
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  }

  startArgs(input: StartInput): string[] {
    const args = ["thread", "start", `--title=${input.title}`, "--json"];
    if (input.model) args.push(`--provider=${input.provider || "claudeAgent"}`, `--model=${input.model}`);
    if (input.worktreeBase) {
      args.push(`--worktree=${input.worktreeBase}`);
      if (input.branch) args.push(`--branch=${input.branch}`);
    }
    args.push(input.projectRoot, "-");
    return args;
  }

  async startThread(input: StartInput): Promise<{ threadId: string; runId: string; link: string | null }> {
    const result = await this.run(this.startArgs(input), input.message);
    const threadId = typeof result.threadId === "string" ? result.threadId : null;
    if (!threadId) throw new T3CliError("t3 thread start returned no threadId");
    return {
      threadId,
      runId: typeof result.runId === "string" ? result.runId : "",
      link: typeof result.link === "string" ? result.link : null,
    };
  }

  async issueSession(label: string): Promise<{ sessionId: string; token: string; expiresAt: string }> {
    const result = await this.run(["auth", "session", "issue", "--ttl=1d", `--label=${label}`, "--scope=orchestration:read", "--scope=orchestration:operate", "--json"], "");
    const { sessionId, token, expiresAt } = result;
    if (typeof sessionId !== "string" || typeof token !== "string" || typeof expiresAt !== "string") throw new T3CliError("t3 auth session issue returned no session");
    return { sessionId, token, expiresAt };
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.run(["auth", "session", "revoke", sessionId], "", { json: false });
  }

  async send(threadId: string, message: string): Promise<{ runId: string; delivery: string }> {
    const result = await this.run(["thread", "send", "--json", threadId, "-"], message);
    const runId = typeof result.runId === "string" ? result.runId : "";
    if (!runId) throw new T3CliError("t3 thread send returned no runId");
    return { runId, delivery: typeof result.delivery === "string" ? result.delivery : String(result.status ?? "") };
  }
}
