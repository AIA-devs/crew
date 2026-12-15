import { useSyncExternalStore } from "react";
import { fileViewUrl } from "./filePaths.ts";

export type ServerFileKind = "markdown" | "text" | "image" | "audio" | "video" | "file";

export type ServerFile = {
  path: string;
  display: string;
  name: string;
  size: number;
  modifiedAt: string;
  kind: ServerFileKind;
  mime: string;
  raw: string;
  text?: string;
  truncated?: boolean;
  width?: number;
  height?: number;
};

export type FileLoad = { state: "loading" } | { state: "ready"; file: ServerFile } | { state: "refused"; error: string; display: string | null } | { state: "failed" };

export type FileEntry = { key: number; path: string; line: number | null; load: FileLoad };

const KINDS: ReadonlySet<string> = new Set(["markdown", "text", "image", "audio", "video", "file"]);
const MAX_STACK = 20;

let stack: FileEntry[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const pending = new Map<number, AbortController>();

function emit(): void {
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setLoad(key: number, load: FileLoad): void {
  if (!stack.some((e) => e.key === key)) return;
  stack = stack.map((e) => (e.key === key ? { ...e, load } : e));
  emit();
}

function drop(entries: FileEntry[]): void {
  for (const e of entries) {
    pending.get(e.key)?.abort();
    pending.delete(e.key);
  }
}

export function parseFileAnswer(data: unknown): FileLoad {
  if (!data || typeof data !== "object") return { state: "failed" };
  const d = data as Record<string, unknown>;
  if (d.ok === false && typeof d.error === "string") return { state: "refused", error: d.error, display: typeof d.display === "string" ? d.display : null };
  if (d.ok !== true || typeof d.path !== "string" || typeof d.name !== "string" || typeof d.raw !== "string" || typeof d.kind !== "string" || !KINDS.has(d.kind)) return { state: "failed" };
  const file: ServerFile = {
    path: d.path,
    display: typeof d.display === "string" ? d.display : d.path,
    name: d.name,
    size: typeof d.size === "number" ? d.size : 0,
    modifiedAt: typeof d.modifiedAt === "string" ? d.modifiedAt : "",
    kind: d.kind as ServerFileKind,
    mime: typeof d.mime === "string" ? d.mime : "application/octet-stream",
    raw: d.raw
  };
  if (typeof d.text === "string") file.text = d.text;
  if (d.truncated === true) file.truncated = true;
  if (typeof d.width === "number") file.width = d.width;
  if (typeof d.height === "number") file.height = d.height;
  return { state: "ready", file };
}

async function load(entry: FileEntry): Promise<void> {
  pending.get(entry.key)?.abort();
  const controller = new AbortController();
  pending.set(entry.key, controller);
  try {
    const res = await fetch(fileViewUrl(entry.path), { signal: controller.signal, headers: { accept: "application/json" }, cache: "no-store" });
    const data: unknown = await res.json();
    setLoad(entry.key, parseFileAnswer(data));
  } catch {
    if (!controller.signal.aborted) setLoad(entry.key, { state: "failed" });
  } finally {
    if (pending.get(entry.key) === controller) pending.delete(entry.key);
  }
}

export function openServerFile(path: string, line: number | null): void {
  const entry: FileEntry = { key: ++seq, path, line, load: { state: "loading" } };
  const next = [...stack, entry];
  const kept = next.slice(-MAX_STACK);
  drop(next.slice(0, next.length - kept.length));
  stack = kept;
  emit();
  void load(entry);
}

export function backServerFile(): void {
  if (stack.length < 2) return;
  drop(stack.slice(-1));
  stack = stack.slice(0, -1);
  emit();
}

export function closeServerFile(): void {
  if (stack.length === 0) return;
  drop(stack);
  stack = [];
  emit();
}

export function retryServerFile(): void {
  const top = stack[stack.length - 1];
  if (!top) return;
  setLoad(top.key, { state: "loading" });
  void load(top);
}

export function useServerFiles(): FileEntry[] {
  return useSyncExternalStore(subscribe, () => stack);
}

export function isPlainClick(e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean }): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.defaultPrevented;
}

export function textLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function fileNameOf(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  area.style.pointerEvents = "none";
  document.body.appendChild(area);
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  area.remove();
  before?.focus();
  return ok;
}
