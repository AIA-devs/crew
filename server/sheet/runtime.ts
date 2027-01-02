import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";

const SHEET_RUNTIME = new URL("./runtime.html", import.meta.url);
const SHEET_NONCE = "__CREW_NONCE__";
let sheetRuntime: string | null = null;

export const FRAME_ANCESTORS = "frame-ancestors 'self'";
export const FRAME_OPTIONS = "SAMEORIGIN";

export function sheetPolicy(nonce: string): string {
  return `sandbox allow-scripts; default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; ${FRAME_ANCESTORS}`;
}

export function sheetTemplate(): string {
  return sheetRuntime ??= readFileSync(SHEET_RUNTIME, "utf8")
    .replace('"__CREW_FIGURES__";', () => readFileSync(new URL("./figures.js", import.meta.url), "utf8"))
    .replace('"__CREW_LABELS__";', () => readFileSync(new URL("./labels.js", import.meta.url), "utf8"))
    .replace('"__CREW_VIEWER__";', () => readFileSync(new URL("./viewer.js", import.meta.url), "utf8"));
}

export function serveSheetRuntime(res: ServerResponse, head: boolean): void {
  const nonce = randomBytes(18).toString("base64");
  const body = Buffer.from(sheetTemplate().split(SHEET_NONCE).join(nonce));
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": body.length,
    "content-security-policy": sheetPolicy(nonce),
    "x-frame-options": FRAME_OPTIONS,
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  });
  res.end(head ? undefined : body);
}
