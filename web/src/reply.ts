import { useSyncExternalStore } from "react";
import type { Message, ReplyRef } from "./types.ts";
import { attachmentLabel, attachmentsOf } from "./attachments.ts";
import { plainText, truncate } from "./util.ts";

const QUOTE_CHARS = 280;
const targets = new Map<string, ReplyRef>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function replyRefOf(message: Message): ReplyRef | null {
  if (message.kind !== "text" || (message.role !== "andrei" && message.role !== "agent")) return null;
  const text = truncate(plainText(String(message.body?.text ?? "")), QUOTE_CHARS) || attachmentLabel(attachmentsOf(message.body));
  if (!text) return null;
  return { id: message.id, role: message.role, text, ...(message.body?.via === "voice" ? { via: "voice" as const } : {}) };
}

export function setReply(agentId: string, message: Message): void {
  const ref = replyRefOf(message);
  if (!ref) return;
  targets.set(agentId, ref);
  emit();
}

export function clearReply(agentId: string): void {
  if (!targets.delete(agentId)) return;
  emit();
}

export function useReply(agentId: string): ReplyRef | null {
  return useSyncExternalStore(subscribe, () => targets.get(agentId) ?? null);
}
