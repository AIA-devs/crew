import { useSyncExternalStore } from "react";
import { toast } from "./toast.ts";
import type { Attachment } from "./types.ts";

export const ATTACH_MAX = 10;
export const FILE_MAX_BYTES = 25 * 1024 * 1024;
export const AUDIO_MAX_BYTES = 500 * 1024 * 1024;
const AUDIO_EXTENSIONS = new Set(["m4a", "mp3", "wav", "aac", "caf", "ogg", "oga", "opus", "flac", "amr", "aif", "aiff", "weba"]);
export const IMAGE_MAX_SIDE = 2000;
const IMAGE_SOFT_MAX_BYTES = 3.5 * 1024 * 1024;
export const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const RESIZABLE = new Set(["image/png", "image/jpeg", "image/webp"]);
const HEIC = /^image\/hei[cf]$/;

export type DraftState = "preparing" | "uploading" | "ready" | "failed";

export type Draft = {
  key: string;
  name: string;
  mime: string;
  size: number;
  preview: string | null;
  state: DraftState;
  progress: number;
  error: string | null;
  file: Attachment | null;
};

type Prepared = { blob: Blob; name: string; mime: string };

const drafts = new Map<string, Draft[]>();
const blobs = new Map<string, Prepared>();
const uploads = new Map<string, XMLHttpRequest>();
const listeners = new Set<() => void>();
const EMPTY: Draft[] = [];
let seq = 0;

function emit(): void {
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function fileUrl(id: string): string {
  return `/files/${encodeURIComponent(id)}`;
}

export function isInlineImage(a: { mime: string; width?: number; height?: number }): boolean {
  return INLINE_IMAGE_TYPES.has(a.mime) && !!a.width && !!a.height;
}

export function isAudio(a: { mime: string; name: string }): boolean {
  if ((a.mime || "").toLowerCase().startsWith("audio/")) return true;
  const dot = a.name.lastIndexOf(".");
  return dot > 0 && AUDIO_EXTENSIONS.has(a.name.slice(dot + 1).toLowerCase());
}

export function durationLabel(seconds: number): string {
  if (seconds < 59.5) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h} h ${m} min` : `${h} h`;
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function attachmentLabel(list: { name: string; mime: string }[] | undefined): string {
  if (!list || list.length === 0) return "";
  if (list.every((a) => INLINE_IMAGE_TYPES.has(a.mime))) return list.length === 1 ? "Image" : `${list.length} images`;
  return list.length === 1 ? list[0].name : `${list[0].name} and ${list.length - 1} more`;
}

export function attachmentsOf(body: unknown): Attachment[] {
  const list = (body as { attachments?: unknown } | null)?.attachments;
  if (!Array.isArray(list)) return [];
  return list.filter((a): a is Attachment => !!a && typeof a.id === "string" && typeof a.name === "string" && typeof a.mime === "string");
}

function patch(agentId: string, key: string, change: Partial<Draft>): void {
  const list = drafts.get(agentId);
  if (!list) return;
  const index = list.findIndex((d) => d.key === key);
  if (index < 0) return;
  const next = list.slice();
  next[index] = { ...next[index], ...change };
  drafts.set(agentId, next);
  emit();
}

function find(agentId: string, key: string): Draft | undefined {
  return drafts.get(agentId)?.find((d) => d.key === key);
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob && blob.type === type ? blob : null), type, quality));
}

function renamed(name: string, ext: string): string {
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name || "image"}${ext}`;
}

export async function prepareImage(file: File): Promise<Prepared> {
  const mime = (file.type || "").toLowerCase();
  const original: Prepared = { blob: file, name: file.name, mime };
  const heic = HEIC.test(mime);
  if ((!RESIZABLE.has(mime) && !heic) || typeof createImageBitmap !== "function") return original;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return original;
  }
  try {
    const side = Math.max(bitmap.width, bitmap.height);
    if (!heic && side <= IMAGE_MAX_SIDE && file.size <= IMAGE_SOFT_MAX_BYTES) return original;
    const scale = Math.min(1, IMAGE_MAX_SIDE / side);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return original;
    ctx.imageSmoothingQuality = "high";
    const draw = (type: string) => {
      ctx.clearRect(0, 0, width, height);
      if (type === "image/jpeg") {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
      }
      ctx.drawImage(bitmap, 0, 0, width, height);
    };
    const first = heic ? "image/jpeg" : mime;
    draw(first);
    let blob = await canvasBlob(canvas, first, 0.92);
    let type = first;
    if (blob && blob.size > IMAGE_SOFT_MAX_BYTES && type !== "image/jpeg") {
      draw("image/jpeg");
      const jpeg = await canvasBlob(canvas, "image/jpeg", 0.88);
      if (jpeg) {
        blob = jpeg;
        type = "image/jpeg";
      }
    }
    if (!blob) return original;
    return { blob, name: type === mime ? file.name : renamed(file.name, ".jpg"), mime: type };
  } catch {
    return original;
  } finally {
    bitmap.close();
  }
}

function upload(agentId: string, key: string): void {
  const prepared = blobs.get(key);
  if (!prepared) return;
  const audio = isAudio({ mime: prepared.mime, name: prepared.name });
  if (prepared.blob.size > (audio ? AUDIO_MAX_BYTES : FILE_MAX_BYTES)) {
    patch(agentId, key, { state: "failed", error: audio ? "Larger than 500 MB" : "Larger than 25 MB" });
    return;
  }
  if (prepared.blob.size === 0) {
    patch(agentId, key, { state: "failed", error: "The file is empty" });
    return;
  }
  const xhr = new XMLHttpRequest();
  uploads.set(key, xhr);
  patch(agentId, key, { state: "uploading", progress: 0, error: null, size: prepared.blob.size, mime: prepared.mime || "application/octet-stream", name: prepared.name });
  xhr.open("POST", `/api/files?agent=${encodeURIComponent(agentId)}&name=${encodeURIComponent(prepared.name)}`);
  xhr.setRequestHeader("content-type", prepared.mime || "application/octet-stream");
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) patch(agentId, key, { progress: e.loaded / Math.max(1, e.total) });
  };
  xhr.onload = () => {
    uploads.delete(key);
    let body: { ok?: boolean; file?: Attachment; error?: string } = {};
    try {
      body = JSON.parse(xhr.responseText);
    } catch {
      body = {};
    }
    if (xhr.status === 200 && body.file && typeof body.file.id === "string") {
      blobs.delete(key);
      patch(agentId, key, { state: "ready", progress: 1, file: body.file, mime: body.file.mime, size: body.file.size });
    } else {
      patch(agentId, key, { state: "failed", error: body.error || `Upload failed (${xhr.status || "no answer"})` });
    }
  };
  xhr.onerror = () => {
    uploads.delete(key);
    patch(agentId, key, { state: "failed", error: "No connection" });
  };
  xhr.send(prepared.blob);
}

export function addFiles(agentId: string, files: File[]): number {
  if (files.length === 0) return 0;
  const list = drafts.get(agentId) ?? [];
  const room = ATTACH_MAX - list.length;
  if (room <= 0) {
    toast(`At most ${ATTACH_MAX} attachments per message`);
    return 0;
  }
  const taken = files.slice(0, room);
  if (files.length > room) toast(`At most ${ATTACH_MAX} attachments per message`);
  const added: Draft[] = taken.map((file) => {
    const mime = (file.type || "").toLowerCase();
    const image = mime.startsWith("image/");
    return {
      key: `d${++seq}`,
      name: file.name || "file",
      mime,
      size: file.size,
      preview: image ? URL.createObjectURL(file) : null,
      state: "preparing",
      progress: 0,
      error: null,
      file: null
    };
  });
  drafts.set(agentId, [...list, ...added]);
  emit();
  taken.forEach((file, index) => {
    const key = added[index].key;
    void prepareImage(file).then((prepared) => {
      if (!find(agentId, key)) return;
      blobs.set(key, prepared);
      upload(agentId, key);
    });
  });
  return taken.length;
}

function release(draft: Draft): void {
  uploads.get(draft.key)?.abort();
  uploads.delete(draft.key);
  blobs.delete(draft.key);
  if (draft.preview) URL.revokeObjectURL(draft.preview);
}

export function removeDraft(agentId: string, key: string): void {
  const list = drafts.get(agentId);
  const draft = list?.find((d) => d.key === key);
  if (!list || !draft) return;
  release(draft);
  drafts.set(agentId, list.filter((d) => d.key !== key));
  emit();
}

export function retryDraft(agentId: string, key: string): void {
  const draft = find(agentId, key);
  if (!draft || draft.state !== "failed") return;
  if (!blobs.has(key)) {
    removeDraft(agentId, key);
    toast("Attach the file again");
    return;
  }
  upload(agentId, key);
}

export function clearDrafts(agentId: string, revoke = true): void {
  const list = drafts.get(agentId);
  if (!list || list.length === 0) return;
  for (const draft of list) {
    if (revoke) release(draft);
    else {
      uploads.get(draft.key)?.abort();
      blobs.delete(draft.key);
    }
  }
  drafts.delete(agentId);
  emit();
}

export function draftsOf(agentId: string): Draft[] {
  return drafts.get(agentId) ?? EMPTY;
}

export function useDrafts(agentId: string): Draft[] {
  return useSyncExternalStore(subscribe, () => draftsOf(agentId));
}

export type DraftsStatus = "none" | "busy" | "failed" | "ready";

export function draftsStatus(list: Draft[]): DraftsStatus {
  if (list.length === 0) return "none";
  if (list.some((d) => d.state === "failed")) return "failed";
  if (list.some((d) => d.state !== "ready")) return "busy";
  return "ready";
}

export function readyAttachments(list: Draft[]): Attachment[] {
  return list.flatMap((d) => (d.state === "ready" && d.file ? [d.file] : []));
}

type FileSink = (files: File[]) => void;
let fileSink: FileSink | null = null;

export function setFileSink(sink: FileSink | null): () => void {
  fileSink = sink;
  return () => {
    if (fileSink === sink) fileSink = null;
  };
}

export function takeFiles(files: File[]): boolean {
  if (!fileSink || files.length === 0) return false;
  fileSink(files);
  return true;
}
