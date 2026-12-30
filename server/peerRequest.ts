import type { IncomingMessage, ServerResponse } from "node:http";
import { sendJson } from "./api.ts";
import type { Environment } from "./config.ts";
import { UserError } from "./errors.ts";

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function readCapped(req: IncomingMessage, max: number, ms: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(header(req.headers["content-length"]));
    if (Number.isFinite(declared) && declared > max) {
      reject(new UserError("too large", 413));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle();
    };
    const timer = setTimeout(() => finish(() => reject(new UserError("too slow", 408))), ms);
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > max) finish(() => reject(new UserError("too large", 413)));
      else chunks.push(chunk);
    });
    req.on("end", () => finish(() => resolve(Buffer.concat(chunks))));
    req.on("error", (error) => finish(() => reject(error)));
  });
}

export function jsonObject(raw: Buffer | string): Record<string, unknown> | null {
  const text = (typeof raw === "string" ? raw : raw.toString("utf8")).trim();
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return null;
  }
}

export function ownAddress(environments: readonly Environment[], name: string | null | undefined): string | null {
  return environments.find((env) => env.name === name)?.url ?? null;
}

export function answerPeer(res: ServerResponse, status: number, body: object): void {
  if (status !== 200) res.setHeader("connection", "close");
  sendJson(res, status, body);
}
