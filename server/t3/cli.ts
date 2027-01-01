import { spawn } from "node:child_process";
import type { StartInput } from "./types.ts";

export class T3CliError extends Error {
  reason: string | null = null;
}

type FinishOptions = { json?: boolean; text?: boolean; reason?: (output: string) => string | null };

const T3_ERROR_LINE = /\b[A-Z][A-Za-z]*Error: (.+)$/m;

export function t3ErrorReason(output: string): string | null {
  const match = T3_ERROR_LINE.exec(output);
  return match ? match[1]!.trim().replace(/\.+$/, "") || null : null;
}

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

export const WARM_IDLE_MS = 10 * 60 * 1000;

type Launched = { readonly exited: boolean; readonly bin: string | null; finish(input: string, opts?: FinishOptions): Promise<CliResult>; kill(): void };

export class T3Cli {
  private readonly bin: () => string;
  private readonly timeoutMs: number;
  private readonly warmIdleMs: number;
  private readonly args: string[];
  private readonly warm = new Map<string, { launched: Launched; timer: ReturnType<typeof setTimeout> }>();
  lastError: string | null = null;
  lastErrorAt: string | null = null;
  lastOkAt: string | null = null;

  constructor(bin: string | (() => string), opts: { timeoutMs?: number; warmIdleMs?: number; args?: string[] } = {}) {
    this.bin = typeof bin === "string" ? () => bin : bin;
    this.timeoutMs = opts.timeoutMs ?? 90_000;
    this.warmIdleMs = opts.warmIdleMs ?? WARM_IDLE_MS;
    this.args = opts.args ?? [];
  }

  run(args: string[], input: string, opts: FinishOptions = {}): Promise<CliResult> {
    return this.launch(args).finish(input, opts);
  }

  private launch(args: string[]): Launched {
    const label = `t3 ${args.slice(0, 2).join(" ")}`;
    let stdout = "";
    let stderr = "";
    let exited = false;
    let failure: string | null = null;
    let child: ReturnType<typeof spawn> | null = null;
    let bin: string | null = null;
    let onClose: ((code: number | null) => void) | null = null;
    let code: number | null | undefined;
    try {
      bin = this.bin();
      child = spawn(bin, [...args, ...this.args], { stdio: ["pipe", "pipe", "pipe"], env: process.env });
    } catch (error) {
      exited = true;
      failure = `${label}: ${(error as Error).message}`;
    }
    if (child) {
      child.stdout!.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr!.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", (error: Error) => {
        failure ??= `${label}: ${error.message}`;
        exited = true;
        if (code === undefined) {
          code = null;
          onClose?.(null);
        }
      });
      child.on("close", (closed: number | null) => {
        exited = true;
        if (code !== undefined) return;
        code = closed;
        onClose?.(closed);
      });
      child.stdin!.on("error", () => {});
    }
    const fail = (message: string, reject: (error: Error) => void, reason: string | null = null) => {
      this.lastError = message;
      this.lastErrorAt = new Date().toISOString();
      const error = new T3CliError(message);
      error.reason = reason;
      reject(error);
    };
    return {
      bin,
      get exited() {
        return exited;
      },
      kill: () => {
        if (!exited) child?.kill("SIGKILL");
      },
      finish: (input: string, opts: FinishOptions = {}) =>
        new Promise<CliResult>((resolve, reject) => {
          if (!child) {
            fail(failure ?? `${label}: could not start`, reject);
            return;
          }
          let settled = false;
          const timer = setTimeout(() => {
            settled = true;
            child.kill("SIGKILL");
            fail(`${label}: timed out after ${Math.round(this.timeoutMs / 1000)} s`, reject);
          }, this.timeoutMs);
          const done = (closed: number | null) => {
            clearTimeout(timer);
            if (settled) return;
            settled = true;
            if (failure) {
              fail(failure, reject);
              return;
            }
            if (closed !== 0) {
              const reason = opts.reason?.(`${stderr}\n${stdout}`) ?? null;
              fail(`${label} failed (exit ${closed}): ${reason ?? (lastLine(stderr) || lastLine(stdout) || "no output")}`, reject, reason);
              return;
            }
            try {
              const result = opts.text ? { stdout } : opts.json === false ? {} : parseJson(stdout);
              this.lastError = null;
              this.lastOkAt = new Date().toISOString();
              resolve(result);
            } catch (error) {
              fail(`${label}: ${(error as Error).message}`, reject);
            }
          };
          if (code !== undefined) {
            done(code);
            return;
          }
          onClose = done;
          child.stdin!.end(input);
        }),
    };
  }

  sendArgs(threadId: string): string[] {
    return ["thread", "send", "--json", threadId, "-"];
  }

  prewarm(threadId: string): void {
    const held = this.warm.get(threadId);
    if (held && this.usable(held.launched)) return;
    if (held) this.dropWarm(threadId);
    const launched = this.launch(this.sendArgs(threadId));
    if (launched.exited) return;
    const timer = setTimeout(() => this.dropWarm(threadId), this.warmIdleMs);
    timer.unref?.();
    this.warm.set(threadId, { launched, timer });
  }

  dropWarm(threadId?: string): void {
    for (const [id, held] of this.warm) {
      if (threadId !== undefined && id !== threadId) continue;
      clearTimeout(held.timer);
      held.launched.kill();
      this.warm.delete(id);
    }
  }

  warmThreads(): string[] {
    return [...this.warm].filter(([, held]) => !held.launched.exited).map(([threadId]) => threadId);
  }

  private takeWarm(threadId: string): Launched | null {
    const held = this.warm.get(threadId);
    if (!held) return null;
    clearTimeout(held.timer);
    this.warm.delete(threadId);
    if (this.usable(held.launched)) return held.launched;
    held.launched.kill();
    return null;
  }

  private usable(launched: Launched): boolean {
    if (launched.exited) return false;
    try {
      return launched.bin === this.bin();
    } catch {
      return false;
    }
  }

  startArgs(input: StartInput): string[] {
    const args = ["thread", "start", `--title=${input.title}`, "--json"];
    if (input.model) args.push(`--provider=${input.provider || "claudeAgent"}`, `--model=${input.model}`);
    if (input.model && input.effort) args.push(`--option=${input.effortOption ?? "effort"}=${input.effort}`);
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

  async addProject(root: string, title: string): Promise<{ projectId: string | null }> {
    const result = await this.run(["project", "add", `--title=${title}`, root], "", { text: true, reason: t3ErrorReason });
    const match = /Added project (\S+) /.exec(typeof result.stdout === "string" ? result.stdout : "");
    return { projectId: match ? match[1]! : null };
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
    const launched = this.takeWarm(threadId) ?? this.launch(this.sendArgs(threadId));
    const result = await launched.finish(message);
    const runId = typeof result.runId === "string" ? result.runId : "";
    if (!runId) throw new T3CliError("t3 thread send returned no runId");
    return { runId, delivery: typeof result.delivery === "string" ? result.delivery : String(result.status ?? "") };
  }
}
